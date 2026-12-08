import { receiveUpdate } from './updates'

interface WidgetPort {
  postMessage(message: string): void
  onmessage: ((event: MessageEvent<string>) => void) | null
}

declare global {
  interface Window { FolioWidget?: WidgetPort }
}

type ReadRequest = { kind: 'book'; id: string } | { kind: 'epub'; token: string; name: string } |
  { kind: 'epub-error'; message: string }

type ReaderTouch = { phase: 'down'; x: number; y: number } | { phase: 'end' }
const readerTouches = new EventTarget()
const readerViewport = new EventTarget()
/** Replies to Google sign-in requests (google.ts). */
export const googleReplies = new EventTarget()

export function fullscreenViewport(): Promise<{ width: number; height: number } | null> {
  if (!window.FolioWidget) return Promise.resolve(/Android/i.test(navigator.userAgent) ? null : { width: innerWidth, height: innerHeight })
  return new Promise(resolve => {
    const receive = (event: Event) => {
      window.clearTimeout(timeout)
      resolve((event as CustomEvent<{width: number; height: number}>).detail)
    }
    const timeout = window.setTimeout(() => {
      readerViewport.removeEventListener('size', receive)
      resolve(null)
    }, 1000)
    readerViewport.addEventListener('size', receive, { once: true })
    window.FolioWidget?.postMessage('reader-viewport')
  })
}

export function listenForReaderTouches(touch: (event: ReaderTouch) => void) {
  const listener = (event: Event) => touch((event as CustomEvent<ReaderTouch>).detail)
  readerTouches.addEventListener('touch', listener)
  return () => readerTouches.removeEventListener('touch', listener)
}

export function listenForAndroidRead(open: (request: ReadRequest) => void) {
  const port = window.FolioWidget
  if (!port) return
  port.onmessage = ({ data }) => {
    if (/^[a-f0-9]{64}$/.test(data)) { open({ kind: 'book', id: data }); return }
    let request
    try { request = JSON.parse(data) } catch { return }
    if (request?.kind === 'reader-viewport') {
      const width = Math.round(request.width / devicePixelRatio)
      const height = Math.round(request.height / devicePixelRatio)
      if (width > 0 && height > 0) readerViewport.dispatchEvent(new CustomEvent('size', { detail: { width, height } }))
      return
    }
    if (request?.kind === 'update') { receiveUpdate(request); return }
    if (request?.kind === 'google' && Number.isSafeInteger(request.request)) {
      googleReplies.dispatchEvent(new CustomEvent('reply', { detail: request }))
      return
    }
    if (request?.kind === 'reader-touch') {
      if (request.phase === 'end' || (request.phase === 'down' && Number.isFinite(request.x) && Number.isFinite(request.y))) {
        readerTouches.dispatchEvent(new CustomEvent('touch', { detail: request }))
      }
      return
    }
    if (request?.kind === 'epub' && typeof request.token === 'string' &&
        /^[a-f0-9]{32}$/.test(request.token) && typeof request.name === 'string') {
      open({ kind: 'epub', token: request.token, name: request.name })
    } else if (request?.kind === 'epub-error' && typeof request.message === 'string') {
      open({ kind: 'epub-error', message: request.message })
    }
  }
  port.postMessage('ready')
  return () => { port.onmessage = null }
}

export function refreshWidgets() { window.FolioWidget?.postMessage('refresh') }

/** The look of the cover widgets on the home screen. */
export type WidgetStyle = 'plain' | 'wood' | 'gold' | 'book'
const widgetStyleKey = 'codice.widgetStyle'
/** Whether this device has cover widgets (Android). */
export const widgetsAvailable = () => !!window.FolioWidget
export function widgetStyle(): WidgetStyle {
  try {
    const saved = localStorage.getItem(widgetStyleKey)
    return saved === 'plain' || saved === 'wood' || saved === 'book' ? saved : 'gold'
  } catch { return 'gold' }
}
/** Android keeps the choice for the widgets and draws them again. */
export function setWidgetStyle(style: WidgetStyle) {
  try { localStorage.setItem(widgetStyleKey, style) } catch { /* the widgets still change */ }
  window.FolioWidget?.postMessage('widget-' + style)
}

export function setReaderFullscreen(active: boolean) {
  window.FolioWidget?.postMessage(active ? 'reader-fullscreen' : 'reader-exit')
}

export function setNativeSelectionMenu(visible: boolean) {
  window.FolioWidget?.postMessage(visible ? 'reader-selection-default' : 'reader-selection-custom')
}
