import { profileStorage } from '../library/profileStorage'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { duration, loadSessions, type BookSession } from '../library/readingStats'
import { dayOf, goalOn, goalSummary, streakText, useGoalHistory } from '../library/readingGoal'
import type { SessionTracker } from './readingSession'
import { t } from "../i18n/index.ts";

/** "12:05", "1:02:30": the time left, counting down. */
function clock(seconds: number) {
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60
  const two = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`
}

/**
 * In the reader's corner, while the page is on its own: a ring of today's
 * reading against the daily goal and the time left, counting down as the
 * sitting goes on. It counts the sessions saved before the book opened and
 * this sitting's, the one in progress up to now (a pause longer than the
 * sessions allow drops out, as it does from the statistics). Once the goal is
 * met, it goes away.
 */
const timerKey = 'codice.goalTimer'
const timerChanged = 'codice-goal-timer'
/** Whether the reader shows the time left for the goal (Configurações ›
 * Leitura, on by default). Kept on the device. */
export function goalTimerShown(): boolean {
  try { return profileStorage.getItem(timerKey) !== 'off' } catch { return true }
}
export function useGoalTimerChoice(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(goalTimerShown)
  useEffect(() => {
    const update = () => setOn(goalTimerShown())
    window.addEventListener(timerChanged, update)
    return () => window.removeEventListener(timerChanged, update)
  }, [])
  return [on, (next: boolean) => {
    try { profileStorage.setItem(timerKey, next ? 'on' : 'off') } catch { /* the default stays */ }
    window.dispatchEvent(new Event(timerChanged))
  }]
}

/** How long the word that the goal was met stays on the page. */
const CHEER_MS = 3400

export function GoalCountdown({ tracker, ink, paper, timer }: {
  tracker: RefObject<SessionTracker | null>; ink: string; paper: string
  /** The time left shows (the page on its own, and the choice on). */
  timer: boolean
}) {
  const history = useGoalHistory()
  const [before, setBefore] = useState<BookSession[] | null>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let active = true
    loadSessions().then(found => { if (active) setBefore(found) }, () => undefined)
    return () => { active = false }
  }, [])
  const today = dayOf(now)
  const sitting = tracker.current?.sessions(now) ?? []
  const mine = new Set([...(tracker.current?.kept.keys() ?? []), ...sitting.map(session => session.id)])
  const all = before === null ? [] : [...before.filter(session => !mine.has(session.id)), ...sitting]
  const read = all.filter(session => dayOf(session.startedAt) === today).reduce((sum, session) => sum + session.seconds, 0)
  const goal = goalOn(history, today) * 60
  const left = goal - read
  const done = before === null || left <= 0
  useEffect(() => {
    if (done) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [done])
  // A new day starts a new goal: look again now and then.
  useEffect(() => {
    if (!done) return
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [done])
  // Met while reading (not already met on opening): a word on the page,
  // shown once, that goes away by itself.
  const open = useRef(false)
  const [cheer, setCheer] = useState<{ title: string; detail: string } | null>(null)
  useEffect(() => {
    if (before === null) return
    if (!done) { open.current = true; return }
    if (!open.current) return
    open.current = false
    const summary = goalSummary(all.map(session => ({ bookId: '', ...session })), history, now)
    setCheer({
      title: t("Meta de hoje cumprida"),
      detail: [t("{0} de leitura", duration(goal)), summary.weekDone === 7 ? t("Semana vencida!") : t("{0} de 7 dias da semana", summary.weekDone),
        summary.streak > 1 ? streakText(summary.streak) : ''].filter(Boolean).join(' · '),
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done, before])
  useEffect(() => {
    if (!cheer) return
    const timer = window.setTimeout(() => setCheer(null), CHEER_MS)
    return () => window.clearTimeout(timer)
  }, [cheer])
  if (cheer) return <GoalCheer {...cheer} dismiss={() => setCheer(null)}/>
  if (done || !timer) return null
  const share = Math.min(1, read / goal)
  const r = 6, length = 2 * Math.PI * r
  return <span className="reader-goal-countdown" style={{ color: ink, backgroundColor: paper }}
    role="timer" aria-label={t("Faltam {0} min para a meta de hoje", Math.ceil(left / 60))}>
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="2.2"/>
      {share > 0 && <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"
        strokeDasharray={`${share * length} ${length}`} transform="rotate(-90 8 8)"/>}
    </svg>
    {clock(left)}
  </span>
}

/** The goal met: a ring closing in green, a check, and what it adds up to. */
function GoalCheer({ title, detail, dismiss }: { title: string; detail: string; dismiss: () => void }) {
  return <div className="reader-goal-cheer" role="status" onClick={dismiss}>
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <circle className="cheer-track" cx="20" cy="20" r="16"/>
      <circle className="cheer-ring" cx="20" cy="20" r="16" pathLength="100" transform="rotate(-90 20 20)"/>
      <path className="cheer-check" d="m13.5 20.5 4.5 4.5 8.5-9" pathLength="100"/>
    </svg>
    <span><strong>{title}</strong><small>{detail}</small></span>
  </div>
}
