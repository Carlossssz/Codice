import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import Reader from '../src/reader/Reader'
import '../src/style.css'

function Harness() {
  const [file, setFile] = useState<{ bytes: ArrayBuffer; key: string; cfi: string | null }>()
  return file
    ? <Reader bytes={file.bytes} initialCfi={file.cfi}
        onPosition={cfi => {
          localStorage.setItem(file.key, cfi)
          document.documentElement.dataset.relocated = cfi
        }}
        onClose={() => setFile(undefined)} />
    : <input type="file" accept=".epub" onChange={async event => {
        const book = event.currentTarget.files?.[0]
        delete document.documentElement.dataset.relocated
        if (book) setFile({ bytes: await book.arrayBuffer(), key: book.name, cfi: localStorage.getItem(book.name) })
      }} />
}

createRoot(document.getElementById('root')!).render(<Harness />)
