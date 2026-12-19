import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Session } from '../reader/readingSession'
import { t, locale } from "../i18n/index.ts";

export type BookSession = Session & { bookId: string }

/** Said when the sessions were all deleted, for the pages showing them. */
export const SESSIONS_RESET = 'codice-sessions-reset'

/** Zerar tempo de leitura: every session deleted, here and, at the next sync,
 * in Drive (reading_sessions.rs). */
export async function resetSessions() {
  if (isTauri()) await invoke('reset_reading_sessions')
  window.dispatchEvent(new Event(SESSIONS_RESET))
}

/** The reading sessions of every book (from all devices, through Drive). */
export function loadSessions(): Promise<BookSession[]> {
  return isTauri() ? invoke<BookSession[]>('list_reading_sessions', { bookId: null }) : Promise.resolve([])
}

/** The days of reading the daily rhythm looks back on. */
export const RHYTHM_DAYS = 14
/** Below this much reading with pages turned, there is no pace yet. */
const PACE_MIN_SECONDS = 5 * 60

export type BookStats = {
  seconds: number
  sessions: number
  pages: number
  firstAt: number
  lastAt: number
  /** Pages turned per hour, in the pages of the layouts read. */
  pagesPerHour?: number
  /** Time it would take to read the rest at this book's pace. */
  remainingSeconds?: number
  /** Time read per day lately, all books together. */
  dailySeconds?: number
  /** Days to the end, reading as much per day as lately: 0 is today. */
  finishDays?: number
}

const DAY = 24 * 3600_000
/** Midnight of the day of [time], in local time. */
function dayOf(time: number) {
  const date = new Date(time)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** Time read per day over the last [RHYTHM_DAYS] days, counted from the
 * first of those days with reading (so a new reader is not averaged over
 * days before they started). */
export function dailyRhythm(all: BookSession[], now = Date.now()) {
  const today = dayOf(now)
  const from = today - (RHYTHM_DAYS - 1) * DAY
  const recent = all.filter(session => session.startedAt >= from)
  if (!recent.length) return undefined
  const first = Math.min(...recent.map(session => dayOf(session.startedAt)))
  const days = Math.round((today - first) / DAY) + 1
  return recent.reduce((sum, session) => sum + session.seconds, 0) / days
}

/** What the sessions say about one book. [progress]: 0 to 100. */
export function bookStats(all: BookSession[], bookId: string, progress: number | undefined, finished: boolean, now = Date.now()): BookStats | null {
  const mine = all.filter(session => session.bookId === bookId)
  if (!mine.length) return null
  const stats: BookStats = {
    seconds: mine.reduce((sum, session) => sum + session.seconds, 0),
    sessions: mine.length,
    pages: mine.reduce((sum, session) => sum + session.pages, 0),
    firstAt: Math.min(...mine.map(session => session.startedAt)),
    lastAt: Math.max(...mine.map(session => session.endedAt)),
  }
  // The pace counts only sittings where pages were turned: time spent
  // jumping around the book (index, search) says nothing of it.
  const turning = mine.filter(session => session.pages > 0)
  const seconds = turning.reduce((sum, session) => sum + session.seconds, 0)
  const fraction = turning.reduce((sum, session) => sum + session.fraction, 0)
  if (seconds < PACE_MIN_SECONDS || fraction <= 0) return stats
  stats.pagesPerHour = turning.reduce((sum, session) => sum + session.pages, 0) / (seconds / 3600)
  if (finished || progress == null) return stats
  stats.remainingSeconds = Math.max(0, 1 - progress / 100) * seconds / fraction
  stats.dailySeconds = dailyRhythm(all, now)
  if (stats.dailySeconds && stats.dailySeconds >= 60) {
    stats.finishDays = Math.max(0, Math.ceil(stats.remainingSeconds / stats.dailySeconds) - 1)
  }
  return stats
}

/** "2 h 15 min", "45 min", "menos de 1 min". */
export function duration(seconds: number) {
  if (seconds < 60) return t("menos de 1 min")
  const minutes = Math.round(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours ? (rest ? t("{0} h {1} min", hours, rest) : `${hours} h`) : `${minutes} min`
}

/** When the book would end, said in days. */
export function finishText(days: number) {
  if (days <= 0) return t("Hoje")
  if (days === 1) return t("Amanhã")
  return t("Em {0} dias", days)
}

/** A day as the book page says it: "hoje", "ontem" or "10 de dez.". */
export function dayText(time: number, now = Date.now()) {
  const days = Math.round((dayOf(now) - dayOf(time)) / DAY)
  if (days === 0) return 'hoje'
  if (days === 1) return 'ontem'
  return new Date(time).toLocaleDateString(locale, { day: 'numeric', month: 'short' })
}
