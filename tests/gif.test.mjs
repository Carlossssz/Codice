// The GIF encoder of profile pictures (src/library/gif.ts), read back by a
// small decoder written here from the GIF89a specification.
import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeGif } from '../src/library/gif.ts'

function decode(bytes) {
  let at = 0
  const byte = () => bytes[at++]
  const word = () => byte() | (byte() << 8)
  assert.equal(String.fromCharCode(...bytes.subarray(0, 6)), 'GIF89a')
  at = 6
  const width = word(), height = word()
  const flags = byte(); byte(); byte()
  assert.equal(flags & 0x80, 0, 'no global palette')
  const frames = []
  let delay = 0
  for (;;) {
    const kind = byte()
    if (kind === 0x3b) break
    if (kind === 0x21) {
      const label = byte()
      if (label === 0xf9) { byte(); byte(); delay = word() * 10; byte(); byte() } else { for (let n = byte(); n; n = byte()) at += n }
      continue
    }
    assert.equal(kind, 0x2c)
    word(); word(); const w = word(), h = word()
    const local = byte()
    const palette = bytes.subarray(at, at + 3 * (2 << (local & 7))); at += palette.length
    const minimum = byte()
    const data = []
    for (let n = byte(); n; n = byte()) { data.push(...bytes.subarray(at, at + n)); at += n }
    // LZW
    const clear = 1 << minimum, end = clear + 1
    let width_ = minimum + 1, table = [], previous = null, bit = 0
    const reset = () => { table = []; for (let i = 0; i < clear; i++) table[i] = [i]; table[clear] = []; table[end] = []; width_ = minimum + 1 }
    reset()
    const out = []
    for (;;) {
      let code = 0
      for (let i = 0; i < width_; i++, bit++) code |= ((data[bit >> 3] >> (bit & 7)) & 1) << i
      if (code === clear) { reset(); previous = null; continue }
      if (code === end) break
      let entry
      if (code < table.length) entry = table[code]
      else { assert.equal(code, table.length, 'code in order'); entry = [...previous, previous[0]] }
      out.push(...entry)
      if (previous) table.push([...previous, entry[0]])
      previous = entry
      if (table.length === 1 << width_ && width_ < 12) width_++
    }
    assert.equal(out.length, w * h)
    frames.push({ delay, pixels: out.map(i => [palette[i * 3], palette[i * 3 + 1], palette[i * 3 + 2]]) })
  }
  return { width, height, frames }
}

function frameOf(size, color) {
  const rgba = new Uint8ClampedArray(size * size * 4)
  for (let p = 0; p < size * size; p++) {
    const [r, g, b] = color(p % size, Math.floor(p / size))
    rgba.set([r, g, b, 255], p * 4)
  }
  return rgba
}

test('the frames come back with their colors and delays', () => {
  const size = 64
  const stripes = (x, y) => [x < 32 ? 255 : 0, y < 32 ? 200 : 40, (x + y) % 2 ? 248 : 8]
  const gradient = (x, y) => [x * 4, y * 4, 128]
  const gif = encodeGif([{ rgba: frameOf(size, stripes), delayMs: 120 }, { rgba: frameOf(size, gradient), delayMs: 50 }], size)
  const decoded = decode(gif)
  assert.equal(decoded.width, size)
  assert.equal(decoded.frames.length, 2)
  assert.deepEqual(decoded.frames.map(f => f.delay), [120, 50])
  // Few colors: exact (to the 5 bits kept per channel).
  decoded.frames[0].pixels.forEach((pixel, p) => {
    stripes(p % size, Math.floor(p / size)).forEach((value, c) => assert.ok(Math.abs(pixel[c] - value) <= 8, `pixel ${p}`))
  })
  // A gradient of 256 colors: close.
  decoded.frames[1].pixels.forEach((pixel, p) => {
    gradient(p % size, Math.floor(p / size)).forEach((value, c) => assert.ok(Math.abs(pixel[c] - value) <= 24, `pixel ${p}`))
  })
})

test('noise fills the LZW table and starts it again', () => {
  const size = 128
  let seed = 7
  const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed & 255 }
  const rgba = frameOf(size, () => [noise(), noise(), noise()])
  const decoded = decode(encodeGif([{ rgba, delayMs: 100 }], size))
  assert.equal(decoded.frames[0].pixels.length, size * size)
})
