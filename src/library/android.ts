import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { isDesktop } from '../platform'
import { receiveUpdate } from './updates'
import { loadSessions } from './readingStats'
import { goalHistory, widgetData } from './readingGoal'
import { t } from "../i18n/index.ts";

interface WidgetPort {
  postMessage(message: string): void
  onmessage: ((event: MessageEvent<string>) => void) | null
}

declare global {
  interface Window { FolioWidget?: WidgetPort }
}

/** A book to open; from the quote widget, with the quote (a reading item) to open at. */
type ReadRequest = { kind: 'book'; id: string; item?: number } | { kind: 'epub'; token: string; name: string } |
  { kind: 'epub-error'; message: string }
/** A collection's widget was tapped: the app shows that collection. */
export const collectionRequests = new EventTarget()

type ReaderTouch = { phase: 'down'; x: number; y: number } | { phase: 'end' }
const readerTouches = new EventTarget()
const readerViewport = new EventTarget()
/** Replies to Google sign-in requests (google.ts). */
export const googleReplies = new EventTarget()
/** Replies of the translator on the phone (translate.ts). */
export const translateReplies = new EventTarget()
const pictureReplies = new EventTarget()
let pictureRequest = 0

/** Whether Android can be asked to open a picture the WebView can't. */
export const picturesAvailable = () => !!window.FolioWidget

/** Android opens the picture (HEIC and others) and gives it back as a JPEG
 * (Pictures.kt); null if it can't either. Both texts are base64. */
export function convertPicture(data: string): Promise<string | null> {
  const port = window.FolioWidget
  if (!port) return Promise.resolve(null)
  const request = ++pictureRequest
  return new Promise(resolve => {
    const done = (result: string | null) => {
      window.clearTimeout(timer)
      pictureReplies.removeEventListener('reply', receive)
      resolve(result)
    }
    const receive = (event: Event) => {
      const reply = (event as CustomEvent<{ request: number; ok: boolean; data?: string }>).detail
      if (reply.request === request) done(reply.ok && reply.data ? reply.data : null)
    }
    const timer = window.setTimeout(() => done(null), 30_000)
    pictureReplies.addEventListener('reply', receive)
    port.postMessage(JSON.stringify({ kind: 'picture', request, data }))
  })
}

function receivePicture(reply: { kind?: string; request?: number } | null) {
  if (reply?.kind !== 'picture' || !Number.isSafeInteger(reply.request)) return false
  pictureReplies.dispatchEvent(new CustomEvent('reply', { detail: reply }))
  return true
}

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

/** Before a profile opens (the list of profiles), only Google's replies and
 * the pictures Android converts are heard. No "ready": books sent to the app wait for the library. */
export function listenForGoogle() {
  const port = window.FolioWidget
  if (!port) return
  port.onmessage = ({ data }) => {
    let request
    try { request = JSON.parse(data) } catch { return }
    if (receivePicture(request)) return
    if (request?.kind === 'google' && Number.isSafeInteger(request.request)) {
      googleReplies.dispatchEvent(new CustomEvent('reply', { detail: request }))
    }
  }
  return () => { if (port.onmessage) port.onmessage = null }
}

