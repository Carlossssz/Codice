// Client for the reading engine that runs in the native layer (src-tauri/src/era).
// The engine lays the whole book out as one continuous document, splits it
// into pages for the current layout and paints each page as a bitmap, as
// ReadEra does. Positions are XPointers into that document.
import { invoke } from '@tauri-apps/api/core'
import type { Preferences } from './engine'
import { columnsOf } from './pageArea'
import { t } from "../i18n/index.ts";

export type Layout = {
  width: number; height: number; fontSize: number; interline: number; family: string
  ink: string; paper: string; align: Preferences['alignment']; columns: number; marginX: number; marginY: number
  hyphenation: boolean
  /** Pages scrolled one under the other. A PDF then sets the page height itself. */
  scroll: boolean
}

/** Line heights the engine accepts, in percent of the font's own line height. */
const interlines = [80, 85, 90, 95, 100, 105, 110, 115, 120, 130, 140, 150, 160, 180, 200]
const nearest = (values: number[], value: number) => values.reduce((best, item) => Math.abs(item - value) < Math.abs(best - value) ? item : best)

/** The fonts the engine uses have a natural line height of about 1.25em, so
 * the reader's CSS-style line height is divided by that before snapping. */
export function layoutFor(width: number, height: number, prefs: Preferences): Layout {
  const ratio = window.devicePixelRatio || 1
  const columns = columnsOf(prefs)
  return {
    width: Math.round(width * ratio), height: Math.round(height * ratio),
    fontSize: Math.round(prefs.size * ratio),
    interline: nearest(interlines, prefs.leading / 1.25 * 100),
    family: prefs.family, ink: prefs.ink, paper: prefs.paper, align: prefs.alignment, hyphenation: prefs.hyphenation,
    columns, scroll: prefs.scroll,
    // The engine applies side margins to each column; in a spread they make
    // the gap between the two pages. One column uses the page's own padding.
    marginX: columns === 2 ? Math.round(12 * ratio) : 0, marginY: 0,
  }
}

/** Identifies a pagination. Colors repaint pages but never move text. */
export function configHash(layout: Layout) {
  const text = JSON.stringify([layout.width, layout.height, layout.fontSize, layout.interline, layout.family, layout.align, layout.columns, layout.marginX, layout.marginY, layout.hyphenation])
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return hash >>> 0
}

/** A saved place in the book, in the shape ReadEra stores in doc_position. */
export type Position = {
  xPath: string
  xPathEnd?: string
  page: number
  pagesCount: number
  ratio: number
  configHash: number
  version: 2
}

export function ratioOf(page: number, pages: number) {
  return pages <= 1 ? 1 : Math.min(1, Math.max(0, page / (pages - 1)))
}

export function pageOfRatio(ratio: number, pages: number) {
  return Math.min(pages - 1, Math.max(0, Math.round((pages - 1) * ratio)))
}

export function encodePosition(position: Position) { return JSON.stringify(position) }

export function decodePosition(text: string | null | undefined): Position | null {
  if (!text?.startsWith('{')) return null
  try {
    const value = JSON.parse(text)
    if (typeof value?.xPath !== 'string' || !value.xPath) return null
    return {
      xPath: value.xPath,
      xPathEnd: typeof value.xPathEnd === 'string' ? value.xPathEnd : undefined,
      page: Number.isSafeInteger(value.page) ? value.page : 0,
      pagesCount: Number.isSafeInteger(value.pagesCount) ? value.pagesCount : 0,
      ratio: Number.isFinite(value.ratio) ? value.ratio : 0,
      configHash: Number.isSafeInteger(value.configHash) ? value.configHash : 0,
      version: 2,
    }
  } catch { return null }
}

export const isLegacyCfi = (text: string | null | undefined) => !!text?.startsWith('epubcfi(')

/** `generated` marks the chapters added by `withSections`, not in the book's own table of contents. */
export type Chapter = { title: string; level: number; page: number; xpath: string; generated?: boolean }
export type PageText = { boxes: number[]; text: string[] }
export type SearchHit = { page: number; start: string; end: string; excerpt: string }
export type Link = { page: number; left: number; top: number; right: number; bottom: number }

