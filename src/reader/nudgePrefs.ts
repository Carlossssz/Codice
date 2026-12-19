import { profileStorage } from '../library/profileStorage'
import { useEffect, useState } from 'react'
import { t } from "../i18n/index.ts";

/** The attention reminder (Configurações › Leitura › Lembrete de atenção):
 * after this long on the same page, the page blinks with a vignette and
 * little stars until a touch. Off by default; kept on the device. */
export type FocusNudge = {
  on: boolean; seconds: number
  /** A color, or "auto": the page's opposite on the color wheel. */
  color: string
  /** Two short buzzes when it starts (Android). */
  vibrate: boolean
}

const key = 'codice.focusNudge'
const changed = 'codice-focus-nudge'
export const nudgeDefaults: FocusNudge = { on: false, seconds: 120, color: 'auto', vibrate: true }
/** The time, chosen on wheels of minutes and seconds: 5 s to 59 min 59 s. */
export const NUDGE_MIN = 5, NUDGE_MAX = 59 * 60 + 59
/** The colors offered, before "Outra cor". */
export const nudgeColors = [ // i18n-keys: names shown through t()
  { color: '#f1c783', name: 'Dourado' }, { color: '#9bdcaa', name: 'Verde' }, { color: '#70c7f2', name: 'Azul' },
  { color: '#f2a0b8', name: 'Rosa' }, { color: '#b79cf2', name: 'Lilás' }, { color: '#f5f1e8', name: 'Branco' },
]

export function focusNudge(): FocusNudge {
  try {
    const saved = JSON.parse(profileStorage.getItem(key) ?? 'null') as Partial<FocusNudge> | null
    if (!saved) return nudgeDefaults
    return {
      on: saved.on === true,
      seconds: typeof saved.seconds === 'number' && saved.seconds >= NUDGE_MIN && saved.seconds <= NUDGE_MAX ? Math.round(saved.seconds) : nudgeDefaults.seconds,
      color: typeof saved.color === 'string' && (saved.color === 'auto' || /^#[\da-f]{6}$/i.test(saved.color)) ? saved.color : nudgeDefaults.color,
      vibrate: typeof saved.vibrate === 'boolean' ? saved.vibrate : nudgeDefaults.vibrate,
    }
  } catch { return nudgeDefaults }
}

export function setFocusNudge(next: FocusNudge) {
  try { profileStorage.setItem(key, JSON.stringify(next)) } catch { /* the default stays */ }
  window.dispatchEvent(new Event(changed))
}

/** The choice, following changes made elsewhere. */
export function useFocusNudge(): [FocusNudge, (next: FocusNudge) => void] {
  const [value, setValue] = useState(focusNudge)
  useEffect(() => {
    const update = () => setValue(focusNudge())
    window.addEventListener(changed, update)
    return () => window.removeEventListener(changed, update)
  }, [])
  return [value, setFocusNudge]
}

/** The color across the wheel from the page's, strong enough to be seen
 * on it: a pale or a dark page still gets a clear color. */
export function oppositeColor(paper: string) {
  if (!/^#[\da-f]{6}$/i.test(paper)) return '#f1c783'
  const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(paper.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b), min = Math.min(r, g, b), light = (max + min) / 2, chroma = max - min
  let hue = 0
  if (chroma) hue = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4
  const saturation = chroma ? chroma / (1 - Math.abs(2 * light - 1)) : 0
  // No hue (white, black, gray): a calm blue.
  const h = chroma < .04 ? 210 : (hue * 60 + 180) % 360
  const s = Math.max(.65, saturation), l = Math.min(.66, Math.max(.5, light < .5 ? .62 : .52))
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l)
  const channel = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))))
  return '#' + [0, 8, 4].map(n => channel(n).toString(16).padStart(2, '0')).join('')
}
/** The color drawn: the one chosen, or the page's opposite. */
export const nudgeColor = (nudge: FocusNudge, paper: string) => nudge.color === 'auto' ? oppositeColor(paper) : nudge.color

/** "15 s", "1 min", "1 min 30 s". */
export function nudgeTime(seconds: number) {
  const m = Math.floor(seconds / 60), s = seconds % 60
  if (!m) return `${s} s`
  return s ? t("{0} min {1} s", m, s) : `${m} min`
}
