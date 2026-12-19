import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { paint, type PageCache } from './era'
import type { MarkIndex, MarkRect } from './highlights'
import { MarkLayer } from './MarkLayer'
import { exitTime } from './BookPortal'
import { t } from "../i18n/index.ts";

const translate = (x: number) => `translateX(${x}px)`
export const previewDistance = 10
const noRects: MarkRect[] = []

// Scrolling to a page picked on the progress bar, after the skim strip of
// Google Play Books: a fling that slows down as Android's Scroller does and
// stops on the page. The pages on the way are stand-ins drawn with made-up
// text, so the engine renders only the pages around the one the reader
// lands on, however far it is; their number grows with the distance up to
// `fakes`. The two pages on each side of the destination are real, so the
// strip stops on the same previews the menu shows afterwards, and none past
// the first or last page.
const fakes = 8
const deceleration = Math.log(0.78) / Math.log(0.9)
/** A card of the strip: a real page, or a stand-in at about `page`.
 * `delay` holds off asking the engine for a page the strip may only pass. */
type StripItem = { key: string; page: number; real: boolean; delay: number }
let stripSerial = 0
// A real page keeps its key, so its canvas survives when the target changes.
const realPage = (page: number, delay: number): StripItem => ({ key: 'page-' + page, page, real: true, delay })
/** Cards from `behind` and `from` (both kept as they are) to the real page
 * `to` and its neighbours, going `dir` (1 forward in the book, -1 back);
 * `target` is the index of `to`. */
function stripBetween(behind: StripItem[], from: StripItem, to: number, dir: number, total: number) {
  const inBook = (page: number) => page >= 0 && page < total
  const approach = [2, 1].map(k => to - dir * k).filter(page => inBook(page) && dir * (page - from.page) > 0)
  const arrived = from.real && from.page === to
  const first = approach[0] ?? to
  const count = Math.min(fakes, Math.max(0, Math.ceil(Math.abs(first - from.page)) - 1))
  const between = Array.from({ length: count }, (_, i): StripItem => ({
    key: 'fake-' + ++stripSerial, page: from.page + (first - from.page) * (i + 1) / (count + 1), real: false, delay: 0,
  }))
  const after = [1, 2].map(k => to + dir * k).filter(inBook)
  const pages = [...behind, from, ...between, ...approach.map(page => realPage(page, 260)),
    ...(arrived ? [] : [realPage(to, 140)]), ...after.map(page => realPage(page, 260))]
    .filter((item, i, all) => all.findIndex(other => other.key === item.key) === i)
  const landing = arrived ? from.key : 'page-' + to
  return { pages, target: Math.max(0, pages.findIndex(item => item.key === landing)) }
}

/** What the stand-in pages copy from the reader's settings. */
export type FakeLook = { ink: string; family: string; size: number; leading: number; justify: boolean; columns: number }
// Syllables and short words common in Portuguese, so the made-up text has
// the rhythm of real prose when it flies past.
const syllables = 'a e o de ra ta do men to se nha ção ri co pa li ver tes mo na lo sa ca pe ga ma ti du bre gun vol cer zi lhe for'.split(' ')
const small = 'de a o que e do da em um para com não se na por os as uma mas ele ela'.split(' ')
/** Draws a page of made-up words, laid out like the book's text. */
function drawFake(canvas: HTMLCanvasElement, width: number, height: number, look: FakeLook, seed: number) {
  const ratio = window.devicePixelRatio || 1
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  const context = canvas.getContext('2d')
  if (!context) return
  let state = (seed * 2654435761) >>> 0 || 1
  const random = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 4294967296 }
  let capital = true
  const word = () => {
    let text = random() < 0.4 ? small[Math.floor(random() * small.length)]
      : Array.from({ length: 1 + Math.floor(random() * 3.4) }, () => syllables[Math.floor(random() * syllables.length)]).join('')
    if (capital) text = text[0].toUpperCase() + text.slice(1)
    const mark = random()
    capital = mark < 0.07
    return text + (capital ? '.' : mark < 0.14 ? ',' : '')
  }
  context.scale(ratio, ratio)
  const family = look.family.startsWith('font:') ? 'serif' : look.family
  context.font = `${look.size}px ${family}`
  context.fillStyle = look.ink
  context.textBaseline = 'alphabetic'
  const line = look.size * look.leading
  const gap = look.columns > 1 ? 24 : 0
  const column = (width - gap * (look.columns - 1)) / look.columns
  const space = context.measureText(' ').width
  const indent = look.size * 1.5
  for (let c = 0; c < look.columns; c++) {
    const left = c * (column + gap)
    let paragraph = 2 + Math.floor(random() * 7)
    let first = c === 0 && random() < 0.3
    for (let y = look.size + (line - look.size) / 2; y + look.size * 0.3 <= height; y += line) {
      const start = first ? indent : 0
      const room = column - start
      const words: { text: string; width: number }[] = []
      let used = 0
      for (;;) {
        const text = word()
        const w = context.measureText(text).width
        if (used + w + (words.length ? space : 0) > room) break
        used += w + (words.length ? space : 0)
        words.push({ text, width: w })
      }
      const last = --paragraph === 0
      const shown = last ? words.slice(0, Math.max(1, Math.ceil(words.length * (0.25 + random() * 0.5)))) : words
      const widths = shown.reduce((sum, item) => sum + item.width, 0)
      const stretch = look.justify && !last && shown.length > 1 ? (room - widths) / (shown.length - 1) : space
      let x = left + start
      for (const item of shown) { context.fillText(item.text, x, y); x += item.width + stretch }
      first = last
      if (last) paragraph = 2 + Math.floor(random() * 7)
    }
  }
}

