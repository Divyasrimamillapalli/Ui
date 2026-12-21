/**
 * Keeps the project in IndexedDB so it survives a page refresh.
 *
 * The project itself is one JSON-like record. Images and music are stored separately as Blobs,
 * keyed by an asset id, because the blob: URLs the app uses for them die with the page.
 */

const DB_NAME = 'animotion'
const DB_VERSION = 1
const PROJECT_STORE = 'project'
const ASSET_STORE = 'assets'
const PROJECT_KEY = 'current'

let dbPromise: Promise<IDBDatabase> | null = null

function openDb() {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(PROJECT_STORE)) db.createObjectStore(PROJECT_STORE)
      if (!db.objectStoreNames.contains(ASSET_STORE)) db.createObjectStore(ASSET_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('The project database is blocked by another tab'))
  }).catch((error) => {
    dbPromise = null // let a later call try again
    throw error
  })
  return dbPromise
}

const done = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error ?? new Error('Save was aborted'))
  })

const result = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

/** The saved project and the files it uses, or null when nothing has been saved yet. */
export async function loadProject(): Promise<{ project: unknown; assets: Map<string, Blob> } | null> {
  const db = await openDb()
  const transaction = db.transaction([PROJECT_STORE, ASSET_STORE], 'readonly')
  const assetStore = transaction.objectStore(ASSET_STORE)
  const [project, keys, blobs] = await Promise.all([
    result(transaction.objectStore(PROJECT_STORE).get(PROJECT_KEY)),
    result(assetStore.getAllKeys()),
    result(assetStore.getAll()),
  ])
  if (project === undefined) return null
  return { project, assets: new Map(keys.map((key, index) => [String(key), blobs[index] as Blob])) }
}

/**
 * Save `project` and exactly the files in `assets` (asset id → Blob), in one transaction.
 * Files already stored are not written again; stored files the project no longer uses are deleted.
 */
export async function saveProject(project: unknown, assets: Map<string, Blob>) {
  const db = await openDb()
  const transaction = db.transaction([PROJECT_STORE, ASSET_STORE], 'readwrite')
  const finished = done(transaction)
  const assetStore = transaction.objectStore(ASSET_STORE)
  transaction.objectStore(PROJECT_STORE).put(project, PROJECT_KEY)
  const stored = new Set((await result(assetStore.getAllKeys())).map(String))
  for (const id of stored) if (!assets.has(id)) assetStore.delete(id)
  for (const [id, blob] of assets) if (!stored.has(id)) assetStore.put(blob, id)
  await finished
}

/*
 * Browsers cancel IndexedDB writes that start while a page is unloading, so the last change before a
 * refresh or tab close is also written synchronously to localStorage as a draft. The draft holds only
 * the project record (files were already saved to IndexedDB when added). It is cleared once an
 * IndexedDB save at least as new has finished, so a draft that is still there is always the newest copy.
 */
const DRAFT_KEY = 'animotion:draft'

export function saveDraft(project: unknown, revision: number) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ revision, project }))
  } catch {
    // Storage full or blocked: the IndexedDB save is still attempted.
  }
}

/** The draft and its revision. Later saves must use higher revisions (continue from it) to clear it. */
export function readDraft(): { project: unknown; revision: number } | undefined {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    return raw ? (JSON.parse(raw) as { project: unknown; revision: number }) : undefined
  } catch {
    return undefined
  }
}

/** Call after IndexedDB holds the save numbered `revision`; drops the draft if it is no newer. */
export function clearDraft(revision: number) {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    if (raw && (JSON.parse(raw) as { revision: number }).revision <= revision) localStorage.removeItem(DRAFT_KEY)
  } catch {
    // Ignore: a leftover draft is only ever newer than or equal to the saved project.
  }
}
