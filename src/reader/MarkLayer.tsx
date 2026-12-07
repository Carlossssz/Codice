import type { MarkRect } from './highlights'

/** Quote highlights and the current search hit, over a painted page. */
export function MarkLayer({ rects }: { rects: MarkRect[] }) {
  if (!rects.length) return null
  return <div className="reader-marks" aria-hidden="true">
    {rects.map((rect, i) => <span key={i} style={{
      left: rect.left * 100 + '%', top: rect.top * 100 + '%',
      width: (rect.right - rect.left) * 100 + '%', height: (rect.bottom - rect.top) * 100 + '%',
      backgroundColor: rect.color + '8c',
    }}/>)}
  </div>
}
