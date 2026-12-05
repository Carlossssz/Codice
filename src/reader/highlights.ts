import { EpubCFI } from 'epubjs'
import type { ReadingItem } from './readingItems'

export function indexHighlights(items: ReadingItem[]) {
  const chapters = new Map<number, { point: EpubCFI; color: string }[]>()
  for (const item of items) {
    if (!item.color || !/^#[\da-f]{6}$/i.test(item.color)) continue
    try {
      const point = new EpubCFI(item.cfi)
      const marks = chapters.get(point.spinePos) ?? []
      marks.push({ point, color: item.color })
      chapters.set(point.spinePos, marks)
    } catch { /* A stale citation should not interrupt reading. */ }
  }
  return chapters
}

export type ChapterHighlights = ReturnType<typeof indexHighlights>

export function paintHighlights(doc: Document, chapters: ChapterHighlights) {
  const frame = doc.defaultView as typeof window | null
  const registry = frame?.CSS?.highlights
  if (!registry || !frame?.Highlight || !doc.head) return
  const grouped = new Map<string, Range[]>()
  const section = doc.documentElement.getAttribute('data-folio-section')
  const marks = section === null ? [] : chapters.get(Number(section)) ?? []
  for (const { point, color } of marks) {
    try {
      const range = point.toRange(doc)
      if (!range || range.collapsed) continue
      const spans = grouped.get(color) ?? []
      spans.push(range)
      grouped.set(color, spans)
    } catch { /* Continue drawing the other marks. */ }
  }
  for (const name of registry.keys()) if (name.startsWith('folio-mark-')) registry.delete(name)
  const existing = doc.head.querySelector('style[data-folio-highlights]')
  if (!grouped.size) { existing?.remove(); return }
  const style = existing ?? doc.head.appendChild(doc.createElement('style'))
  style.setAttribute('data-folio-highlights', '')
  style.textContent = [...grouped].map(([color, ranges]) => {
    const name = 'folio-mark-' + color.slice(1)
    registry.set(name, new frame.Highlight(...ranges))
    return `::highlight(${name}) { background-color: ${color}8c; }`
  }).join('\n')
}
