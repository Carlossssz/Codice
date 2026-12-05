import { useEffect, useRef, useState } from 'react'
import type { Book, NavItem } from 'epubjs'
import type { ReadingItem } from './readingItems'

const tabs = ['Capítulos', 'Marcadores', 'Citações'] as const
type IndexTab = typeof tabs[number]
export type Chapter = { title: string; target: string | number; children: Chapter[] }

const partTitle = /^(?:livro|parte|volume|tomo|book|part)\b/i

export function chaptersFrom(book: Book, spine: readonly { index: number }[]): Chapter[] {
  const toc = book.navigation.toc
  if (!toc.length) {
    return spine.map((entry, i) => ({ title: `Capítulo ${i + 1}`, target: entry.index, children: [] }))
  }

  const archiveRoot = 'https://epub.invalid/'
  const navigationPath = book.packaging.navPath || book.packaging.ncxPath || ''
  function targetOf(href: string) {
    if (!href) return ''
    try {
      const base = new URL(navigationPath, archiveRoot)
      const target = new URL(href, base)
      if (target.origin !== base.origin) return ''
      const resolved = target.pathname.slice(1) + target.hash
      if (book.spine.get(resolved)) return resolved
    } catch { /* Keep compatible with EPUBs whose TOC already uses package-relative links. */ }
    return href
  }
  const indexOf = (item: NavItem) => {
    const target = targetOf(item.href)
    return target ? book.spine.get(target)?.index : undefined
  }
  const boundaries = new Set<number>()
  function collect(items: NavItem[]) {
    for (const item of items) {
      const index = indexOf(item)
      if (index !== undefined) boundaries.add(index)
      collect(item.subitems ?? [])
    }
  }
  collect(toc)
  const ordered = [...boundaries].sort((a, b) => a - b)

  function build(items: NavItem[]): Chapter[] {
    return items.map(item => {
      const title = item.label.trim()
      const children = build(item.subitems ?? [])
      const index = indexOf(item)
      // Some EPUBs list part titles but omit their internal sections from the TOC.
      if (!children.length && index !== undefined && partTitle.test(title)) {
        const limit = ordered.find(boundary => boundary > index) ?? Infinity
        const internal = spine.filter(entry => entry.index > index && entry.index < limit)
        children.push(...internal.map((entry, i) => ({ title: `Capítulo ${i + 1}`, target: entry.index, children: [] })))
      }
      return { title, target: targetOf(item.href), children }
    })
  }
  return build(toc)
}

function branchIds(chapters: Chapter[], prefix = 'chapter'): string[] {
  return chapters.flatMap((chapter, index) => {
    const id = prefix + '-' + index
    return chapter.children.length ? [id, ...branchIds(chapter.children, id)] : []
  })
}

function ChapterList({ chapters, go, collapsed, toggle, id = 'chapter' }: {
  chapters: Chapter[]
  go: (target: string | number) => void
  collapsed: Set<string>
  toggle: (id: string) => void
  id?: string
}) {
  return <ol className="reader-chapters" id={id} hidden={collapsed.has(id)}>{chapters.map((chapter, index) => {
    const branch = id + '-' + index
    const expanded = !collapsed.has(branch)
    const title = chapter.title || 'Sem título'
    return <li key={branch}>
      <div className="reader-chapter-row">
        <button className="reader-chapter-link" onClick={() => {
          if (chapter.target !== '') go(chapter.target)
          else if (chapter.children.length) toggle(branch)
        }}>{title}</button>
        {chapter.children.length > 0 && <button className="reader-chapter-toggle" aria-controls={branch} aria-expanded={expanded}
          aria-label={(expanded ? 'Recolher ' : 'Expandir ') + title} onClick={() => toggle(branch)}>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2"><path d="m6 9 6 6 6-6"/></svg>
        </button>}
      </div>
      {chapter.children.length > 0 && <ChapterList chapters={chapter.children} go={go} collapsed={collapsed} toggle={toggle} id={branch}/>}
    </li>
  })}</ol>
}

export function ReaderIndex({ open, chapters, items, close, go, openItem, remove, saving, error }: {
  open: boolean
  chapters: Chapter[]
  items: ReadingItem[]
  close: () => void
  go: (target: string | number) => void
  openItem: (item: ReadingItem) => void
  remove: (item: ReadingItem) => void
  saving: boolean
  error: string
}) {
  const [tab, setTab] = useState<IndexTab>('Capítulos')
  const [chapterState, setChapterState] = useState<Set<string> | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const branches = branchIds(chapters)
  const collapsed = chapterState ?? new Set(branches)
  const allCollapsed = branches.length > 0 && branches.every(id => collapsed.has(id))
  const visible = items.filter(item => tab === 'Marcadores' ? !item.excerpt : !!item.excerpt)

  useEffect(() => {
    const node = dialog.current
    if (open && node && !node.open) node.showModal()
    else if (!open && node?.open) node.close()
  }, [open])

  return <dialog className="book-sheet reader-index" aria-labelledby="reader-index-title" ref={dialog} onCancel={close}>
    {open && <div className="reader-index-layout">
      <header className="reader-index-header">
        <button aria-label="Voltar ao livro" onClick={close}>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 12H4m6-6-6 6 6 6"/></svg>
        </button>
        <h2 id="reader-index-title">Conteúdo do livro</h2>
      </header>
      <div className="reader-index-tabs" role="group" aria-label="Seções do livro">
        {tabs.map(name => <button key={name} aria-pressed={tab === name} onClick={() => {
          setTab(name)
          if (scroller.current) scroller.current.scrollTop = 0
        }}>{name}</button>)}
      </div>
      <div className="reader-index-scroll" ref={scroller}>
        {tab === 'Capítulos' ? <>
          {branches.length > 0 && <button className="reader-branch-action"
            onClick={() => setChapterState(new Set(allCollapsed ? [] : branches))}>{allCollapsed ? 'Expandir todos' : 'Recolher todos'}</button>}
          <ChapterList chapters={chapters} go={go} collapsed={collapsed} toggle={id => setChapterState(current => {
            const next = new Set(current ?? branches)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
          })}/>
        </> : <>
          {visible.length ? <ul className="reader-saved-items">{visible.map(item => <li key={item.id}>
            <button className="reader-saved-target" onClick={() => openItem(item)}>
              <strong>{item.label}</strong>{item.excerpt && <span>{item.excerpt}</span>}
            </button>
            <button className="reader-remove-item" disabled={saving}
              aria-label={'Remover ' + (item.excerpt ? 'citação' : 'marcador') + ' de ' + item.label} onClick={() => remove(item)}>×</button>
          </li>)}</ul> : <p className="reader-index-empty">{tab === 'Marcadores' ? 'Toque no alfinete ao lado da contagem para marcar uma página.' : 'Selecione um trecho do livro para salvar uma citação.'}</p>}
          {error && <p role="alert">{error}</p>}
        </>}
      </div>
    </div>}
  </dialog>
}
