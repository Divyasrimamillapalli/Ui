import { Fragment, useEffect, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, KeyboardEvent, ReactNode } from 'react'
import { canExportVideo, clampTransition, downloadBlob, exportVideo as renderVideo, sceneTransition, TRANSITIONS } from './exportVideo'
import type { CaptionPosition, Transition } from './exportVideo'
import { clearDraft, loadProject, readDraft, saveDraft, saveProject } from './projectStore'
import {
  Bell,
  ChevronDown,
  CopyPlus,
  Download,
  Redo2,
  Undo2,
  Film,
  Blend,
  FolderOpen,
  Grid2X2,
  ImagePlus,
  Layers3,
  Library,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
  WandSparkles,
  Zap,
} from 'lucide-react'

// `transition` / `transitionDuration` override the project default for the transition into this scene.
// `art` is the built-in artwork for scenes without an image; copies keep their original's.
type Scene = { id: number; name: string; src?: string; caption?: string; art?: number; transition?: Transition; transitionDuration?: number }
type Ratio = '16:9' | '1:1' | '9:16'

const ratios: Ratio[] = ['16:9', '1:1', '9:16']
const captionPositions: CaptionPosition[] = ['top', 'middle', 'bottom']
const CAPTION_MAX = 120
// Built-in artwork belongs to the scene, so it stays the same when scenes are reordered.
const artOf = (scene: Scene) => scene.art ?? (scene.id - 1) % 3
const transitionLabel = (style: Transition) => TRANSITIONS.find((item) => item.value === style)?.label ?? style

/** Everything undo/redo restores. View, playback and export state are left alone. */
type Project = {
  scenes: Scene[]
  activeScene: number
  duration: number
  motion: string
  ratio: Ratio
  captionPosition: CaptionPosition
  transition: Transition
  transitionDuration: number
  music: { name: string; src: string } | null
  musicVolume: number
}
type HistoryEntry = { label: string; project: Project }

/** What is saved to the browser: like Project, but files are referred to by asset id instead of a blob: URL. */
type StoredScene = Omit<Scene, 'src'> & { asset?: string }
type StoredProject = Omit<Project, 'scenes' | 'music'> & {
  version: 1
  scenes: StoredScene[]
  music: { name: string; asset: string } | null
}
// Wait this long after the last change before saving.
const SAVE_DELAY = 400

const isStoredProject = (value: unknown): value is StoredProject =>
  typeof value === 'object' && value !== null && (value as StoredProject).version === 1 && Array.isArray((value as StoredProject).scenes)
const HISTORY_LIMIT = 100
// Edits with the same key closer together than this (typing, dragging a slider) undo as one step.
const COALESCE_MS = 1000

const starterScenes: Scene[] = [
  { id: 1, name: '01 · Arrival' },
  { id: 2, name: '02 · Skyway' },
  { id: 3, name: '03 · Portal' },
]

