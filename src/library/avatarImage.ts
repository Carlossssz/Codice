// Profile pictures: a photo or an animated GIF from the device, cut to the
// square the person framed and made small, since it travels to every device of
// the account in the list of profiles (src-tauri/src/profiles.rs).
import { encodeGif, type GifFrame } from './gif'
import { convertPicture, picturesAvailable } from './android'
import { t } from "../i18n/index.ts";

/** The part of the picture kept, in its own pixels. */
export type Crop = { x: number; y: number; side: number }
export type Picture = { file: Blob; url: string; width: number; height: number; animated: boolean }

/** Largest GIF kept, as text (Rust refuses more). */
const GIF_LIMIT = 600_000
const BACKGROUND = '#1b1916'
const FRAME_LIMIT = 120
/** Largest file handed to Android to convert, held in memory as text. */
const CONVERT_LIMIT = 40 * 1024 * 1024

/** The file's bytes, asked for twice: a photo that is only in the cloud, or
 * whose app was still waking up, may fail the first time. */
async function readFile(file: File): Promise<Blob> {
  for (let attempt = 0; ; attempt++) {
    try { return new Blob([await file.arrayBuffer()], { type: file.type }) }
    catch {
      if (attempt) throw new Error(t("Não foi possível ler esta foto. Se ela estiver só na nuvem, baixe-a no aparelho e tente de novo."))
      await new Promise(resolve => setTimeout(resolve, 600))
    }
  }
}

const base64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})

/** "HEIC", from the type Android gives or the file's name. */
const formatOf = (file: File) => (file.type.split('/')[1] || file.name.split('.').pop() || '?').toUpperCase()

/** What the WebView can't open (HEIC: it has no decoder for it), opened by
 * Android and given back as a JPEG. */
async function converted(file: File, bytes: Blob): Promise<Blob> {
  const unsupported = () => new Error(t("Este aparelho não consegue abrir esta imagem ({0}). Escolha outra ou use um print dela.", formatOf(file)))
  if (!picturesAvailable() || bytes.size > CONVERT_LIMIT) throw unsupported()
  const jpeg = await convertPicture(await base64(bytes))
  if (!jpeg) throw unsupported()
  return new Blob([Uint8Array.from(atob(jpeg), letter => letter.charCodeAt(0))], { type: 'image/jpeg' })
}

export async function openPicture(file: File): Promise<Picture> {
  if (!file.type.startsWith('image/')) throw new Error(t("Escolha uma foto ou um GIF."))
  let source: Blob = file
  let bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) {
    // Either the file could not be read or its format is unknown: read again
    // tells which, and may be all it takes.
    source = await readFile(file)
    bitmap = await createImageBitmap(source).catch(() => null)
  }
  if (!bitmap) {
    source = await converted(file, source)
    bitmap = await createImageBitmap(source).catch(() => { throw new Error(t("Não foi possível abrir esta imagem.")) })
  }
  const picture = { file: source, url: URL.createObjectURL(source), width: bitmap.width, height: bitmap.height, animated: source.type === 'image/gif' }
  bitmap.close()
  return picture
}

function canvasOf(size: number) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.imageSmoothingQuality = 'high'
  return { canvas, context }
}

function paint(context: CanvasRenderingContext2D, image: CanvasImageSource, crop: Crop, size: number) {
  context.fillStyle = BACKGROUND
  context.fillRect(0, 0, size, size)
  context.drawImage(image, crop.x, crop.y, crop.side, crop.side, 0, 0, size, size)
}

function dataUrl(bytes: Uint8Array, type: string) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:${type};base64,${btoa(text)}`
}

async function still(picture: Picture, crop: Crop): Promise<string> {
  const bitmap = await createImageBitmap(picture.file)
  const { canvas, context } = canvasOf(192)
  paint(context, bitmap, crop, 192)
  bitmap.close()
  return canvas.toDataURL('image/jpeg', 0.85)
}

type Decoded = { close(): void; duration: number | null }
type Decoder = {
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null }
  completed: Promise<void>
  decode(options: { frameIndex: number }): Promise<{ image: CanvasImageSource & Decoded }>
  close(): void
}
type DecoderClass = new (init: { data: ArrayBuffer; type: string }) => Decoder

/** Every frame of the GIF, framed, at a few sizes until it fits. */
async function animated(picture: Picture, crop: Crop): Promise<string> {
  const ImageDecoder = (globalThis as { ImageDecoder?: DecoderClass }).ImageDecoder
  if (!ImageDecoder) throw new Error(t("Este aparelho não consegue recortar GIFs."))
  const decoder = new ImageDecoder({ data: await picture.file.arrayBuffer(), type: 'image/gif' })
  try {
    await decoder.tracks.ready
    await decoder.completed.catch(() => undefined)
    const count = decoder.tracks.selectedTrack?.frameCount ?? 1
    // Long GIFs keep one frame in `step`, each lasting as long as the ones it stands for.
    const step = Math.ceil(count / FRAME_LIMIT)
    const sizes = [128, 96, 72]
    const kept: { canvas: HTMLCanvasElement; delayMs: number }[] = []
    for (let i = 0; i < count; i += step) {
      const { canvas, context } = canvasOf(sizes[0])
      let delayMs = 0
      for (let j = i; j < Math.min(count, i + step); j++) {
        const { image } = await decoder.decode({ frameIndex: j })
        if (j === i) paint(context, image, crop, sizes[0])
        delayMs += (image.duration ?? 100_000) / 1000
        image.close()
      }
      kept.push({ canvas, delayMs })
    }
    for (const size of sizes) {
      const frames: GifFrame[] = kept.map(({ canvas, delayMs }) => {
        const small = canvasOf(size)
        small.context.drawImage(canvas, 0, 0, size, size)
        return { rgba: small.context.getImageData(0, 0, size, size).data, delayMs }
      })
      const url = dataUrl(encodeGif(frames, size), 'image/gif')
      if (url.length <= GIF_LIMIT) return url
    }
    throw new Error(t("Este GIF é longo demais. Escolha um mais curto."))
  } finally {
    decoder.close()
  }
}

/** The framed picture, ready to be the profile's icon. */
export const cutPicture = (picture: Picture, crop: Crop) => picture.animated ? animated(picture, crop) : still(picture, crop)
