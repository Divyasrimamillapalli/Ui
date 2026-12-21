export type CaptionPosition = 'top' | 'middle' | 'bottom'
export type Transition = 'none' | 'fade' | 'slide' | 'zoom' | 'wipe' | 'dip'
/** A scene's own transition plays *into* that scene; when unset, the project default is used. */
/** `art` picks the built-in artwork for scenes without an image (defaults to the scene's position). */
export type ExportScene = { name: string; src?: string; caption?: string; art?: number; transition?: Transition; transitionDuration?: number }
export const TRANSITIONS: { value: Transition; label: string }[] = [
  { value: 'none', label: 'Cut' },
  { value: 'fade', label: 'Crossfade' },
  { value: 'slide', label: 'Slide' },
  { value: 'zoom', label: 'Zoom' },
  { value: 'wipe', label: 'Wipe' },
  { value: 'dip', label: 'Dip to black' },
]

/** Transitions can't take longer than half a scene. */
export const clampTransition = (seconds: number, sceneDuration: number) => Math.min(seconds, sceneDuration / 2)

/** The transition that plays into `scene`: its own override, or the project default. */
export const sceneTransition = (
  scene: Pick<ExportScene, 'transition' | 'transitionDuration'> | undefined,
  fallback: { style: Transition; length: number },
  sceneDuration: number,
) => ({
  style: scene?.transition ?? fallback.style,
  length: clampTransition(scene?.transitionDuration ?? fallback.length, sceneDuration),
})
export type ExportRatio = '16:9' | '1:1' | '9:16'
export type ExportMusic = { src: string; volume: number } // volume 0..1

export type ExportOptions = {
  scenes: ExportScene[]
  duration: number // seconds per scene
  motion: string
  ratio: ExportRatio
  fps?: number
  music?: ExportMusic
  captionPosition?: CaptionPosition
  transition?: Transition
  transitionDuration?: number // seconds
  signal?: AbortSignal
  onProgress?: (progress: number) => void
}

export type ExportResult = { blob: Blob; extension: 'mp4' | 'webm'; mimeType: string }

const SIZES: Record<ExportRatio, [number, number]> = {
  '16:9': [1280, 720],
  '1:1': [1080, 1080],
  '9:16': [720, 1280],
}

const AUDIO_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
]

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
]

const CAPTION_FADE = 0.4 // seconds

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines = 3) {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line)
        line = word
      } else line = candidate
    }
    if (line) lines.push(line)
  }
  if (lines.length > maxLines) {
    lines.length = maxLines
    lines[maxLines - 1] = `${lines[maxLines - 1].replace(/\s*\S*$/, '')}…`
  }
  return lines
}