function App() {
  const [scenes, setScenes] = useState<Scene[]>(starterScenes)
  const [activeScene, setActiveScene] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [duration, setDuration] = useState(4)
  const [motion, setMotion] = useState('Cinematic')
  const [ratio, setRatio] = useState<Ratio>('16:9')
  const [view, setView] = useState<'canvas' | 'timeline'>('canvas')
  const [dragging, setDragging] = useState(false)
  const [exportProgress, setExportProgress] = useState(0)
  const [notice, setNotice] = useState('')
  const [captionPosition, setCaptionPosition] = useState<CaptionPosition>('bottom')
  const [transition, setTransition] = useState<Transition>('fade')
  const [transitionDuration, setTransitionDuration] = useState(0.6)
  // The outgoing scene, kept on stage until its exit animation finishes.
  const [leaving, setLeaving] = useState<{ scene: Scene; key: number } | null>(null)
  const [music, setMusic] = useState<{ name: string; src: string } | null>(null)
  const [musicVolume, setMusicVolume] = useState(80)
  const musicInput = useRef<HTMLInputElement>(null)
  const musicPlayer = useRef<HTMLAudioElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const exportAbort = useRef<AbortController | null>(null)
  const leaveCount = useRef(0)
  // Bumped to replay the active scene's entrance after its transition is changed.
  const [replay, setReplay] = useState(0)
  const [history, setHistory] = useState<{ past: HistoryEntry[]; future: HistoryEntry[] }>({ past: [], future: [] })
  // The key of the edit being grouped right now; cleared COALESCE_MS after its last change.
  const lastEdit = useRef<{ key: string; timer: number } | null>(null)
  // Ids only ever go up, so a scene brought back by undo never shares an id with a newer one.
  const nextId = useRef(starterScenes.length + 1)
  // Object URLs this session created, with the file behind each and the asset id it is saved under.
  // Each is freed once neither the project nor its history uses it.
  const objectUrls = useRef(new Map<string, { id: string; blob: Blob }>())
  // False until the saved project (if any) has been loaded; nothing is saved before then.
  const [restored, setRestored] = useState(false)
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved')
  // The save waiting for SAVE_DELAY, run early (with a localStorage draft) if the page is closing.
  const pendingSave = useRef<{ save: () => void; stored: StoredProject; revision: number } | null>(null)
  const saveRevision = useRef(0)
  // The scene being dragged and the gap (0..scenes.length) it would drop into.
  const [drag, setDrag] = useState<{ id: number; slot: number | null } | null>(null)

  // Play the soundtrack alongside the preview.
  useEffect(() => {
    const player = musicPlayer.current
    if (!player) return
    player.volume = musicVolume / 100
    if (playing) player.play().catch(() => setPlaying(false))
    else player.pause()
  }, [playing, music, musicVolume])

  // Advance through scenes while the preview is playing.
  useEffect(() => {
    if (!playing || scenes.length < 2) return
    const timer = window.setTimeout(() => {
      const next = (activeScene + 1) % scenes.length
      const { style } = sceneTransition(scenes[next], { style: transition, length: transitionDuration }, duration)
      if (style !== 'none') setLeaving({ scene: scenes[activeScene], key: ++leaveCount.current })
      setActiveScene(next)
    }, duration * 1000)
    return () => window.clearTimeout(timer)
  }, [playing, activeScene, duration, scenes, transition, transitionDuration])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  const snapshot = (): Project => ({ scenes, activeScene, duration, motion, ratio, captionPosition, transition, transitionDuration, music, musicVolume })

  const applyProject = (project: Project) => {
    setScenes(project.scenes)
    setActiveScene(Math.max(0, Math.min(project.activeScene, project.scenes.length - 1)))
    setDuration(project.duration)
    setMotion(project.motion)
    setRatio(project.ratio)
    setCaptionPosition(project.captionPosition)
    setTransition(project.transition)
    setTransitionDuration(project.transitionDuration)
    setMusic(project.music)
    setMusicVolume(project.musicVolume)
    setLeaving(null)
    if (!project.scenes.length) setPlaying(false)
  }

  /** Call just before changing the project, so the change can be undone. */
  const record = (label: string, key?: string) => {
    const last = lastEdit.current
    if (last) window.clearTimeout(last.timer)
    lastEdit.current = key ? { key, timer: window.setTimeout(() => { lastEdit.current = null }, COALESCE_MS) } : null
    if (key && last?.key === key) return
    const entry = { label, project: snapshot() }
    setHistory((current) => ({ past: [...current.past, entry].slice(-HISTORY_LIMIT), future: [] }))
  }

  const endGrouping = () => {
    if (lastEdit.current) window.clearTimeout(lastEdit.current.timer)
    lastEdit.current = null
  }

  const newIds = (count: number) => {
    const first = Math.max(nextId.current, ...scenes.map((scene) => scene.id + 1))
    nextId.current = first + count
    return first
  }

  const undo = () => {
    const entry = history.past.at(-1)
    if (!entry) return
    setHistory({ past: history.past.slice(0, -1), future: [...history.future, { label: entry.label, project: snapshot() }] })
    applyProject(entry.project)
    endGrouping()
    setNotice(`Undo: ${entry.label}`)
  }

  const redo = () => {
    const entry = history.future.at(-1)
    if (!entry) return
    setHistory({ past: [...history.past, { label: entry.label, project: snapshot() }], future: history.future.slice(0, -1) })
    applyProject(entry.project)
    endGrouping()
    setNotice(`Redo: ${entry.label}`)
  }

  // Ctrl/⌘+Z undoes, Ctrl/⌘+Shift+Z or Ctrl+Y redoes. Text fields keep their own text undo.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const target = event.target as HTMLElement
      if (target.closest('textarea, input:not([type=range]):not([type=file]), [contenteditable="true"]')) return
      const key = event.key.toLowerCase()
      if (key === 'z' && !event.shiftKey) undo()
      else if ((key === 'z' && event.shiftKey) || (key === 'y' && !event.metaKey)) redo()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  // Free images and music that nothing can bring back any more.
  useEffect(() => {
    const inUse = new Set<string>()
    const collect = (project: Pick<Project, 'scenes' | 'music'>) => {
      project.scenes.forEach((scene) => scene.src && inUse.add(scene.src))
      if (project.music) inUse.add(project.music.src)
    }
    collect({ scenes, music })
    for (const entry of [...history.past, ...history.future]) collect(entry.project)
    for (const url of objectUrls.current.keys()) {
      if (inUse.has(url)) continue
      URL.revokeObjectURL(url)
      objectUrls.current.delete(url)
    }
  }, [scenes, music, history])

  const trackUrl = (file: File) => {
    const url = URL.createObjectURL(file)
    // A blob: URL ends in a random UUID, which makes a good asset id.
    objectUrls.current.set(url, { id: url.slice(url.lastIndexOf('/') + 1), blob: file })
    return url
  }

  // Load the saved project once, on start-up.
  useEffect(() => {
    let cancelled = false
    loadProject()
      .then((saved) => {
        // A leftover draft is newer than the database copy (see projectStore).
        const draft = readDraft()
        if (cancelled) return
        // Continue numbering after the draft, so the next save is newer and clears it.
        if (draft) saveRevision.current = Math.max(saveRevision.current, draft.revision)
        const stored = isStoredProject(draft?.project) ? draft.project : saved?.project
        if (!isStoredProject(stored)) return
        const assets = saved?.assets ?? new Map<string, Blob>()
        const urlFor = (asset: string | undefined) => {
          const blob = asset ? assets.get(asset) : undefined
          if (!asset || !blob) return undefined
          const url = URL.createObjectURL(blob)
          objectUrls.current.set(url, { id: asset, blob })
          return url
        }
        // A scene whose image file didn't get saved is dropped rather than shown with the wrong picture.
        const restoredScenes = stored.scenes
          .filter((scene) => !scene.asset || assets.has(scene.asset))
          .map(({ asset, ...scene }) => ({ ...scene, src: urlFor(asset) }))
        const musicSrc = stored.music ? urlFor(stored.music.asset) : undefined
        setScenes(restoredScenes)
        setActiveScene(Math.max(0, Math.min(stored.activeScene, restoredScenes.length - 1)))
        setDuration(stored.duration)
        setMotion(stored.motion)
        setRatio(stored.ratio)
        setCaptionPosition(stored.captionPosition)
        setTransition(stored.transition)
        setTransitionDuration(stored.transitionDuration)
        setMusic(stored.music && musicSrc ? { name: stored.music.name, src: musicSrc } : null)
        setMusicVolume(stored.musicVolume)
      })
      .catch((error) => {
        console.error('Could not load the saved project', error)
        if (!cancelled) setNotice('Could not load your saved project')
      })
      .finally(() => {
        if (!cancelled) setRestored(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Save shortly after each change to the project.
  useEffect(() => {
    if (!restored) return
    const assets = new Map<string, Blob>()
    const assetFor = (src: string | undefined) => {
      const file = src ? objectUrls.current.get(src) : undefined
      if (file) assets.set(file.id, file.blob)
      return file?.id
    }
    const stored: StoredProject = {
      version: 1,
      scenes: scenes.map(({ src, ...scene }) => ({ ...scene, asset: assetFor(src) })),
      activeScene,
      duration,
      motion,
      ratio,
      captionPosition,
      transition,
      transitionDuration,
      music: music && assetFor(music.src) ? { name: music.name, asset: assetFor(music.src)! } : null,
      musicVolume,
    }
    const revision = ++saveRevision.current
    const save = () => {
      pendingSave.current = null
      setSaveStatus('saving')
      saveProject(stored, assets).then(
        () => {
          clearDraft(revision)
          setSaveStatus('saved')
        },
        (error) => {
          console.error('Could not save the project', error)
          setSaveStatus('error')
        },
      )
    }
    pendingSave.current = { save, stored, revision }
    const timer = window.setTimeout(save, SAVE_DELAY)
    return () => window.clearTimeout(timer)
  }, [restored, scenes, activeScene, duration, motion, ratio, captionPosition, transition, transitionDuration, music, musicVolume])

  // Don't lose the last change when the tab is closed or hidden before the save delay is up.
  useEffect(() => {
    const flush = () => {
      const pending = pendingSave.current
      if (!pending) return
      saveDraft(pending.stored, pending.revision)
      pending.save()
    }
    const onVisibility = () => document.visibilityState === 'hidden' && flush()
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  const addFiles = (fileList: FileList | null) => {
    const files = Array.from(fileList ?? []).filter((file) => file.type.startsWith('image/'))
    if (!files.length) return

    record(files.length > 1 ? `Add ${files.length} images` : 'Add image')
    const firstId = newIds(files.length)
    const nextScenes = files.map((file, index) => ({
      id: firstId + index,
      name: file.name.replace(/\.[^.]+$/, '') || `Scene ${scenes.length + index + 1}`,
      src: trackUrl(file),
    }))

    setScenes((current) => [...current, ...nextScenes])
    setActiveScene(scenes.length)
  }

  const chooseMusic = (fileList: FileList | null) => {
    const file = fileList?.[0]
    if (!file) return
    if (!file.type.startsWith('audio/')) {
      setNotice('Please choose an audio file')
      return
    }
    record(music ? 'Replace music' : 'Add music')
    setMusic({ name: file.name.replace(/\.[^.]+$/, ''), src: trackUrl(file) })
  }

  const removeMusic = () => {
    record('Remove music')
    setMusic(null)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    addFiles(event.dataTransfer.files)
  }

  const transitionInto = (index: number) =>
    sceneTransition(scenes[index], { style: transition, length: transitionDuration }, duration)

  const goToScene = (index: number) => {
    if (index === activeScene) return
    if (transitionInto(index).style !== 'none' && scenes[activeScene]) {
      setLeaving({ scene: scenes[activeScene], key: ++leaveCount.current })
    }
    setActiveScene(index)
  }

  const setCaption = (index: number, caption: string) => {
    record('Edit caption', `caption-${scenes[index]?.id}`)
    setScenes((current) => current.map((scene, sceneIndex) => (sceneIndex === index ? { ...scene, caption } : scene)))
  }

  /** Set (or with `style` undefined, clear) the transition into scene `index`, then replay it. */
  const setSceneTransition = (index: number, style: Transition | undefined, length?: number) => {
    if (length === undefined) record('Change scene transition')
    else record('Change transition length', `scene-length-${scenes[index]?.id}`)
    setScenes((current) => current.map((scene, sceneIndex) => (sceneIndex === index
      ? { ...scene, transition: style, transitionDuration: style === undefined ? undefined : length ?? scene.transitionDuration ?? transitionDuration }
      : scene)))
    if (index > 0 && (style ?? transition) !== 'none' && scenes[index - 1] && length === undefined) {
      setLeaving({ scene: scenes[index - 1], key: ++leaveCount.current })
      setReplay((count) => count + 1)
    } else setLeaving(null)
  }

  /** Move the scene at `from` into gap `slot` (0 = before the first scene, scenes.length = after the last). */
  const moveScene = (from: number, slot: number) => {
    const to = slot > from ? slot - 1 : slot
    if (to === from || from < 0 || to < 0 || to >= scenes.length) return
    record('Move scene')
    const activeId = scenes[activeScene]?.id
    const next = [...scenes]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setScenes(next)
    setActiveScene(Math.max(0, next.findIndex((scene) => scene.id === activeId)))
    setLeaving(null)
  }

  /** Drag (and Alt+←/→) handlers shared by the scene strip and the timeline clips. */
  const reorderProps = (index: number) => {
    const scene = scenes[index]
    const from = drag ? scenes.findIndex((item) => item.id === drag.id) : -1
    // Hide the marker when dropping would leave the scene where it is.
    const showSlot = drag?.slot != null && drag.slot !== from && drag.slot !== from + 1 ? drag.slot : null
    return {
      draggable: !exporting && scenes.length > 1,
      'data-drop': showSlot === index ? 'before' : showSlot === scenes.length && index === scenes.length - 1 ? 'after' : undefined,
      'aria-keyshortcuts': 'Alt+ArrowLeft Alt+ArrowRight',
      onDragStart: (event: DragEvent<HTMLElement>) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', scene.name)
        setDrag({ id: scene.id, slot: null })
      },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!drag) return
        const box = event.currentTarget.getBoundingClientRect()
        const slot = event.clientX < box.left + box.width / 2 ? index : index + 1
        if (slot !== drag.slot) setDrag({ ...drag, slot })
      },
      onDragEnd: () => setDrag(null),
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (!event.altKey || exporting) return
        if (event.key === 'ArrowLeft' && index > 0) moveScene(index, index - 1)
        else if (event.key === 'ArrowRight' && index < scenes.length - 1) moveScene(index, index + 2)
        else return
        event.preventDefault()
      },
    }
  }

  /** Drop handlers for the row that holds the draggable scenes, so gaps between cards accept the drop too. */
  const reorderZone = {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!drag) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!drag) return
      event.preventDefault()
      if (drag.slot !== null) moveScene(scenes.findIndex((scene) => scene.id === drag.id), drag.slot)
      setDrag(null)
    },
  }

  /** Insert a copy of scene `index` right after it (same image, caption and transition) and select it. */
  const duplicateScene = (index: number) => {
    const original = scenes[index]
    if (!original) return
    record('Duplicate scene')
    const copy: Scene = {
      ...original,
      id: newIds(1),
      name: `${original.name} (copy)`,
      art: artOf(original),
    }
    setScenes((current) => [...current.slice(0, index + 1), copy, ...current.slice(index + 1)])
    if (sceneTransition(copy, { style: transition, length: transitionDuration }, duration).style !== 'none') {
      setLeaving({ scene: original, key: ++leaveCount.current })
    }
    setActiveScene(index + 1)
  }

  const removeScene = (index: number) => {
    if (!scenes[index]) return
    record('Delete scene')
    setScenes((current) => current.filter((_, sceneIndex) => sceneIndex !== index))
    setActiveScene((current) => Math.max(0, Math.min(current > index ? current - 1 : current, scenes.length - 2)))
    if (scenes.length <= 1) setPlaying(false)
  }

  const resetProject = () => {
    exportAbort.current?.abort()
    record('Reset project')
    setScenes(starterScenes)
    setActiveScene(0)
    setPlaying(false)
    setDuration(4)
    setMotion('Cinematic')
    setRatio('16:9')
    setView('canvas')
    setMusic(null)
    setMusicVolume(80)
    setCaptionPosition('bottom')
    setTransition('fade')
    setTransitionDuration(0.6)
    setLeaving(null)
  }

  const changeRatio = (next: Ratio) => {
    if (next === ratio) return
    record('Change aspect ratio')
    setRatio(next)
  }
  const cycleRatio = () => changeRatio(ratios[(ratios.indexOf(ratio) + 1) % ratios.length])

  const exportVideo = async () => {
    if (exporting) {
      exportAbort.current?.abort()
      return
    }
    if (!canExportVideo()) {
      setNotice('Video export is not supported in this browser')
      return
    }
    const controller = new AbortController()
    exportAbort.current = controller
    setPlaying(false)
    setExportProgress(0)
    setExporting(true)
    try {
      const { blob, extension } = await renderVideo({
        scenes: scenes.map((scene) => ({ ...scene, art: artOf(scene) })),
        duration,
        motion,
        ratio,
        captionPosition,
        transition,
        transitionDuration,
        music: music ? { src: music.src, volume: musicVolume / 100 } : undefined,
        signal: controller.signal,
        onProgress: setExportProgress,
      })
      downloadBlob(blob, `neon-odyssey-${ratio.replace(':', 'x')}.${extension}`)
      setNotice(`Exported ${scenes.length} scenes · ${scenes.length * duration}s · ${extension.toUpperCase()} · ${music ? ' · with music' : ''} · ${(blob.size / 1_048_576).toFixed(1)} MB`)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') setNotice('Export cancelled')
      else setNotice(error instanceof Error ? error.message : 'Export failed')
    } finally {
      exportAbort.current = null
      setExporting(false)
    }
  }

  const active = scenes[activeScene]
  const effectiveTransition = clampTransition(transitionDuration, duration)
  // The active scene enters with its own transition (or the default).
  const entry = transitionInto(activeScene)
  const layerStyle = { '--td': `${entry.length}s` } as CSSProperties
  const ownLength = active?.transitionDuration ?? transitionDuration

  const renderMedia = (scene: Scene): ReactNode =>
    scene.src ? (
      <img className="stage-media" src={scene.src} alt={scene.name} />
    ) : (
      <div className={`stage-art stage-media scene-${artOf(scene)}`}>
        <div className="sun" />
        <div className="mountains back" />
        <div className="mountains front" />
        <div className="character">
          <span className="hair" />
          <span className="coat" />
        </div>
        <div className="glow-orb" />
      </div>
    )

  if (!restored) return <div className="app-loading" role="status">Loading project…</div>

  return (
    <div className="app-shell">
      <aside className="rail">
        <button className="brand" aria-label="AniMotion home">
          <Sparkles size={20} fill="currentColor" />
        </button>
        <nav aria-label="Main navigation">
          <button className="rail-button active" title="Studio"><Film size={20} /></button>
          <button className="rail-button" title="Projects"><FolderOpen size={20} /></button>
          <button className="rail-button" title="Assets"><Library size={20} /></button>
          <button className="rail-button" title="Templates"><Grid2X2 size={20} /></button>
        </nav>
        <button className="rail-button rail-settings" title="Settings"><Settings size={20} /></button>
      </aside>

      <main className="workspace">
        <header className="topbar">
          <div>
            <p className="eyebrow">
              Project / Untitled animation
              <span className={`save-status is-${saveStatus}`} role="status">
                {saveStatus === 'saving' ? 'Saving…' : saveStatus === 'error' ? 'Not saved · browser storage unavailable' : 'Saved in this browser'}
              </span>
            </p>
            <h1>Neon Odyssey</h1>
          </div>
          <div className="top-actions">
            <button className="icon-button" aria-label="Notifications"><Bell size={18} /></button>
            <div className="history-buttons" role="group" aria-label="History">
              <button className="icon-button" onClick={undo} disabled={!history.past.length} aria-label="Undo" aria-keyshortcuts="Control+Z Meta+Z" title={history.past.length ? `Undo ${history.past.at(-1)?.label.toLowerCase()} (Ctrl+Z)` : 'Nothing to undo'}><Undo2 size={17} /></button>
              <button className="icon-button" onClick={redo} disabled={!history.future.length} aria-label="Redo" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y" title={history.future.length ? `Redo ${history.future.at(-1)?.label.toLowerCase()} (Ctrl+Shift+Z)` : 'Nothing to redo'}><Redo2 size={17} /></button>
            </div>
            <button className="secondary-button" onClick={resetProject}><RotateCcw size={16} /> Reset</button>
            <button className="export-button" onClick={exportVideo} disabled={!scenes.length} title={exporting ? 'Click to cancel' : undefined}>
              {exporting ? <><Zap size={16} className="spin" /> Rendering {exportProgress}% · Cancel</> : <><Download size={16} /> Export video</>}
            </button>
          </div>
        </header>

        <div className="editor-grid">
          <section className="canvas-column">
            <div className="canvas-toolbar">
              <div className="mode-tabs">
                <button className={`mode-tab ${view === 'canvas' ? 'active' : ''}`} onClick={() => setView('canvas')}>Canvas</button>
                <button className={`mode-tab ${view === 'timeline' ? 'active' : ''}`} onClick={() => setView('timeline')}>Timeline</button>
              </div>
              <div className="canvas-tools">
                <button className="toolbar-button" title="Reset project" onClick={resetProject}><RotateCcw size={15} /></button>
                <button className="ratio-button" onClick={cycleRatio} title="Change aspect ratio">{ratio}<ChevronDown size={13} /></button>
              </div>
            </div>

            <div className={`stage-wrap view-${view}`}>
              {view === 'timeline' ? (
                <div className="track-view">
                  <div className="track-ruler">
                    {Array.from({ length: scenes.length * duration + 1 }, (_, second) => (
                      <span key={second} style={{ left: `${(second / Math.max(1, scenes.length * duration)) * 100}%` }}>{second % 2 === 0 ? `${second}s` : ''}</span>
                    ))}
                  </div>
                  <div className="track" {...reorderZone}>
                    {scenes.map((scene, index) => (
                      <Fragment key={scene.id}>
                      {index > 0 && (() => {
                        const into = transitionInto(index)
                        const custom = scene.transition !== undefined
                        return (
                          <span
                            className={`track-transition ${into.style === 'none' ? 'is-cut' : ''} ${custom ? 'is-custom' : ''}`}
                            title={`Into scene ${index + 1}: ${transitionLabel(into.style)}${into.style === 'none' ? '' : ` · ${into.length}s`}${custom ? '' : ' (default)'}`}
                          >
                            <Blend size={11} />
                          </span>
                        )
                      })()}
                      <button {...reorderProps(index)} className={`track-clip ${activeScene === index ? 'selected' : ''} ${drag?.id === scene.id ? 'is-dragging' : ''}`} onClick={() => goToScene(index)} title="Drag to reorder">
                        {scene.src ? <img src={scene.src} alt="" /> : <div className={`mini-art mini-${artOf(scene)}`} />}
                        <span>{scene.name}</span>
                        <em>{scene.caption ? `“${scene.caption}”` : `${duration}s · ${motion}`}</em>
                      </button>
                      </Fragment>
                    ))}
                    {!scenes.length && <p className="track-empty">No scenes yet</p>}
                  </div>
                </div>
              ) : (
              <div className={`stage ratio-${ratio.replace(':', '-')} motion-${motion.toLowerCase()} ${playing ? 'is-playing' : ''}`}>
                {!active ? (
                  <div className="stage-empty"><ImagePlus size={28} /><span>Add an image to start</span></div>
                ) : (
                  <>
                    {leaving && entry.style !== 'none' && (
                      <div
                        key={`leave-${leaving.key}`}
                        className={`stage-layer leave t-${entry.style}`}
                        style={{ ...layerStyle, '--elapsed': `${duration}s` } as CSSProperties}
                        onAnimationEnd={(event) => event.target === event.currentTarget && setLeaving(null)}
                      >
                        {renderMedia(leaving.scene)}
                      </div>
                    )}
                    <div key={`enter-${active.id}-${replay}`} className={`stage-layer enter t-${entry.style}`} style={layerStyle}>
                      {renderMedia(active)}
                    </div>
                  </>
                )}
                {active?.caption?.trim() && (
                  <div key={`caption-${active.id}`} className={`stage-caption caption-${captionPosition}`}>{active.caption}</div>
                )}
                {exporting && <div className="export-bar" style={{ width: `${exportProgress}%` }} />}
                <button className="play-button" disabled={!scenes.length} onClick={() => setPlaying(!playing)} aria-label={playing ? 'Pause preview' : 'Play preview'}>
                  {playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
                </button>
              </div>
              )}
            </div>

            <div className="timeline">
              <div className="timeline-heading">
                <span>Scenes · {scenes.length} · {scenes.length * duration}s total</span>
                <button className="add-button" onClick={() => fileInput.current?.click()}><Plus size={14} /> Add image</button>
              </div>
              <div className="scene-strip" {...reorderZone}>
                {scenes.map((scene, index) => (
                  <button
                    {...reorderProps(index)}
                    className={`scene-card ${activeScene === index ? 'selected' : ''} ${drag?.id === scene.id ? 'is-dragging' : ''}`}
                    title="Drag to reorder (or Alt+←/→)"
                    key={scene.id}
                    onClick={() => goToScene(index)}
                  >
                    <div className="scene-thumb">
                      {scene.src ? <img src={scene.src} alt="" /> : <div className={`mini-art mini-${artOf(scene)}`} />}
                      <span className="scene-number">{String(index + 1).padStart(2, '0')}</span>
                    </div>
                    <span className="scene-name">{scene.name}</span>
                  </button>
                ))}
                <button className="upload-card" onClick={() => fileInput.current?.click()}>
                  <Upload size={19} />
                  <span>Upload</span>
                </button>
              </div>
            </div>
          </section>

          <aside className="settings-panel">
            <div className="settings-title">
              <div><Layers3 size={17} /><span>Generation</span></div>
              <button aria-label="Generation settings"><Settings size={16} /></button>
            </div>

            <div
              className={`upload-box ${dragging ? 'dragging' : ''}`}
              onClick={() => fileInput.current?.click()}
              onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
            >
              <input ref={fileInput} type="file" accept="image/*" multiple onChange={(event) => { addFiles(event.target.files); event.target.value = '' }} />
              <div className="upload-icon"><ImagePlus size={22} /></div>
              <strong>Drop your images</strong>
              <span>or click to browse</span>
            </div>

            {active && (
              <div className="active-file">
                <div className="active-thumb">{active.src ? <img src={active.src} alt="" /> : <Sparkles size={17} />}</div>
                <div><strong>{active.name}</strong><span>Scene {activeScene + 1} of {scenes.length}</span></div>
                <button aria-label="Duplicate scene" title="Duplicate scene" onClick={() => duplicateScene(activeScene)} disabled={exporting}><CopyPlus size={15} /></button>
                <button aria-label="Remove scene" title="Remove scene" onClick={() => removeScene(activeScene)}><Trash2 size={15} /></button>
              </div>
            )}

            {active && (
              <div className="control-group">
                <div className="label-row">
                  <label htmlFor="scene-caption">Scene {activeScene + 1} caption</label>
                  <span className="char-count">{(active.caption ?? '').length}/{CAPTION_MAX}</span>
                </div>
                <textarea
                  id="scene-caption"
                  className="caption-input"
                  rows={2}
                  maxLength={CAPTION_MAX}
                  placeholder="Add text to show over this scene"
                  value={active.caption ?? ''}
                  onChange={(event) => setCaption(activeScene, event.target.value)}
                  disabled={exporting}
                />
                <div className="ratio-options caption-positions" role="group" aria-label="Caption position">
                  {captionPositions.map((option) => (
                    <button key={option} className={captionPosition === option ? 'active' : ''} onClick={() => { if (option !== captionPosition) { record('Change caption position'); setCaptionPosition(option) } }}>
                      {option[0].toUpperCase() + option.slice(1)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {active && (
              <div className="control-group">
                <label htmlFor="scene-transition">Transition into scene {activeScene + 1}</label>
                {activeScene === 0 ? (
                  <p className="control-hint">The first scene opens the video, so it has no transition in.</p>
                ) : (
                  <>
                    <div className="select-wrap">
                      <Blend size={15} />
                      <select
                        id="scene-transition"
                        value={active.transition ?? 'default'}
                        disabled={exporting}
                        onChange={(event) => setSceneTransition(activeScene, event.target.value === 'default' ? undefined : event.target.value as Transition)}
                      >
                        <option value="default">Default ({transitionLabel(transition)})</option>
                        {TRANSITIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                      </select>
                      <ChevronDown size={14} />
                    </div>
                    {active.transition !== undefined && active.transition !== 'none' && (
                      <>
                        <div className="label-row transition-length">
                          <span>Length</span>
                          <strong>{entry.length.toFixed(1)}s{entry.length < ownLength ? ' (max for scene length)' : ''}</strong>
                        </div>
                        <input className="range" type="range" min="0.2" max="1.5" step="0.1" value={ownLength} aria-label={`Transition length into scene ${activeScene + 1}`} disabled={exporting} onChange={(event) => setSceneTransition(activeScene, active.transition, Number(event.target.value))} />
                      </>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="control-group">
              <label>Motion style</label>
              <div className="select-wrap">
                <WandSparkles size={15} />
                <select value={motion} onChange={(event) => { record('Change motion style'); setMotion(event.target.value) }}>
                  <option>Cinematic</option>
                  <option>Dynamic</option>
                  <option>Dreamy</option>
                  <option>Parallax</option>
                </select>
                <ChevronDown size={14} />
              </div>
            </div>

            <div className="control-group">
              <label htmlFor="transition-style">Default transition</label>
              <div className="select-wrap">
                <Blend size={15} />
                <select id="transition-style" value={transition} onChange={(event) => { record('Change default transition'); setTransition(event.target.value as Transition); setLeaving(null) }}>
                  {TRANSITIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
                <ChevronDown size={14} />
              </div>
              {transition !== 'none' && (
                <>
                  <div className="label-row transition-length">
                    <span>Length</span>
                    <strong>{effectiveTransition.toFixed(1)}s{effectiveTransition < transitionDuration ? ' (max for scene length)' : ''}</strong>
                  </div>
                  <input className="range" type="range" min="0.2" max="1.5" step="0.1" value={transitionDuration} aria-label="Transition length" onChange={(event) => { record('Change transition length', 'default-length'); setTransitionDuration(Number(event.target.value)) }} />
                </>
              )}
            </div>

            <div className="control-group">
              <div className="label-row"><label>Scene duration</label><strong>{duration}s</strong></div>
              <input className="range" type="range" min="2" max="10" value={duration} onChange={(event) => { record('Change scene duration', 'duration'); setDuration(Number(event.target.value)) }} />
              <div className="range-labels"><span>2 sec</span><span>10 sec</span></div>
            </div>

            <div className="control-group">
              <label>Aspect ratio</label>
              <div className="ratio-options">
                {ratios.map((option) => (
                  <button key={option} className={ratio === option ? 'active' : ''} onClick={() => changeRatio(option)}>{option}</button>
                ))}
              </div>
            </div>

            <div className="control-group">
              <label>Background music</label>
              <input ref={musicInput} type="file" accept="audio/*" hidden onChange={(event) => { chooseMusic(event.target.files); event.target.value = '' }} />
              {music ? (
                <>
                  <div className="music-file">
                    <div className="music-icon"><Music size={15} /></div>
                    <strong title={music.name}>{music.name}</strong>
                    <button aria-label="Remove music" onClick={removeMusic} disabled={exporting}><X size={14} /></button>
                  </div>
                  <div className="volume-row">
                    <Volume2 size={14} />
                    <input className="range" type="range" min="0" max="100" value={musicVolume} aria-label="Music volume" onChange={(event) => { record('Change music volume', 'volume'); setMusicVolume(Number(event.target.value)) }} />
                    <span>{musicVolume}%</span>
                  </div>
                  <audio ref={musicPlayer} src={music.src} loop preload="auto" />
                </>
              ) : (
                <button className="music-add" onClick={() => musicInput.current?.click()}><Music size={15} /> Add music track</button>
              )}
            </div>

            <button className="generate-button" disabled={!scenes.length} onClick={() => { setActiveScene(0); if (musicPlayer.current) musicPlayer.current.currentTime = 0; setPlaying(true); setView('canvas') }}>
              <Sparkles size={17} /> Generate preview
            </button>
          </aside>
        </div>
        {notice && <div className="toast" role="status">{notice.startsWith('Undo') ? <Undo2 size={15} /> : notice.startsWith('Redo') ? <Redo2 size={15} /> : <Download size={15} />} {notice}</div>}
      </main>
    </div>
  )
}

export default App
