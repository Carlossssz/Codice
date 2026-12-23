import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import Library from '../src/library/Library'
import type { Book } from '../src/library/catalog'
import '../src/style.css'

// The library alone, without the native app: what a click asks for is noted
// in data-opened, and "opened" (a button) plays the part of the reader on top.
const book = (id: string, title: string, downloaded: boolean): Book =>
  ({ id, title, author: 'Autora', publisher: '', language: 'pt', description: '', cover: null, cfi: null, downloaded, onDrive: !downloaded } as Book)
const books = [book('a', 'Baixado', true), book('b', 'Na nuvem', false), book('c', 'Outro', true)]
const nothing = async () => {}

// The reviews (reviews.rs), with another profile's already there.
type Kept = { id: string; name: string; stars: number; comment: string; updatedAt: number; current: boolean }
const reviews: Record<string, Kept[]> = { a: [{ id: 'o', name: 'Marina', stars: 5, comment: 'Li em dois dias.\nO final é ótimo.', updatedAt: 1, current: false }] }
Object.assign(window, { reviews, __TAURI_INTERNALS__: { transformCallback: () => 0, async invoke(cmd: string, args: { bookId: string; stars: number; comment: string }) {
  const kept = reviews[args?.bookId] ?? []
  const others = kept.filter(review => !review.current)
  if (cmd === 'book_reviews') return structuredClone(kept)
  if (cmd === 'set_book_review') { reviews[args.bookId] = [{ id: 'eu', name: 'Teste', stars: args.stars, comment: args.comment, updatedAt: 2, current: true }, ...others]; return null }
  if (cmd === 'remove_book_review') { reviews[args.bookId] = others; return null }
  throw 'sem ' + cmd
} } })

function Harness() {
  const [reading, setReading] = useState(false)
  Object.assign(window, { setReading })
  return <Library books={books} importing={false} opening={false} status="" onImport={() => {}}
    onOpen={item => { document.documentElement.dataset.opened = (document.documentElement.dataset.opened ?? '') + item.id }}
    onEdit={() => {}} onDelete={nothing} onRemoveDownload={nothing} onExport={async () => 0} onAutoExport={nothing}
    handlesBack={!reading} onNotice={() => {}} profileName="Teste" onSwitchProfile={nothing}
    account={null} accountAvailable={false} syncing={false} onSync={nothing} onConnect={nothing} onDisconnect={nothing} downloads={{}}/>
}

createRoot(document.getElementById('root')!).render(<Harness />)
