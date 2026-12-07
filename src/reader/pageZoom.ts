// Zoom on the page in full screen. Two fingers spread to enlarge the painted
// page and close to bring it back; a double tap also brings it back. (On
// Windows, Ctrl + wheel or Ctrl + =/−/0 do the same, and a double click
// undoes it.) One finger or the mouse moves the enlarged page. While it is enlarged its pointers belong to the zoom: taps,
// swipes, the page turn, selection and links wait until it returns.
//
// The engine paints each page at the screen's resolution, so the enlarged
// page is the same bitmap scaled up: text gets softer as the zoom grows.

const maxScale = 4
type View = { scale: number; x: number; y: number }
type Pointer = { x: number; y: number }

export function bindPageZoom(surface: HTMLElement, host: HTMLElement, options: {
  enabled: () => boolean
  change: (zoomed: boolean) => void
}) {
  const doc = surface.ownerDocument
  const view: View = { scale: 1, x: 0, y: 0 }
  const pointers = new Map<number, Pointer>()
  // Pointers this module handles; nothing else on the page sees their events.
  const owned = new Set<number>()
  let pinch: { distance: number; content: Pointer; view: View } | null = null
  let pan: { id: number; start: Pointer; view: View; moved: boolean } | null = null
  let swallowClick = 0
  // The last tap on the enlarged page, to find a double tap.
  let lastTap: { time: number; at: Pointer } | null = null

  const zoomed = () => view.scale > 1

  /** The page's top left corner on screen, as it lies without the zoom. */
  function origin() {
    const area = surface.getBoundingClientRect()
    return { x: area.left + host.offsetLeft, y: area.top + host.offsetTop }
  }
  function local(event: { clientX: number; clientY: number }): Pointer {
    const { x, y } = origin()
    return { x: event.clientX - x, y: event.clientY - y }
  }

  function apply(next: View, animate = false) {
    const wasZoomed = zoomed()
    const width = host.offsetWidth, height = host.offsetHeight
    const scale = Math.min(maxScale, Math.max(1, next.scale))
    view.scale = scale
    view.x = Math.min(0, Math.max(width - width * scale, next.x))
    view.y = Math.min(0, Math.max(height - height * scale, next.y))
    host.style.transition = animate ? 'transform .18s ease-out' : ''
    host.style.transformOrigin = '0 0'
    host.style.transform = scale === 1 ? '' : `translate(${view.x}px, ${view.y}px) scale(${scale})`
    if (wasZoomed !== zoomed()) {
      surface.toggleAttribute('data-zoomed', zoomed())
      options.change(zoomed())
    }
  }

  /** Scales by `factor` keeping the page point under `at` where it is. */
  function zoomAround(at: Pointer, factor: number, animate = false) {
    const content = { x: (at.x - view.x) / view.scale, y: (at.y - view.y) / view.scale }
    const scale = Math.min(maxScale, Math.max(1, view.scale * factor))
    apply({ scale, x: at.x - content.x * scale, y: at.y - content.y * scale }, animate)
  }

  function reset(animate = false) {
    pinch = null
    pan = null
    if (view.scale !== 1 || host.style.transform) apply({ scale: 1, x: 0, y: 0 }, animate)
  }

  /** Tells the page's other listeners that a pointer they follow is gone,
   * so a press does not become a selection or a half page turn. */
  function release(id: number) {
    surface.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, isPrimary: true, bubbles: true }))
  }

  function own(event: PointerEvent) {
    owned.add(event.pointerId)
    event.stopImmediatePropagation()
  }

  function startPinch() {
    const [a, b] = [...pointers.values()]
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    pinch = {
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      content: { x: (middle.x - view.x) / view.scale, y: (middle.y - view.y) / view.scale },
      view: { ...view },
    }
    pan = null
  }

  function down(event: PointerEvent) {
    if (!event.isTrusted) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    pointers.set(event.pointerId, local(event))
    if (!options.enabled()) { if (zoomed()) reset(); return }
    if (pointers.size === 2 && event.pointerType !== 'mouse') {
      // The first finger went to the page as a press; take it back.
      for (const id of pointers.keys()) if (!owned.has(id)) { owned.add(id); if (id !== event.pointerId) release(id) }
      own(event)
      startPinch()
      return
    }
    if (zoomed() || owned.size) {
      own(event)
      if (pointers.size === 1) pan = { id: event.pointerId, start: local(event), view: { ...view }, moved: false }
      if (event.pointerType === 'mouse') surface.setPointerCapture?.(event.pointerId)
    }
  }

  function move(event: PointerEvent) {
    if (!event.isTrusted || !pointers.has(event.pointerId)) return
    pointers.set(event.pointerId, local(event))
    if (!owned.has(event.pointerId)) return
    event.stopImmediatePropagation()
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()]
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const scale = pinch.view.scale * Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance
      // A little below 1 while pinching, so the fingers feel the end.
      const shown = Math.max(.85, Math.min(maxScale, scale))
      if (shown < 1) {
        host.style.transition = ''
        host.style.transformOrigin = `${middle.x}px ${middle.y}px`
        host.style.transform = `scale(${shown})`
        view.scale = 1; view.x = 0; view.y = 0
        if (surface.hasAttribute('data-zoomed')) { surface.removeAttribute('data-zoomed'); options.change(false) }
        return
      }
      apply({ scale: shown, x: middle.x - pinch.content.x * shown, y: middle.y - pinch.content.y * shown })
      return
    }
    if (pan?.id === event.pointerId) {
      const at = local(event)
      const dx = at.x - pan.start.x, dy = at.y - pan.start.y
      if (!pan.moved && Math.hypot(dx, dy) < 8) return
      pan.moved = true
      apply({ scale: view.scale, x: pan.view.x + dx, y: pan.view.y + dy })
    }
  }

  function up(event: PointerEvent) {
    if (!event.isTrusted) return
    pointers.delete(event.pointerId)
    if (!owned.delete(event.pointerId)) return
    event.stopImmediatePropagation()
    swallowClick = performance.now() + 450
    if (pinch) {
      if (pointers.size >= 2) { startPinch(); return }
      pinch = null
      // The pinch ended below or near the page's own size: let it settle there.
      if (view.scale < 1.05 || !host.style.transform.includes('translate')) reset(true)
      // The finger still down goes on moving the page.
      const [rest] = [...pointers.entries()]
      if (rest && owned.has(rest[0])) pan = { id: rest[0], start: rest[1], view: { ...view }, moved: true }
      return
    }
    const tapped = pan?.id === event.pointerId && !pan.moved && event.type === 'pointerup'
    pan = null
    if (!tapped) { lastTap = null; return }
    const at = local(event), time = performance.now()
    if (lastTap && time - lastTap.time <= 350 && Math.hypot(at.x - lastTap.at.x, at.y - lastTap.at.y) <= 40) {
      lastTap = null
      reset(true)
    } else lastTap = { time, at }
  }

  function click(event: MouseEvent) {
    if (performance.now() > swallowClick) return
    swallowClick = 0
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  function wheel(event: WheelEvent) {
    if (!event.ctrlKey || !options.enabled()) return
    event.preventDefault()
    zoomAround(local(event), Math.exp(-event.deltaY * .0025))
  }

  function key(event: KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || !options.enabled()) return
    if ((event.target as Element | null)?.closest?.('input,textarea,[contenteditable]')) return
    const center = { x: host.offsetWidth / 2, y: host.offsetHeight / 2 }
    if (event.key === '+' || event.key === '=') zoomAround(center, 1.25, true)
    else if (event.key === '-') zoomAround(center, 1 / 1.25, true)
    else if (event.key === '0') reset(true)
    else return
    event.preventDefault()
  }

  const capture = { capture: true }
  surface.addEventListener('pointerdown', down, capture)
  surface.addEventListener('pointermove', move, capture)
  surface.addEventListener('pointerup', up, capture)
  surface.addEventListener('pointercancel', up, capture)
  surface.addEventListener('click', click, capture)
  surface.addEventListener('wheel', wheel, { passive: false })
  doc.defaultView?.addEventListener('keydown', key)
  return {
    zoomed,
    reset,
    destroy() {
      reset()
      surface.removeEventListener('pointerdown', down, capture)
      surface.removeEventListener('pointermove', move, capture)
      surface.removeEventListener('pointerup', up, capture)
      surface.removeEventListener('pointercancel', up, capture)
      surface.removeEventListener('click', click, capture)
      surface.removeEventListener('wheel', wheel)
      doc.defaultView?.removeEventListener('keydown', key)
    },
  }
}
