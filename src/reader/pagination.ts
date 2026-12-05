import { fullscreenViewport } from '../library/android'
import { loadPreferences } from './preferences'
import './reader.css'
import type { Location } from 'epubjs'
import { invoke } from '@tauri-apps/api/core'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { attach, openBook, showPage, stabilizePageOffset, type Preferences } from './engine'

type SectionPages = { index: number; count: number; before: number }
type PageMap = { sections: SectionPages[]; total: number }
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

// Measure the same spine, CSS and viewport in a separate rendition. The live
// reader remains interactive and its CFI never moves during measurement.
async function measure(bytes: ArrayBuffer, width: number, height: number, prefs: Preferences, signal: AbortSignal,
  seeking: RefObject<boolean>, report?: (fraction: number) => void) {
  const book = await openBook(bytes)
  const host = document.createElement('div')
  host.className = 'reader-measure'
  host.setAttribute('aria-hidden', 'true')
  host.inert = true
  host.style.width = width + 'px'
  host.style.height = height + 'px'
  try {
    if (signal.aborted || book.packaging.metadata.layout === 'pre-paginated') return null
    document.body.appendChild(host)
    const view = attach(book, host, prefs)
    const map: PageMap = { sections: [], total: 0 }
    const sections = book.packaging.spine.filter(entry => book.spine.get(entry.index).linear)
    for (const entry of sections) {
      const section = book.spine.get(entry.index)
      while (seeking.current && !signal.aborted) {
        await new Promise<void>(resolve => window.setTimeout(resolve, 80))
      }
      if (signal.aborted) return null
      await showPage(view, section.href)
      const doc = host.querySelector('iframe')?.contentDocument
      if (!doc) return null
      await doc.fonts.ready
      await Promise.all(Array.from(doc.images, img => img.decode().catch(() => undefined)))
      // Wait for the frame's rendered dimensions after image and font loading.
      await frame()
      await frame()
      const actual = await view.currentLocation() as unknown as Location
      const count = actual?.start?.displayed?.total
      if (actual?.start?.index !== section.index || !Number.isInteger(count) || count < 1) return null
      map.sections.push({ index: section.index, count, before: map.total })
      map.total += count
      section.unload()
      report?.(map.sections.length / sections.length)
    }
    return signal.aborted ? null : map
  } finally {
    book.destroy()
    host.remove()
  }
}

function decodeMap(json: string | null): PageMap | null {
  if (!json) return null
  const value: unknown = JSON.parse(json)
  if (!value || typeof value !== 'object' || !('sections' in value) || !('total' in value) || !Array.isArray(value.sections)) return null
  let previous = -1
  let total = 0
  for (const section of value.sections) {
    if (!section || !Number.isSafeInteger(section.index) || section.index <= previous ||
      !Number.isSafeInteger(section.count) || section.count < 1 || section.before !== total) return null
    previous = section.index
    total += section.count
  }
  return total > 0 && Number.isSafeInteger(total) && value.total === total ? { sections: value.sections, total } : null
}

function layoutKeyFor(width: number, height: number, typography: string) {
  return JSON.stringify([7, width, height, devicePixelRatio, navigator.userAgent, typography])
}

function typographyFor(prefs: Preferences) {
  return JSON.stringify([prefs.family, prefs.size, prefs.leading, prefs.tracking, prefs.spread, prefs.alignment])
}

export async function prepareImportedPages(id: string, bytes: ArrayBuffer, report: (fraction: number) => void) {
  const [viewport, prefs] = await Promise.all([fullscreenViewport(), loadPreferences()])
  if (!viewport) return null
  // Match the reader's fixed top/bottom padding and reserved page-number area.
  const width = viewport.width - (prefs.margins ? 2 * prefs.horizontalMargin : 0)
  const height = viewport.height - 32 - 26
  if (width <= 0 || height <= 0) return null
  const layoutKey = layoutKeyFor(width, height, typographyFor(prefs))
  const hit = await invoke<string | null>('get_page_map', { bookId: id, layoutKey }).then(decodeMap).catch(() => null)
  if (hit) return null
  const signal = new AbortController().signal
  const result = await measure(bytes, width, height, prefs, signal, { current: false }, report)
  return result?.total ? { layoutKey, mapJson: JSON.stringify(result) } : null
}

