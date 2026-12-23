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