// A handful of stand-in pages drawn once into images that every card shares.
// A canvas per card would take several megabytes each, and a long drag on the
// progress bar mounts dozens of cards a second; that ran the WebView out of
// memory.
// They are encoded as WebP, which the WebView does in about half a second a
// page (PNG takes four), starting when the book opens; each one is used as
// soon as it is ready.
const fakeVariants = 6
type FakeImages = { key: string; urls: string[]; listeners: Set<(urls: string[]) => void> }
let fakeImages: FakeImages | null = null
function stagedFakes(look: FakeLook, width: number, height: number) {
  const key = JSON.stringify([look, width, height, window.devicePixelRatio])
  if (fakeImages?.key === key) return fakeImages
  fakeImages?.urls.forEach(url => URL.revokeObjectURL(url))
  const images: FakeImages = { key, urls: [], listeners: new Set() }
  fakeImages = images
  void (async () => {
    for (let seed = 1; seed <= fakeVariants && fakeImages === images; seed++) {
      const canvas = document.createElement('canvas')
      drawFake(canvas, width, height, look, seed)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.9))
      canvas.width = canvas.height = 0
      if (!blob) continue
      const url = URL.createObjectURL(blob)
      if (fakeImages !== images) { URL.revokeObjectURL(url); return }
      images.urls = [...images.urls, url]
      images.listeners.forEach(listener => listener(images.urls))
    }
  })()
  return images
}

function FakePage({ url, width, height }: { url: string | undefined; width: number; height: number }) {
  return url ? <img className="reader-page-canvas" src={url} alt="" draggable={false} data-preview-ready="true" style={{ width, height }}/>
    : <div style={{ width, height }}/>
}
/** Milliseconds of a fling over `distance` CSS pixels (ViewConfiguration's friction). */
const flingTime = (distance: number) => 1000 * Math.pow(Math.max(1, distance) / (0.015 * 9.80665 * 39.37 * 160 * 0.84), 1 / deceleration)

export function resetPreviewMotion(track: HTMLDivElement) {
  track.getAnimations({ subtree: true }).forEach(animation => animation.cancel())
  track.style.removeProperty('transform')
  delete track.dataset.dragOffset
}

export async function slidePreviews(track: HTMLDivElement, fromRight: boolean, moving: () => void) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const side = fromRight ? 'right' : 'left'
  const isReady = () => {
    const frames = track.querySelectorAll(`.reader-preview-${side} canvas`)
    return frames.length > 0 && [...frames].every(frame => (frame as HTMLCanvasElement).dataset.previewReady === 'true')
  }
  const started = performance.now()
  while (track.isConnected && !isReady() && performance.now() - started < 64) {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  }
  if (!track.isConnected) return
  const center = track.querySelector('.reader-preview-center')
  const incoming = track.querySelector(`.reader-preview-${side}`)
  if (!center?.querySelector('canvas[data-preview-ready=true]') || !isReady()) return
  const distance = center && incoming ? center.getBoundingClientRect().left - incoming.getBoundingClientRect().left
    : track.clientWidth * (fromRight ? -.76 : .76)
  const start = Number(track.dataset.dragOffset ?? 0)
  const progress = Math.max(0, Math.min(1, start / distance)) || 0
  const timing = { duration: Math.max(85, 210 * (1 - progress)), easing: 'cubic-bezier(.2,.72,.28,1)', fill: 'forwards' } as const
  center?.animate([{ opacity: 1 - .31 * progress }, { opacity: .69 }], timing)
  incoming?.animate([{ opacity: .69 + .31 * progress }, { opacity: 1 }], timing)
  const movement = track.animate([{ transform: translate(start) }, { transform: translate(distance) }], timing)
  moving()
  await movement.finished.catch(() => undefined)
}

