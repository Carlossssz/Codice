const interactive = 'a[href],button,input,textarea,select,summary,[contenteditable],.reader-selection-handle'

export function listenToPage(
  target: HTMLElement | Document,
  page: HTMLElement,
  onTap: (fraction: number) => void,
  onSwipe: (forward: boolean) => void,
  onDrag: (offset: number | null) => void,
  hasSelection?: () => boolean,
) {
  const doc = target.ownerDocument ?? target as Document
  let start: { x: number; y: number; id: number; time: number; dragging: boolean } | null = null
  let tapPending = false
  const selecting = () => hasSelection?.() || doc.getSelection()?.isCollapsed === false
  function isInteractive(event: Event) {
    return !!(event.target as Element | null)?.closest?.(interactive)
  }
  function fraction(clientX: number) {
    const { left, width } = page.getBoundingClientRect()
    const offset = doc.defaultView?.frameElement?.getBoundingClientRect().left ?? 0
    return width ? (clientX + offset - left) / width : .5
  }
  function down(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return
    start = null
    tapPending = false
    if (selecting() || isInteractive(event)) return
    start = { x: event.clientX, y: event.clientY, id: event.pointerId, time: performance.now(), dragging: false }
  }
  function up(event: PointerEvent) {
    if (!start || start.id !== event.pointerId) return
    const { x, y, time, dragging } = start
    start = null
    const dx = event.clientX - x
    const dy = event.clientY - y
    const elapsed = performance.now() - time
    const minSwipe = event.pointerType === 'mouse' ? 45 : elapsed <= 180 ? 14 : 22
    if (!selecting() && Math.abs(dx) >= minSwipe && Math.abs(dx) > 1.35 * Math.abs(dy)) {
      onSwipe(dx < 0)
    } else {
      onDrag(null)
      if (!dragging && !selecting() && Math.hypot(dx, dy) <= 12 && elapsed <= 500 && !isInteractive(event)) tapPending = true
    }
  }
  function move(event: PointerEvent) {
    if (!start || start.id !== event.pointerId || event.pointerType === 'mouse' || selecting()) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.dragging) {
      if (Math.abs(dx) <= 5 || Math.abs(dx) <= 1.35 * Math.abs(dy)) return
      start.dragging = true
    }
    onDrag(dx)
  }
  function click(event: MouseEvent) {
    const tap = tapPending
    tapPending = false
    if (!tap || selecting() || isInteractive(event) || event.defaultPrevented) return
    // Android may retarget its synthesized click if the new panel is mounted on pointerup.
    onTap(fraction(event.clientX))
  }
  function cancel() { start = null; tapPending = false; onDrag(null) }
  target.addEventListener('pointerdown', down as EventListener)
  target.addEventListener('pointerup', up as EventListener)
  target.addEventListener('pointermove', move as EventListener)
  target.addEventListener('pointercancel', cancel)
  target.addEventListener('click', click as EventListener)
  return () => {
    target.removeEventListener('pointerdown', down as EventListener)
    target.removeEventListener('pointerup', up as EventListener)
    target.removeEventListener('pointermove', move as EventListener)
    target.removeEventListener('pointercancel', cancel)
    target.removeEventListener('click', click as EventListener)
  }
}
