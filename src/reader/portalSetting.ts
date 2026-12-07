const key = 'codice.openingAnimation'

/** Whether opening a book shows the spiral animation (on unless turned off in
 * Configurações). Kept on the device, like the library's view settings. */
export function openingAnimation(): boolean {
  try { return localStorage.getItem(key) !== 'off' } catch { return true }
}

export function setOpeningAnimation(on: boolean) {
  try { localStorage.setItem(key, on ? 'on' : 'off') } catch { /* unavailable storage keeps the default */ }
}

const paperKey = 'codice.openingPaper'

/** The paper color of the last book opened, so the library can show the
 * opening pages in it before the reader has loaded the preferences. */
export function rememberedPaper(): string {
  try { return localStorage.getItem(paperKey) || '#f3ead8' } catch { return '#f3ead8' }
}

export function rememberPaper(paper: string) {
  try { localStorage.setItem(paperKey, paper) } catch { /* only a nicer first frame is lost */ }
}