function PreviewPage({ cache, marks, page, columns, width, height, extra, delay = 0 }: {
  cache: PageCache; marks: MarkIndex | null; page: number; columns: number; width: number; height: number; extra: MarkRect[]
  /** Milliseconds to wait before asking the engine, so pages only passed by are never rendered. */
  delay?: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [rects, setRects] = useState<MarkRect[]>([])
  // Free the page's pixels at once instead of waiting for the collector.
  useEffect(() => {
    const canvas = ref.current
    return () => { if (canvas) canvas.width = canvas.height = 0 }
  }, [])
  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    delete canvas.dataset.previewReady
    let active = true
    const load = () => void cache.get(page).then(bitmap => {
      if (!active) return
      paint(canvas, bitmap)
      canvas.dataset.previewReady = 'true'
    }, () => undefined)
    const timer = delay && !cache.peek(page) ? window.setTimeout(load, delay) : (load(), 0)
    return () => { active = false; window.clearTimeout(timer) }
  }, [cache, page, delay])
  useEffect(() => {
    let active = true
    setRects([])
    void marks?.rects(page, columns).then(next => { if (active) setRects(next) }, () => undefined)
    return () => { active = false }
  }, [marks, page, columns])
  return <>
    <canvas ref={ref} className="reader-page-canvas" style={{ width, height }}/>
    <MarkLayer rects={extra.length ? [...rects, ...extra] : rects}/>
  </>
}

