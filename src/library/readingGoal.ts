// With its extension: the Node tests load this module as it is.
import { profileStorage } from './profileStorage.ts'
import { useEffect, useState } from 'react'
import type { BookSession } from './readingStats'
import { t } from "../i18n/index.ts";

/** Minutes a day, until another goal is chosen in Tempo de
 * leitura. */
export const DEFAULT_GOAL = 20
export const GOAL_MIN = 1
export const GOAL_MAX = 23 * 60 + 59

/** A daily goal and the day (its midnight) it started; the first one has
 * always been. Each goal (by its minutes) keeps its own count of days and
 * weeks won: going back to a goal used before goes on with its count. The
 * total joins them all, each day judged by the goal of its time. */
export type GoalPeriod = { minutes: number; since: number }

const key = 'codice.readingGoals'
const changed = 'codice-reading-goal'

const valid = (minutes: unknown): minutes is number =>
  Number.isInteger(minutes) && (minutes as number) >= GOAL_MIN && (minutes as number) <= GOAL_MAX

/** The goals chosen on this device, oldest first. */
export function goalHistory(): GoalPeriod[] {
  try {
    const saved = JSON.parse(profileStorage.getItem(key) ?? 'null')
    if (Array.isArray(saved)) {
      const periods = saved.filter(item => valid(item?.minutes) && Number.isFinite(item?.since)) as GoalPeriod[]
      if (periods.length) return periods.sort((a, b) => a.since - b.since).map((item, index) => index ? item : { ...item, since: 0 })
    }
  } catch { /* the default below */ }
  return [{ minutes: DEFAULT_GOAL, since: 0 }]
}

/** Today's goal in minutes. */
export const currentGoal = (history = goalHistory()) => history[history.length - 1].minutes

/** A new goal from today on. Changed twice on the same day, the last wins. */
export function changeGoal(minutes: number, now = Date.now()) {
  if (!valid(minutes)) return
  const history = goalHistory()
  const last = history[history.length - 1]
  if (last.minutes === minutes) return
  const today = dayOf(now)
  if (last.since === today && history.length > 1) {
    history.pop()
    if (history[history.length - 1].minutes !== minutes) history.push({ minutes, since: today })
  } else {
    history.push({ minutes, since: today })
  }
  try { profileStorage.setItem(key, JSON.stringify(history)) } catch { /* unavailable storage keeps the default */ }
  window.dispatchEvent(new Event(changed))
}

/** Back to the default goal, with no history (Zerar tempo de leitura). */
export function resetGoals() {
  try { profileStorage.removeItem(key) } catch { /* nothing kept */ }
  window.dispatchEvent(new Event(changed))
}

/** The goals, following changes made elsewhere. */
export function useGoalHistory(): GoalPeriod[] {
  const [history, setHistory] = useState(goalHistory)
  useEffect(() => {
    const update = () => setHistory(goalHistory())
    window.addEventListener(changed, update)
    return () => window.removeEventListener(changed, update)
  }, [])
  return history
}

/** Midnight of the day of [time], in local time. */
export function dayOf(time: number) {
  const date = new Date(time)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}
/** Midnight [days] after the midnight [day] (days of 23 or 25 hours too). */
export function addDays(day: number, days: number) {
  const date = new Date(day)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime()
}

/** Seconds read on each day, by its midnight. A session counts on the day
 * it started. */
export function secondsByDay(sessions: BookSession[]) {
  const days = new Map<number, number>()
  for (const session of sessions) {
    const day = dayOf(session.startedAt)
    days.set(day, (days.get(day) ?? 0) + session.seconds)
  }
  return days
}

/** The goal that held on [day]. */
export function goalOn(history: GoalPeriod[], day: number) {
  let goal = history[0].minutes
  for (const period of history) if (period.since <= day) goal = period.minutes
  return goal
}

export type GoalDay = { day: number; seconds: number; goal: number; met: boolean; today: boolean; future: boolean }
/** Days won and weeks won (each seven days in a row with the goal met). */
export type GoalCount = { days: number; weeks: number }
export type PeriodCount = GoalCount & { minutes: number }

