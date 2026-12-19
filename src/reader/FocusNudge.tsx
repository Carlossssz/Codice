import { useEffect, useState, type CSSProperties, type SyntheticEvent } from 'react'
import { nudgeColor, useFocusNudge } from './nudgePrefs'
import { t } from "../i18n/index.ts";

/** Little stars around the edges: [left %, top %, size px, delay s]. */
const stars: [number, number, number, number][] = [
  [6, 8, 14, 0], [22, 4, 9, .7], [48, 3, 12, 1.3], [74, 5, 10, .4], [93, 9, 15, 1.1],
  [4, 30, 10, 1.6], [96, 34, 11, .2], [3, 56, 13, .9], [95, 60, 9, 1.5], [5, 80, 11, .5],
  [94, 84, 14, 1.2], [18, 95, 10, .3], [44, 96, 13, 1.7], [70, 95, 9, .8], [88, 93, 11, 1.4],
]

/** A star of four points. */
export function Sparkle({ style, className = 'nudge-star' }: { style?: CSSProperties; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" style={style} aria-hidden="true">
    <path d="M12 1.5c.7 5.6 4.9 9.8 10.5 10.5-5.6.7-9.8 4.9-10.5 10.5C11.3 16.9 7.1 12.7 1.5 12 7.1 11.3 11.3 7.1 12 1.5Z"/>
  </svg>
}

/** The vignette and the stars, in [color]: over the page, or as a sample. */
export function NudgeGlow({ color, sample = false }: { color: string; sample?: boolean }) {
  return <span className="nudge-glow" data-sample={sample || undefined} style={{ '--nudge': color } as CSSProperties} aria-hidden="true">
    {stars.map(([left, top, size, delay], i) => <Sparkle key={i}
      style={{ left: left + '%', top: top + '%', width: sample ? size : size * 1.7, height: sample ? size : size * 1.7, animationDelay: delay + 's' }}/>)}
  </span>
}

/**
 * The attention reminder in the reader: while the page is on its own, after
 * the chosen time without turning it, the page blinks with a vignette and
 * stars until a touch. The touch only ends it: it neither turns the page nor
 * opens the bars. The time starts again from each page, and from the touch.
 */
export function FocusNudgeLayer({ page, reading, paper, onShowing }: {
  /** The reminder starts (true) and ends (false): the reading time pauses. */
  onShowing?: (showing: boolean) => void
  /** The page on screen: a new one starts the time again. */
  page: number
  /** Reading: the page on its own, the app in front, nothing over it. */
  reading: boolean
  /** The page's color: the effect is its opposite, unless one was chosen. */
  paper: string
}) {
  const [nudge] = useFocusNudge()
  const [showing, setShowing] = useState(false)
  const [restart, setRestart] = useState(0)
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  const counting = nudge.on && reading && visible
  useEffect(() => {
    setShowing(false)
    if (!counting) return
    const timer = window.setTimeout(() => {
      setShowing(true)
      // Two short buzzes as it starts (MainActivity), if so chosen.
      if (nudge.vibrate) window.FolioWidget?.postMessage('vibrate-twice')
    }, nudge.seconds * 1000)
    return () => window.clearTimeout(timer)
  }, [counting, nudge.seconds, nudge.vibrate, page, restart])
  useEffect(() => {
    if (!showing) return
    onShowing?.(true)
    return () => onShowing?.(false)
  }, [showing]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!showing) return null
  // Ended on the click, the last event of the touch: ended sooner, the page
  // below would get the rest of it as a tap.
  const swallow = (event: SyntheticEvent) => { event.preventDefault(); event.stopPropagation() }
  return <div className="focus-nudge" role="alert" aria-label={t("Ainda está lendo? Toque para continuar")}
    onPointerDown={swallow} onPointerMove={swallow} onContextMenu={swallow}
    onPointerUp={swallow} onClick={event => { swallow(event); setRestart(n => n + 1) }}>
    <NudgeGlow color={nudgeColor(nudge, paper)}/>
  </div>
}