export function usePageMap(bytes: ArrayBuffer, bookId: string | undefined, host: RefObject<HTMLDivElement | null>,
  prefs: Preferences, ready: boolean, location: Location | null, seeking: RefObject<boolean>) {
  const [map, setMap] = useState<PageMap | null>(null)
  const [mapLayoutKey, setMapLayoutKey] = useState('')
  const [failed, setFailed] = useState(false)
  const [cached, setCached] = useState(false)
  const currentPrefs = useRef(prefs)
  currentPrefs.current = prefs
  const rebuild = useRef<(() => void) | null>(null)
  // Colors and saved presets don't affect pagination. Margin changes are captured by the host dimensions.
  const typography = typographyFor(prefs)
  useEffect(() => {
    const target = host.current
    if (!ready || !target) return
    let timer = 0
    let previousKey = ''
    let task: AbortController | undefined
    async function schedule(recompute = false) {
      const width = target!.clientWidth
      const height = target!.clientHeight
      if (!width || !height) return
      // Bump the cache version when the rendition or measurement rules change.
      const layoutKey = layoutKeyFor(width, height, typography)
      if (!recompute && layoutKey === previousKey) return
      previousKey = layoutKey
      task?.abort()
      const current = new AbortController()
      task = current
      const settings = currentPrefs.current
      window.clearTimeout(timer)
      setMap(null)
      setMapLayoutKey(layoutKey)
      setFailed(false)
      setCached(false)
      if (bookId && !recompute) {
        const hit = await invoke<string | null>('get_page_map', { bookId, layoutKey }).then(decodeMap).catch(() => null)
        if (current.signal.aborted) return
        if (hit) { setMap(hit); setCached(true); return }
      }
      timer = window.setTimeout(async () => {
        try {
          const result = await measure(bytes, width, height, settings, current.signal, seeking)
          if (current.signal.aborted) return
          setMap(result)
          setFailed(!result)
          if (bookId && result?.total) {
            void invoke('save_page_map', { bookId, layoutKey, mapJson: JSON.stringify(result) }).catch(() => undefined)
          }
        } catch {
          if (!current.signal.aborted) setFailed(true)
        }
      }, 350)
    }
    const resize = () => { void schedule() }
    const observer = new ResizeObserver(resize)
    observer.observe(target)
    window.addEventListener('resize', resize)
    rebuild.current = () => { void schedule(true) }
    return () => {
      task?.abort()
      window.clearTimeout(timer)
      observer.disconnect()
      window.removeEventListener('resize', resize)
      rebuild.current = null
    }
  }, [bookId, bytes, host, typography, ready, seeking])
  const liveIndex = location?.start.index
  const liveTotal = location?.start.displayed.total
  useEffect(() => {
    const section = cached && map?.sections.find(item => item.index === liveIndex)
    if (!section || !liveTotal || section.count === liveTotal) return
    const timer = window.setTimeout(() => rebuild.current?.(), 350)
    return () => window.clearTimeout(timer)
  }, [cached, map, liveIndex, liveTotal])
  const valid = ready && host.current && mapLayoutKey === layoutKeyFor(host.current.clientWidth, host.current.clientHeight, typography)
  return { map: valid ? map : null, failed: !!valid && failed }
}

export function pageAt(map: PageMap | null, location: Location | null) {
  if (!location || !map) return null
  const section = map.sections.find(item => item.index === location.start.index)
  const { page, total } = location.start.displayed
  if (!section || section.count !== total || page < 1 || page > total) return null
  return { page: section.before + page, total: map.total }
}

export function pageTarget(map: PageMap | null, page: number) {
  const section = map?.sections.find(item => page > item.before && page <= item.before + item.count)
  return section && { index: section.index, page: page - section.before }
}

export const previewDistance = 10

export function previewPages(spine: readonly { index: number }[], current: { index: number; page: number },
  count: (index: number) => number | undefined, spread: number, forward: boolean) {
  const targets: { index: number; page: number }[] = []
  let section = spine.findIndex(entry => entry.index === current.index)
  let page = current.page
  while (section >= 0 && section < spine.length && targets.length < previewDistance) {
    page += forward ? spread : -spread
    if (forward && page > (count(spine[section].index) ?? 0)) { section++; page = 1 }
    if (!forward && page < 1) {
      section--
      const total = section >= 0 && count(spine[section].index)
      if (!total) break
      page = 1 + Math.floor((total - 1) / spread) * spread
    }
    if (!spine[section]) break
    targets.push({ index: spine[section].index, page })
    if (!count(spine[section].index)) break
  }
  return targets
}

// epub.js exposes href/CFI jumps but no direct page jump within a rendered chapter.
// Use the active rendition's actual spread size so a jump doesn't replay every page turn.
export async function displayPage(view: import('epubjs').Rendition, target: { index: number; page: number },
  { currentIndex = view.location?.start?.index, report = true } = {}) {
  const changedSection = currentIndex !== target.index
  if (changedSection) {
    const section = view.book.spine.get(target.index)
    if (!section) throw new Error('Seção indisponível.')
    await showPage(view, section.href)
  }
  const { manager } = view as typeof view & { manager: {
    layout: { delta: number; height: number; divisor: number }
    settings: { direction: string; axis: string; rtlScrollType: string }
    container: HTMLElement
    scrollTo: (left: number, top: number, silent: boolean) => void
  } }
  const { layout, settings, container } = manager
  if (changedSection && target.page > 1) {
    // Jump only after the new iframe has reached the same size used to build the page map.
    const doc = container.querySelector('iframe')?.contentDocument
    if (doc) {
      await doc.fonts.ready
      await Promise.all(Array.from(doc.images, image => image.decode().catch(() => undefined)))
    }
    await frame()
    await frame()
  }
  if (changedSection && target.page === 1) return
  if (settings.axis === 'vertical') {
    manager.scrollTo(0, (target.page - 1) * layout.height, true)
  } else {
    const offset = Math.floor((target.page - 1) / layout.divisor) * layout.delta
    const left = settings.direction !== 'rtl' ? offset : settings.rtlScrollType === 'default'
      ? container.scrollWidth - container.clientWidth - offset : -offset
    // Android can report a snapped scroll position a fraction of a CSS pixel
    // below the seam. epub.js floors it and reports the previous page.
    const pixel = 1 / (window.devicePixelRatio || 1)
    manager.scrollTo(left && settings.direction !== 'rtl' ? left + pixel : left, 0, true)
    stabilizePageOffset(view)
  }
  if (report) await view.reportLocation()
}