export const era = {
  /** `height`: the height of the pages, which a scrolled PDF chooses itself. */
  open: (bookId: string, layout: Layout) => invoke<{ pages: number; height?: number }>('era_open', { bookId, layout }),
  close: (bookId: string) => invoke<void>('era_close', { bookId }),
  outline: (bookId: string) => invoke<Chapter[]>('era_outline', { bookId }),
  pageXPath: (bookId: string, page: number) => invoke<string>('era_page_xpath', { bookId, page }),
  pagesOf: (bookId: string, xpaths: string[]) => invoke<number[]>('era_pages_of', { bookId, xpaths }),
  pageText: (bookId: string, page: number) => invoke<PageText>('era_page_text', { bookId, page }),
  xpathAt: (bookId: string, page: number, index: number, end: boolean) => invoke<string>('era_xpath_at', { bookId, page, index, end }),
  /** `column` is the page in one-column layouts, and 2 × spread (+ 1 for the right column) in two-column ones. */
  rangeBoxes: (bookId: string, column: number, start: string, end: string) => invoke<number[]>('era_range_boxes', { bookId, page: column, start, end }),
  links: (bookId: string, page: number) => invoke<Link[]>('era_links', { bookId, page }),
  search: (bookId: string, query: string, from: number, to: number) => invoke<SearchHit[]>('era_search', { bookId, query, from, to }),
  searchBoxes: (bookId: string, page: number, query: string) => invoke<number[]>('era_search_boxes', { bookId, page, query }),
  legacyRatio: (bookId: string, cfi: string) => invoke<number>('era_legacy_ratio', { bookId, cfi }),
  async render(bookId: string, page: number, layout: Layout) {
    const pixels = await invoke<ArrayBuffer>('era_render', { bookId, page })
    // The engine paints opaque RGBA, the byte order ImageData expects.
    return createImageBitmap(new ImageData(new Uint8ClampedArray(pixels), layout.width, layout.height))
  },
}

// Each file of the book is a DocFragment in the engine's document, numbered
// from 1 in reading order. The table of contents points into them too.
const fragmentOf = (xpath: string) => Number(xpath.match(/^\/body\/DocFragment\[(\d+)\]/)?.[1] ?? NaN)
const partTitle = /^(?:livro|parte|volume|tomo|book|part)\b/i

/** Pages where the book files from `from` up to (not including) `limit` start.
 * The engine answers -1 for a file it does not have; a whole batch of those
 * means the book has ended. */
async function fragmentPages(bookId: string, from: number, limit: number) {
  const found: { page: number; xpath: string }[] = []
  for (let start = from; start < limit; start += 100) {
    const xpaths = Array.from({ length: Math.min(limit, start + 100) - start }, (_, i) => `/body/DocFragment[${start + i}]`)
    const pages = await era.pagesOf(bookId, xpaths)
    if (pages.every(page => page < 0)) break
    pages.forEach((page, i) => { if (page >= 0) found.push({ page, xpath: xpaths[i] }) })
  }
  return found
}

/** Adds the chapters that the index showed before the engine change. Some
 * EPUBs (such as Duna) list only their parts, "Livro primeiro" and so on,
 * leaving out the chapters inside them. Each file between such a part and the
 * next entry becomes "Capítulo N" under it. A book without a table of contents
 * gets one chapter per file. */
export async function withSections(bookId: string, outline: Chapter[]): Promise<Chapter[]> {
  const chapters = (found: { page: number; xpath: string }[], level: number) =>
    found.map((item, i) => ({ title: t("Capítulo {0}", i + 1), level, page: item.page, xpath: item.xpath, generated: true }))
  if (!outline.length) return chapters(await fragmentPages(bookId, 1, Infinity), 0)
  const boundaries = [...new Set(outline.map(item => fragmentOf(item.xpath)).filter(Number.isFinite))].sort((a, b) => a - b)
  const result: Chapter[] = []
  for (const [i, item] of outline.entries()) {
    result.push(item)
    const fragment = fragmentOf(item.xpath)
    const hasChildren = (outline[i + 1]?.level ?? -1) > item.level
    if (hasChildren || !Number.isFinite(fragment) || !partTitle.test(item.title.trim())) continue
    const limit = boundaries.find(boundary => boundary > fragment) ?? Infinity
    result.push(...chapters(await fragmentPages(bookId, fragment + 1, limit), item.level + 1))
  }
  return result
}

/** Rendered pages of the current layout, most recent last. A page is
 * requested once even when several views ask for it at the same time. */
export class PageCache {
  private pages = new Map<number, Promise<ImageBitmap>>()
  constructor(readonly bookId: string, readonly layout: Layout, readonly hash: number, private limit = 14) {}
  get(page: number) {
    let image = this.pages.get(page)
    if (image) this.pages.delete(page)
    else {
      image = era.render(this.bookId, page, this.layout)
      image.catch(() => this.pages.get(page) === image && this.pages.delete(page))
    }
    this.pages.set(page, image)
    while (this.pages.size > this.limit) {
      const [oldest, bitmap] = this.pages.entries().next().value!
      this.pages.delete(oldest)
      void bitmap.then(b => b.close(), () => undefined)
    }
    return image
  }
  peek(page: number) { return this.pages.has(page) }
  clear() {
    for (const bitmap of this.pages.values()) void bitmap.then(b => b.close(), () => undefined)
    this.pages.clear()
  }
}

/** Paints a page bitmap into a canvas sized to its element in device pixels. */
export function paint(canvas: HTMLCanvasElement, bitmap: ImageBitmap) {
  if (canvas.width !== bitmap.width) canvas.width = bitmap.width
  if (canvas.height !== bitmap.height) canvas.height = bitmap.height
  canvas.getContext('2d', { alpha: false })?.drawImage(bitmap, 0, 0)
}