/** Draws a caption on a translucent panel; matches the .stage-caption preview styling. */
function drawCaption(
  ctx: CanvasRenderingContext2D,
  text: string,
  position: CaptionPosition,
  alpha: number,
  w: number,
  h: number,
) {
  if (!text.trim() || alpha <= 0) return
  const unit = Math.min(w, h)
  const fontSize = Math.round(unit * 0.055)
  const lineHeight = fontSize * 1.25
  const padX = fontSize * 0.7
  const padY = fontSize * 0.45
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.font = `700 ${fontSize}px Inter, ui-sans-serif, system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const lines = wrapLines(ctx, text.trim(), w * 0.84 - padX * 2)
  const boxWidth = Math.max(...lines.map((line) => ctx.measureText(line).width)) + padX * 2
  const boxHeight = lines.length * lineHeight + padY * 2
  const margin = unit * 0.07
  const top = position === 'top' ? margin : position === 'middle' ? (h - boxHeight) / 2 : h - margin - boxHeight
  ctx.fillStyle = 'rgba(10, 8, 18, 0.58)'
  ctx.beginPath()
  ctx.roundRect((w - boxWidth) / 2, top, boxWidth, boxHeight, fontSize * 0.35)
  ctx.fill()
  ctx.fillStyle = '#ffffff'
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)'
  ctx.shadowBlur = fontSize * 0.2
  lines.forEach((line, i) => ctx.fillText(line, w / 2, top + padY + lineHeight * (i + 0.5)))
  ctx.restore()
}

export const canExportVideo = () =>
  typeof MediaRecorder !== 'undefined' &&
  typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
  MIME_CANDIDATES.some((type) => MediaRecorder.isTypeSupported(type))

const pickMimeType = (withAudio: boolean) =>
  (withAudio ? [...AUDIO_MIME_CANDIDATES, ...MIME_CANDIDATES] : MIME_CANDIDATES).find((type) =>
    MediaRecorder.isTypeSupported(type),
  ) ?? ''

const FADE_IN = 0.5
const FADE_OUT = 1.5

/** Decodes the music track and routes it into a MediaStream, looping and fading to fit the video. */
async function createMusicTrack(music: ExportMusic, total: number) {
  const response = await fetch(music.src)
  const data = await response.arrayBuffer()
  const audio = new AudioContext()
  let buffer: AudioBuffer
  try {
    buffer = await audio.decodeAudioData(data)
  } catch {
    await audio.close()
    throw new Error('Could not read the music file.')
  }
  await audio.resume()

  const destination = audio.createMediaStreamDestination()
  const gain = audio.createGain()
  gain.connect(destination)
  const source = audio.createBufferSource()
  source.buffer = buffer
  source.loop = buffer.duration < total
  source.connect(gain)

  return {
    track: destination.stream.getAudioTracks()[0],
    start() {
      const now = audio.currentTime
      const volume = Math.max(0, Math.min(1, music.volume))
      gain.gain.setValueAtTime(0, now)
      gain.gain.linearRampToValueAtTime(volume, now + Math.min(FADE_IN, total / 4))
      const fadeOutAt = Math.max(now + total / 2, now + total - FADE_OUT)
      gain.gain.setValueAtTime(volume, fadeOutAt)
      gain.gain.linearRampToValueAtTime(0, now + total)
      source.start(now)
    },
    async stop() {
      try {
        source.stop()
      } catch {
        // already stopped
      }
      await audio.close()
    },
  }
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(`Could not load image ${src}`))
    image.src = src
  })

const ease = (t: number) => t * t * (3 - 2 * t)

/** Applies the motion style's camera move for progress t (0..1) within a scene. */
function applyMotion(ctx: CanvasRenderingContext2D, motion: string, t: number, w: number, h: number) {
  const e = ease(t)
  let scale: number
  let x = 0
  let y = 0
  let rotate = 0
  switch (motion) {
    case 'Dynamic':
      scale = 1.05 + 0.1 * Math.sin(e * Math.PI) + 0.03 * e
      x = 0.03 * Math.sin(e * Math.PI * 2)
      y = 0.02 * e
      rotate = (-1 + 2 * e) * (Math.PI / 180)
      break
    case 'Dreamy':
      scale = 1.02 + 0.06 * e
      break
    case 'Parallax':
      scale = 1.12
      x = -0.04 + 0.08 * e
      break
    default: // Cinematic
      scale = 1 + 0.12 * e
      x = -0.02 * e
      y = -0.01 * e
  }
  ctx.translate(w / 2 + x * w, h / 2 + y * h)
  ctx.rotate(rotate)
  ctx.scale(scale, scale)
  ctx.translate(-w / 2, -h / 2)
}

function drawCover(ctx: CanvasRenderingContext2D, image: HTMLImageElement, w: number, h: number) {
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight)
  const dw = image.naturalWidth * scale
  const dh = image.naturalHeight * scale
  ctx.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh)
}

const PALETTES = [
  ['#32256a', '#b36da6', '#eb9e7e', '#ffd0a1'],
  ['#14304f', '#4f8f9c', '#d9b58c', '#ffd0a1'],
  ['#2a1440', '#8a4a8f', '#e38a8a', '#f4e4ff'],
]

/** Canvas version of the built-in illustrated starter scenes. */
function drawStarterArt(ctx: CanvasRenderingContext2D, variant: number, w: number, h: number) {
  const [top, mid, bottom, sun] = PALETTES[variant % PALETTES.length]
  const sky = ctx.createLinearGradient(0, 0, 0, h)
  sky.addColorStop(0, top)
  sky.addColorStop(0.58, mid)
  sky.addColorStop(1, bottom)
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, w, h)

  const r = Math.min(w, h) * 0.13
  const sx = variant % 3 === 2 ? w * 0.16 + r : w * 0.86 - r
  ctx.save()
  ctx.shadowColor = sun
  ctx.shadowBlur = r * 1.2
  ctx.fillStyle = sun
  ctx.beginPath()
  ctx.arc(sx, h * 0.15 + r, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  const peaks = [[0, 45], [12, 20], [20, 42], [35, 8], [48, 41], [61, 18], [78, 48], [88, 24], [100, 45]]
  const mountains = (height: number, bottomOffset: number, color: string, alpha: number) => {
    const left = -0.08 * w
    const width = 1.16 * w
    const topY = h - bottomOffset - height
    ctx.globalAlpha = alpha
    ctx.fillStyle = color
    ctx.beginPath()
    peaks.forEach(([px, py], i) => {
      const x = left + (px / 100) * width
      const y = topY + (py / 100) * height
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.lineTo(left + width, h)
    ctx.lineTo(left, h)
    ctx.closePath()
    ctx.fill()
    ctx.globalAlpha = 1
  }
  mountains(h * 0.58, h * 0.23, '#7660a5', 0.75)
  mountains(h * 0.52, -h * 0.04, '#27204d', 1)

  ctx.save()
  ctx.shadowColor = '#9a87ff'
  ctx.shadowBlur = Math.min(w, h) * 0.06
  ctx.fillStyle = '#b4b7ff'
  ctx.beginPath()
  ctx.arc(w * 0.765, h * 0.78, Math.min(w, h) * 0.035, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

export async function exportVideo({
  scenes,
  duration,
  motion,
  ratio,
  fps = 30,
  music,
  captionPosition = 'bottom',
  transition = 'fade',
  transitionDuration = 0.6,
  signal,
  onProgress,
}: ExportOptions): Promise<ExportResult> {
  if (!scenes.length) throw new Error('Add at least one scene before exporting.')
  if (!canExportVideo()) throw new Error('This browser cannot record video (MediaRecorder is unavailable).')

  const [width, height] = SIZES[ratio]
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D is not available.')

  const images = await Promise.all(scenes.map((scene) => (scene.src ? loadImage(scene.src) : Promise.resolve(null))))

  type Layer = { alpha?: number; x?: number; scale?: number; clipWidth?: number }
  const drawScene = (index: number, t: number, { alpha = 1, x = 0, scale = 1, clipWidth }: Layer = {}) => {
    if (alpha <= 0) return
    ctx.save()
    if (clipWidth !== undefined) {
      ctx.beginPath()
      ctx.rect(0, 0, clipWidth, height)
      ctx.clip()
    }
    ctx.globalAlpha = alpha
    ctx.translate(width / 2 + x, height / 2)
    ctx.scale(scale, scale)
    ctx.translate(-width / 2, -height / 2)
    applyMotion(ctx, motion, t, width, height)
    if (motion === 'Dreamy') ctx.filter = `saturate(${1 + 0.3 * ease(t)})`
    const image = images[index]
    if (image) drawCover(ctx, image, width, height)
    else drawStarterArt(ctx, scenes[index].art ?? index, width, height)
    ctx.restore()
  }

  const renderFrame = (elapsed: number) => {
    const index = Math.min(scenes.length - 1, Math.floor(elapsed / duration))
    const local = elapsed - index * duration
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, width, height)
    const isLast = index === scenes.length - 1
    const t = local / duration
    // The hand-over to the next scene uses that scene's own transition.
    const { style, length: span } = sceneTransition(scenes[index + 1], { style: transition, length: transitionDuration }, duration)
    const transitionStart = duration - span
    const p = style !== 'none' && !isLast && local > transitionStart ? ease((local - transitionStart) / span) : 0

    // Scene `index` hands over to `index + 1` as p goes 0 → 1.
    if (p === 0) drawScene(index, t)
    else if (style === 'fade') {
      drawScene(index, t)
      drawScene(index + 1, 0, { alpha: p })
    } else if (style === 'slide') {
      drawScene(index, t, { x: -p * width })
      drawScene(index + 1, 0, { x: (1 - p) * width })
    } else if (style === 'zoom') {
      drawScene(index, t, { alpha: 1 - p, scale: 1 - 0.12 * p })
      drawScene(index + 1, 0, { alpha: p, scale: 1.3 - 0.3 * p })
    } else if (style === 'wipe') {
      drawScene(index, t)
      drawScene(index + 1, 0, { clipWidth: p * width })
    } else if (style === 'dip') {
      if (p < 0.5) drawScene(index, t, { alpha: 1 - p * 2 })
      else drawScene(index + 1, 0, { alpha: p * 2 - 1 })
    }
    // Captions follow the scene they belong to.
    const outgoing = style === 'dip' ? Math.max(0, 1 - p * 2) : 1 - p
    const incoming = style === 'dip' ? Math.max(0, p * 2 - 1) : p

    // Captions sit above the motion and fade with the scene transitions.
    const fadeIn = index === 0 ? Math.min(1, local / CAPTION_FADE) : 1
    const fadeOut = isLast ? Math.min(1, (duration - local) / CAPTION_FADE) : outgoing
    drawCaption(ctx, scenes[index].caption ?? '', captionPosition, fadeIn * fadeOut, width, height)
    if (incoming > 0) drawCaption(ctx, scenes[index + 1].caption ?? '', captionPosition, incoming, width, height)
  }

  const total = scenes.length * duration
  const soundtrack = music ? await createMusicTrack(music, total) : null
  if (signal?.aborted) {
    await soundtrack?.stop()
    throw new DOMException('Export cancelled', 'AbortError')
  }

  const mimeType = pickMimeType(Boolean(soundtrack))
  const stream = canvas.captureStream(fps)
  if (soundtrack) stream.addTrack(soundtrack.track)
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 })
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data)
  }

  renderFrame(0)

  return new Promise<ExportResult>((resolve, reject) => {
    let frameTimer = 0
    let aborted = false
    const stopTracks = () => {
      stream.getTracks().forEach((track) => track.stop())
      void soundtrack?.stop()
    }

    const onAbort = () => {
      aborted = true
      window.clearInterval(frameTimer)
      if (recorder.state !== 'inactive') recorder.stop()
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    recorder.onerror = () => {
      window.clearInterval(frameTimer)
      stopTracks()
      reject(new Error('Recording failed.'))
    }
    recorder.onstop = () => {
      signal?.removeEventListener('abort', onAbort)
      stopTracks()
      if (aborted) {
        reject(new DOMException('Export cancelled', 'AbortError'))
        return
      }
      const type = recorder.mimeType || mimeType || 'video/webm'
      resolve({
        blob: new Blob(chunks, { type }),
        extension: type.includes('mp4') ? 'mp4' : 'webm',
        mimeType: type,
      })
    }

    recorder.start(250)
    soundtrack?.start()
    const startedAt = performance.now()
    // setInterval (not rAF) keeps the recording paced to wall-clock time.
    frameTimer = window.setInterval(() => {
      const elapsed = (performance.now() - startedAt) / 1000
      if (elapsed >= total) {
        renderFrame(total - 0.001)
        onProgress?.(100)
        window.clearInterval(frameTimer)
        // Give the encoder a moment to capture the final frame.
        window.setTimeout(() => recorder.state !== 'inactive' && recorder.stop(), 120)
        return
      }
      renderFrame(elapsed)
      onProgress?.(Math.round((elapsed / total) * 100))
    }, 1000 / fps)
  })
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
