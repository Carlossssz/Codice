// Saved quotes are drawn over the painted page. Each quote stores the
// XPointers of its first and last character; the engine returns the boxes
// that cover the part of the range shown on a given page.
import { decodePosition, era } from './era'
import type { ReadingItem } from './readingItems'

export type Mark = { start: string; end: string; color: string }
export type MarkRect = { left: number; top: number; right: number; bottom: number; color: string }

export function marksOf(items: ReadingItem[]): Mark[] {
  return items.flatMap(item => {
    if (!item.excerpt || !item.color || !/^#[\da-f]{6}$/i.test(item.color)) return []
    const position = decodePosition(item.cfi)
    return position?.xPathEnd ? [{ start: position.xPath, end: position.xPathEnd, color: item.color }] : []
  })
}

/** Finds and caches the marks shown on each page of one layout. */
export class MarkIndex {
  private spans: Promise<{ mark: Mark; first: number; last: number }[]>
  private pages = new Map<number, Promise<MarkRect[]>>()
  constructor(private bookId: string, marks: Mark[]) {
    const ends = marks.flatMap(mark => [mark.start, mark.end])
    this.spans = !ends.length ? Promise.resolve([]) : era.pagesOf(bookId, ends).then(pages =>
      marks.flatMap((mark, i) => {
        const [first, last] = [pages[2 * i], pages[2 * i + 1]]
        return first >= 0 && last >= first ? [{ mark, first, last }] : []
      }))
  }
  /** Pages count spreads; a two-column spread asks for each of its columns. */
  rects(page: number, columns: number) {
    let rects = this.pages.get(page)
    if (!rects) {
      rects = this.spans.then(spans => Promise.all(spans
        .filter(span => span.first <= page && span.last >= page)
        .map(async ({ mark }) => {
          const boxes: MarkRect[] = []
          for (let column = page * columns; column < (page + 1) * columns; column++) {
            const raw = await era.rangeBoxes(this.bookId, column, mark.start, mark.end).catch(() => [])
            for (let i = 0; i + 3 < raw.length; i += 4) {
              boxes.push({ left: raw[i], top: raw[i + 1], right: raw[i + 2], bottom: raw[i + 3], color: mark.color })
            }
          }
          return boxes
        }))).then(groups => dedupe(groups.flat()))
      this.pages.set(page, rects)
    }
    return rects
  }
}

/** Guards against a column reporting the same box twice. */
function dedupe(rects: MarkRect[]) {
  const seen = new Set<string>()
  return rects.filter(rect => {
    const key = [rect.left, rect.top, rect.right, rect.bottom, rect.color].map(v => typeof v === 'number' ? v.toFixed(4) : v).join()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
