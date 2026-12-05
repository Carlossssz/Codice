import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { EpubCFI, type Book, type Contents, type Location, type Rendition } from 'epubjs'
import { Appearance } from './Appearance'
import { Search } from './Search'
import { applyAppearance, attach, canSnapPage, defaults, openBook, readPageLocation, resizeRendition, selectedText, showPage, stabilizePageOffset, type Preferences } from './engine'
import { displayPage, pageAt, pageTarget, usePageMap } from './pagination'
import { loadPreferences, savePreferences, searchWeb } from './preferences'
import { listenToPage } from './gestures'
import { listenForReaderTouches, setNativeSelectionMenu, setReaderFullscreen } from '../library/android'
import { PageSlider } from './PageSlider'
import { cancelReveal, dragReveal, finishReveal, PagePreviews, resetPreviewMotion, slidePreviews } from './PagePreviews'
import { ReaderIndex, chaptersFrom } from './ReaderIndex'
import { addReadingItem, listReadingItems, removeReadingItem, type ReadingItem } from './readingItems'
import { indexHighlights, paintHighlights } from './highlights'
import { SelectionMenu } from './SelectionMenu'
import { bindTouchSelection } from './touchSelection'
import './reader.css'

export type ReaderProps = {
  bytes: ArrayBuffer
  bookId?: string
  initialCfi: string | null
  onPosition: (cfi: string) => void
  onProgress?: (percent: number) => void
  onClose: () => void
  onCreatePreset?: () => void
  appearanceSettingsOpen?: boolean
}

type Session = { book: Book; view: Rendition }
type SeekDraft = {
  page: number
  origin: { page: number; total: number }
  unit: 'Página' | 'Seção'
  chapterOnly: boolean
  map: Parameters<typeof pageTarget>[0]
}

