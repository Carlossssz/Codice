import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import Reader from '../src/reader/Reader'
import '../src/style.css'

// The native app answers Tauri invocations; here a test server running the
// real engine does (tests/era-bridge.mjs).
const internals = {
  async invoke(cmd: string, args?: Record<string, unknown>) {
    const response = await fetch('/__era/' + encodeURIComponent(cmd), { method: 'POST', body: JSON.stringify(args ?? {}) })
    if (!response.ok) throw await response.text()
    return response.headers.get('content-type')?.includes('octet-stream') ? response.arrayBuffer() : response.json()
  },
  transformCallback: () => 0,
}
Object.assign(window, { __TAURI_INTERNALS__: internals })

function Harness() {
  const [file, setFile] = useState<{ id: string; key: string; cfi: string | null }>()
  return file
    ? <Reader bookId={file.id} title={file.key} initialCfi={file.cfi}
        onPosition={position => {
          localStorage.setItem(file.key, position)
          document.documentElement.dataset.relocated = position
        }}
        onOpenSettings={() => { document.documentElement.dataset.settings = 'open' }}
        onClose={() => setFile(undefined)} />
    : <input type="file" accept=".epub" onChange={async event => {
        const book = event.currentTarget.files?.[0]
        delete document.documentElement.dataset.relocated
        if (!book) return
        const bytes = await book.arrayBuffer()
        const digest = await crypto.subtle.digest('SHA-256', bytes)
        const id = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
        await fetch('/__era/book/' + id, { method: 'POST', body: bytes })
        setFile({ id, key: book.name, cfi: localStorage.getItem(book.name) })
      }} />
}

createRoot(document.getElementById('root')!).render(<Harness />)