export type GoalSummary = {
  /** Seconds read of all time, all books (those deleted too). */
  allSeconds: number
  goal: number
  today: number
  /** Today's reading over today's goal, 0 to 1. */
  share: number
  met: boolean
  /** The week under way: seven days from the first of the run of days met
   * (or from today). A day missed starts it over, and so does a week won:
   * it begins on any day of the week. */
  week: GoalDay[]
  /** Days of that week with the goal met, 0 to 7. */
  weekDone: number
  /** Days in a row with the goal of each met, up to today (or up to
   * yesterday, while today's goal is still open). */
  streak: number
  /** The count of each goal, by its minutes, the goal now first. A run of
   * days stops where the goal changed (a week won is seven days in a row
   * with the same goal); going back to a goal adds to its count. */
  periods: PeriodCount[]
  /** All goals together: a run of days goes on across a change of goal. */
  total: GoalCount
}

/** Weeks in runs of days met: every seven days in a row make one. */
function count(days: boolean[]): GoalCount {
  let won = 0, weeks = 0, run = 0
  for (const met of days) {
    if (met) { won++; run++; if (run % 7 === 0) weeks++ }
    else run = 0
  }
  return { days: won, weeks }
}

/** The goals against the sessions. */
export function goalSummary(sessions: BookSession[], history: GoalPeriod[], now = Date.now()): GoalSummary {
  const seconds = secondsByDay(sessions)
  const today = dayOf(now)
  const judge = (day: number): GoalDay => {
    const goal = goalOn(history, day)
    const read = seconds.get(day) ?? 0
    return { day, seconds: read, goal, met: read >= goal * 60, today: day === today, future: day > today }
  }
  const now_ = judge(today)
  let streak = 0
  for (let day = now_.met ? today : addDays(today, -1); judge(day).met; day = addDays(day, -1)) streak++
  // Days of the week under way before today, and the day it began.
  const before = now_.met ? (streak - 1) % 7 : streak % 7
  const start = addDays(today, -before)
  const week = Array.from({ length: 7 }, (_, index) => judge(addDays(start, index)))

  // Every day from the first with reading (or the first goal's start) to today.
  const first = Math.min(today, ...seconds.keys(), ...history.slice(1).map(period => period.since))
  const days: GoalDay[] = []
  for (let day = first; day <= today; day = addDays(day, 1)) days.push(judge(day))
  const byGoal = new Map<number, PeriodCount>()
  history.forEach((period, index) => {
    const until = history[index + 1]?.since ?? Infinity
    const inside = count(days.filter(day => day.day >= period.since && day.day < until).map(day => day.met))
    const sum = byGoal.get(period.minutes) ?? { minutes: period.minutes, days: 0, weeks: 0 }
    byGoal.set(period.minutes, { minutes: period.minutes, days: sum.days + inside.days, weeks: sum.weeks + inside.weeks })
  })
  const goalNow = history[history.length - 1].minutes
  const periods = [byGoal.get(goalNow)!, ...[...byGoal.values()].filter(period => period.minutes !== goalNow)]

  return {
    goal: now_.goal, today: now_.seconds, share: Math.min(1, now_.seconds / (now_.goal * 60)), met: now_.met,
    allSeconds: sessions.reduce((sum, session) => sum + session.seconds, 0),
    week, weekDone: week.filter(day => day.met).length, streak, periods, total: count(days.map(day => day.met)),
  }
}

/** What the home screen widget needs to draw the goal on its own, even on a
 * later day before the app opens again: the goal now and the last 60 days,
 * each with its reading and its goal (widgets/reading.json). */
export function widgetData(sessions: BookSession[], history: GoalPeriod[], now = Date.now()) {
  const seconds = secondsByDay(sessions)
  const today = dayOf(now)
  const iso = (day: number) => {
    const date = new Date(day)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }
  return {
    goal: currentGoal(history),
    days: Array.from({ length: 60 }, (_, index) => {
      const day = addDays(today, index - 59)
      return { date: iso(day), seconds: seconds.get(day) ?? 0, goal: goalOn(history, day) }
    }),
  }
}

const weekdays = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S']
/** The initial of the day of the week: D S T Q Q S S. */
export const weekday = (day: number) => weekdays[new Date(day).getDay()]

/** "Sem sequência", "1 dia seguido", "5 dias seguidos". */
export function streakText(days: number) {
  if (days === 0) return t("Sem sequência")
  return days === 1 ? t("1 dia seguido") : t("{0} dias seguidos", days)
}

/** "1 dia vencido", "12 dias vencidos". */
export const daysText = (days: number) => days === 1 ? t("1 dia vencido") : t("{0} dias vencidos", days)
/** "1 semana vencida", "3 semanas vencidas". */
export const weeksText = (weeks: number) => weeks === 1 ? t("1 semana vencida") : t("{0} semanas vencidas", weeks)
