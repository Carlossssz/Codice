import { useEffect, useState, type RefObject } from 'react'
import { loadSessions, type BookSession } from '../library/readingStats'
import { dayOf, goalOn, useGoalHistory } from '../library/readingGoal'
import type { SessionTracker } from './readingSession'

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
export function GoalCountdown({ tracker, ink, paper }: { tracker: RefObject<SessionTracker | null>; ink: string; paper: string }) {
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
  const read = before === null ? 0 : [...before.filter(session => !mine.has(session.id)), ...sitting]
    .filter(session => dayOf(session.startedAt) === today).reduce((sum, session) => sum + session.seconds, 0)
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
  if (done) return null
  const share = Math.min(1, read / goal)
  const r = 6, length = 2 * Math.PI * r
  return <span className="reader-goal-countdown" style={{ color: ink, backgroundColor: paper }}
    role="timer" aria-label={`Faltam ${Math.ceil(left / 60)} min para a meta de hoje`}>
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="2.2"/>
      {share > 0 && <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"
        strokeDasharray={`${share * length} ${length}`} transform="rotate(-90 8 8)"/>}
    </svg>
    {clock(left)}
  </span>
}
