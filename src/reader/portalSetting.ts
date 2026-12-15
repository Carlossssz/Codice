import { profileStorage } from '../library/profileStorage'
const key = 'codice.openingAnimation'

/** Whether opening a book shows the spiral animation (on unless turned off in
 * Configurações). Kept on the device, like the library's view settings. */
export function openingAnimation(): boolean {
  try { return profileStorage.getItem(key) !== 'off' } catch { return true }
}

export function setOpeningAnimation(on: boolean) {
  try { profileStorage.setItem(key, on ? 'on' : 'off') } catch { /* unavailable storage keeps the default */ }
}

const paperKey = 'codice.openingPaper'

/** The paper color of the last book opened, so the library can show the
 * opening pages in it before the reader has loaded the preferences. */
export function rememberedPaper(): string {
  try { return profileStorage.getItem(paperKey) || '#f3ead8' } catch { return '#f3ead8' }
}

const inkKey = 'codice.openingInk'

/** The text color of the last book opened; empty before any was kept. */
export function rememberedInk(): string {
  try { return profileStorage.getItem(inkKey) || '' } catch { return '' }
}

export function rememberPaper(paper: string, ink?: string) {
  try {
    profileStorage.setItem(paperKey, paper)
    if (ink) profileStorage.setItem(inkKey, ink)
  } catch { /* only a nicer first frame is lost */ }
}