export function PagePreviews({ cache, marks, found, trackRef, current, total, columns, width, height, opening, onReady, busy, visible,
  rtl, paperStyle, look, dismiss, turn, swipe, seeking }: {
  cache: PageCache
  marks: MarkIndex | null
  /** The search result on screen, drawn over its page. */
  found: { page: number; rects: MarkRect[] } | null
  trackRef: RefObject<HTMLDivElement | null>
  /** Pages are engine pages: one screen each, two columns in a spread layout. */
  current: number
  total: number
  columns: number
  width: number
  height: number
  opening: boolean
  onReady: (ready: boolean) => void
  busy: boolean
  visible: boolean
  rtl: boolean
  paperStyle: CSSProperties
  look: FakeLook
  dismiss: () => void
  turn: (forward: boolean) => void
  swipe: (towardRight: boolean) => void
  /** The page being picked on the progress bar: the strip scrolls to it. */
  seeking: number | null
}) {
  const pointer = useRef<{ id: number; x: number; y: number; dragging: boolean } | null>(null)
  const ignoreClick = useRef(false)
  const pagesAround = (forward: boolean) => Array.from({ length: previewDistance }, (_, i) => current + (forward ? 1 : -1) * (i + 1))
    .filter(page => page >= 0 && page < total)
  const previous = pagesAround(false)
  const next = pagesAround(true)
  const leftKeys = rtl ? next : previous
  const rightKeys = rtl ? previous : next
  // Keep pages mounted while they stay within reach so a turn reuses their canvas.
  const [cards, setCards] = useState<number[]>([])
  useLayoutEffect(() => {
    const keep = new Set([current, ...previous.slice(0, 2), ...next.slice(0, 2)])
    setCards(existing => [...existing.filter(page => keep.has(page)), ...[...keep].filter(page => !existing.includes(page))])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, total, cache])

  useLayoutEffect(() => {
    if (trackRef.current) resetPreviewMotion(trackRef.current)
  }, [trackRef, current, cache, visible])

  // Warm the pages a reader is likely to turn to next.
  useEffect(() => {
    for (const page of [next[0], previous[0], next[1]]) if (page !== undefined) void cache.get(page).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cache, current, total])

  useEffect(() => {
    if (!opening) return
    let frame = 0
    const timeout = window.setTimeout(() => onReady(true), 1500)
    const check = () => {
      const required = ['center']
      if (current > 0) required.push(rtl ? 'right' : 'left')
      if (current + 1 < total) required.push(rtl ? 'left' : 'right')
      if (required.every(side => trackRef.current?.querySelector('.reader-preview-' + side + ' canvas[data-preview-ready=true]'))) onReady(true)
      else frame = requestAnimationFrame(check)
    }
    check()
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timeout) }
  }, [opening, onReady, current, total, rtl, trackRef])

  function card(page: number) {
    const leftIndex = leftKeys.indexOf(page)
    const rightIndex = rightKeys.indexOf(page)
    const centered = page === current
    if (!centered && leftIndex < 0 && rightIndex < 0) return null
    const position = centered ? 0 : leftIndex >= 0 ? -leftIndex - 1 : rightIndex + 1
    if (Math.abs(position) > 2) return null
    const prefix = Math.abs(position) === 1 ? '' : 'ahead-'
    const side = centered ? 'center' : prefix + (position < 0 ? 'left' : 'right')
    const forward = page === next[0]
    const label = centered ? t("Voltar à leitura em tela cheia") : forward ? t("Prévia da próxima página") : t("Prévia da página anterior")
    const style = { ...paperStyle, '--preview-x': `${position * 76}%` } as CSSProperties
    return <div key={page} className={`reader-preview-card reader-preview-${side}`} style={style}>
      <div className="reader-preview-content" aria-hidden="true" inert style={{ width, height }}>
        <PreviewPage cache={cache} marks={marks} page={page} columns={columns} width={width} height={height}
          extra={found?.page === page ? found.rects : noRects}/>
      </div>
      {Math.abs(position) <= 1 && <button type="button" className="reader-preview-touch" aria-label={label} onClick={() => {
        if (ignoreClick.current) return
        if (centered) dismiss()
        else turn(forward)
      }}/>}
    </div>
  }

  // The strip while it scrolls to `seeking`: the cards on the way, the
  // position along them (an index into `pages`, fractional while moving) and
  // the side the next card comes from (1 from the right, -1 from the left).
  const scroll = useRef<{ pages: StripItem[]; at: number; dir: number; side: number; frame: number } | null>(null)
  const [fakeUrls, setFakeUrls] = useState<string[]>([])
  // Encoding a stand-in page holds the screen for about 45 ms, which made the
  // opening animation stutter on the first book after starting the app. They
  // are made once the animation is over, or at once if the strip needs them.
  const needFakes = seeking !== null
  useEffect(() => {
    let images: FakeImages | null = null
    const start = () => {
      images = stagedFakes(look, width, height)
      setFakeUrls(images.urls)
      images.listeners.add(setFakeUrls)
    }
    const timer = needFakes ? (start(), 0) : opening ? 0 : window.setTimeout(start, exitTime + 1000)
    return () => { window.clearTimeout(timer); images?.listeners.delete(setFakeUrls) }
  }, [look, width, height, opening, needFakes])
  const [strip, setStrip] = useState<{ pages: StripItem[]; at: number } | null>(null)
  useLayoutEffect(() => {
    const track = trackRef.current
    const stop = () => {
      if (scroll.current) cancelAnimationFrame(scroll.current.frame)
      scroll.current = null
      setStrip(null)
      if (track) { delete track.dataset.scrolling; delete track.dataset.strip }
    }
    if (seeking === null || !track || !visible) { stop(); return }
    const now = scroll.current
    const nearest = now ? Math.max(0, Math.min(now.pages.length - 1, Math.round(now.at))) : 0
    const from = now ? now.pages[nearest] : realPage(current, 0)
    if (!now && seeking === current) return
    if (now) cancelAnimationFrame(now.frame)
    // Going back in the book, pages come from the left (from the right in a
    // right-to-left book). The card on screen and the ones behind it keep
    // their place when the target changes, even if the strip turns around.
    const dir = seeking >= from.page ? 1 : -1
    const side = dir * (rtl ? -1 : 1)
    const behind = now
      ? (now.dir === dir ? [now.pages[nearest - 2], now.pages[nearest - 1]] : [now.pages[nearest + 2], now.pages[nearest + 1]]).filter(Boolean)
      : [2, 1].map(k => current - dir * k).filter(page => page >= 0 && page < total).map(page => realPage(page, 0))
    const { pages, target: end } = stripBetween(behind, from, seeking, dir, total)
    const start = behind.length + (now ? (now.at - nearest) * now.dir * dir : 0)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const duration = reduced ? 0 : flingTime(Math.abs(end - start) * 0.76 * track.clientWidth)
    const state = { pages, at: start, dir, side, frame: 0 }
    scroll.current = state
    track.dataset.scrolling = 'true'
    // The strip covers the page until the reader lets go, ready or not.
    track.dataset.strip = 'true'
    setStrip({ pages, at: Math.round(start) })
    const began = performance.now()
    const step = (time: number) => {
      if (scroll.current !== state) return
      // A frame may be stamped a little before the strip started.
      const progress = duration ? Math.max(0, Math.min(1, (time - began) / duration)) : 1
      state.at = start + (end - start) * (1 - Math.pow(1 - progress, deceleration))
      setStrip(shown => shown?.pages === pages && shown.at === Math.round(state.at) ? shown : { pages, at: Math.round(state.at) })
      track.querySelectorAll<HTMLElement>('[data-strip-index]').forEach(card => {
        const position = (Number(card.dataset.stripIndex) - state.at) * side
        card.style.setProperty('--preview-x', `${position * 76}%`)
        card.style.opacity = String(1 - .31 * Math.min(1, Math.abs(position)))
      })
      if (progress < 1) state.frame = requestAnimationFrame(step)
      else delete track.dataset.scrolling
    }
    state.frame = requestAnimationFrame(step)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seeking, visible])
  useEffect(() => () => { if (scroll.current) cancelAnimationFrame(scroll.current.frame) }, [])

  function stripCard(index: number, pages: StripItem[]) {
    const item = pages[index]
    const position = (index - (scroll.current?.at ?? index)) * (scroll.current?.side ?? 1)
    const style = { ...paperStyle, '--preview-x': `${position * 76}%`, opacity: 1 - .31 * Math.min(1, Math.abs(position)) } as CSSProperties
    const centered = index === strip?.at
    return <div key={item.key} data-strip-index={index} className={`reader-preview-card${centered ? ' reader-preview-center' : ''}`} style={style}>
      <div className="reader-preview-content" aria-hidden="true" inert style={{ width, height }}>
        {item.real
          ? <PreviewPage cache={cache} marks={marks} page={item.page} columns={columns} width={width} height={height} extra={noRects}
            delay={item.page === current ? 0 : item.delay}/>
          : <FakePage url={fakeUrls[Number(item.key.slice(5)) % fakeUrls.length]} width={width} height={height}/>}
      </div>
    </div>
  }

  function returnToCenter() {
    const track = trackRef.current
    if (!track) return
    const offset = Number(track.dataset.dragOffset ?? 0)
    resetPreviewMotion(track)
    if (offset && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      track.animate([{ transform: translate(offset) }, { transform: translate(0) }], { duration: 160, easing: 'ease-out' })
    }
  }

  return <div className="reader-preview-deck" inert={!visible} aria-hidden={!visible} onPointerDown={event => {
    if (busy || !event.isPrimary || event.button !== 0 || trackRef.current?.getAnimations().some(animation => animation.playState === 'running')) return
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false }; ignoreClick.current = false
  }} onPointerMove={event => {
    const start = pointer.current
    const track = trackRef.current
    if (!start || !track || start.id !== event.pointerId) return
    const dx = event.clientX - start.x
    if (!start.dragging) {
      if (Math.abs(dx) < 7 || Math.abs(dx) <= Math.abs(event.clientY - start.y) * 1.35) return
      if (!track.querySelector('.reader-preview-center canvas[data-preview-ready=true]')) return
      start.dragging = true
      ignoreClick.current = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    const available = track.querySelector(`.reader-preview-${dx > 0 ? 'left' : 'right'} canvas[data-preview-ready=true]`)
    const limit = track.clientWidth * (available ? .7 : .08)
    const offset = Math.max(-limit, Math.min(limit, available ? dx : dx * .18))
    track.style.transform = translate(offset)
    track.dataset.dragOffset = String(offset)
  }} onPointerUp={event => {
    const start = pointer.current
    if (!start || start.id !== event.pointerId) return
    pointer.current = null
    const dx = event.clientX - start.x
    const minSwipe = event.pointerType === 'mouse' ? 35 : 22
    if (Math.abs(dx) >= minSwipe && Math.abs(dx) > Math.abs(event.clientY - start.y) * 1.35 && (dx > 0 ? leftKeys.length : rightKeys.length)) {
      ignoreClick.current = true
      swipe(dx > 0)
    } else if (start.dragging) returnToCenter()
  }} onPointerCancel={() => {
    pointer.current = null
    returnToCenter()
  }} onClick={event => {
    if ((event.target === event.currentTarget || event.target === trackRef.current) && !ignoreClick.current) dismiss()
  }}>
    <div ref={trackRef} className="reader-preview-track">
      {/* Keep insertion order so a page that changes position keeps its canvas. */}
      {strip
        ? strip.pages.map((_, index) => Math.abs(index - strip.at) <= 2 ? stripCard(index, strip.pages) : null)
        : [...cards].map(page => card(page))}
    </div>
  </div>
}
