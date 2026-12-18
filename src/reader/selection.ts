// Text selection over a painted page. The engine reports a box for every
// character on the page; a long press selects the word under the finger and
// the two handles move either end, as in ReadEra.
import type { PageText } from './era'

export type PageSelection = { start: number; end: number; text: string }
type Box = { left: number; top: number; right: number; bottom: number; char: string }

const wordChar = /[\p{L}\p{M}\p{N}'’\-–]/u

export function boxesOf(text: PageText): Box[] {
  return text.text.map((char, i) => ({
    left: text.boxes[4 * i], top: text.boxes[4 * i + 1], right: text.boxes[4 * i + 2], bottom: text.boxes[4 * i + 3], char,
  }))
}

/** Text of the characters start..end, with a space where a line wraps. */
export function textBetween(boxes: Box[], start: number, end: number) {
  let out = ''
  for (let i = start; i <= end && i < boxes.length; i++) {
    const box = boxes[i]
    const previous = boxes[i - 1]
    if (i > start && previous && box.top >= previous.bottom - 0.001 && !/\s$/.test(out) && !/\s/.test(box.char)) {
      out = out.endsWith('-') ? out.slice(0, -1) : out + ' '
    }
    out += box.char
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** Finds a phrase in a page's characters, ignoring spaces, punctuation and
 * line-end hyphens. Returns the indexes of its first and last character. */
export function locate(boxes: Box[], phrase: string): [number, number] | null {
  const key = (char: string) => char.normalize('NFC').toLocaleLowerCase('pt')
  const letters = boxes.flatMap((box, index) => /[\p{L}\p{N}]/u.test(box.char) ? [{ char: key(box.char), index }] : [])
  const wanted = Array.from(phrase).filter(char => /[\p{L}\p{N}]/u.test(char)).map(key)
  if (!wanted.length) return null
  outer: for (let i = 0; i + wanted.length <= letters.length; i++) {
    for (let j = 0; j < wanted.length; j++) if (letters[i + j].char !== wanted[j]) continue outer
    return [letters[i].index, letters[i + wanted.length - 1].index]
  }
  return null
}

/** Index of the character at a point, or the nearest one on that line. */
export function charAt(boxes: Box[], x: number, y: number, strict = false) {
  let best = -1
  let distance = Infinity
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]
    if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return i
    if (strict) continue
    const dy = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0
    const dx = x < b.left ? b.left - x : x > b.right ? x - b.right : 0
    const d = dy * 4 + dx
    if (d < distance) { distance = d; best = i }
  }
  return best
}

export function wordAround(boxes: Box[], index: number): [number, number] | null {
  if (index < 0 || !wordChar.test(boxes[index]?.char ?? '')) return null
  let start = index
  let end = index
  while (start > 0 && wordChar.test(boxes[start - 1].char) && boxes[start - 1].bottom > boxes[index].top) start--
  while (end + 1 < boxes.length && wordChar.test(boxes[end + 1].char) && boxes[end + 1].top < boxes[index].bottom) end++
  return [start, end]
}

/** Merges character boxes into one rectangle per line. */
export function lineRects(boxes: Box[], start: number, end: number) {
  const rects: { left: number; top: number; right: number; bottom: number }[] = []
  for (let i = start; i <= end && i < boxes.length; i++) {
    const b = boxes[i]
    const last = rects[rects.length - 1]
    if (last && Math.abs(last.top - b.top) < 0.002 && b.left >= last.left - 0.002) {
      last.right = Math.max(last.right, b.right)
      last.bottom = Math.max(last.bottom, b.bottom)
    } else rects.push({ left: b.left, top: b.top, right: b.right, bottom: b.bottom })
  }
  return rects
}

/** `host` is the page's box, or a function that finds it: in the scrolled
 * reader, the page under the finger, which `load` first makes the current one. */
export function bindPageSelection(surface: HTMLElement, pageBox: HTMLElement | (() => HTMLElement), load: (clientX: number, clientY: number) => Promise<PageText | null>,
  change: (selection: PageSelection | null) => void, dragging: (active: boolean) => void = () => {}) {
  const doc = surface.ownerDocument
  const host = { getBoundingClientRect: () => (typeof pageBox === 'function' ? pageBox() : pageBox).getBoundingClientRect() }
  const overlay = surface.appendChild(doc.createElement('div'))
  overlay.className = 'reader-selection-overlay'
  const ends = ['start', 'end'] as const
  const handles = ends.map(end => {
    const handle = doc.createElement('span')
    handle.className = 'reader-selection-handle reader-selection-handle-' + end
    handle.hidden = true
    handle.setAttribute('aria-hidden', 'true')
    return surface.appendChild(handle)
  })
  let boxes: Box[] = []
  let range: [number, number] | null = null
  let press: { x: number; y: number; id: number; adjusting: boolean; held: boolean; last?: { x: number; y: number } } | null = null
  let hold = 0
  // A finger still moving an end of the selection: the menu waits for it.
  let held = false
  function holding(active: boolean) {
    if (active !== held) { held = active; dragging(active) }
  }

  function point(clientX: number, clientY: number) {
    const area = host.getBoundingClientRect()
    return { x: (clientX - area.left) / area.width, y: (clientY - area.top) / area.height }
  }

  function draw() {
    const area = host.getBoundingClientRect()
    const base = surface.getBoundingClientRect()
    const place = (el: HTMLElement, left: number, top: number, width?: number, height?: number) => {
      el.style.left = area.left - base.left + left * area.width + 'px'
      el.style.top = area.top - base.top + top * area.height + 'px'
      if (width !== undefined) el.style.width = width * area.width + 'px'
      if (height !== undefined) el.style.height = height * area.height + 'px'
    }
    overlay.replaceChildren(...(range ? lineRects(boxes, range[0], range[1]) : []).map(rect => {
      const mark = doc.createElement('span')
      place(mark, rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top)
      return mark
    }))
    handles.forEach((handle, i) => {
      const box = range && boxes[range[i]]
      handle.hidden = !box
      if (box) place(handle, i === 0 ? box.left : box.right, box.bottom)
    })
  }

  function update(next: [number, number] | null) {
    range = next
    draw()
    change(next ? { start: next[0], end: next[1], text: textBetween(boxes, next[0], next[1]) } : null)
  }

  async function selectWord(clientX: number, clientY: number) {
    const text = await load(clientX, clientY)
    if (!text) return false
    boxes = boxesOf(text)
    const { x, y } = point(clientX, clientY)
    // Snap to the nearest character when the press lands between lines or words.
    let index = charAt(boxes, x, y)
    const box = boxes[index]
    if (box && Math.abs(y - (box.top + box.bottom) / 2) > (box.bottom - box.top)) return false
    if (box && !wordChar.test(box.char)) {
      // Take the nearest word on the same line, to the right first.
      const sameLine = (i: number) => Math.abs(boxes[i].top - box.top) < .002
      let right = index + 1
      while (right < boxes.length && sameLine(right) && !wordChar.test(boxes[right].char)) right++
      let left = index - 1
      while (left >= 0 && sameLine(left) && !wordChar.test(boxes[left].char)) left--
      index = right < boxes.length && sameLine(right) && wordChar.test(boxes[right].char) ? right
        : left >= 0 && sameLine(left) ? left : -1
    }
    const word = wordAround(boxes, index)
    if (word) update(word)
    return !!word
  }

  function extend(end: typeof ends[number], clientX: number, clientY: number) {
    if (!range) return
    const { x, y } = point(clientX, clientY)
    const index = charAt(boxes, Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y)))
    if (index < 0) return
    const next: [number, number] = end === 'start' ? [Math.min(index, range[1]), range[1]] : [range[0], Math.max(index, range[0])]
    if (next[0] !== range[0] || next[1] !== range[1]) update(next)
  }

  handles.forEach((handle, i) => {
    handle.onpointerdown = event => {
      if (!event.isPrimary) return
      event.stopPropagation()
      handle.setPointerCapture(event.pointerId)
      holding(true)
    }
    handle.onlostpointercapture = () => holding(false)
    handle.onpointermove = event => {
      if (handle.hasPointerCapture(event.pointerId)) extend(ends[i], event.clientX, event.clientY - 15)
    }
  })

  function down(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || (event.target as Element | null)?.closest?.('.reader-selection-handle, button, a, input')) return
    const start: NonNullable<typeof press> = { id: event.pointerId, x: event.clientX, y: event.clientY, adjusting: false, held: false }
    press = start
    window.clearTimeout(hold)
    hold = window.setTimeout(() => {
      start.held = true
      void selectWord(start.x, start.y).then(found => {
        if (press === start) { start.adjusting = found; if (found) holding(true) }
        if (found && start.last) extend('end', start.last.x, start.last.y)
      })
    }, 450)
  }
  function move(event: PointerEvent) {
    if (!press || press.id !== event.pointerId) return
    if (press.adjusting) extend('end', event.clientX, event.clientY)
    // The word is still being looked up: remember where the finger went.
    else if (press.held) press.last = { x: event.clientX, y: event.clientY }
    // With a mouse (Windows), dragging selects at once, from where it began.
    else if (event.pointerType === 'mouse' && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) {
      window.clearTimeout(hold)
      const start = press
      start.held = true
      start.last = { x: event.clientX, y: event.clientY }
      void selectWord(start.x, start.y).then(found => {
        if (press === start) { start.adjusting = found; if (found) holding(true) }
        if (found && start.last) extend('end', start.last.x, start.last.y)
      })
    }
    else if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
      window.clearTimeout(hold)
      press = null
    }
  }
  function end(event: PointerEvent) {
    if (press?.id !== event.pointerId) return
    window.clearTimeout(hold)
    const adjusted = press.adjusting
    press = null
    holding(false)
    // A plain tap elsewhere dismisses the selection.
    if (!adjusted && event.type === 'pointerup' && range) update(null)
  }
  function context(event: Event) { event.preventDefault() }
  surface.addEventListener('pointerdown', down)
  surface.addEventListener('pointermove', move)
  surface.addEventListener('pointerup', end)
  surface.addEventListener('pointercancel', end)
  surface.addEventListener('contextmenu', context)
  return {
    active: () => range !== null || !!press?.adjusting,
    clear: () => { if (range) update(null) },
    redraw: draw,
    destroy() {
      window.clearTimeout(hold)
      holding(false)
      overlay.remove()
      handles.forEach(handle => handle.remove())
      surface.removeEventListener('pointerdown', down)
      surface.removeEventListener('pointermove', move)
      surface.removeEventListener('pointerup', end)
      surface.removeEventListener('pointercancel', end)
      surface.removeEventListener('contextmenu', context)
    },
  }
}
