import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Appearance } from './Appearance'
import { Ribbon } from './Ribbon'
import { Search } from './Search'
import { defaults, type Preferences } from './engine'
import {
  PageCache, configHash, decodePosition, encodePosition, era, isLegacyCfi, layoutFor, pageOfRatio, paint, ratioOf, withSections,
  type Chapter as OutlineItem, type Layout, type Link, type PageText, type Position, type SearchHit,
} from './era'
import { loadPreferences, savePreferences, searchWeb } from './preferences'
import { listenToPage } from './gestures'
import { setLandscape, setNativeSelectionMenu, setReaderFullscreen, widgetsAvailable } from '../library/android'
import { PageSlider } from './PageSlider'
import { PagePreviews, resetPreviewMotion, slidePreviews } from './PagePreviews'
import { CurlTurn, type TurnPictures } from './pageCurl'
import { ReaderIndex, chaptersFrom } from './ReaderIndex'
import { addReadingItem, listReadingItems, removeReadingItem, type ReadingItem } from './readingItems'
import { MarkIndex, marksOf, type MarkRect } from './highlights'
import { MarkLayer } from './MarkLayer'
import { BookPortal, exitTime } from './BookPortal'
import { SelectionMenu } from './SelectionMenu'
import { TranslationCard, type TranslationState } from './TranslationCard'
import { translate } from './translate'
import { bindPageSelection, boxesOf, locate, type PageSelection } from './selection'
import { bindPageZoom } from './pageZoom'
import { useReadingSession } from './readingSession'
import { useKeepAwake } from './keepAwake'
import { GoalCountdown, useGoalTimerChoice } from './GoalCountdown'
import { FocusNudgeLayer } from './FocusNudge'
import { ScrollPages, type ScrollControl } from './ScrollPages'
import { isDesktop } from '../platform'
import { t, tm } from "../i18n/index.ts";
import './reader.css'

export type ReaderProps = {
  bookId: string
  title: string
  initialCfi: string | null
  onPosition: (position: string) => void
  onProgress?: (percent: number) => void
  onClose: () => void
  onCreatePreset?: () => void
  /** Opens Configurações over the book (the toolbar's button). */
  onOpenSettings?: () => void
  appearanceSettingsOpen?: boolean
  /** A PDF: fixed pages, so only colors and the layout apply. */
  pdf?: boolean
}

/** The open book in one layout. Changing fonts, sizes or the screen makes a
 * new session; the reading position carries over through its XPointer. */
// `epoch` is the layout request that opened this session in the engine.
// `requested` is the layout asked for; `layout` is the one the engine took (a
// scrolled PDF chooses its own page height).
type Session = { layout: Layout; requested: Layout; hash: number; pages: number; cache: PageCache; outline: OutlineItem[]; epoch: number }
type SeekDraft = { page: number; origin: { page: number; total: number } }

const searchColor = '#70c7f2'

/** Windows: how close to the top or the bottom of the window (px) the mouse
 * must move to bring the bars: the Aparência bar and the title bar above,
 * the footer with the progress bar below. */
const EDGE_TOP = 120
const EDGE_BOTTOM = 100
/** Windows: how long the bars stay after the mouse leaves them for the page. */
const LEAVE_MS = 1200

