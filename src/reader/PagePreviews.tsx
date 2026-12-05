import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import type { Rendition } from 'epubjs'
import { attach, openBook, readPageLocation, showPage, type Preferences } from './engine'
import { displayPage, previewPages, previewDistance } from './pagination'
import { paintHighlights, type ChapterHighlights } from './highlights'

type Target = { index: number; page: number }
type Snapshot = { width: number; height: number; frames: { html: string; clipColumn: boolean; left: number; top: number; width: number; height: number }[] }
const painted = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

function keyFor(target: Target | undefined, spread: number) {
  return target && `${target.index}:${1 + Math.floor((target.page - 1) / spread) * spread}`
}

const translate = (x: number) => `translateX(${x}px)`

export function resetPreviewMotion(track: HTMLDivElement) {
  track.getAnimations({ subtree: true }).forEach(animation => animation.cancel())
  track.style.removeProperty('transform')
  delete track.dataset.dragOffset
  const deck = track.parentElement
  if (deck) delete deck.dataset.revealing
  track.querySelectorAll<HTMLElement>('[data-turn-role]').forEach(card => {
    delete card.dataset.turnRole
    card.style.removeProperty('transform')
  })
}

export async function slidePreviews(track: HTMLDivElement, fromRight: boolean, moving: () => void) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const side = fromRight ? 'right' : 'left'
  const isReady = () => {
    const frames = track.querySelectorAll(`.reader-preview-${side} iframe`)
    return frames.length > 0 && [...frames].every(frame => (frame as HTMLIFrameElement).dataset.previewReady === 'true')
  }
  const started = performance.now()
  while (track.isConnected && !isReady() && performance.now() - started < 64) {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  }
  if (!track.isConnected) return
  const center = track.querySelector('.reader-preview-center')
  const incoming = track.querySelector(`.reader-preview-${side}`)
  if (!center?.querySelector('iframe[data-preview-ready=true]') || !isReady()) return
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

function revealLayers(track: HTMLDivElement, forward: boolean, rtl: boolean) {
  const deck = track.parentElement
  const outgoing = track.querySelector<HTMLElement>('.reader-preview-center')
  const incoming = track.querySelector<HTMLElement>(forward !== rtl ? '.reader-preview-right' : '.reader-preview-left')
  if (!deck || !outgoing || !incoming) return
  const frames = [...outgoing.querySelectorAll('iframe'), ...incoming.querySelectorAll('iframe')]
  if (!incoming.querySelector('iframe') || !outgoing.querySelector('iframe') || frames.some(frame => frame.dataset.previewReady !== 'true')) return
  if (incoming.dataset.turnRole !== 'incoming') resetPreviewMotion(track)
  outgoing.dataset.turnRole = 'outgoing'
  incoming.dataset.turnRole = 'incoming'
  deck.dataset.revealing = forward ? 'next' : 'previous'
  return forward ? outgoing : incoming
}

function revealPosition(track: HTMLDivElement, offset: number, forward: boolean) {
  return forward ? offset : offset - track.clientWidth
}

export function dragReveal(track: HTMLDivElement, offset: number, rtl: boolean) {
  if (!offset) { resetPreviewMotion(track); return }
  const forward = offset < 0
  const page = revealLayers(track, forward, rtl)
  if (!page) return
  page.getAnimations().forEach(animation => animation.cancel())
  const distance = Math.max(-track.clientWidth, Math.min(track.clientWidth, offset))
  page.style.transform = translate(revealPosition(track, distance, forward))
  track.dataset.dragOffset = String(distance)
}

export function cancelReveal(track: HTMLDivElement) {
  const forward = track.parentElement?.dataset.revealing === 'next'
  const page = track.querySelector<HTMLElement>(forward ? '[data-turn-role=outgoing]' : '[data-turn-role=incoming]')
  const offset = Number(track.dataset.dragOffset ?? 0)
  if (!page || !offset || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    resetPreviewMotion(track)
    return
  }
  const movement = page.animate([{ transform: translate(revealPosition(track, offset, forward)) },
    { transform: translate(revealPosition(track, 0, forward)) }], { duration: 130, easing: 'ease-out', fill: 'forwards' })
  void movement.finished.then(() => resetPreviewMotion(track), () => undefined)
}

