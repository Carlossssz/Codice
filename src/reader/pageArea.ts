// How wide the page is inside the window, and its side margins.
import type { Preferences } from './engine'
import { isDesktop } from '../platform'

/** Windows: "Uma página" is a sheet of this width in the middle of the
 * window, not a share of it, so a small window is still filled (pedido do
 * Carlos). A scrolled PDF has a little more room: its letters cannot grow. */
const PAGE_WIDTH = 720
const PDF_WIDTH = 900
/** The margins have no limit of their own: they only leave room for this much text. */
const MIN_TEXT = 160

/** Choosing two pages also leaves the scroll, which only shows one (pedido do Carlos). */
export const withSpread = (prefs: Preferences, spread: Preferences['spread']): Preferences =>
  ({ ...prefs, spread, scroll: spread === 'always' ? false : prefs.scroll })
/** Scrolling is always one page wide (pedido do Carlos). */
export const columnsOf = (prefs: Preferences) => prefs.spread === 'always' && !prefs.scroll ? 2 : 1

function sheet(windowWidth: number, prefs: Preferences, pdf: boolean) {
  // A PDF page that is turned already fits whole in the window, in its own shape.
  if (!isDesktop || columnsOf(prefs) === 2 || (pdf && !prefs.scroll)) return windowWidth
  return Math.min(windowWidth, pdf ? PDF_WIDTH : PAGE_WIDTH)
}

/** The largest margin that fits in this window. */
export function maxMargin(windowWidth: number, prefs: Preferences) {
  return Math.max(0, Math.floor((sheet(windowWidth, prefs, false) - MIN_TEXT * columnsOf(prefs)) / 2))
}

/** Space on each side of the text, in CSS pixels: what is left of the window
 * around the page, plus the chosen margin (a PDF brings its own). */
export function sideSpace(windowWidth: number, prefs: Preferences, pdf: boolean) {
  const around = Math.floor((windowWidth - sheet(windowWidth, prefs, pdf)) / 2)
  return around + (prefs.margins && !pdf ? Math.min(prefs.horizontalMargin, maxMargin(windowWidth, prefs)) : 0)
}
