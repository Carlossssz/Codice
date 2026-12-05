export type ReadingStatus = 'Para ler' | 'Em leitura' | 'Lidos'
export type BookDetails = { favorite?: boolean; status?: ReadingStatus; series?: string; progress?: number }
export type ViewOptions = { mode: 'grid' | 'gridThree' | 'list'; order: string }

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
}