export async function finishReveal(track: HTMLDivElement, forward: boolean, rtl: boolean, moving: () => void) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const started = performance.now()
  let page = revealLayers(track, forward, rtl)
  while (track.isConnected && !page) {
    if (performance.now() - started >= 64) return
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    page = revealLayers(track, forward, rtl)
  }
  if (!track.isConnected || !page) return
  const offset = Number(track.dataset.dragOffset ?? 0)
  const end = track.clientWidth * (forward ? -1 : 1)
  const duration = Math.max(75, 165 * (1 - Math.min(1, Math.abs(offset / end))))
  const movement = page.animate([{ transform: translate(revealPosition(track, offset, forward)) },
    { transform: translate(revealPosition(track, end, forward)) }],
    { duration, easing: 'cubic-bezier(.2,.72,.28,1)', fill: 'forwards' })
  moving()
  await movement.finished.catch(() => undefined)
}

function snapshot(host: HTMLElement, documents?: WeakMap<HTMLElement, string>): Snapshot {
  const viewport = host.querySelector<HTMLElement>('.epub-container') ?? host
  const bounds = viewport.getBoundingClientRect()
  const frames = Array.from(viewport.querySelectorAll('iframe')).flatMap(frame => {
    const rect = frame.getBoundingClientRect()
    const root = frame.contentDocument?.documentElement
    if (!root || rect.right <= bounds.left || rect.left >= bounds.right || rect.bottom <= bounds.top || rect.top >= bounds.bottom) return []
    let html = documents?.get(root)
    if (!html) {
      const copy = root.cloneNode(true) as HTMLElement
      const copiedStyles = copy.querySelectorAll('style')
      // epub.js adds typography rules through the CSSOM, and outerHTML alone omits them.
      root.querySelectorAll<HTMLStyleElement>('style').forEach((style, index) => {
        try {
          const rules = style.sheet?.cssRules
          if (rules?.length) copiedStyles[index].textContent = Array.from(rules, rule => rule.cssText).join('\n')
        } catch { /* Linked book styles remain in the copied document. */ }
      })
      html = (root.ownerDocument.compatMode === 'BackCompat' ? '' : '<!doctype html>') + copy.outerHTML
      documents?.set(root, html)
    }
    const body = root.ownerDocument.body
    const clipColumn = !!body?.style.columnWidth && getComputedStyle(body).direction === 'ltr' &&
      getComputedStyle(body).writingMode === 'horizontal-tb'
    return [{ html, clipColumn, left: rect.left - bounds.left, top: rect.top - bounds.top,
      width: rect.width, height: rect.height }]
  })
  // epub.js may round the layout width down to keep column seams on whole
  // device pixels. The host width can be several CSS pixels wider.
  const laidOutWidth = frames.length === 1 && frames[0].clipColumn
    ? Number.parseFloat(viewport.querySelector('iframe')?.contentDocument?.body.style.width ?? '')
    : 0
  return { width: laidOutWidth || viewport.clientWidth, height: viewport.clientHeight, frames }
}

function PreviewFrame({ frame, width, highlights }: {
  frame: Snapshot['frames'][number]; width: number; highlights: ChapterHighlights
}) {
  const ref = useRef<HTMLIFrameElement>(null)
  const loaded = useRef<Document | null>(null)
  useLayoutEffect(() => {
    loaded.current = null
    if (ref.current) delete ref.current.dataset.previewReady
  }, [frame.html])
  function position() {
    const iframe = ref.current
    const doc = iframe?.contentDocument
    if (!iframe || !doc?.body || loaded.current !== doc || doc.URL === 'about:blank') return
    const root = doc.documentElement
    if (frame.clipColumn) {
      // Keep the chapter's column geometry, but ask Android to paint only one viewport.
      root.style.width = frame.width + 'px'
      root.style.position = 'relative'
      root.style.left = Math.min(0, frame.left) + 'px'
    }
    paintHighlights(doc, highlights)
    void doc.fonts.ready.then(() => {
      if (loaded.current !== doc || iframe.contentDocument !== doc || !iframe.isConnected) return
      iframe.dataset.previewReady = 'true'
    })
  }
  useLayoutEffect(position, [frame, width, highlights])
  return <iframe ref={ref} title="" tabIndex={-1} sandbox="allow-same-origin" srcDoc={frame.html}
    style={{ left: frame.clipColumn ? Math.max(0, frame.left) : frame.left, top: frame.top, width: frame.clipColumn ? Math.min(frame.width, width) : frame.width, height: frame.height }}
    onLoad={event => { loaded.current = event.currentTarget.contentDocument; position() }}/>
}