export default function Reader({ bookId, title, initialCfi, onPosition, onProgress, onClose, onCreatePreset, onOpenSettings, appearanceSettingsOpen = false, pdf = false }: ReaderProps) {
  const host = useRef<HTMLDivElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const previewTrack = useRef<HTMLDivElement>(null)
  const curlCanvas = useRef<HTMLCanvasElement>(null)
  const curl = useRef<CurlTurn | null>(null)
  // The page last painted into the reading canvas.
  const painted = useRef<{ session: Session; page: number } | null>(null)
  const interactions = useRef<{
    tap: (fraction: number) => void; swipe: (towardRight: boolean) => void; drag: (offset: number | null) => void
    go: (page: number) => void
  } | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [page, setPage] = useState(0)
  const [selection, setSelection] = useState<(PageSelection & { page: number; clear: () => void }) | null>(null)
  // The finger still on the page, choosing the text: the menu comes after.
  const [selectionDragging, setSelectionDragging] = useState(false)
  // The selected passage translated, in a window over the page.
  const [translation, setTranslation] = useState<TranslationState | null>(null)
  const translating = useRef(0)
  function translateSelection(original: string) {
    const request = ++translating.current
    setTranslation({ original, state: 'loading' })
    translate(original).then(
      result => { if (translating.current === request) setTranslation({ original, state: 'done', result }) },
      cause => { if (translating.current === request) setTranslation({ original, state: 'error', message: cause instanceof Error ? cause.message : String(cause) }) })
  }
  function closeTranslation() { translating.current++; setTranslation(null) }
  const [prefs, setPrefs] = useState(defaults)
  const [panel, setPanel] = useState<'appearance' | 'search' | 'index' | null>(null)
  const [controls, showControls] = useState(false)
  const [goalTimer] = useGoalTimerChoice()
  // The book on its side, by the toolbar's button (Android). The app stays
  // upright otherwise, auto-rotate on or off; leaving the book stands it up.
  const [landscape, setLandscapeState] = useState(false)
  const turnSideways = () => { setLandscape(!landscape); setLandscapeState(!landscape) }
  useEffect(() => () => setLandscape(false), [])
  const [error, setError] = useState('')
  const [seekDraft, setSeekDraft] = useState<SeekDraft | null>(null)
  const [jumping, setJumping] = useState(false)
  const seekPreview = seekDraft?.page ?? null
  const scrubbing = seekDraft !== null
  const [items, setItems] = useState<ReadingItem[]>([])
  const [itemsReady, setItemsReady] = useState(false)
  const [itemsError, setItemsError] = useState('')
  const [savingItem, setSavingItem] = useState(false)
  const [notice, setNotice] = useState('')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [prefsReady, setPrefsReady] = useState(false)
  const [layoutPending, setLayoutPending] = useState(false)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [pageXPath, setPageXPath] = useState<string | null>(null)
  const [itemPages, setItemPages] = useState<Map<number, number>>(new Map())
  const [rects, setRects] = useState<MarkRect[]>([])
  const [searchRects, setSearchRects] = useState<MarkRect[]>([])
  // Where the reader was before a jump by the search or the slider (a page
  // of the engine), offered at the bottom to go back to or to stay.
  const [returnTo, setReturnTo] = useState<number | null>(null)
  const leftFrom = (from: number, to: number) => { if (to !== from) setReturnTo(kept => kept ?? from) }
  // Back there by other means: nothing left to offer.
  useEffect(() => { if (page === returnTo) setReturnTo(null) }, [page, returnTo])
  const [links, setLinks] = useState<Link[]>([])
  const selector = useRef<ReturnType<typeof bindPageSelection> | null>(null)
  const zoomer = useRef<ReturnType<typeof bindPageZoom> | null>(null)
  // The page zooms only in full screen, with nothing over it.
  const zoomAllowed = useRef<() => boolean>(() => false)
  const choosingColor = useRef(false)
  const lock = useRef(false)
  const seekRequest = useRef(0)
  // The text anchor of the page on screen: an XPointer once the book is
  // open, or the saved position before that.
  const anchor = useRef<{ xPath?: string; ratio: number; legacy?: string }>({ ratio: 0 })
  const latest = useRef({ onPosition, session, page })
  latest.current = { onPosition, session, page }
  const pageText = useRef<{ key: string; text: Promise<PageText> } | null>(null)
  const searchQuery = useRef('')

  // The engine counts spreads: with two columns, each of its pages shows two
  // of the reader's pages side by side. The count shown to the reader is in
  // single pages, as before.
  const columns = session?.layout.columns ?? 1
  // Pages one under the other, scrolled (Aa › Leitura).
  const scrolling = !!session?.layout.scroll
  const scrollControl = useRef<ScrollControl>(null)
  const scrollingRef = useRef(scrolling)
  scrollingRef.current = scrolling
  // Moves through the strip, for the attention reminder.
  const [scrollStep, setScrollStep] = useState(0)
  const total = session?.pages ?? 0
  const atStart = page <= 0
  const atEnd = !!session && page + 1 >= total
  const marks = useMemo(() => session ? new MarkIndex(bookId, marksOf(items)) : null, [bookId, session, items])
  const markers = useMemo(() => items.filter(item => !item.excerpt), [items])
  const currentMarker = markers.find(item => {
    return itemPages.get(item.id) === page
  })
  const fakeLook = useMemo(() => ({ ink: prefs.ink, family: prefs.family, size: prefs.size, leading: prefs.leading,
    justify: prefs.alignment === 'justify' || prefs.alignment === 'original', columns }), [prefs.ink, prefs.family, prefs.size, prefs.leading, prefs.alignment, columns])
  // A PDF page brings its own margins (cut to the text by the engine).
  // In a wide window (Windows) the margins grow to keep lines readable.
  const sideMargin = prefs.margins && !pdf ? prefs.horizontalMargin : 0
  const paperStyle = { backgroundColor: prefs.paper, padding: `16px ${sideMargin}px` }
  const previewing = !layoutPending && controls && panel !== 'appearance' && !!session && !!size && !scrolling
  const seekPosition = session ? { page: page * columns + 1, total: total * columns } : null
  const sliderPosition = seekDraft?.origin ?? seekPosition
  const progress = session && (atEnd ? 100 : Math.min(99, Math.round(100 * page / total)))
  const chapters = useMemo(() => session ? chaptersFrom(session.outline) : [], [session])

  useEffect(() => {
    setReaderFullscreen(true)
    return () => { setReaderFullscreen(false); void era.close(bookId).catch(() => undefined) }
  }, [bookId])
  useEffect(() => {
    setNativeSelectionMenu(appearanceSettingsOpen || !!panel)
    return () => setNativeSelectionMenu(true)
  }, [appearanceSettingsOpen, panel])
  useEffect(() => {
    if (typeof progress === 'number' && !scrubbing) onProgress?.(progress)
  }, [progress, onProgress, scrubbing])
  // Time reading and pages turned, for the statistics (not while dragging
  // the slider through the book).
  const sessionTracker = useReadingSession(bookId, session && ready && !scrubbing ? { page, total, columns } : null)
  // The screen stays on while reading, if so chosen in Configurações.
  useKeepAwake(page)
  useEffect(() => {
    let active = true
    listReadingItems(bookId).then(value => {
      if (active) { setItems(value); setItemsReady(true) }
    }).catch(cause => { if (active) setItemsError(String(cause)) })
    return () => { active = false }
  }, [bookId])
  // The opening screen stays a moment after the first page is ready, to play
  // its way into the book (BookPortal's leaving animation lasts 0.8 s).
  const [portalGone, setPortalGone] = useState(false)
  useEffect(() => {
    if (!ready) { setPortalGone(false); return }
    const timer = window.setTimeout(() => setPortalGone(true), exitTime + 350)
    return () => window.clearTimeout(timer)
  }, [ready])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 1600)
    return () => window.clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (appearanceSettingsOpen) return
    let active = true
    loadPreferences().then(value => { if (active) setPrefs(value) })
      .catch(cause => { if (active) setError(t("Falha ao carregar a aparência. {0}", String(cause))) })
      .finally(() => { if (active) setPrefsReady(true) })
    return () => { active = false }
  }, [appearanceSettingsOpen])

  // The saved position, read once when the reader mounts.
  useEffect(() => {
    const saved = decodePosition(initialCfi)
    if (saved) anchor.current = { xPath: saved.xPath, ratio: saved.ratio }
    else if (isLegacyCfi(initialCfi)) anchor.current = { ratio: 0, legacy: initialCfi! }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Pages are painted at the size of the page area.
  useEffect(() => {
    const target = host.current
    if (!target) return
    const measure = () => {
      const width = target.clientWidth
      const height = target.clientHeight
      if (width > 0 && height > 0) setSize(current => current?.width === width && current.height === height ? current : { width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(target)
    return () => observer.disconnect()
  }, [])

  // Open the book in the engine, and lay it out again whenever the page size
  // or the typography changes. The page that holds the anchor is shown after.
  const layoutRequest = useRef(0)
  // The layout request the engine holds now. Page numbers from a session whose
  // epoch differs belong to another layout and must not be sent to the engine.
  const engineLayout = useRef(0)
  // The page a new layout opened on, and the anchor that led there. Until the
  // reader leaves that page, the anchor stays as it was: replacing it with the
  // start of the page would move it back a little on every change of font or
  // size, as ReadEra avoids by keeping its position until the page turns.
  const landing = useRef<{ epoch: number; page: number; xPath: string } | null>(null)
  useEffect(() => {
    if (!prefsReady || !size) return
    const layout = layoutFor(size.width, size.height, prefs)
    const hash = configHash(layout)
    const current = latest.current.session
    if (current && JSON.stringify(current.requested) === JSON.stringify(layout)) return
    const request = ++layoutRequest.current
    const isCurrent = () => request === layoutRequest.current
    // The page area settles a few pixels narrower right after the reader
    // mounts (about 30 ms on the phone). Starting at once paginated the whole
    // book twice; a short wait on the first layout lets that change cancel it.
    const timer = window.setTimeout(async () => {
      if (!isCurrent()) return
      setLayoutPending(true)
      engineLayout.current = request
      try {
        const opened = await era.open(bookId, layout)
        const { pages } = opened
        const taken = { ...layout, height: opened.height ?? layout.height }
        if (!isCurrent()) return
        let target = 0
        let kept: string | null = null
        const saved = anchor.current
        if (current && current.hash === hash) target = latest.current.page
        else if (saved.xPath) {
          const [found] = await era.pagesOf(bookId, [saved.xPath])
          target = found >= 0 ? found : pageOfRatio(saved.ratio, pages)
          if (found >= 0) kept = saved.xPath
          else setNotice(t("A posição salva foi recuperada pela proporção do livro."))
        } else if (saved.legacy) {
          target = pageOfRatio(await era.legacyRatio(bookId, saved.legacy).catch(() => 0), pages)
        }
        const outline = current && current.hash === hash ? current.outline : await era.outline(bookId).then(found => withSections(bookId, found).catch(() => found)).catch(() => [])
        if (!isCurrent()) return
        current?.cache.clear()
        const cache = new PageCache(bookId, taken, hash)
        const shown = Math.min(pages - 1, Math.max(0, target))
        await cache.get(shown)
        if (!isCurrent()) return
        pageText.current = null
        selector.current?.clear()
        setSearchRects([])
        landing.current = kept ? { epoch: request, page: shown, xPath: kept } : null
        setSession({ layout: taken, requested: layout, hash, pages, cache, outline, epoch: request })
        setReturnTo(null)
        setPage(shown)
      } catch (cause) {
        if (isCurrent()) setError(t("Falha ao abrir o livro. {0}", String(cause)))
      } finally {
        if (isCurrent()) setLayoutPending(false)
      }
    }, current ? 80 : 50)
    return () => window.clearTimeout(timer)
  }, [bookId, prefs, prefsReady, size])

  // Paint the page and remember where it starts.
  useEffect(() => {
    if (!session) return
    let active = true
    void session.cache.get(page).then(bitmap => {
      if (!active || !canvas.current) return
      paint(canvas.current, bitmap)
      painted.current = { session, page }
      setReady(true)
    }, cause => { if (active) setError(t("Falha ao desenhar a página. {0}", String(cause))) })
    // A quick change of size or font can open the next layout before this
    // reply; the XPointer would then come from another layout and pull the
    // saved position back. Only a reply for the layout on screen is kept.
    const sameLayout = () => engineLayout.current === session.epoch
    const kept = landing.current?.epoch === session.epoch && landing.current.page === page ? landing.current.xPath : null
    if (!kept) landing.current = null
    if (sameLayout()) void era.pageXPath(bookId, page).then(xPath => {
      if (!active || !sameLayout()) return
      const position: Position = { xPath: kept ?? xPath, page, pagesCount: session.pages, ratio: ratioOf(page, session.pages), configHash: session.hash, version: 2 }
      anchor.current = { xPath: position.xPath, ratio: position.ratio }
      setPageXPath(xPath)
      latest.current.onPosition(encodePosition(position))
    }, () => undefined)
    void era.links(bookId, page).then(found => { if (active) setLinks(found) }, () => { if (active) setLinks([]) })
    selector.current?.clear()
    return () => { active = false }
  }, [bookId, session, page])

  useEffect(() => {
    if (!marks) return
    let active = true
    setRects([])
    void marks.rects(page, columns).then(next => { if (active) setRects(next) }, () => undefined)
    return () => { active = false }
  }, [marks, page, columns])

  // Pages of the saved markers, to light the pin when one is on screen.
  useEffect(() => {
    if (!session || !markers.length) { setItemPages(new Map()); return }
    let active = true
    const positions = markers.map(item => decodePosition(item.cfi)?.xPath ?? '')
    void era.pagesOf(bookId, positions).then(pages => {
      if (active) setItemPages(new Map(markers.map((item, i) => [item.id, pages[i]])))
    }, () => undefined)
    return () => { active = false }
  }, [bookId, session, markers])

  // Notes saved by the previous reader carry EPUB CFIs. Move each one to the
  // engine's XPointers once: a quote is found again by its text near the
  // page its old position points to.
  const migrating = useRef(false)
  useEffect(() => {
    const legacy = items.filter(item => isLegacyCfi(item.cfi))
    if (!session || !legacy.length || migrating.current) return
    migrating.current = true
    void (async () => {
      for (const item of legacy) {
        try {
          const near = pageOfRatio(await era.legacyRatio(bookId, item.cfi), session.pages)
          let xPath = await era.pageXPath(bookId, near)
          let xPathEnd: string | undefined
          if (item.excerpt) {
            const quote = item.excerpt.replace(/\s+/g, ' ').trim()
            const hits = await era.search(bookId, quote.slice(0, 60), Math.max(0, near - 4), Math.min(session.pages - 1, near + 4))
            const hit = hits.sort((a, b) => Math.abs(a.page - near) - Math.abs(b.page - near))[0]
            if (!hit) continue
            // Find both ends among the characters of the pages the quote spans.
            const head = locate(boxesOf(await era.pageText(bookId, hit.page)), quote.slice(0, 60))
            if (!head) continue
            xPath = await era.xpathAt(bookId, hit.page, head[0], false)
            xPathEnd = undefined
            for (let shown = hit.page; shown < Math.min(session.pages, hit.page + 3) && !xPathEnd; shown++) {
              const tail = locate(boxesOf(await era.pageText(bookId, shown)), quote.slice(-40))
              if (tail) xPathEnd = await era.xpathAt(bookId, shown, tail[1], true)
            }
            if (!xPathEnd) continue
          }
          const page = (await era.pagesOf(bookId, [xPath]))[0]
          const position: Position = { xPath, xPathEnd, page, pagesCount: session.pages, ratio: ratioOf(page, session.pages), configHash: session.hash, version: 2 }
          await addReadingItem(bookId, encodePosition(position), item.label, item.excerpt, item.color)
          await removeReadingItem(bookId, item.id)
        } catch { /* Keep the old note; it stays listed and can be removed. */ }
      }
      setItems(await listReadingItems(bookId))
    })().finally(() => { migrating.current = false })
  }, [bookId, session, items])

  // Selection, page gestures and links share the page surface.
  useEffect(() => {
    const surface = surfaceRef.current
    const target = host.current
    if (!surface || !target) return
    // Bound first: while the page is zoomed it keeps the pointers to itself.
    const zoom = bindPageZoom(surface, target, {
      enabled: () => zoomAllowed.current(),
      change: zoomed => { if (zoomed) selector.current?.clear() },
    })
    zoomer.current = zoom
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const pageBox = () => (scrollingRef.current && scrollControl.current?.frame()) || target
    const controller = bindPageSelection(surface, pageBox, async (_x, y) => {
      if (scrollingRef.current) {
        // The page under the finger becomes the current one, for its text.
        scrollControl.current?.focusAt(y)
        await nextFrame()
        await nextFrame()
      }
      const { session: current, page: shown } = latest.current
      if (!current) return Promise.resolve(null)
      const key = current.hash + ':' + shown
      if (pageText.current?.key !== key) pageText.current = { key, text: era.pageText(bookId, shown) }
      return pageText.current.text.catch(() => null)
    }, next => {
      if (choosingColor.current) return
      const shown = latest.current.page
      setSelection(next && { ...next, page: shown, clear: () => controller.clear() })
    }, setSelectionDragging)
    selector.current = controller
    const tap = (fraction: number) => interactions.current?.tap(fraction)
    const swipe = (forward: boolean) => interactions.current?.swipe(forward)
    const drag = (offset: number | null) => interactions.current?.drag(offset)
    const disconnect = listenToPage(surface, surface, tap, swipe, drag, () => controller.active())
    function follow(event: MouseEvent) {
      const area = pageBox().getBoundingClientRect()
      const x = (event.clientX - area.left) / area.width
      const y = (event.clientY - area.top) / area.height
      const link = linksRef.current.find(l => x >= l.left && x <= l.right && y >= l.top && y <= l.bottom)
      if (!link || controller.active()) return
      event.preventDefault()
      interactions.current?.go(link.page)
    }
    surface.addEventListener('click', follow, true)
    return () => {
      surface.removeEventListener('click', follow, true)
      disconnect()
      controller.destroy()
      selector.current = null
      zoom.destroy()
      zoomer.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId])
  const linksRef = useRef<Link[]>([])
  linksRef.current = links
  useEffect(() => { selector.current?.redraw() }, [size, session])
  zoomAllowed.current = () => ready && !layoutPending && !controls && !panel && !selection && !lock.current && !scrolling
  const holdingText = useCallback(() => selector.current?.active() ?? false, [])
  // Another page, layout or the menus bring the page back to its size.
  useEffect(() => { zoomer.current?.reset() }, [page, session, size, controls, panel])

  async function show(target: number) {
    if (!session) return
    const next = Math.min(total - 1, Math.max(0, target))
    await session.cache.get(next)
    setPage(next)
  }

  useEffect(() => () => { curl.current?.dispose(); curl.current = null }, [])
  function curlTurn() {
    if (!curl.current && curlCanvas.current) curl.current = new CurlTurn(curlCanvas.current)
    return curl.current
  }
  /** The reading area as it looks on `target`, for the page turn. */
  async function picture(target: number) {
    const area = curlCanvas.current?.parentElement?.getBoundingClientRect()
    const box = host.current?.getBoundingClientRect()
    if (!session || !area || !box) throw new Error(t("Página indisponível"))
    const [bitmap, found] = await Promise.all([session.cache.get(target),
      marks ? marks.rects(target, columns).catch(() => []) : Promise.resolve([])])
    const scale = devicePixelRatio
    const result = document.createElement('canvas')
    result.width = Math.round(area.width * scale)
    result.height = Math.round(area.height * scale)
    const context = result.getContext('2d', { alpha: false })!
    context.fillStyle = prefs.paper
    context.fillRect(0, 0, result.width, result.height)
    const x = (box.left - area.left) * scale, y = (box.top - area.top) * scale
    const width = box.width * scale, height = box.height * scale
    context.drawImage(bitmap, x, y, width, height)
    context.globalCompositeOperation = 'multiply'
    for (const rect of target === page ? [...found, ...searchRects] : found) {
      context.fillStyle = rect.color + '8c'
      context.fillRect(x + rect.left * width, y + rect.top * height, (rect.right - rect.left) * width, (rect.bottom - rect.top) * height)
    }
    return result
  }
  function turnPictures(forward: boolean): TurnPictures {
    const earlier = forward ? page : page - 1
    return { earlier: () => picture(earlier), later: () => picture(earlier + 1), spread: columns === 2, paper: prefs.paper }
  }
  /** Waits for the reading canvas to show `target`, then drops the turn. */
  async function settleCurl(target: number) {
    const end = performance.now() + 400
    while (performance.now() < end && painted.current?.page !== target) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    }
    curl.current?.hide()
  }

  async function turn(forward: boolean) {
    if (scrolling) {
      if (ready && !layoutPending && !selection) scrollControl.current?.step(forward)
      return
    }
    if (!ready || layoutPending || !session || lock.current || selection || (forward ? atEnd : atStart)) return
    lock.current = true
    setBusy(true)
    // The page turn pictures the page at its own size.
    zoomer.current?.reset()
    const track = previewing ? previewTrack.current : null
    const curling = !previewing ? curlTurn() : null
    const next = page + (forward ? 1 : -1)
    let movement: Promise<void> | undefined
    const move = () => { movement ??= show(next) }
    try {
      if (track) {
        await slidePreviews(track, forward !== rtl, move)
        if (previewTrack.current !== track || track.parentElement?.inert) return
      } else if (curling) {
        await curling.finish(forward, turnPictures(forward), move)
      }
      move()
      await movement
      if (curling) await settleCurl(next)
    } catch (cause) {
      if (track) resetPreviewMotion(track)
      curling?.hide()
      setError(String(cause))
    }
    finally { lock.current = false; setBusy(false) }
  }
  const turnRef = useRef(turn)
  turnRef.current = turn
  async function goTo(target: number) {
    if (!session || lock.current || selection) return
    lock.current = true
    setBusy(true)
    try {
      await show(target)
      setPanel(null)
    } catch (cause) { setPanel(null); setError(String(cause)) }
    finally { lock.current = false; setBusy(false) }
  }
  async function openItem(item: ReadingItem) {
    if (!session) return
    try {
      const saved = decodePosition(item.cfi)
      const [found] = saved ? await era.pagesOf(bookId, [saved.xPath]) : [-1]
      const target = found >= 0 ? found : saved ? pageOfRatio(saved.ratio, total)
        : pageOfRatio(await era.legacyRatio(bookId, item.cfi), total)
      await goTo(target)
    } catch (cause) { setItemsError(String(cause)) }
  }
  async function showSearchHit(hit: SearchHit | null) {
    if (!hit) { setSearchRects([]); return }
    const from = latest.current.page
    await show(hit.page)
    leftFrom(from, hit.page)
    const raw = await era.searchBoxes(bookId, hit.page, searchQuery.current).catch(() => [])
    const boxes: MarkRect[] = []
    for (let i = 0; i + 3 < raw.length; i += 4) boxes.push({ left: raw[i], top: raw[i + 1], right: raw[i + 2], bottom: raw[i + 3], color: searchColor })
    setSearchRects(boxes)
  }
  async function seek(pageNumber: number, commit: boolean) {
    if (!session || !seekPosition || lock.current || layoutPending || selection) return
    const draft = seekDraft ?? { origin: seekPosition, page: pageNumber }
    if (!commit) {
      setSeekDraft({ ...draft, page: pageNumber })
      return
    }
    if (pageNumber === draft.origin.page) {
      setSeekDraft(null)
      return
    }
    const request = ++seekRequest.current
    lock.current = true
    setJumping(true)
    setSeekDraft({ ...draft, page: pageNumber })
    try {
      const from = page, to = Math.floor((pageNumber - 1) / columns)
      await show(to)
      leftFrom(from, to)
      // Let the strip finish scrolling to the page, then keep the menu
      // painted while the destination's preview gets ready.
      const scrolled = performance.now() + 3000
      while (seekRequest.current === request && performance.now() < scrolled && previewTrack.current?.dataset.scrolling) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      }
      const end = performance.now() + 850
      do {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      } while (seekRequest.current === request && performance.now() < end &&
        !previewTrack.current?.querySelector('.reader-preview-center canvas[data-preview-ready=true]'))
    } catch (cause) {
      if (seekRequest.current === request) setError(String(cause))
    } finally {
      if (seekRequest.current === request) {
        lock.current = false
        setJumping(false)
        setSeekDraft(null)
      }
    }
  }
  async function changeItem(operation: (id: string) => Promise<void>) {
    if (savingItem) return false
    setSavingItem(true)
    setItemsError('')
    try {
      await operation(bookId)
      setItems(await listReadingItems(bookId))
      return true
    } catch (cause) { setItemsError(String(cause)); setNotice(String(cause)); return false }
    finally { setSavingItem(false) }
  }
  function itemLabel(includePage = false) {
    // Labels name the book's own entries, as before; "Capítulo N" alone says little.
    const chapter = session?.outline.filter(item => !item.generated && item.page <= page).at(-1)
    const suffix = includePage ? t(" · Página {0}", page * columns + 1) : ''
    return Array.from(chapter?.title.trim() || title || t("Livro")).slice(0, 250 - suffix.length).join('') + suffix
  }
  async function saveQuote(color: string) {
    if (!selection || !session) return
    const current = selection
    const saved = await changeItem(async id => {
      const [xPath, xPathEnd] = await Promise.all([
        era.xpathAt(id, current.page, current.start, false), era.xpathAt(id, current.page, current.end, true),
      ])
      const position: Position = { xPath, xPathEnd, page: current.page, pagesCount: total, ratio: ratioOf(current.page, total), configHash: session.hash, version: 2 }
      await addReadingItem(id, encodePosition(position), itemLabel(), current.text, color)
    })
    if (saved) {
      current.clear()
      setSelection(null)
      setNotice(t("Citação salva"))
    }
  }
  async function toggleMarker() {
    if (!session || !pageXPath) return
    const position: Position = { xPath: pageXPath, page, pagesCount: total, ratio: ratioOf(page, total), configHash: session.hash, version: 2 }
    const marker = currentMarker
    const saved = await changeItem(id => marker ? removeReadingItem(id, marker.id)
      : addReadingItem(id, encodePosition(position), itemLabel(true), ''))
    if (saved) setNotice(marker ? t("Marcador removido") : t("Página marcada"))
  }
  // The engine lays out right-to-left text itself; pages always advance to the right.
  const rtl = false
  interactions.current = {
    go(target) { void goTo(target) },
    tap(fraction) {
      if (!ready || layoutPending || lock.current || selection) return
      if (panel) { setPanel(null); showControls(false); return }
      if (controls) { showControls(false); return }
      if (fraction <= 0.27 || fraction >= 0.73) void turn((fraction >= 0.73) !== rtl)
      else showControls(true)
    },
    swipe(forward) {
      if (panel || scrolling) return
      void turn(forward)
    },
    drag(offset) {
      if (scrolling) return
      const curling = curlTurn()
      if (!ready || layoutPending || !session || !curling || lock.current || controls || panel) return
      if (offset === null) { void curling.cancel(); return }
      const forward = (offset < 0) !== rtl
      if (selection || (forward ? atEnd : atStart)) return
      curling.follow(forward, offset, turnPictures(forward))
    },
  }
  const previewReady = useCallback(() => setReady(true), [])
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (!ready || layoutPending || appearanceSettingsOpen || (jumping && !(event.target as Element | null)?.closest?.('input[type=range]'))) return
      if (document.querySelector('.app-picker[open], .reader-index[open], .reader-appearance[open]')) return
      if (event.key.startsWith('Arrow') && (event.target as Element | null)?.closest?.('input,textarea,[contenteditable]')) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setPanel('search')
      } else if (event.key === 'Escape') {
        if (zoomer.current?.zoomed()) zoomer.current.reset(true)
        else if (translation) closeTranslation()
        else if (selection) { selection.clear(); setSelection(null) }
        else if (panel) setPanel(null)
        else showControls(current => !current)
      }
      else if (!panel && !selection && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
        event.preventDefault()
        void turn((event.key === 'ArrowRight') !== rtl)
      }
      // Windows: the keys of a book reader on the PC.
      else if (isDesktop && !panel && !selection && !(event.target as Element | null)?.closest?.('input,textarea,select,button,[contenteditable]')) {
        const forward = ["PageDown", "ArrowDown", ' '].includes(event.key) && !(event.key === ' ' && event.shiftKey)
        const back = ["PageUp", "ArrowUp"].includes(event.key) || (event.key === ' ' && event.shiftKey)
        if (forward || back) {
          event.preventDefault()
          void turn(forward)
        } else if ((event.key === 'Home' || event.key === 'End') && session) {
          event.preventDefault()
          void goTo(event.key === 'Home' ? 0 : total - 1)
        }
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  // Windows: the mouse wheel turns the page (Ctrl + wheel zooms, pageZoom.ts).
  // One turn per gesture: a trackpad sends many small steps.
  const wheelTurn = useRef({ at: 0, sum: 0 })
  useEffect(() => {
    const surface = surfaceRef.current
    if (!isDesktop || !surface) return
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || scrollingRef.current || zoomer.current?.zoomed()) return
      event.preventDefault()
      const state = wheelTurn.current
      const now = performance.now()
      if (now - state.at < 350) return
      state.sum = now - state.at > 600 ? event.deltaY : state.sum + event.deltaY
      if (Math.abs(state.sum) < 40) return
      state.at = now
      const forward = state.sum > 0
      state.sum = 0
      void turnRef.current(forward)
    }
    surface.addEventListener('wheel', wheel, { passive: false })
    return () => surface.removeEventListener('wheel', wheel)
  }, [])

  // Windows: Aparência as a toolbar on top of the book, with the bars. The
  // window has no frame while a book is open (main.tsx): its buttons are on
  // that toolbar, so the title bar goes with the bars and the page never moves.
  const ribbon = isDesktop
  // Windows: moving the mouse shows the bars (without the page previews,
  // which a click still opens), and a few seconds without moving it hide
  // them, and the pointer with them, unless an Aparência menu or list, a
  // panel or chosen text is open, or the mouse is on the toolbar.
  const [peek, setPeek] = useState(false)
  // Bars opened with a click: the wait hides only what lies over the page,
  // and the page stays as the click left it (pedido do Carlos).
  const [idle, setIdle] = useState(false)
  // The pointer hides after the same wait, apart from the bars: moving the
  // mouse over the page shows it again without bringing the bars.
  const [still, setStill] = useState(false)
  const bars = (controls || peek) && !idle
  const idleBusy = useRef(false)
  idleBusy.current = panel !== null || !!selection || scrubbing
  const barsShown = useRef(bars)
  barsShown.current = bars
  const idleWait = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (!ribbon) return
    // Two waits: the bars go 3 s after the mouse was last on them (or
    // LEAVE_MS after it left them for the page), the pointer 3 s after it
    // last moved anywhere.
    let barsTimer = 0
    let cursorTimer = 0
    let onBars = false
    let last = { x: -1, y: -1 }
    const busy = () => idleBusy.current || !!document.querySelector('.ribbon-menu, dialog[open], .reader-ribbon:hover')
    const wait = (ms = 3000) => {
      clearTimeout(barsTimer)
      barsTimer = window.setTimeout(() => {
        if (busy()) wait()
        else { setPeek(false); setIdle(true) }
      }, ms)
    }
    const waitCursor = () => {
      clearTimeout(cursorTimer)
      cursorTimer = window.setTimeout(() => {
        if (busy()) waitCursor()
        else setStill(true)
      }, 3000)
    }
    idleWait.current = () => { wait(); waitCursor() }
    const move = (event: MouseEvent) => {
      // Windows also sends a move when the page changes under a still mouse.
      if (Math.abs(event.screenX - last.x) + Math.abs(event.screenY - last.y) < 3) return
      last = { x: event.screenX, y: event.screenY }
      setStill(false)
      waitCursor()
      // Only the edges bring the bars: the top, where the back button is,
      // and the bottom, where the progress bar is (pedido do Carlos).
      const edge = event.clientY <= EDGE_TOP || event.clientY >= innerHeight - EDGE_BOTTOM
      const over = edge || (event.target instanceof Element && !!event.target.closest('.reader-ribbon, .reader-toolbar, .reader-footer, .ribbon-menu'))
      if (edge) {
        setPeek(true)
        setIdle(false)
      }
      if (over) wait()
      // Out of the bars and onto the page: they go a moment later (pedido do Carlos).
      else if (onBars && barsShown.current) wait(LEAVE_MS)
      onBars = over
    }
    const other = () => { if (barsShown.current) wait() }
    addEventListener('mousemove', move, true)
    const events = ['pointerdown', 'keydown', 'wheel'] as const
    events.forEach(name => addEventListener(name, other, true))
    return () => {
      clearTimeout(barsTimer)
      clearTimeout(cursorTimer)
      removeEventListener('mousemove', move, true)
      events.forEach(name => removeEventListener(name, other, true))
    }
  }, [ribbon])
  // Bars opened with a click hide after the same wait.
  useEffect(() => { if (ribbon && controls) { setIdle(false); idleWait.current() } }, [ribbon, controls])
  const changePrefs = (next: Preferences) => {
    setPrefs(next)
    void savePreferences(next).catch(cause => setError(t("Falha ao salvar a aparência. {0}", String(cause))))
  }
  return <main className={ribbon ? 'reader-shell reader-with-ribbon' : 'reader-shell'} data-idle={(ribbon && still && !bars) || undefined}>
    {ribbon && <div className="reader-ribbon" hidden={!bars}>
      {prefsReady && <Ribbon value={prefs} fixed={pdf} onCreatePreset={onCreatePreset} onChange={changePrefs}/>}
    </div>}
    <header className="reader-toolbar" hidden={!bars || panel === 'appearance'}>
      <button aria-label={t("Biblioteca")} disabled={seekPreview !== null} onClick={onClose}><ReaderIcon name="back"/></button><strong>{title || t("Leitor")}</strong>
      <button aria-label={t("Pesquisar")} aria-expanded={panel === 'search'} disabled={!session || seekPreview !== null} onClick={() => setPanel(panel === 'search' ? null : 'search')}><ReaderIcon name="search"/></button>
      {onOpenSettings && <button aria-label={t("Configurações")} disabled={seekPreview !== null} onClick={() => { setPanel(null); onOpenSettings() }}><ReaderIcon name="settings"/></button>}
      {!ribbon && <button aria-label={t("Aparência")} aria-expanded={panel === 'appearance'} disabled={!prefsReady || seekPreview !== null} onClick={() => setPanel('appearance')}><b aria-hidden="true">Aa</b></button>}
    </header>
    {/* Floating just below Aa, with the bars (Android). */}
    {widgetsAvailable() && <button className="reader-rotate" hidden={!controls || panel === 'appearance'}
      aria-label={landscape ? t("Voltar para a vertical") : t("Ler na horizontal")} aria-pressed={landscape}
      disabled={seekPreview !== null} onClick={turnSideways}><ReaderIcon name="rotate"/></button>}
    {panel === 'appearance' && <dialog className="book-sheet reader-appearance" aria-labelledby="reader-appearance-title"
      ref={el => { if (el && !el.open) el.showModal() }} onCancel={() => setPanel(null)}
      onClick={event => {
        if (event.target !== event.currentTarget) return
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom) return
        setPanel(null)
        showControls(false)
      }}>
      <div className="sheet-content">
        <header className="sheet-header"><h2 id="reader-appearance-title">{t("Aparência")}</h2>
          <button type="button" className="picker-close" aria-label={t("Fechar aparência")} onClick={() => setPanel(null)}>×</button>
        </header>
        <Appearance value={prefs} fixed={pdf} onCreatePreset={onCreatePreset && (() => { setPanel(null); onCreatePreset() })} onChange={changePrefs}/>
      </div>
    </dialog>}
    {panel === 'search' && session && <Search bookId={bookId} pages={total} onShow={(hit, query) => { searchQuery.current = query; return showSearchHit(hit) }} onClose={() => setPanel(null)} onSelect={() => {
      setPanel(null)
      showControls(false)
    }}/>}
    {session && <ReaderIndex open={panel === 'index'}
      chapters={panel !== 'index' ? [] : chapters}
      items={items}
      close={() => setPanel(null)} go={target => void goTo(Number(target))}
      openItem={item => void openItem(item)}
      remove={item => void changeItem(id => removeReadingItem(id, item.id))} saving={savingItem} error={itemsError}/>}
    {error && <div className="reader-error" role="alert">{tm(error)}</div>}
    {layoutPending && ready && panel !== 'appearance' && <div className="reader-opening" role="status">{t("Ajustando as páginas…")}</div>}
    {!portalGone && panel !== 'appearance' && <BookPortal paper={prefsReady ? prefs.paper : undefined} ink={prefsReady ? prefs.ink : undefined} leaving={ready} intro={false} title={title}
      status={layoutPending ? t("Preparando as páginas…") : t("Abrindo o livro…")} error={error} onBack={onClose}/>}
    <div className="reader-reading-area" inert={!ready || layoutPending} data-jumping={jumping || undefined}>
      <div ref={surfaceRef} className="reader-page" style={paperStyle} inert={previewing} data-scroll={scrolling || undefined}>
        <div className="reader-host" ref={host}>
          <canvas ref={canvas} className="reader-page-canvas" hidden={scrolling} aria-label={seekPosition ? t("Página {0} de {1}", seekPosition.page, seekPosition.total) : undefined} role="img"/>
          {!scrolling && <MarkLayer rects={[...rects, ...searchRects]}/>}
          {scrolling && session && size && <ScrollPages control={scrollControl} cache={session.cache} total={total} columns={columns}
            height={session.layout.height * size.width / session.layout.width} page={page} marks={marks} found={searchRects}
            locked={!!selection} holding={holdingText} onPage={setPage} onMove={setScrollStep}/>}
        </div>
      </div>
      {!layoutPending && session && size && <PagePreviews cache={session.cache} marks={marks} found={searchRects.length ? { page, rects: searchRects } : null} trackRef={previewTrack}
        current={page} total={total} columns={columns} width={size.width} height={size.height}
        opening={!ready} onReady={previewReady} busy={busy || panel !== null} visible={previewing}
        rtl={rtl} paperStyle={paperStyle} look={fakeLook} dismiss={() => { if (!lock.current && !scrubbing) showControls(false) }}
        turn={forward => void turn(forward)} swipe={right => interactions.current?.swipe(right === rtl)}
        seeking={seekDraft ? Math.min(total - 1, Math.floor((seekDraft.page - 1) / columns)) : null}/>}
      <canvas ref={curlCanvas} className="reader-curl" hidden aria-hidden="true"/>
      {((!bars && !controls) || panel === 'appearance') && seekPosition && <span className="reader-fullscreen-count" style={{ color: prefs.ink, backgroundColor: prefs.paper }}>
        {seekPosition.page} / {seekPosition.total}
      </span>}
      <FocusNudgeLayer page={scrolling ? scrollStep : page} paper={prefs.paper}
        onShowing={showing => { if (showing) sessionTracker.current?.pause(); else sessionTracker.current?.resume() }}
