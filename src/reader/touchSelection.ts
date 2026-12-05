const highlightName = 'folio-touch-selection'

export function bindTouchSelection(doc: Document, surface: HTMLElement, host: HTMLElement,
  change: (range: Range | null) => void) {
  const frame = doc.defaultView as typeof window | null
  if (!frame?.frameElement || !doc.head) return
  const frameElement = frame.frameElement
  const registry = frame?.CSS?.highlights
  const Highlight = frame?.Highlight
  const overlay = registry && Highlight ? null : surface.appendChild(surface.ownerDocument.createElement('div'))
  if (overlay) overlay.className = 'reader-selection-overlay'
  const style = doc.head.appendChild(doc.createElement('style'))
  style.textContent = `
    body, body * { -webkit-user-select:none !important; user-select:none !important; }
    ::highlight(${highlightName}) { background-color:#739dff80; }
  `
  let range: Range | null = null
  let press: { x: number; y: number; id: number; adjusting: boolean } | null = null
  let hold = 0
  const ends = ['start', 'end'] as const
  const handles = ends.map(end => {
    const handle = surface.ownerDocument.createElement('span')
    handle.className = 'reader-selection-handle reader-selection-handle-' + end
    handle.hidden = true
    handle.setAttribute('aria-hidden', 'true')
    return surface.appendChild(handle)
  })

  function update(next: Range | null) {
    range = next
    if (next && Highlight) registry?.set(highlightName, new Highlight(next))
    else registry?.delete(highlightName)
    const content = frameElement.getBoundingClientRect()
    const area = surface.getBoundingClientRect()
    if (overlay) {
      const visible = host.getBoundingClientRect()
      const highlights = Array.from(next?.getClientRects() ?? []).flatMap(rect => {
        const left = Math.max(visible.left, content.left + rect.left)
        const right = Math.min(visible.right, content.left + rect.right)
        const top = Math.max(visible.top, content.top + rect.top)
        const bottom = Math.min(visible.bottom, content.top + rect.bottom)
        if (left >= right || top >= bottom) return []
        const mark = overlay.ownerDocument.createElement('span')
        Object.assign(mark.style, { left: left - area.left + 'px', top: top - area.top + 'px',
          width: right - left + 'px', height: bottom - top + 'px' })
        return [mark]
      })
      overlay.replaceChildren(...highlights)
    }
    handles.forEach((handle, i) => {
      const edge = next?.cloneRange()
      edge?.collapse(i === 0)
      const rect = edge?.getClientRects()[0]
      handle.hidden = !rect
      if (!rect) return
      handle.style.left = content.left + rect.left - area.left + 'px'
      handle.style.top = content.top + rect.bottom - area.top + 'px'
    })
    change(next)
  }

  function caret(x: number, y: number) {
    const point = doc.caretRangeFromPoint(x, y)
    return point?.startContainer.nodeType === Node.TEXT_NODE && doc.body.contains(point.startContainer) ? point : null
  }

  function selectWord(x: number, y: number) {
    const point = caret(x, y)
    if (!point) return
    const node = point.startContainer as Text
    const offset = point.startOffset
    const words = node.data.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’–-][\p{L}\p{M}\p{N}]+)*/gu)
    for (const word of words) {
      const end = word.index + word[0].length
      if (offset < word.index || offset > end) continue
      point.setStart(node, word.index)
      point.setEnd(node, end)
      update(point)
      return
    }
  }

  function extend(end: typeof ends[number], point: Range | null) {
    if (!range || !point) return
    const fixed = range.cloneRange()
    fixed.collapse(end === 'end')
    const order = point.compareBoundaryPoints(Range.START_TO_START, fixed)
    if (end === 'start' ? order >= 0 : order <= 0) return
    const next = range.cloneRange()
    if (end === 'start') next.setStart(point.startContainer, point.startOffset)
    else next.setEnd(point.startContainer, point.startOffset)
    if (next.toString().trim()) update(next)
  }

  handles.forEach((handle, i) => {
    handle.onpointerdown = event => {
      if (event.isPrimary) handle.setPointerCapture(event.pointerId)
    }
    handle.onpointermove = event => {
      if (!handle.hasPointerCapture(event.pointerId)) return
      const area = host.getBoundingClientRect()
      const frameBounds = frameElement.getBoundingClientRect()
      const x = Math.max(area.left + 1, Math.min(area.right - 1, event.clientX))
      const y = Math.max(area.top + 1, Math.min(area.bottom - 1, event.clientY - 15))
      extend(ends[i], caret(x - frameBounds.left, y - frameBounds.top))
    }
  })

  function down(event: PointerEvent) {
    if (!event.isPrimary || event.pointerType !== 'touch' || (event.target as Element | null)?.closest?.('a[href], input, button')) return
    const start = { id: event.pointerId, x: event.clientX, y: event.clientY, adjusting: false }
    press = start
    hold = window.setTimeout(() => {
      selectWord(start.x, start.y)
      start.adjusting = !!range
    }, 450)
  }
  function move(event: PointerEvent) {
    if (!press || press.id !== event.pointerId) return
    if (press.adjusting) extend('end', caret(event.clientX, event.clientY))
    else if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
      window.clearTimeout(hold)
      press = null
    }
  }
  function end(event: PointerEvent) {
    if (press?.id !== event.pointerId) return
    window.clearTimeout(hold)
    if (!press.adjusting && event.type === 'pointerup' && range) update(null)
    press = null
  }
  function context(event: Event) { event.preventDefault() }
  doc.addEventListener('pointerdown', down)
  doc.addEventListener('pointermove', move)
  doc.addEventListener('pointerup', end)
  doc.addEventListener('pointercancel', end)
  doc.addEventListener('contextmenu', context)
  return {
    clear: () => update(null),
    destroy() {
      window.clearTimeout(hold)
      registry?.delete(highlightName)
      overlay?.remove()
      handles.forEach(handle => handle.remove())
      style.remove()
      doc.removeEventListener('pointerdown', down)
      doc.removeEventListener('pointermove', move)
      doc.removeEventListener('pointerup', end)
      doc.removeEventListener('pointercancel', end)
      doc.removeEventListener('contextmenu', context)
    },
  }
}
