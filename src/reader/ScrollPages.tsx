import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { paint, type PageCache } from './era'
import type { MarkIndex, MarkRect } from './highlights'
import { MarkLayer } from './MarkLayer'

export type ScrollControl = {
  /** Scrolls about one screen down (forward) or up. */
  step: (forward: boolean) => void
  /** Makes the page under a point the current one, without moving anything. */
  focusAt: (clientY: number) => void
  /** The box of the current page. */
  frame: () => HTMLElement | null
}

type Props = {
  cache: PageCache
  total: number
  columns: number
  /** Height of one page, in CSS pixels. */
  height: number
  /** The current page: the one in the middle of the screen. */
  page: number
  marks: MarkIndex | null
  /** Search hits on the current page. */
  found: MarkRect[]
  /** Scrolling stops while text is selected. */
  locked: boolean
  /** True while the finger is choosing text: it must not scroll the pages. */
  holding: () => boolean
  onPage: (page: number) => void
  /** Each half screen scrolled, for the attention reminder. */
  onMove: (step: number) => void
  control: Ref<ScrollControl>
}

/** The book's pages one under the other, as one long strip that scrolls
 * down. Only the pages near the screen are painted. */
export function ScrollPages({ cache, total, columns, height, page, marks, found, locked, holding, onPage, onMove, control }: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  const current = useRef<HTMLDivElement>(null)
  // The page this strip last reported. Any other page comes from a jump (the
  // index, the search, the bar) and is scrolled into view.
  const reported = useRef(-1)
  const shownHeight = useRef(0)
  const [top, setTop] = useState(0)
  const [view, setView] = useState(0)

  const pageAt = (y: number) => Math.min(total - 1, Math.max(0, Math.floor(y / height)))
  function report(next: number, sync = false) {
    if (next === reported.current) return
    reported.current = next
    if (sync) flushSync(() => onPage(next))
    else onPage(next)
  }

  useImperativeHandle(control, () => ({
    step(forward) {
      const el = scroller.current
      if (el) el.scrollBy({ top: (forward ? 1 : -1) * el.clientHeight * 0.85, behavior: 'smooth' })
    },
    focusAt(clientY) {
      const el = scroller.current
      if (!el) return
      report(pageAt(clientY - el.getBoundingClientRect().top + el.scrollTop), true)
    },
    frame: () => current.current,
  }))

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (page !== reported.current || height !== shownHeight.current) {
      // A new page height keeps the place inside the page.
      const within = shownHeight.current && reported.current === page ? (el.scrollTop - page * shownHeight.current) / shownHeight.current : 0
      el.scrollTop = (page + Math.min(1, Math.max(0, within))) * height
      reported.current = page
      shownHeight.current = height
    }
    setTop(el.scrollTop)
    setView(el.clientHeight)
  }, [page, height])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    // A long press that selects text: the finger then moves the selection.
    const touchMove = (event: TouchEvent) => { if (holding()) event.preventDefault() }
    el.addEventListener('touchmove', touchMove, { passive: false })
    return () => el.removeEventListener('touchmove', touchMove)
  }, [holding])

  function scrolled() {
    const el = scroller.current
    if (!el) return
    setTop(el.scrollTop)
    setView(el.clientHeight)
    onMove(Math.floor(el.scrollTop / Math.max(1, el.clientHeight / 2)))
    report(pageAt(el.scrollTop + el.clientHeight / 2))
  }

  const first = Math.max(0, Math.floor((top - view) / height))
  const last = Math.min(total - 1, Math.floor((top + 2 * view) / height))
  const shown: number[] = []
  for (let i = first; i <= last; i++) shown.push(i)
  if (!shown.includes(page)) shown.push(page)

  return <div ref={scroller} className="reader-scroll" data-locked={locked || undefined} onScroll={scrolled}>
    <div className="reader-scroll-strip" style={{ height: total * height }}>
      {shown.map(i => <div key={i} ref={i === page ? current : undefined} className="reader-scroll-page" style={{ top: i * height, height }}>
        <ScrollPage cache={cache} page={i} marks={marks} columns={columns} found={i === page ? found : null}/>
      </div>)}
    </div>
  </div>
}

function ScrollPage({ cache, page, marks, columns, found }: { cache: PageCache; page: number; marks: MarkIndex | null; columns: number; found: MarkRect[] | null }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [rects, setRects] = useState<MarkRect[]>([])
  useEffect(() => {
    let active = true
    void cache.get(page).then(bitmap => { if (active && canvas.current) paint(canvas.current, bitmap) }, () => undefined)
    return () => { active = false }
  }, [cache, page])
  useEffect(() => {
    let active = true
    setRects([])
    if (marks) void marks.rects(page, columns).then(next => { if (active) setRects(next) }, () => undefined)
    return () => { active = false }
  }, [marks, page, columns])
  return <>
    <canvas ref={canvas}/>
    <MarkLayer rects={found ? [...rects, ...found] : rects}/>
  </>
}
