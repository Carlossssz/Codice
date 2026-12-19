// Profile pictures: a photo or an animated GIF from the device, cut to the
// square the person framed and made small, since it travels to every device of
// the account in the list of profiles (src-tauri/src/profiles.rs).
import { encodeGif, type GifFrame } from './gif'
import { t } from "../i18n/index.ts";

/** The part of the picture kept, in its own pixels. */
export type Crop = { x: number; y: number; side: number }
export type Picture = { file: File; url: string; width: number; height: number; animated: boolean }

/** Largest GIF kept, as text (Rust refuses more). */
const GIF_LIMIT = 600_000
const BACKGROUND = '#1b1916'
const FRAME_LIMIT = 120

export async function openPicture(file: File): Promise<Picture> {
  if (!file.type.startsWith('image/')) throw new Error(t("Escolha uma foto ou um GIF."))
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(t("Não foi possível abrir esta imagem.")) })
  const picture = { file, url: URL.createObjectURL(file), width: bitmap.width, height: bitmap.height, animated: file.type === 'image/gif' }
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
