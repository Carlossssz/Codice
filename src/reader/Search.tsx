import { useEffect, useRef, useState } from 'react'
import { era, type SearchHit } from './era'
import { t } from "../i18n/index.ts";

/** Pages searched per engine request, so results arrive while the search runs. */
const chunk = 60

export function Search({ bookId, pages, onShow, onClose, onSelect }: {
  bookId: string; pages: number
  onShow: (hit: SearchHit | null, query: string) => Promise<void>
  onClose: () => void; onSelect: () => void
}) {
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<SearchHit[]>([])
  const [status, setStatus] = useState('')
  const lastQuery = useRef('')
  const work = useRef<AbortController | null>(null)
  const jumpRequest = useRef(0)
  useEffect(() => () => {
    work.current?.abort()
    void onShow(null, '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The page changes only when a result is touched: searching lists them.
  async function jump(hit: SearchHit) {
    const request = ++jumpRequest.current
    try {
      await onShow(hit, lastQuery.current)
      if (request === jumpRequest.current) onSelect()
    } catch (error) { if (request === jumpRequest.current) setStatus(String(error)) }
  }
  async function runSearch() {
    const term = query.trim()
    if (!term) return
    if (lastQuery.current === term && matches.length && !work.current) return
    work.current?.abort()
    const task = new AbortController()
    work.current = task
    lastQuery.current = term
    setMatches([])
    setStatus(t("Pesquisando…"))
    const found: SearchHit[] = []
    try {
      for (let from = 0; from < pages && !task.signal.aborted; from += chunk) {
        const hits = await era.search(bookId, term, from, Math.min(pages - 1, from + chunk - 1))
        if (task.signal.aborted) return
        if (!hits.length) continue
        found.push(...hits)
        setMatches([...found])
        setStatus(t("Pesquisando… {0}%", Math.round(100 * Math.min(pages, from + chunk) / pages)))
      }
      if (task.signal.aborted) return
      setStatus(found.length + (found.length === 1 ? ' resultado' : ' resultados'))
    } catch (error) { if (!task.signal.aborted) setStatus(String(error)) }
    finally { if (work.current === task) work.current = null }
  }
  return <section className="reader-search" aria-label={t("Pesquisa no livro")}>
    <form onSubmit={e => { e.preventDefault(); void runSearch() }}>
      <input autoFocus aria-label={t("Texto a pesquisar")} type="search" placeholder={t("Palavra ou frase")} value={query} onChange={e => setQuery(e.target.value)}/>
      <button>{t("Buscar")}</button><button type="button" onClick={onClose}>{t("Fechar pesquisa")}</button>
    </form>
    <span role="status">{status}</span>
    {matches.length > 0 && <ol>{matches.map((hit, index) =>
      <li key={hit.start + ':' + index}><button onClick={() => void jump(hit)}>{hit.excerpt}</button></li>
    )}</ol>}
  </section>
}