export default function Reader({ bytes, bookId, initialCfi, onPosition, onProgress, onClose, onCreatePreset, appearanceSettingsOpen = false }: ReaderProps) {
  const host = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const previewTrack = useRef<HTMLDivElement>(null)
  const interactions = useRef<{
    tap: (fraction: number) => void; swipe: (towardRight: boolean) => void; drag: (offset: number | null) => void
  } | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [location, setLocation] = useState<Location | null>(null)
  const [selection, setSelection] = useState<{ text: string; cfi: string; clear: () => void } | null>(null)
  const [prefs, setPrefs] = useState(defaults)
  const [panel, setPanel] = useState<'appearance' | 'search' | 'index' | null>(null)
  const [controls, showControls] = useState(false)
  const [error, setError] = useState('')
  const [title, setTitle] = useState('')
  const [seekDraft, setSeekDraft] = useState<SeekDraft | null>(null)
  const [jumping, setJumping] = useState(false)
  const seekPreview = seekDraft?.page ?? null
  const scrubbing = seekDraft !== null
  const [items, setItems] = useState<ReadingItem[]>([])
  const [itemsReady, setItemsReady] = useState(false)
  const [itemsError, setItemsError] = useState('')
  const [savingItem, setSavingItem] = useState(false)
  const [notice, setNotice] = useState('')
  const choosingColor = useRef(false)
  const selectionDocument = useRef<Document | null>(null)
  const highlights = useMemo(() => indexHighlights(items), [items])
  const [ready, setReady] = useState(false)
  const [chapterPreparing, setChapterPreparing] = useState(false)
  const previewReady = useCallback(() => { setReady(true); setChapterPreparing(false) }, [])
  const [busy, setBusy] = useState(false)
  const [prefsReady, setPrefsReady] = useState(false)
  const latest = useRef({ initialCfi, onPosition, prefs, highlights })
  latest.current = { initialCfi, onPosition, prefs, highlights }
  const turning = useRef(false)
  const lock = useRef(false)
  const seeking = useRef(false)
  const seekRequest = useRef(0)
  const appliedAppearance = useRef<Preferences | null>(null)
  const [layoutPending, setLayoutPending] = useState(false)
  const reflowAnchor = useRef<string | null>(null)
  const appearanceAnchor = useRef<string | null>(null)
  const reflowQueue = useRef(Promise.resolve())
  const position = useRef<Location | null>(null)
  position.current = location
  const pagination = usePageMap(bytes, bookId, host, prefs, ready && !!session && !layoutPending, location, seeking)
  const globalPage = pageAt(pagination.map, location)
  const currentMarker = items.find(item => !item.excerpt && item.cfi === location?.start.cfi)
  const spine = useMemo(() => session?.book.packaging.spine.filter(entry => session.book.spine.get(entry.index)?.linear) ?? [], [session])
  const sectionIndex = spine.findIndex(section => section.index === location?.start.index)
  const sectionNavigation = pagination.failed && sectionIndex >= 0
  const spreadSize = prefs.spread === 'always' ? 2 : 1
  const displayed = location?.start.displayed
  const seekPosition = globalPage ?? (sectionNavigation ? { page: sectionIndex + 1, total: spine.length } :
    displayed ? { page: displayed.page, total: displayed.total } : null)
  const seekUnit = sectionNavigation ? 'Seção' : 'Página'
  const chapterOnly = !globalPage && !sectionNavigation
  const sliderPosition = seekDraft?.origin ?? seekPosition
  const sliderUnit = seekDraft?.unit ?? seekUnit
  const sliderChapterOnly = seekDraft?.chapterOnly ?? chapterOnly
  const paperStyle = { backgroundColor: prefs.paper, padding: `16px ${prefs.margins ? prefs.horizontalMargin : 0}px` }
  const previewing = !layoutPending && controls && panel !== 'appearance' && !!location && !!host.current
  const progress = globalPage && location && (location.atEnd ? 100 : Math.min(99, Math.round(100 * (globalPage.page - 1) / globalPage.total)))
  useEffect(() => {
    setReaderFullscreen(true)
    return () => setReaderFullscreen(false)
  }, [])
  useEffect(() => {
    setNativeSelectionMenu(appearanceSettingsOpen || !!panel)
    return () => setNativeSelectionMenu(true)
  }, [appearanceSettingsOpen, panel])
  useEffect(() => {
    if (typeof progress === 'number' && !scrubbing) onProgress?.(progress)
  }, [progress, onProgress, scrubbing])
  useEffect(() => {
    if (!bookId) return
    let active = true
    listReadingItems(bookId).then(value => {
      if (active) { setItems(value); setItemsReady(true) }
    }).catch(cause => { if (active) setItemsError(String(cause)) })
    return () => { active = false }
  }, [bookId])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 1600)
    return () => window.clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (appearanceSettingsOpen) return
    let active = true
    loadPreferences().then(value => { if (active) setPrefs(value) })
      .catch(cause => { if (active) setError('Falha ao carregar a aparência. ' + String(cause)) })
      .finally(() => { if (active) setPrefsReady(true) })
    return () => { active = false }
  }, [appearanceSettingsOpen])
  useEffect(() => {
    if (!prefsReady) return
    let disposed = false
    let book: Book | undefined
    const target = host.current!
    const surface = page.current!
    let selectedContents: Contents | null = null
    let touchRange: Range | null = null
    const touchReaders = new Map<Contents, NonNullable<ReturnType<typeof bindTouchSelection>>>()
    let selectionTimer = 0
    let pressedPointer: number | null = null
    let nativeTouchHeld = false
    let pagePosition: { viewport: HTMLElement; left: number; top: number } | null = null
    function rememberPagePosition() {
      if (selectionDocument.current) return
      const viewport = target.querySelector<HTMLElement>('.epub-container')
      if (viewport) pagePosition = { viewport, left: viewport.scrollLeft, top: viewport.scrollTop }
    }
    function restoreSelectedPage() {
      if (!selectionDocument.current || !pagePosition) return
      const { viewport, left, top } = pagePosition
      // Android can scroll the oversized EPUB iframe into view when moving a selection handle.
      if (viewport.scrollLeft !== left || viewport.scrollTop !== top) viewport.scrollTo(left, top)
    }
    function showSelectionAfterRelease() {
      window.clearTimeout(selectionTimer)
      if (!selectedContents || pressedPointer !== null || nativeTouchHeld || choosingColor.current) return
      // A native selection update may arrive just after the finger leaves the handle.
      selectionTimer = window.setTimeout(() => {
        const contents = selectedContents
        if (!contents || disposed) return
        const selected = contents.document.getSelection()
        const range = touchRange ?? (selected?.rangeCount ? selected.getRangeAt(0) : null)
        const text = (touchRange?.toString() ?? selectedText(contents)).trim()
        if (!range || !text) return
        const clear = () => {
          if (touchRange === range) touchReaders.get(contents)?.clear()
          else if (selectedText(contents) === text) selected?.removeAllRanges()
        }
        setSelection({ text, cfi: contents.cfiFromRange(range), clear })
      }, 65)
    }
    function hideSelectionDuringTouch(element: Element | null) {
      if (choosingColor.current || element?.closest?.('.reader-selection')) return
      window.clearTimeout(selectionTimer)
      setSelection(null)
    }
    function selectionPointerDown(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return
      pressedPointer = event.pointerId
      hideSelectionDuringTouch(event.target as Element | null)
    }
    function selectionPointerEnd(event: PointerEvent) {
      if (pressedPointer !== event.pointerId) return
      pressedPointer = null
      showSelectionAfterRelease()
    }
    function watchSelectionPointers(doc: Document) {
      doc.addEventListener('pointerdown', selectionPointerDown, true)
      doc.addEventListener('pointerup', selectionPointerEnd, true)
      doc.addEventListener('pointercancel', selectionPointerEnd, true)
      return () => {
        doc.removeEventListener('pointerdown', selectionPointerDown, true)
        doc.removeEventListener('pointerup', selectionPointerEnd, true)
        doc.removeEventListener('pointercancel', selectionPointerEnd, true)
      }
    }
    const stopSelectionPointers = watchSelectionPointers(document)
    const stopNativeTouches = listenForReaderTouches(event => {
      if (event.phase === 'down') {
        nativeTouchHeld = true
        hideSelectionDuringTouch(document.elementFromPoint(event.x / window.devicePixelRatio, event.y / window.devicePixelRatio))
      } else {
        nativeTouchHeld = false
        pressedPointer = null
        showSelectionAfterRelease()
      }
    })
    target.addEventListener('scroll', restoreSelectedPage, true)
    const tap = (fraction: number) => interactions.current?.tap(fraction)
    const swipe = (forward: boolean) => interactions.current?.swipe(forward)
    const drag = (offset: number | null) => interactions.current?.drag(offset)
    const hasSelection = () => selectionDocument.current !== null
    const disconnect = listenToPage(surface, surface, tap, swipe, drag, hasSelection)
    const resume = latest.current.initialCfi
    setSession(null)
    setLocation(null)
    async function load() {
      const opened = await openBook(bytes)
      if (disposed) { opened.destroy(); return }
      book = opened
      const view = attach(opened, target, latest.current.prefs)
      appliedAppearance.current = latest.current.prefs
      view.hooks.content.register((contents: Contents) => {
        const touchSelection = /Android/i.test(navigator.userAgent) ? bindTouchSelection(contents.document, surface, target, range => {
          if (!range && selectedContents !== contents) return
          touchRange = range
          selectionDocument.current = range ? contents.document : null
          selectedContents = range ? contents : null
          if (!range) setSelection(null)
          showSelectionAfterRelease()
        }) : undefined
        if (touchSelection) touchReaders.set(contents, touchSelection)
        contents.document.documentElement.style.touchAction = touchSelection ? 'none' : 'pan-y'
        contents.document.addEventListener('pointerdown', rememberPagePosition, true)
        watchSelectionPointers(contents.document)
        listenToPage(contents.document, surface, tap, swipe, drag, hasSelection)
        paintHighlights(contents.document, latest.current.highlights)
        contents.document.addEventListener('selectionchange', () => {
          if (disposed || choosingColor.current || touchSelection) return
          const selected = contents.document.getSelection()
          const text = selectedText(contents)
          if (!selected?.rangeCount || selected.isCollapsed || !text) {
            if (selectionDocument.current === contents.document) {
              restoreSelectedPage()
              selectionDocument.current = null
              selectedContents = null
              window.clearTimeout(selectionTimer)
            }
            if (!selectedContents) setSelection(null)
            return
          }
          selectionDocument.current = contents.document
          selectedContents = contents
          restoreSelectedPage()
          showSelectionAfterRelease()
        })
      })
      view.on('removed', () => {
        for (const [contents, controller] of touchReaders) {
          if (contents.document.defaultView?.frameElement?.isConnected) continue
          controller.destroy()
          touchReaders.delete(contents)
        }
      })
      let opening = true
      view.on('relocated', (next: Location) => {
        if (disposed || opening || reflowAnchor.current || turning.current || seeking.current || !next.start?.cfi) return
        if (selectionDocument.current) { restoreSelectedPage(); return }
        stabilizePageOffset(view)
        rememberPagePosition()
        setLocation(readPageLocation(view, next) ?? next)
        latest.current.onPosition(next.start.cfi)
      })
      view.on('rendered', () => {
        choosingColor.current = false
        if (touchRange && selectedContents) touchReaders.get(selectedContents)?.clear()
        selectionDocument.current = null
        selectedContents = null
        window.clearTimeout(selectionTimer)
        setSelection(null)
      })
      await view.started
      if (disposed) return
      try { await showPage(view, resume ?? undefined) }
      catch (cause) {
        if (!resume || disposed) throw cause
        const chapter = opened.spine.get(resume)?.href
        try { await showPage(view, chapter) }
        catch (fallbackError) {
          if (!chapter || disposed) throw fallbackError
          await showPage(view)
        }
        setNotice('A posição salva foi recuperada na página inicial da seção.')
      }
      const firstDocument = target.querySelector('iframe')?.contentDocument
      if (firstDocument) {
        await firstDocument.fonts.ready
        await Promise.all(Array.from(firstDocument.images, image => image.decode().catch(() => undefined)))
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      }
      if (disposed) return
      stabilizePageOffset(view)
      const initial = readPageLocation(view)
      if (!initial?.start?.cfi) throw new Error('Não foi possível localizar a página aberta.')
      opening = false
      setLocation(initial)
      latest.current.onPosition(initial.start.cfi)
      setTitle(opened.packaging.metadata.title)
      setSession({ book: opened, view })
    }
    void load().catch(cause => { if (!disposed) setError('Falha ao abrir o EPUB. ' + String(cause)) })
    return () => {
      disposed = true
      selectionDocument.current = null
      seekRequest.current++
      if (seeking.current) {
        seeking.current = false
        lock.current = false
      }
      target.removeEventListener('scroll', restoreSelectedPage, true)
      disconnect()
      stopSelectionPointers()
      stopNativeTouches()
      window.clearTimeout(selectionTimer)
      touchReaders.forEach(controller => controller.destroy())
      book?.destroy()
    }
  }, [bytes, prefsReady])

  useEffect(() => {
    const contents = session?.view.getContents() as unknown as Contents[] | undefined
    contents?.forEach(item => paintHighlights(item.document, highlights))
  }, [session, highlights])

  const layoutSettings = JSON.stringify([prefs.family, prefs.size, prefs.leading, prefs.tracking,
    prefs.spread, prefs.alignment, prefs.margins ? prefs.horizontalMargin : 0])
  useLayoutEffect(() => {
    appearanceAnchor.current = panel === 'appearance' ? position.current?.start.cfi ?? null : null
  }, [panel])
  const appliedLayout = useRef('')
  const viewportSize = useRef('')
  useLayoutEffect(() => {
    const target = host.current
    if (!session || !target) return
    const { view } = session
    const geometry = () => target.clientWidth + 'x' + target.clientHeight
    let active = true
    let timer = 0
    let generation = 0
    if (appliedAppearance.current === prefs && !reflowAnchor.current) {
      appliedLayout.current = layoutSettings
      viewportSize.current = geometry()
    }
    function schedule() {
      if (!target || (!reflowAnchor.current && appliedLayout.current === layoutSettings && viewportSize.current === geometry())) return
      const anchor = reflowAnchor.current ?? appearanceAnchor.current ?? position.current?.start.cfi
      if (!anchor) return
      reflowAnchor.current = anchor
      const request = ++generation
      const isCurrent = () => active && request === generation
      setLayoutPending(true)
      setReady(false)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        reflowQueue.current = reflowQueue.current.catch(() => undefined).then(async () => {
          if (!isCurrent()) return
          const previous = appliedAppearance.current
          try {
            applyAppearance(view, prefs)
            if (previous?.spread !== prefs.spread) view.spread(prefs.spread, 1)
            appliedAppearance.current = prefs
            // Disable epub.js's automatic reopen from its last reported position.
            // The visible position can be newer after an absolute page turn.
            const renditionLocation: { location?: Location } = view
            renditionLocation.location = undefined
            view.clear()
            resizeRendition(view, target)
            await showPage(view, anchor)
            const doc = target.querySelector('iframe')?.contentDocument
            await doc?.fonts.ready
            if (doc) await Promise.all(Array.from(doc.images, image => image.decode().catch(() => undefined)))
            await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
            if (!isCurrent()) return
            // Reapply the text anchor after the new line boxes have settled.
            await showPage(view, anchor)
            if (!isCurrent()) return
            stabilizePageOffset(view)
            const settled = readPageLocation(view)
            if (!settled?.start?.cfi) throw new Error('A posição atual não pôde ser recuperada.')
            view.location = settled
            setLocation(settled)
            appliedLayout.current = layoutSettings
            viewportSize.current = geometry()
          } catch (cause) {
            if (isCurrent()) setError('Falha ao atualizar a página. ' + String(cause))
          } finally {
            if (isCurrent()) {
              reflowAnchor.current = null
              setLayoutPending(false)
            }
          }
        })
      }, 80)
    }
    if (!reflowAnchor.current && appliedLayout.current === layoutSettings && viewportSize.current === geometry()) {
      if (appliedAppearance.current !== prefs) applyAppearance(view, prefs)
      appliedAppearance.current = prefs
    } else schedule()
    const observer = new ResizeObserver(schedule)
    observer.observe(target)
    return () => { active = false; window.clearTimeout(timer); observer.disconnect() }
  }, [session, prefs, layoutSettings])

  async function turn(forward: boolean) {
    if (!ready || chapterPreparing || reflowAnchor.current || !session || lock.current || selectionDocument.current || (forward ? location?.atEnd : location?.atStart)) return
    lock.current = true
    setBusy(true)
    const track = previewing ? previewTrack.current : null
    const revealTrack = !previewing ? previewTrack.current : null
    let movement: Promise<void> | undefined

    async function moveAcrossChapter(view: Rendition, from: number, target: number) {
      await displayPage(view, { index: target, page: 1 }, { currentIndex: from, report: false })
      const doc = host.current?.querySelector('iframe')?.contentDocument
      await doc?.fonts.ready
      if (doc) await Promise.all(Array.from(doc.images, image => image.decode().catch(() => undefined)))
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (forward) return
      // The first layout pass can have fewer columns than the final layout.
      // Find the final spread only after the new chapter's text and media settle.
      const next = readPageLocation(view)
      if (next?.start.index !== target || !next.start.displayed.total) return
      const lastPage = 1 + Math.floor((next.start.displayed.total - 1) / spreadSize) * spreadSize
      await displayPage(view, { index: target, page: lastPage }, { currentIndex: target, report: false })
    }

    const move = () => {
      if (!movement) {
        turning.current = true
        const current = location?.start
        const page = current && current.displayed.page + (forward ? spreadSize : -spreadSize)
        // Relative scrolling accumulates pixel rounding and can skip the last
        // page of the chapter when epub.js checks the remaining scroll width.
        const adjacent = spine[sectionIndex + (forward ? 1 : -1)]
        if (current && page && page >= 1 && page <= current.displayed.total && canSnapPage(session.view)) {
          movement = displayPage(session.view, { index: current.index, page }, { currentIndex: current.index, report: false })
        } else if (current && adjacent && canSnapPage(session.view)) {
          movement = moveAcrossChapter(session.view, current.index, adjacent.index)
        } else {
          movement = Promise.resolve(forward ? session.view.next() : session.view.prev()).then(() => undefined)
        }
        void movement.catch(() => undefined)
      }
    }
    try {
      if (track) {
        await slidePreviews(track, forward !== rtl, move)
        if (previewTrack.current !== track || track.parentElement?.inert) return
      } else if (revealTrack) {
        await finishReveal(revealTrack, forward, rtl, move)
        if (previewTrack.current !== revealTrack) return
      }
      move()
      await movement
      stabilizePageOffset(session.view)
      const settled = readPageLocation(session.view)
      if (settled?.start?.cfi) {
        session.view.location = settled
        setLocation(settled)
        latest.current.onPosition(settled.start.cfi)
      }
    } catch (cause) {
      const animated = track ?? revealTrack
      if (animated) resetPreviewMotion(animated)
      setError(String(cause))
    }
    finally { turning.current = false; lock.current = false; setBusy(false) }
  }
  async function goTo(target: string | number) {
    if (!session || chapterPreparing || lock.current || selectionDocument.current) return
    lock.current = true
    turning.current = true
    setBusy(true)
    try {
      const href = typeof target === 'number' ? session.book.spine.get(target)?.href : target
      if (!href) throw new Error('Capítulo indisponível.')
      await showPage(session.view, href)
      stabilizePageOffset(session.view)
      const next = readPageLocation(session.view)
      if (next?.start?.cfi) {
        setChapterPreparing(true)
        session.view.location = next
        setLocation(next)
        latest.current.onPosition(next.start.cfi)
      }
      setPanel(null)
    } catch (cause) { setPanel(null); setError(String(cause)) }
    finally { turning.current = false; lock.current = false; setBusy(false) }
  }
  async function seek(pageNumber: number, commit: boolean) {
    if (!session || chapterPreparing || !location || !seekPosition || lock.current || reflowAnchor.current || selectionDocument.current) return
    const draft = seekDraft ?? { origin: seekPosition, unit: seekUnit, chapterOnly, map: globalPage ? pagination.map : null }
    if (!commit) {
      setSeekDraft({ ...draft, page: pageNumber })
      return
    }
    const start = location.start
    const target = draft.map ? pageTarget(draft.map, pageNumber) :
      draft.unit === 'Seção' ? { index: spine[pageNumber - 1]?.index, page: 1 } : { index: start.index, page: pageNumber }
    if (pageNumber === draft.origin.page || target?.index === undefined) {
      setSeekDraft(null)
      return
    }

    const request = ++seekRequest.current
    const { view } = session
    lock.current = true
    seeking.current = true
    setJumping(true)
    setSeekDraft({ ...draft, page: pageNumber })
    try {
      const page = 1 + Math.floor((target.page - 1) / spreadSize) * spreadSize
      await displayPage(view, { index: target.index, page }, { currentIndex: start.index, report: false })
      if (seekRequest.current !== request) return
      const next = readPageLocation(view)
      if (!next?.start?.cfi) throw new Error('A página escolhida não pôde ser aberta.')
      view.location = next
      setLocation(next)
      if (next.start.cfi !== start.cfi) latest.current.onPosition(next.start.cfi)
      // Keep the menu painted while the destination's preview is getting ready.
      const end = performance.now() + 850
      do {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      } while (seekRequest.current === request && performance.now() < end &&
        !previewTrack.current?.querySelector('.reader-preview-center iframe[data-preview-ready=true]'))
    } catch (cause) {
      if (seekRequest.current === request) setError(String(cause))
    } finally {
      if (seekRequest.current === request) {
        seeking.current = false
        lock.current = false
        setJumping(false)
        setSeekDraft(null)
      }
    }
  }
  async function changeItem(operation: (id: string) => Promise<void>) {
    if (!bookId || savingItem) return false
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
    const current = location?.start
    const chapterTitle = current && session?.book.navigation.get(current.href)?.label.trim()
    const suffix = includePage && globalPage ? ` · Página ${globalPage.page}` : ''
    return Array.from(chapterTitle || `Capítulo ${(current?.index ?? 0) + 1}`).slice(0, 250 - suffix.length).join('') + suffix
  }
  async function saveQuote(color: string) {
    if (!selection) return
    if (await changeItem(id => addReadingItem(id, selection.cfi, itemLabel(), selection.text, color))) {
      selection.clear()
      setSelection(current => current?.cfi === selection.cfi ? null : current)
      setNotice('Citação salva')
    }
  }
  async function toggleMarker() {
    const cfi = location?.start.cfi
    if (!cfi) return
    const saved = await changeItem(id => currentMarker ? removeReadingItem(id, currentMarker.id)
      : addReadingItem(id, cfi, itemLabel(true), ''))
    if (saved) setNotice(currentMarker ? 'Marcador removido' : 'Página marcada')
  }
  const metadata = session?.book.packaging.metadata
  const rtl = !!(metadata && 'direction' in metadata && metadata.direction === 'rtl')
  interactions.current = {
    tap(fraction) {
      if (!ready || chapterPreparing || reflowAnchor.current || lock.current || selectionDocument.current) return
      if (panel) { setPanel(null); showControls(false); return }
      if (controls) { showControls(false); return }
      if (fraction <= 0.27 || fraction >= 0.73) void turn((fraction >= 0.73) !== rtl)
      else showControls(true)
    },
    swipe(forward) {
      if (panel) return
      void turn(forward)
    },
    drag(offset) {
      const track = previewTrack.current
      if (!ready || chapterPreparing || reflowAnchor.current || !track || lock.current || controls || panel) return
      if (offset === null) cancelReveal(track)
      else if (!selectionDocument.current) dragReveal(track, offset, rtl)
    },
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (!ready || chapterPreparing || reflowAnchor.current || appearanceSettingsOpen || (seeking.current && !(event.target as Element | null)?.closest?.('input[type=range]'))) return
      if (document.querySelector('.app-picker[open], .reader-index[open], .reader-appearance[open]')) return
      if (event.key.startsWith('Arrow') && (event.target as Element | null)?.closest?.('input,textarea,[contenteditable]')) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setPanel('search')
      } else if (event.key === 'Escape') {
        if (selection) { selection.clear(); setSelection(null) }
        else if (panel) setPanel(null)
        else showControls(current => !current)
      }
      else if (!panel && !selection && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault()
        void turn((event.key === 'ArrowRight') !== rtl)
      }
    }
    window.addEventListener('keydown', key)
    session?.view.on('keydown', key)
    return () => { window.removeEventListener('keydown', key); session?.view.off('keydown', key) }
  }, [session, panel, selection, location, rtl, previewing, appearanceSettingsOpen, ready, chapterPreparing])

  return <main className="reader-shell">
    <header className="reader-toolbar" hidden={!controls || panel === 'appearance'}>
      <button aria-label="Biblioteca" disabled={seekPreview !== null} onClick={onClose}><ReaderIcon name="back"/></button><strong>{title || 'Leitor'}</strong>
      <button aria-label="Pesquisar" aria-expanded={panel === 'search'} disabled={!session || seekPreview !== null} onClick={() => setPanel(panel === 'search' ? null : 'search')}><ReaderIcon name="search"/></button>
      <button aria-label="Aparência" aria-expanded={panel === 'appearance'} disabled={!prefsReady || seekPreview !== null} onClick={() => setPanel('appearance')}><b aria-hidden="true">Aa</b></button>
    </header>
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
        <header className="sheet-header"><h2 id="reader-appearance-title">Aparência</h2>
          <button type="button" className="picker-close" aria-label="Fechar aparência" onClick={() => setPanel(null)}>×</button>
        </header>
        <Appearance value={prefs} onCreatePreset={onCreatePreset && (() => { setPanel(null); onCreatePreset() })} onChange={next => {
          setPrefs(next)
          void savePreferences(next).catch(cause => setError('Falha ao salvar a aparência. ' + String(cause)))
        }}/>
      </div>
    </dialog>}
    {panel === 'search' && session && <Search {...session} onClose={() => setPanel(null)} onSelect={() => {
      setPanel(null)
      showControls(false)
    }}/>}
    {session && <ReaderIndex open={panel === 'index'}
      chapters={panel !== 'index' ? [] : chaptersFrom(session.book, spine)}
      items={items}
      close={() => setPanel(null)} go={target => void goTo(target)}
      openItem={item => {
        try {
          const point = new EpubCFI(item.cfi)
          if (point.range) point.collapse(true)
          void goTo(point.toString())
        } catch (cause) { setItemsError(String(cause)) }
      }}
      remove={item => void changeItem(id => removeReadingItem(id, item.id))} saving={savingItem} error={itemsError}/>}
    {error && <div className="reader-error" role="alert">{error}</div>}
    {chapterPreparing && <div className="reader-opening" role="status">Preparando a virada…</div>}
    {layoutPending && panel !== 'appearance' && <div className="reader-opening" role="status">Ajustando as páginas…</div>}
    {!ready && !layoutPending && panel !== 'appearance' && <div className="reader-opening">
      <p role="status">{error || (session ? 'Preparando as páginas…' : 'Abrindo o livro…')}</p>
      <button onClick={onClose}>Voltar à biblioteca</button>
    </div>}
    <div className="reader-reading-area" inert={!ready || layoutPending || chapterPreparing} data-jumping={jumping || undefined}>
      <div ref={page} className="reader-page" style={paperStyle} inert={previewing}>
        <div className="reader-host" ref={host}/>
      </div>
      {!layoutPending && session && location && host.current && <PagePreviews bytes={bytes} host={host.current} trackRef={previewTrack} prefs={prefs} visible={previewing}
        highlights={highlights}
        spine={spine} sections={pagination.map?.sections} opening={!ready || chapterPreparing} onReady={previewReady}
        current={{ index: location.start.index, page: location.start.displayed.page, total: location.start.displayed.total }} spread={spreadSize} busy={busy || panel !== null}
        rtl={rtl} paperStyle={paperStyle} dismiss={() => { if (!lock.current && !scrubbing) showControls(false) }}
        turn={forward => void turn(forward)} swipe={right => interactions.current?.swipe(right === rtl)}/>}
      {(!controls || panel === 'appearance') && seekPosition && (globalPage || sectionNavigation) && <span className="reader-fullscreen-count" style={{ color: prefs.ink, backgroundColor: prefs.paper }}>
        {seekPosition.page} / {seekPosition.total}
      </span>}
    </div>
    {notice && <p className="reader-notice" role="status">{notice}</p>}
    {selection && <SelectionMenu text={selection.text} disabled={!itemsReady || savingItem} error={itemsError}
      copy={() => { void navigator.clipboard.writeText(selection.text).then(() => setNotice('Texto copiado')).catch(cause => setError(String(cause))) }}
      search={() => { void searchWeb(selection.text).catch(cause => setError(String(cause))) }}
      mark={bookId ? color => void saveQuote(color) : undefined}
      colorOpen={() => { choosingColor.current = true }}
      colorClose={() => { choosingColor.current = false }}/>}
    <footer className="reader-footer" hidden={!controls || panel === 'appearance'}>
      <button aria-label="Página anterior" disabled={!session || busy || seekPreview !== null || location?.atStart} onClick={() => void turn(false)}><ReaderIcon name={rtl ? 'right' : 'left'}/></button>
      <div className="reader-page-current">
        <button className="reader-chapters" aria-label="Conteúdo do livro" aria-expanded={panel === 'index'}
          disabled={!session || scrubbing} onClick={() => setPanel('index')}><ReaderIcon name="index"/></button>
        <div className="reader-page-number">{sliderPosition
          ? <span>{sliderUnit} {seekPreview ?? sliderPosition.page} / {sliderPosition.total}{sliderChapterOnly && ' do capítulo'}</span>
          : <span>{error ? 'Leitura indisponível' : 'Abrindo o livro…'}</span>}
          {location && !globalPage && !pagination.failed && !pagination.map && <small>Calculando páginas do livro…</small>}
        </div>
        {bookId && <button className="reader-pin" aria-label="Marcar página" aria-pressed={!!currentMarker}
          disabled={!itemsReady || !location?.start.cfi || busy || seekPreview !== null || savingItem} onClick={() => void toggleMarker()}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path className="reader-pin-head" d="m15 3 6 6-3 .5-3 3v4l-2 2-8-8 2-2h4l3-3L15 3Z"/><path d="m9 15-5 5"/>
          </svg>
        </button>}
      </div>
      <button aria-label="Próxima página" disabled={!session || busy || seekPreview !== null || location?.atEnd} onClick={() => void turn(true)}><ReaderIcon name={rtl ? 'left' : 'right'}/></button>
      {sliderPosition && <PageSlider page={seekPreview ?? sliderPosition.page} total={sliderPosition.total} unit={sliderUnit}
        chapterOnly={sliderChapterOnly} disabled={busy || jumping} onSeek={seek} onCancel={() => setSeekDraft(null)}/>}
    </footer>
  </main>
}

function ReaderIcon({ name }: { name: 'back' | 'search' | 'left' | 'right' | 'index' }) {
  const paths = { back: 'M20 12H4m6-6-6 6 6 6', search: 'M21 21l-5-5m2-6a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z', left: 'm15 5-7 7 7 7', right: 'm9 5 7 7-7 7', index: 'M4 6h11M4 12h11M4 18h11' }
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]}/>
    {name === 'index' && [6, 12, 18].map(y => <circle key={y} cx="20" cy={y} r="1.35" fill="currentColor" stroke="none"/>)}
  </svg>
}
