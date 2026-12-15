// A small animated GIF encoder, for profile pictures: each frame gets its own
// palette of up to 256 colors (median cut over a 15-bit histogram) and is
// compressed with the GIF flavor of LZW. Transparency is not kept: the frames
// come already painted over a background.

export type GifFrame = { rgba: Uint8ClampedArray; delayMs: number }

class Bytes {
  private buffer = new Uint8Array(1 << 16)
  length = 0
  byte(value: number) {
    if (this.length === this.buffer.length) {
      const bigger = new Uint8Array(this.buffer.length * 2)
      bigger.set(this.buffer)
      this.buffer = bigger
    }
    this.buffer[this.length++] = value
  }
  word(value: number) { this.byte(value & 255); this.byte((value >> 8) & 255) }
  text(value: string) { for (const char of value) this.byte(char.charCodeAt(0)) }
  all(values: ArrayLike<number>) { for (let i = 0; i < values.length; i++) this.byte(values[i]) }
  done() { return this.buffer.slice(0, this.length) }
}

type Box = { colors: number[]; count: number }

/** Up to 256 colors for one frame, and each pixel's index into them. */
function quantize(rgba: Uint8ClampedArray): { palette: number[]; indexes: Uint8Array } {
  const histogram = new Uint32Array(32768)
  const pixels = rgba.length / 4
  const keys = new Uint16Array(pixels)
  for (let p = 0; p < pixels; p++) {
    const key = ((rgba[p * 4] >> 3) << 10) | ((rgba[p * 4 + 1] >> 3) << 5) | (rgba[p * 4 + 2] >> 3)
    keys[p] = key
    histogram[key]++
  }
  const used: number[] = []
  for (let key = 0; key < 32768; key++) if (histogram[key]) used.push(key)
  const channel = (key: number, c: number) => (key >> (10 - c * 5)) & 31
  const boxes: Box[] = [{ colors: used, count: pixels }]
  // Split the box with the most pixels (and more than one color) along its widest channel.
  while (boxes.length < 256) {
    let pick = -1
    for (let b = 0; b < boxes.length; b++) {
      if (boxes[b].colors.length > 1 && (pick < 0 || boxes[b].count > boxes[pick].count)) pick = b
    }
    if (pick < 0) break
    const box = boxes[pick]
    let widest = 0, span = -1
    for (let c = 0; c < 3; c++) {
      let low = 31, high = 0
      for (const key of box.colors) { const v = channel(key, c); if (v < low) low = v; if (v > high) high = v }
      if (high - low > span) { span = high - low; widest = c }
    }
    box.colors.sort((a, b) => channel(a, widest) - channel(b, widest))
    let half = 0, cut = 0
    while (cut < box.colors.length - 1 && half + histogram[box.colors[cut]] <= box.count / 2) half += histogram[box.colors[cut++]]
    if (cut === 0) half = histogram[box.colors[cut++]]
    boxes.splice(pick, 1, { colors: box.colors.slice(0, cut), count: half }, { colors: box.colors.slice(cut), count: box.count - half })
  }
  const palette: number[] = []
  const lookup = new Uint8Array(32768)
  boxes.forEach((box, index) => {
    let r = 0, g = 0, b = 0
    for (const key of box.colors) {
      const n = histogram[key]
      r += channel(key, 0) * n; g += channel(key, 1) * n; b += channel(key, 2) * n
      lookup[key] = index
    }
    const scale = 255 / 31 / Math.max(1, box.count)
    palette.push(Math.round(r * scale), Math.round(g * scale), Math.round(b * scale))
  })
  const indexes = new Uint8Array(pixels)
  for (let p = 0; p < pixels; p++) indexes[p] = lookup[keys[p]]
  return { palette, indexes }
}

/** GIF's LZW, with codes of up to 12 bits, in sub-blocks of 255 bytes. */
function compress(indexes: Uint8Array, minimum: number, out: Bytes) {
  out.byte(minimum)
  const clear = 1 << minimum, end = clear + 1
  let width = minimum + 1, next = end + 1
  let table = new Map<number, number>()
  const block: number[] = []
  let bits = 0, held = 0
  const emit = (code: number) => {
    held |= code << bits
    bits += width
    while (bits >= 8) {
      block.push(held & 255)
      held >>>= 8
      bits -= 8
      if (block.length === 255) { out.byte(255); out.all(block); block.length = 0 }
    }
  }
  emit(clear)
  let prefix = indexes[0]
  for (let i = 1; i < indexes.length; i++) {
    const value = indexes[i]
    const key = (prefix << 8) | value
    const known = table.get(key)
    if (known !== undefined) { prefix = known; continue }
    emit(prefix)
    if (next < 4096) {
      table.set(key, next++)
      if (next > 1 << width && width < 12) width++
    } else {
      emit(clear)
      table = new Map()
      width = minimum + 1
      next = end + 1
    }
    prefix = value
  }
  emit(prefix)
  emit(end)
  if (bits > 0) block.push(held & 255)
  if (block.length) { out.byte(block.length); out.all(block) }
  out.byte(0)
}

/** A looping GIF of square frames of `size` pixels. */
export function encodeGif(frames: GifFrame[], size: number): Uint8Array {
  const out = new Bytes()
  out.text('GIF89a')
  out.word(size); out.word(size)
  out.byte(0); out.byte(0); out.byte(0) // no global palette
  out.byte(0x21); out.byte(0xff); out.byte(11); out.text('NETSCAPE2.0')
  out.byte(3); out.byte(1); out.word(0); out.byte(0) // loop forever
  for (const frame of frames) {
    const { palette, indexes } = quantize(frame.rgba)
    out.byte(0x21); out.byte(0xf9); out.byte(4)
    out.byte(1 << 2) // dispose: leave in place
    out.word(Math.max(2, Math.round(frame.delayMs / 10)))
    out.byte(0); out.byte(0)
    out.byte(0x2c); out.word(0); out.word(0); out.word(size); out.word(size)
    out.byte(0x80 | 7) // a local palette of 256 entries
    for (let i = 0; i < 768; i++) out.byte(palette[i] ?? 0)
    compress(indexes, 8, out)
  }
  out.byte(0x3b)
  return out.done()
}
