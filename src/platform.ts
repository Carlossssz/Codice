// Where the app runs. The Android app talks to its native side through the
// FolioWidget channel; the Windows app (desktop) has a window that the
// reader can resize and a mouse and keyboard instead of touch.
import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

export const isAndroid = /Android/i.test(navigator.userAgent)
export const isDesktop = !isAndroid

/** The system asks for less motion. On Android the app always animates: there
 * "Remove animations" and the developer options' animator scale both say this,
 * and the phone's setting is not to change the app (pedido do Carlos,
 * 23/12/2026). In CSS, the same: these rules start with html[data-desktop]. */
export const reducedMotion = () => isDesktop && matchMedia('(prefers-reduced-motion: reduce)').matches

/** The window's size, kept up to date as it is resized. */
export function useWindowSize() {
  const [size, setSize] = useState({ width: innerWidth, height: innerHeight })
  useEffect(() => {
    const update = () => setSize(current => current.width === innerWidth && current.height === innerHeight ? current : { width: innerWidth, height: innerHeight })
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return size
}

// Styles that only the Windows app uses (scrollbars, mouse hover) hang on this.
if (isDesktop) document.documentElement.dataset.desktop = ''

/** Windows: the app's window in full screen, and a way to turn it on or off
 * (also with F11, anywhere in the app). */
export function useFullscreen(): [boolean, () => void] {
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!isDesktop || !isTauri()) return
    const window = getCurrentWindow()
    let active = true
    const check = () => void window.isFullscreen().then(value => { if (active) setOn(value) }, () => undefined)
    check()
    addEventListener('resize', check)
    return () => { active = false; removeEventListener('resize', check) }
  }, [])
  return [on, () => void toggleFullscreen()]
}

export async function toggleFullscreen() {
  if (!isDesktop || !isTauri()) return
  const window = getCurrentWindow()
  await window.setFullscreen(!(await window.isFullscreen()))
}

if (isDesktop) addEventListener('keydown', event => {
  if (event.key === 'F11' && !event.repeat) { event.preventDefault(); void toggleFullscreen() }
})
