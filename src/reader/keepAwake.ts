import { profileStorage } from '../library/profileStorage'
import { useEffect, useRef, useState } from 'react'
import { IDLE_MS } from './readingSession'

const key = 'codice.keepAwake'

/** Whether the screen stays on while a book is open (on unless turned off in
 * Configurações › Leitura, "+10 min de tela"). Kept on the device. */
export function keepAwake(): boolean {
  try { return profileStorage.getItem(key) !== 'off' } catch { return true }
}

const changed = 'codice-keep-awake'

/** Kept, and applied at once to the reader if it is open (the choice is in
 * Configurações). */
export function setKeepAwake(on: boolean) {
  try { profileStorage.setItem(key, on ? 'on' : 'off') } catch { /* unavailable storage keeps the default */ }
  window.dispatchEvent(new Event(changed))
}

/** The choice, following changes made elsewhere. */
export function useKeepAwakeChoice(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(keepAwake)
  useEffect(() => {
    const update = () => setOn(keepAwake())
    window.addEventListener(changed, update)
    return () => window.removeEventListener(changed, update)
  }, [])
  return [on, setKeepAwake]
}

function screenAwake(on: boolean) {
  // Android only: on Windows the screen follows the system (pedido do Carlos).
  window.FolioWidget?.postMessage(on ? 'screen-awake-on' : 'screen-awake-off')
}

/**
 * Keeps the screen on while the reader is open, if so chosen. A book left
 * open and forgotten does not keep it on forever: after [IDLE_MS] without a
 * touch, a key or a page turned (the pause that also ends a reading session),
 * Android may turn the screen off as usual; the next touch keeps it on again.
 */
export function useKeepAwake(page: number) {
  const activity = useRef<(() => void) | null>(null)
  const [on] = useKeepAwakeChoice()
  useEffect(() => {
    if (!on) return
    let timer = 0
    const active = () => {
      if (!timer) screenAwake(true)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => { timer = 0; screenAwake(false) }, IDLE_MS)
    }
    active()
    activity.current = active
    window.addEventListener('pointerdown', active, true)
    window.addEventListener('keydown', active, true)
    // The mouse wheel turns pages on the PC.
    window.addEventListener('wheel', active, { capture: true, passive: true })
    return () => {
      activity.current = null
      window.removeEventListener('pointerdown', active, true)
      window.removeEventListener('keydown', active, true)
      window.removeEventListener('wheel', active, true)
      window.clearTimeout(timer)
      screenAwake(false)
    }
  }, [on])
  // A page turned another way (volume keys) counts too.
  useEffect(() => { activity.current?.() }, [page])
}