export function PagePreviews({ bytes, host, trackRef, prefs, spine, sections, opening, onReady, current, spread, busy, visible, highlights,
  rtl, paperStyle, dismiss, turn, swipe }: {
  bytes: ArrayBuffer
  host: HTMLElement
  trackRef: RefObject<HTMLDivElement | null>
  prefs: Preferences
  spine: readonly { index: number }[]
  sections?: readonly { index: number; count: number }[]
  opening: boolean
  onReady: (ready: boolean) => void
  current: Target & { total: number }
  spread: number
  busy: boolean
  visible: boolean
  highlights: ChapterHighlights
  rtl: boolean
  paperStyle: CSSProperties
  dismiss: () => void
  turn: (forward: boolean) => void
  swipe: (towardRight: boolean) => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<{ rendition: Rendition; layout: string; target: HTMLElement } | null>(null)
  const saved = useRef(new Map<string, Snapshot>())
  const [cards, setCards] = useState(saved.current)
  const liveDocuments = useRef(new WeakMap<HTMLElement, string>())
  const lastLayout = useRef('')
  const serial = useRef(Promise.resolve())
  const pointer = useRef<{ id: number; x: number; y: number; dragging: boolean } | null>(null)
  const ignoreClick = useRef(false)
  const width = host.clientWidth
  const height = host.clientHeight
  const layout = JSON.stringify([width, height, prefs.family, prefs.size, prefs.ink, prefs.paper, prefs.leading, prefs.tracking, prefs.spread, prefs.alignment])
  const centerKey = keyFor(current, spread)!
  const warmed = useRef(new Map<number, { total: number; first: Snapshot }>())
  const [revision, refresh] = useState(0)
  const count = (index: number) => index === current.index ? current.total :
    warmed.current.get(index)?.total ?? sections?.find(section => section.index === index)?.count
  const previous = previewPages(spine, current, count, spread, false)
  const next = previewPages(spine, current, count, spread, true)
  const previousKeys = previous.map(target => keyFor(target, spread)!)
  const nextKeys = next.map(target => keyFor(target, spread)!)
  const leftKeys = rtl ? nextKeys : previousKeys
  const rightKeys = rtl ? previousKeys : nextKeys
  const neighborKeys = Array.from({ length: previewDistance }, (_, i) => i).flatMap(i => [nextKeys[i], previousKeys[i]]).filter(Boolean).join(',')

  function remember(key: string, image: Snapshot) {
    if (!image.frames.length || saved.current.has(key)) return
    saved.current = new Map(saved.current).set(key, image)
    setCards(saved.current)
  }

  useEffect(() => {
    let active = true
    let book: Awaited<ReturnType<typeof openBook>> | undefined
    const target = document.createElement('div')
    target.style.cssText = 'width:100%;height:100%'
    stage.current!.appendChild(target)
    serial.current = Promise.resolve()
    setView(null)
    const initialized = openBook(bytes).then(async opened => {
      book = opened
      if (!active) return
      const rendition = attach(opened, target, prefs)
      await rendition.started
      await rendition.q.enqueue(() => Promise.resolve())
      if (active) setView({ rendition, layout, target })
    }).catch(() => undefined)
    return () => {
      active = false
      target.remove()
      void Promise.allSettled([initialized, serial.current]).then(painted).then(() => book?.destroy()).catch(() => undefined)
    }
  }, [bytes, layout])

  useLayoutEffect(() => {
    const keep = new Set([centerKey, ...neighborKeys.split(',')])
    const retained = lastLayout.current === layout ? new Map([...saved.current].filter(([key]) => keep.has(key))) : new Map<string, Snapshot>()
    if (lastLayout.current !== layout) { liveDocuments.current = new WeakMap(); warmed.current.clear() }
    lastLayout.current = layout
    saved.current = retained
    setCards(retained)
    const update = () => {
      if (trackRef.current?.parentElement?.dataset.revealing) return
      const frame = host.querySelector('iframe')
      const doc = frame?.contentDocument
      if (!doc?.body || doc.documentElement?.dataset.folioSection !== String(current.index) ||
        doc.body.style.getPropertyValue('--folio-family') !== prefs.family ||
        doc.body.style.getPropertyValue('--folio-size') !== prefs.size + 'px' ||
        doc.body.style.getPropertyValue('--folio-leading') !== String(prefs.leading) ||
        doc.body.style.getPropertyValue('--folio-tracking') !== prefs.tracking + 'px' ||
        doc.body.style.getPropertyValue('--folio-align') !== prefs.alignment ||
        doc.body.style.getPropertyValue('--folio-ink') !== prefs.ink ||
        doc.body.style.getPropertyValue('--folio-paper') !== prefs.paper) return
      if (saved.current.has(centerKey) && neighborKeys.split(',').every(key => !key || saved.current.has(key))) return
      const image = snapshot(host, liveDocuments.current)
      if (!image.frames.length) return
      const column = image.frames[0]
      if (spread === 1 && column.clipColumn && image.frames.length === 1 &&
        Math.abs(column.left + (current.page - 1) * image.width) > 1) return
      remember(centerKey, image)
      // A reflowable chapter is already laid out as consecutive columns inside the live iframe.
      // Reuse its layout and resources for nearby pages, even before the global count is ready.
      if (rtl || spread !== 1 || image.frames.length !== 1 || !image.frames[0].clipColumn) return
      for (const neighbor of [...next, ...previous]) {
        const same = neighbor.index === current.index
        const source = same ? image : warmed.current.get(neighbor.index)?.first
        const base = source?.frames[0]
        if (!source || source.frames.length !== 1 || !base?.clipColumn) continue
        const left = base.left - (neighbor.page - (same ? current.page : 1)) * source.width
        if (left > 1 || left + base.width < source.width - 1) continue
        remember(keyFor(neighbor, spread)!, { ...source, frames: [{ ...base, left }] })
      }
    }
    update()
    const frame = requestAnimationFrame(update)
    const retry = opening ? window.setInterval(update, 250) : undefined
    return () => { cancelAnimationFrame(frame); window.clearInterval(retry) }
  }, [host, trackRef, centerKey, neighborKeys, layout, revision, opening])

  useLayoutEffect(() => {
    if (trackRef.current) resetPreviewMotion(trackRef.current)
  }, [trackRef, centerKey, layout, visible])

  useEffect(() => {
    trackRef.current?.querySelectorAll<HTMLIFrameElement>('iframe[data-preview-ready]').forEach(frame => {
      if (frame.contentDocument) paintHighlights(frame.contentDocument, highlights)
    })
  }, [trackRef, highlights])

  // Prepare adjacent chapters independently of the global page count and individual page turns.
  useEffect(() => {
    if (!view?.target.isConnected || view.layout !== layout) return
    let active = true
    const pos = spine.findIndex(item => item.index === current.index)
    const near = [pos - 1, pos + 1, pos - 2, pos + 2].map(i => spine[i]?.index).filter(i => i !== undefined)
    for (const index of warmed.current.keys()) {
      if (index !== current.index && !near.includes(index)) warmed.current.delete(index)
    }
    const prepare = async (index: number) => {
      if (!active || warmed.current.has(index)) return
      const section = view.rendition.book.spine.get(index)
      if (!section) return
      await showPage(view.rendition, section.href)
      const doc = view.target.querySelector('iframe')?.contentDocument
      if (!doc) return
      await doc.fonts.ready
      await Promise.all(Array.from(doc.images, img => img.decode().catch(() => undefined)))
      await painted()
      if (!active) return
      const at = readPageLocation(view.rendition)
      const first = snapshot(view.target)
      if (at?.start.index === index && at.start.displayed.page === 1 && first.frames.length) {
        warmed.current.set(index, { first, total: at.start.displayed.total })
        refresh(value => value + 1)
      }
    }
    void (async () => {
      for (const index of near) {
        if (!active) break
        serial.current = serial.current.catch(() => undefined).then(() => prepare(index)).catch(() => undefined)
        await serial.current
      }
    })()
    return () => { active = false }
  }, [view, layout, current.index, spine])

  useEffect(() => {
    if (!opening) return
    let frame = 0
    const timeout = window.setTimeout(() => onReady(true), 1500)
    const check = () => {
      const pos = spine.findIndex(entry => entry.index === current.index)
      const required = ['center']
      if (current.page > 1 || pos > 0) required.push(rtl ? 'right' : 'left')
      if (current.page + spread <= current.total || pos < spine.length - 1) required.push(rtl ? 'left' : 'right')
      if (pos >= 0 && required.every(side => trackRef.current?.querySelector('.reader-preview-' + side + ' iframe[data-preview-ready=true]'))) onReady(true)
      else frame = requestAnimationFrame(check)
    }
    check()
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timeout) }
  }, [opening, onReady, current.index, current.page, current.total, spine, spread, rtl, trackRef])

  useEffect(() => {
    if (!view?.target.isConnected || view.layout !== layout) return
    let active = true
    const target = view.target
    const rendition = view.rendition
    serial.current = serial.current.catch(() => undefined).then(async () => {
      const documents = new WeakMap<HTMLElement, string>()
      let currentIndex = (readPageLocation(rendition))?.start?.index
      for (const key of new Set(neighborKeys.split(',').filter(Boolean))) {
        if (!active) return
        if (saved.current.has(key)) continue
        const [index, page] = key.split(':').map(Number)
        await displayPage(rendition, { index, page }, { currentIndex, report: false })
        currentIndex = index
        if (!active) return
        const location = readPageLocation(rendition)
        if (location?.start?.index === index && location.start.displayed.page === page) remember(key, snapshot(target, documents))
        await painted()
      }
    }).catch(() => undefined)
    return () => { active = false }
  }, [view, neighborKeys, layout, revision])

  function card(key: string, images: Snapshot) {
    const leftIndex = leftKeys.indexOf(key)
    const rightIndex = rightKeys.indexOf(key)
    const centered = key === centerKey
    if (!centered && leftIndex < 0 && rightIndex < 0) return null
    const position = centered ? 0 : leftIndex >= 0 ? -leftIndex - 1 : rightIndex + 1
    // Keep the following page mounted so it can become the next neighbor
    // without starting a new iframe load on the next gesture.
    if (Math.abs(position) > 2) return null
    const prefix = Math.abs(position) === 1 ? '' : Math.abs(position) === 2 ? 'ahead-' : 'far-'
    const side = centered ? 'center' : prefix + (position < 0 ? 'left' : 'right')
    const forward = key === nextKeys[0]
    const label = centered ? 'Voltar à leitura em tela cheia' : forward ? 'Prévia da próxima página' : 'Prévia da página anterior'
    const style = { ...paperStyle, '--preview-x': `${position * 76}%` } as CSSProperties
    return <div key={key} className={`reader-preview-card reader-preview-${side}`} style={style}>
      <div className="reader-preview-content" aria-hidden="true" inert style={{ width: images.width, height: images.height }}>
        {images.frames.map((frame, index) => <PreviewFrame key={index} frame={frame} width={images.width} highlights={highlights}/>)}
      </div>
      {Math.abs(position) <= 1 && <button type="button" className="reader-preview-touch" aria-label={label} onClick={() => {
        if (ignoreClick.current) return
        if (centered) dismiss()
        else turn(forward)
      }}/>}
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
      if (!track.querySelector('.reader-preview-center iframe[data-preview-ready=true]')) return
      start.dragging = true
      ignoreClick.current = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    const available = track.querySelector(`.reader-preview-${dx > 0 ? 'left' : 'right'} iframe[data-preview-ready=true]`)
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
    <div ref={stage} className="reader-preview-renderer" style={{ width, height }} aria-hidden="true" inert/>
    <div ref={trackRef} className="reader-preview-track">
      {/* Keep insertion order so changing positions never detaches and reloads an iframe. */}
      {[...cards].map(([key, image]) => card(key, image))}
    </div>
  </div>
}
