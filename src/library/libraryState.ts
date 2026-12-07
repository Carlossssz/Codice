import { invoke, isTauri } from '@tauri-apps/api/core'

export type ReadingStatus = 'Para ler' | 'Em leitura' | 'Lidos'
export type BookDetails = { favorite?: boolean; status?: ReadingStatus; series?: string; progress?: number }
export type ViewOptions = { mode: 'grid' | 'gridThree' | 'list'; order: string }
/** Status and percentage as Google Drive keeps them. */
export type BookState = { id: string; status: ReadingStatus | null; progress: number | null }

const key = 'folio-library'
type LocalLibrary = { books?: Record<string, BookDetails>; view?: ViewOptions | { list: boolean; order: string } }
export function loadLibrary(): LocalLibrary {
  try { return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {} }
  catch { return {} }
}

export function updateLibrary(update: LocalLibrary) {
  const data = { ...loadLibrary(), ...update }
  localStorage.setItem(key, JSON.stringify(data))
}

export function updateBookDetails(id: string, details: BookDetails) {
  const books = loadLibrary().books ?? {}
  updateLibrary({ books: { ...books, [id]: { ...books[id], ...details } } })
  // Status and percentage also go to Google Drive, through the database.
  if (isTauri() && (details.status !== undefined || details.progress !== undefined)) {
    invoke('set_book_state', { id, status: details.status ?? null, progress: details.progress ?? null }).catch(() => undefined)
  }
}

/** Hands the database the states it does not have yet (kept here before Drive). */
export function seedBookStates() {
  if (!isTauri()) return Promise.resolve()
  const states: BookState[] = Object.entries(loadLibrary().books ?? {}).flatMap(([id, book]) =>
    book.status || book.progress != null ? [{ id, status: book.status ?? null, progress: book.progress ?? null }] : [])
  return states.length ? invoke<void>('seed_book_states', { states }) : Promise.resolve()
}

/** States that came from another device through Google Drive. */
export async function loadBookStates() {
  const states = await invoke<BookState[]>('list_book_states')
  const books = { ...loadLibrary().books }
  for (const { id, status, progress } of states) {
    books[id] = { ...books[id], ...(status ? { status } : {}), ...(progress != null ? { progress } : {}) }
  }
  updateLibrary({ books })
}
