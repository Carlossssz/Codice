import { useEffect, useRef } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'

/** A sitting with a book, as the statistics keep it (reading_sessions). */
export type Session = { id: string; startedAt: number; endedAt: number; seconds: number; pages: number; fraction: number }

/** A pause longer than this, with no page turned, is not reading: the
 * session ends at the last page turned and a new one starts at the next. */
export const IDLE_MS = 10 * 60_000
/** A session shorter than this, with no page turned, is not kept. */
const SHORTEST_MS = 20_000
/** While reading, the session in progress is saved this often. */
const SAVE_EVERY_MS = 30_000

function randomId() {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Counts the time spent reading a book and the pages turned. Time runs from
 * one page turn (or the opening) to the next, unless the pause is longer than
 * [IDLE_MS] or the app leaves the screen; a page counts when the reader goes
 * to the next one, not when it jumps (index, search, slider).
 */
export class SessionTracker {
  private current: Session | null = null
  private last = 0
  private saved = 0
  private place: { page: number; total: number } | null = null
  /** When the attention reminder took the page, while it is showing. */
  private pausedAt: number | null = null
  /** The sessions saved while this reader was open, by id, as last saved. */
  readonly kept = new Map<string, Session>()

  private readonly save: (session: Session) => void
  private readonly now: () => number

  constructor(save: (session: Session) => void, now: () => number = Date.now) {
    this.save = save
    this.now = now
  }

  /** The reader shows [page] of [total] (the engine's pages: spreads with
   * two columns); [columns] pages of the reader's in each. */
  show(page: number, total: number, columns: number) {
    const time = this.now()
    const before = this.place
    this.place = { page, total }
    // A turn after a long pause starts a session but is not counted: the
    // time on that page was not.
    const resumed = this.tick(time)
    const turned = !resumed && before !== null && before.total === total && page === before.page + 1
    if (turned && this.current) {
      this.current.pages += columns
      this.current.fraction = Math.min(1, this.current.fraction + 1 / total)
    }
    if (turned || time - this.saved >= SAVE_EVERY_MS) this.flush(false)
  }

  /** The sessions of this sitting with the book, the one in progress with
   * the time since the last page turn (until the pause is too long): what the
   * reader counts down from the daily goal. */
  sessions(time = this.now()): Session[] {
    const list = [...this.kept.values()].filter(session => session.id !== this.current?.id)
    if (this.current) {
      const gap = this.pausedAt === null ? time - this.last : 0
      const seconds = this.current.seconds + (gap <= IDLE_MS ? Math.floor(gap / 1000) : 0)
      list.push({ ...this.current, seconds })
    }
    return list
  }

  /** The attention reminder is on the page: the reader is not reading, and
   * the time stops (the session and the daily goal) until [resume]. */
  pause() {
    if (this.pausedAt !== null) return
    const time = this.now()
    if (this.current) this.tick(time)
    this.pausedAt = time
  }

  /** The reminder was dismissed: the time runs again from now. A pause
   * longer than [IDLE_MS] ends the session, as a long pause does. */
  resume() {
    if (this.pausedAt === null) return
    const time = this.now()
    const long = time - this.pausedAt > IDLE_MS
    this.pausedAt = null
    if (this.current && long) { this.flush(true); this.current = null }
    this.last = time
  }

  /** The reader closes or the app leaves the screen. */
  stop() {
    if (!this.current) return
    this.tick(this.now(), true)
    this.flush(true)
    this.current = null
  }

  /** Counts the time since the last page turn, and starts a session if there
   * is none. A long pause ends the session before. True when a session
   * started. */
  private tick(time: number, closing = false) {
    // Paused by the reminder: none of that time counts.
    if (this.pausedAt !== null && this.current) {
      if (time - this.pausedAt > IDLE_MS) { this.flush(true); this.current = null }
      this.last = time
    }
    const gap = time - this.last
    if (this.current && gap > IDLE_MS) {
      this.flush(true)
      this.current = null
    }
    if (!this.current) {
      if (closing) return false
      this.current = { id: randomId(), startedAt: time, endedAt: time, seconds: 0, pages: 0, fraction: 0 }
      this.saved = time
      this.last = time
      return true
    } else {
      this.current.seconds += Math.round(gap / 1000)
      this.current.endedAt = time
    }
    this.last = time
    return false
  }

  private flush(ending: boolean) {
    const session = this.current
    if (!session) return
    if (session.pages === 0 && session.seconds * 1000 < SHORTEST_MS) return
    // Seconds are counted in whole steps; the clock never shows less.
    session.seconds = Math.min(session.seconds, Math.floor((session.endedAt - session.startedAt) / 1000) + 1)
    this.saved = this.now()
    this.kept.set(session.id, { ...session })
    this.save({ ...session })
    if (ending) this.current = null
  }
}

/** Records the reading sessions of the book on screen. */
export function useReadingSession(bookId: string, place: { page: number; total: number; columns: number } | null) {
  const tracker = useRef<SessionTracker | null>(null)
  useEffect(() => {
    const save = (session: Session) => {
      if (isTauri()) void invoke('record_reading_session', { bookId, session }).catch(() => undefined)
    }
    const current = new SessionTracker(save)
    tracker.current = current
    const away = () => { if (document.visibilityState === 'hidden') current.stop() }
    document.addEventListener('visibilitychange', away)
    window.addEventListener('pagehide', away)
    return () => {
      document.removeEventListener('visibilitychange', away)
      window.removeEventListener('pagehide', away)
      current.stop()
      tracker.current = null
    }
  }, [bookId])
  const page = place?.page
  const total = place?.total
  const columns = place?.columns ?? 1
  useEffect(() => {
    if (page === undefined || total === undefined || document.visibilityState === 'hidden') return
    tracker.current?.show(page, total, columns)
  }, [page, total, columns])
  // Back on screen: the page on screen starts a new session.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible' && page !== undefined && total !== undefined) tracker.current?.show(page, total, columns)
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [page, total, columns])
  return tracker
}
