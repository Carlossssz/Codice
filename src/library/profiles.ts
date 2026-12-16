// Profiles (src-tauri/src/profiles.rs): the books are shared, and everything
// else is each profile's own. The database of the profile in use is opened by
// Rust; the settings kept by the page (localStorage) are kept under the
// profile's own prefix, through profileStorage.
import { invoke } from '@tauri-apps/api/core'

export type Profile = {
  id: string; name: string; account?: string | null; legacy: boolean
  /** An emoji, or a small photo as a data URL; without one, the initial. */
  icon?: string | null
  createdAt: number; updatedAt: number
}
export type ProfileState = {
  active: Profile | null
  /** The Google account connected on this device. */
  account: string | null
  /** The profiles shown on this device (those of the account). */
  profiles: Profile[]
  /** Every profile kept on this device, of any account. */
  known: string[]
}

/** On Android the page can start before Rust has finished opening the
 * library (a slow migration, a check of the database), and then the command
 * finds no state: it waits for it, for up to 20 s. */
export async function profileState(): Promise<ProfileState> {
  for (let waited = 0; ; waited += 250) {
    try {
      return await invoke<ProfileState>('profile_state')
    } catch (error) {
      if (!String(error).includes('state not managed') || waited >= 20000) throw error
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
}
export const createProfile = (name: string) => invoke<Profile>('profile_create', { name })
export const renameProfile = (id: string, name: string) => invoke<void>('profile_rename', { id, name })
/** How far another profile of the account is in a book. */
export type OtherReading = { id: string; name: string; icon?: string | null; status: string | null; progress: number | null; seconds: number }
/** A profile of the account with its whole reading time. */
export type RankedProfile = { id: string; name: string; icon?: string | null; seconds: number; current: boolean }
/** Every profile of the account by reading time, as last seen here (no network). */
export const profilesRanking = () => invoke<RankedProfile[]>('profiles_ranking')

/** The other profiles that started the book, as last seen here (no network). */
export const othersReading = (bookId: string) => invoke<OtherReading[]>('profiles_book_reading', { bookId })
export const setProfileIcon =
 (id: string, icon: string | null) => invoke<void>('profile_set_icon', { id, icon })
export const deleteProfile =
 (id: string) => invoke<void>('profile_delete', { id })
/** Opens a profile; true when it took the data from before profiles. */
export const activateProfile = (id: string) => invoke<boolean>('profile_activate', { id })
export const leaveProfile = () => invoke<void>('profile_leave')

export { adoptOldSettings, forgetOtherProfiles, profileStorage, setProfileScope } from './profileStorage'