export function listenForAndroidRead(open: (request: ReadRequest) => void) {
  // Windows: books opened from the Explorer arrive like Android's shares
  // (desktop.rs copies them where receive_external_epub reads).
  if (!window.FolioWidget && isDesktop && isTauri()) {
    let active = true
    const take = () => invoke<{ token: string; name: string }[]>('opened_files').then(files => {
      if (active) for (const file of files) open({ kind: 'epub', token: file.token, name: file.name })
    }, () => undefined)
    const stop = listen('codice-open-file', () => void take())
    void take()
    return () => { active = false; void stop.then(unlisten => unlisten()) }
  }

  const port = window.FolioWidget
  if (!port) return
  port.onmessage = ({ data }) => {
    if (/^[a-f0-9]{64}$/.test(data)) { open({ kind: 'book', id: data }); return }
    let request
    try { request = JSON.parse(data) } catch { return }
    if (receivePicture(request)) return
    if (request?.kind === 'reader-viewport') {
      const width = Math.round(request.width / devicePixelRatio)
      const height = Math.round(request.height / devicePixelRatio)
      if (width > 0 && height > 0) readerViewport.dispatchEvent(new CustomEvent('size', { detail: { width, height } }))
      return
    }
    if (request?.kind === 'update') { receiveUpdate(request); return }
    if (request?.kind === 'quote' && typeof request.book === 'string' && /^[a-f0-9]{64}$/.test(request.book) && Number.isSafeInteger(request.item)) {
      open({ kind: 'book', id: request.book, item: request.item })
      return
    }
    if (request?.kind === 'collection' && typeof request.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(request.id)) {
      collectionRequests.dispatchEvent(new CustomEvent('open', { detail: request.id }))
      return
    }
    if (request?.kind === 'book-file' && Number.isSafeInteger(request.request)) {
      bookFileReplies.dispatchEvent(new CustomEvent('reply', { detail: request }))
      return
    }
    if (request?.kind === 'google' && Number.isSafeInteger(request.request)) {
      googleReplies.dispatchEvent(new CustomEvent('reply', { detail: request }))
      return
    }
    if (request?.kind === 'translate' && Number.isSafeInteger(request.request)) {
      translateReplies.dispatchEvent(new CustomEvent('reply', { detail: request }))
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

/** Updates the widgets: the app first copies the books and covers they show
 * to plain files (widget_snapshot), since they must not open the database. */
export function refreshWidgets() {
  const port = window.FolioWidget
  if (!port) return
  // The reading goal widget draws from the days read and the goals.
  loadSessions().catch(() => []).then(sessions => invoke('widget_snapshot', { reading: widgetData(sessions, goalHistory()) }))
    .catch(() => undefined).finally(() => port.postMessage('refresh'))
}

/** Whether this device has the home screen widgets (Android). */
export const widgetsAvailable = () => !!window.FolioWidget

/** Turns the app on its side (the reader's rotation button) or back upright;
 * otherwise it stays upright, whatever auto-rotate says. */
export function setLandscape(on: boolean) {
  window.FolioWidget?.postMessage(on ? 'orientation-landscape' : 'orientation-portrait')
}

/** Sends the app to the background, like Android's back on a main screen. */
export function sendAppToBackground() {
  window.FolioWidget?.postMessage('app-background')
}

export function setReaderFullscreen(active: boolean) {
  window.FolioWidget?.postMessage(active ? 'reader-fullscreen' : 'reader-exit')
}

export function setNativeSelectionMenu(visible: boolean) {
  window.FolioWidget?.postMessage(visible ? 'reader-selection-default' : 'reader-selection-custom')
}

const bookFileReplies = new EventTarget()
let bookFileRequest = 0
export const bookFilesAvailable = () => !!window.FolioWidget

/** Saves a downloaded book to Download/Códice, where the reader sees it, or
 * opens Android's share sheet with it (BookFiles.kt). Resolves with a
 * message for the reader, or empty once the share sheet is open. */
export function bookFile(action: 'save' | 'share', id: string, title: string): Promise<string> {
  return bookFileMessage({ action, id, title })
}

/** Opens Android's share sheet with several downloaded books at once. */
export function shareBooks(books: { id: string; title: string }[]): Promise<string> {
  return bookFileMessage({ action: 'share', books: books.map(({ id, title }) => ({ id, title })) })
}

function bookFileMessage(body: Record<string, unknown>): Promise<string> {
  const port = window.FolioWidget
  if (!port) return Promise.reject(new Error(t("Só no aplicativo Android.")))
  const request = ++bookFileRequest
  return new Promise((resolve, reject) => {
    const listener = (event: Event) => {
      const reply = (event as CustomEvent).detail
      if (reply.request !== request) return
      bookFileReplies.removeEventListener('reply', listener)
      if (reply.state === 'saved') resolve(t("Livro salvo em {0}.", (reply.where || t("Download"))))
      else if (reply.state === 'shared') resolve('')
      else reject(new Error(String(reply.message || t("Não foi possível usar o arquivo do livro."))))
    }
    bookFileReplies.addEventListener('reply', listener)
    port.postMessage(JSON.stringify({ kind: 'book-file', request, ...body }))
  })
}