reading={ready && !layoutPending && !!session && !controls && !panel && !selection && !scrubbing && !jumping && !error}/>
      {seekPosition && <GoalCountdown tracker={sessionTracker} ink={prefs.ink} paper={prefs.paper} timer={((!bars && !controls) || panel === 'appearance') && goalTimer}/>}
    </div>
    {returnTo !== null && session && returnTo < total && !scrubbing && panel === null && !selection &&
      <div className="reader-return" data-raised={controls || undefined} role="group" aria-label={t("Última posição")}>
        <button disabled={busy} onClick={() => { const target = returnTo; setReturnTo(null); void goTo(target) }}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>
          
          {t("Voltar à página {0}", returnTo * columns + 1)}
        </button>
        <button onClick={() => setReturnTo(null)}>{t("Ficar aqui")}</button>
      </div>}
    {notice && <p className="reader-notice" role="status">{tm(notice)}</p>}
    {selection && !selectionDragging && <SelectionMenu text={selection.text} disabled={!itemsReady || savingItem} error={itemsError}
      copy={() => { void navigator.clipboard.writeText(selection.text).then(() => setNotice(t("Texto copiado"))).catch(cause => setError(String(cause))) }}
      search={() => { void searchWeb(selection.text).catch(cause => setError(String(cause))) }}
      translate={() => translateSelection(selection.text)}
      mark={color => void saveQuote(color)}
      colorOpen={() => { choosingColor.current = true }}
      colorClose={() => { choosingColor.current = false }}/>}
    {translation && <TranslationCard value={translation} close={closeTranslation} retry={() => translateSelection(translation.original)}
      copy={text => { void navigator.clipboard.writeText(text).then(() => setNotice(t("Tradução copiada"))).catch(cause => setError(String(cause))) }}/>}
    <footer className="reader-footer" hidden={!bars || panel === 'appearance'}>
      <button aria-label={t("Página anterior")} disabled={!session || busy || seekPreview !== null || atStart} onClick={() => void turn(false)}><ReaderIcon name={rtl ? 'right' : 'left'}/></button>
      <div className="reader-page-current">
        <button className="reader-chapters" aria-label={t("Conteúdo do livro")} aria-expanded={panel === 'index'}
          disabled={!session || scrubbing} onClick={() => setPanel('index')}><ReaderIcon name="index"/></button>
        <div className="reader-page-number">{sliderPosition
          ? <span>{t("Página {0} / {1}", seekPreview ?? sliderPosition.page, sliderPosition.total)}</span>
          : <span>{error ? t("Leitura indisponível") : t("Abrindo o livro…")}</span>}
        </div>
        <button className="reader-pin" aria-label={t("Marcar página")} aria-pressed={!!currentMarker}
          disabled={!itemsReady || !pageXPath || busy || seekPreview !== null || savingItem} onClick={() => void toggleMarker()}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path className="reader-pin-head" d="m15 3 6 6-3 .5-3 3v4l-2 2-8-8 2-2h4l3-3L15 3Z"/><path d="m9 15-5 5"/>
          </svg>
        </button>
      </div>
      <button aria-label={t("Próxima página")} disabled={!session || busy || seekPreview !== null || atEnd} onClick={() => void turn(true)}><ReaderIcon name={rtl ? 'left' : 'right'}/></button>
      {sliderPosition && <PageSlider page={seekPreview ?? sliderPosition.page} total={sliderPosition.total} unit="Página"
        chapterOnly={false} disabled={busy || jumping} onSeek={seek} onCancel={() => setSeekDraft(null)}/>}
    </footer>
  </main>
}

function ReaderIcon({ name }: { name: 'back' | 'search' | 'left' | 'right' | 'index' | 'rotate' | 'settings' }) {
  const paths = { back: 'M20 12H4m6-6-6 6 6 6', search: 'M21 21l-5-5m2-6a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z', left: 'm15 5-7 7 7 7', right: 'm9 5 7 7-7 7', index: 'M4 6h11M4 12h11M4 18h11',
    settings: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',
    // a phone, upright, and the arrow turning it on its side
    rotate: 'M6.5 3h5A1.5 1.5 0 0 1 13 4.5v11a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 5 15.5v-11A1.5 1.5 0 0 1 6.5 3ZM16 6.5a6 6 0 0 1 3.5 9M17.5 13.6l2 1.9 2-2.4M9 21h1' }
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]}/>
    {name === 'index' && [6, 12, 18].map(y => <circle key={y} cx="20" cy={y} r="1.35" fill="currentColor" stroke="none"/>)}
  </svg>
}
