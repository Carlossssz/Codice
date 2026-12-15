import { profileStorage } from './profileStorage'
import { invoke, isTauri } from '@tauri-apps/api/core'

export type ReadingStatus = 'Para ler' | 'Em leitura' | 'Lidos'
/** finishedAt: when it was marked as read (ms), while it is. */
export type BookDetails = { favorite?: boolean; status?: ReadingStatus; progress?: number; finishedAt?: number }
export type ViewOptions = { mode: 'grid' | 'gridThree' | 'list'; order: string }
/** Status and percentage as Google Drive keeps them. */
export type BookState = { id: string; status: ReadingStatus | null; progress: number | null; finishedAt?: number | null }

/** Read: marked so, or at 100% with no status chosen. */
export const isFinished = (book: BookDetails | undefined) => book?.status ? book.status === 'Lidos' : book?.progress === 100

const key = 'folio-library'
type LocalLibrary = { books?: Record<string, BookDetails>; view?: ViewOptions | { list: boolean; order: string } }
export function loadLibrary(): LocalLibrary {
  try { return JSON.parse(profileStorage.getItem(key) ?? '{}') ?? {} }
  catch { return {} }
}

export function updateLibrary(update: LocalLibrary) {
  const data = { ...loadLibrary(), ...update }
  profileStorage.setItem(key, JSON.stringify(data))
}

export function updateBookDetails(id: string, details: BookDetails) {
  const books = loadLibrary().books ?? {}
  // The same values again (a percentage reported once more) write nothing.
  if (books[id] && (Object.keys(details) as (keyof BookDetails)[]).every(key => books[id][key] === details[key])) return
  const book = { ...books[id], ...details }

  // The date it was finished stays while it stays read (the database keeps
  // the same one, for Drive).
  if (details.status !== undefined || details.progress !== undefined) {
    book.finishedAt = isFinished(book) ? (isFinished(books[id]) && books[id]?.finishedAt) || Date.now() : undefined
  }
  updateLibrary({ books: { ...books, [id]: book } })
  // Status and percentage also go to Google Drive, through the database.
  if (isTauri() && (details.status !== undefined || details.progress !== undefined)) {
    invoke('set_book_state', { id, status: details.status ?? null, progress: details.progress ?? null }).catch(() => undefined)
  }
}

/** Hands the database the states it does not have yet (kept here before Drive). */
export function seedBookStates() {
  if (!isTauri()) return Promise.resolve()
  const states: BookState[] = Object.entries(loadLibrary().books ?? {}).flatMap(([id, book]) =>
    book.status || book.progress != null ? [{ id, status: book.status ?? null, progress: book.progress ?? null, finishedAt: book.finishedAt ?? null }] : [])
  return states.length ? invoke<void>('seed_book_states', { states }) : Promise.resolve()
}

/** States that came from another device through Google Drive. */
export async function loadBookStates() {
  const states = await invoke<BookState[]>('list_book_states')
  const books = { ...loadLibrary().books }
  for (const { id, status, progress, finishedAt } of states) {
    books[id] = { ...books[id], ...(status ? { status } : {}), ...(progress != null ? { progress } : {}), finishedAt: finishedAt ?? undefined }
  }
  updateLibrary({ books })
}
