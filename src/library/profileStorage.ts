// The page's settings of the profile in use (localStorage), each under the
// profile's own prefix. No imports: the Node tests load modules that use it.
const prefix = (id: string) => `codice.profile.${id}.`
/** Kept for the device, not for a profile. */
const deviceKeys = new Set(['codice.welcome'])
let scope = ''

/** The profile whose settings the page reads and writes from now on. */
export function setProfileScope(id: string) { scope = prefix(id) }

/** localStorage, for the profile in use. */
export const profileStorage = {
  getItem: (key: string) => localStorage.getItem(scope + key),
  setItem: (key: string, value: string) => localStorage.setItem(scope + key, value),
  removeItem: (key: string) => localStorage.removeItem(scope + key),
}

/** The profile that took the data from before profiles takes the page's
 * settings from then too. */
export function adoptOldSettings(id: string) {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .filter((key): key is string => !!key && !key.startsWith('codice.profile.') && !deviceKeys.has(key))
    for (const key of keys) {
      const value = localStorage.getItem(key)
      if (value !== null && localStorage.getItem(prefix(id) + key) === null) localStorage.setItem(prefix(id) + key, value)
      localStorage.removeItem(key)
    }
  } catch { /* the defaults stay */ }
}

/** Settings of profiles no longer on this device go. */
export function forgetOtherProfiles(known: string[]) {
  try {
    const kept = known.map(prefix)
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .filter((key): key is string => !!key && key.startsWith('codice.profile.') && !kept.some(start => key.startsWith(start)))
    for (const key of keys) localStorage.removeItem(key)
  } catch { /* nothing to forget */ }
}
