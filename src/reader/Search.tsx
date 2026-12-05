import { useEffect, useRef, useState } from 'react'
import type { Book, Rendition } from 'epubjs'
import { searchBook, type SearchHit } from './engine'

export function Search({ book, view, onClose, onSelect }: {
  book: Book; view: Rendition; onClose: () => void; onSelect: () => void
}) {
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<SearchHit[]>([])
  const [current, setCurrent] = useState(-1)
  const [status, setStatus] = useState('')
  const lastQuery = useRef('')
  const work = useRef<AbortController | null>(null)
  const highlight = useRef('')
  const jumpRequest = useRef(0)
  function clearHighlight() {
    if (highlight.current) view.annotations.remove(highlight.current, 'highlight')
    highlight.current = ''
  }
  useEffect(() => () => {
    work.current?.abort()
    if (book.rendition?.annotations) clearHighlight()
  }, [view, book])
  async function jump(items: SearchHit[], index: number, selected = false) {
    if (!items.length) return
    const request = ++jumpRequest.current
    const task = work.current
    try {
      clearHighlight()
      const hit = items[index]
      await view.display(hit.cfi)
      if (task?.signal.aborted || request !== jumpRequest.current) return
      if (selected) onSelect()
      else {
        view.annotations.highlight(hit.cfi)
        highlight.current = hit.cfi
        setCurrent(index)
      }
    } catch (error) { if (!task?.signal.aborted && request === jumpRequest.current) setStatus(String(error)) }
  }
  async function runSearch() {
    const term = query.trim()
    if (!term) return
    if (lastQuery.current === term && matches.length) {
      await jump(matches, (current + 1) % matches.length)
      return
    }
    work.current?.abort()
    const task = new AbortController()
    work.current = task
    clearHighlight()
    setMatches([])
    setCurrent(-1)
    setStatus('Pesquisando…')
    try {
      const result = await searchBook(book, term, task.signal)
      if (task.signal.aborted) return
      lastQuery.current = term
      setMatches(result)
      setStatus(result.length + (result.length === 1 ? ' resultado' : ' resultados'))
      await jump(result, 0)
    } catch (error) { if (!task.signal.aborted) setStatus(String(error)) }
  }
  return <section className="reader-search" aria-label="Pesquisa no livro">
    <form onSubmit={e => { e.preventDefault(); void runSearch() }}>
      <input autoFocus aria-label="Texto a pesquisar" type="search" placeholder="Palavra ou frase" value={query} onChange={e => setQuery(e.target.value)}/>
      <button>Buscar</button><button type="button" onClick={onClose}>Fechar pesquisa</button>
    </form>
    <span role="status">{status}</span>
    {matches.length > 0 && <ol>{matches.map((hit, index) =>
      <li key={hit.cfi}><button aria-current={current === index} onClick={() => void jump(matches, index, true)}>{hit.excerpt}</button></li>
    )}</ol>}
  </section>
}
