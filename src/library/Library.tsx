import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { Book } from "./catalog";
import { Choice, Picker } from "../Choice";
import { Collections, type Collection } from "./Collections";
import { loadLibrary, updateBookDetails, updateLibrary, type BookDetails, type ReadingStatus, type ViewOptions } from "./libraryState";

const AppearancePresets = lazy(() => import("../reader/AppearancePresets").then(module => ({ default: module.AppearancePresets })));

const icons = {
  menu: "M3 6h18M3 12h18M3 18h18",
  more: "M12 5h.01M12 12h.01M12 19h.01",
  search: "M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z",
  filter: "M3 4h18l-7 8v7l-4-2v-5L3 4Z",
  sort: "M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4",
  sortUp: "M12 20V4m-5 5 5-5 5 5",
  sortDown: "M12 4v16m-5-5 5 5 5-5",
  grid: "M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z",
  gridThree: "M3 4h4v6H3zM10 4h4v6h-4zM17 4h4v6h-4zM3 14h4v6H3zM10 14h4v6h-4zM17 14h4v6h-4z",
  list: "M8 5h13M8 12h13M8 19h13M3 5h.01M3 12h.01M3 19h.01",
  import: "M12 3v11m-4-4 4 4 4-4M4 15v5h16v-5",
  library: "M3 4h4v16H3zM9 4h4v16H9zm6 1 3-1 4 15-3 1z",
  heart: "M20.8 5.6a5 5 0 0 0-7 0L12 7.4l-1.8-1.8a5 5 0 0 0-7 7L12 21l8.8-8.4a5 5 0 0 0 0-7Z",
  bookmark: "M6 3h12v18l-6-5-6 5V3Z",
  check: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-14 0 3 3 5-6",
  person: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2Z",
  layers: "m12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5",
  folder: "M3 5h7l2 2h9v13H3Z",
  settings: "M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4",
  pencil: "m15 5 4 4M4 20l4-1 12-12-4-4L4 15Z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v6m4-6v6",
  close: "m6 6 12 12M18 6 6 18",
  back: "M20 12H4m6-6-6 6 6 6",
  forward: "m9 5 7 7-7 7",
  appearance: "M12 3a9 9 0 1 0 9 9c0-1.1-.9-2-2-2h-2a1.5 1.5 0 0 1-1-2.6l.8-.8A2 2 0 0 0 15.4 3H12ZM7 12h.01M9 7.5h.01M13 6.5h.01M8 16.5h.01",
} as const;

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={name === "more" ? 3 : 1.7} strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]}/></svg>;
}

const sections = [
  ["Biblioteca", "library"], ["Favoritos", "heart"], ["Para ler", "bookmark"], ["Lidos", "check"],
  ["Autores", "person"], ["Séries", "layers"], ["Coleções", "folder"], ["Configurações", "settings"],
] as const;
type Section = typeof sections[number][0];
const readingStatuses = ["Para ler", "Em leitura", "Lidos"] as const;
const readingOptions = readingStatuses.map(value => ({ value, label: value }));
const filters = [{ value: "Todos", label: "Todos" }, ...readingOptions];
const orders = [
  { value: "added", label: "Mais recentes" },
  { value: "title", label: "Título" },
  { value: "author", label: "Autor" },
  { value: "progress-desc", label: "Porcentagem lida", compactLabel: "% lida", icon: <Icon name="sortUp"/>,
    ariaLabel: "Porcentagem lida, mais lidos primeiro" },
  { value: "progress-asc", label: "Porcentagem lida", compactLabel: "% lida", icon: <Icon name="sortDown"/>,
    ariaLabel: "Porcentagem lida, menos lidos primeiro" },
];
const viewModes = [
  { mode: "grid", label: "Grade", cards: 4 },
  { mode: "gridThree", label: "Grade de 3", cards: 6 },
  { mode: "list", label: "Lista", cards: 3 },
] as const;

interface Props {
  books: Book[];
  importing: boolean;
  opening: boolean;
  status: string;
  onImport: (files: File[]) => void;
  onOpen: (book: Book) => void;
  onEdit: (book: Book) => void;
  onDelete: (book: Book) => Promise<void>;
  onReturnToReader?: () => void;
}

export default function Library({ books, importing, opening, status, onImport, onOpen, onEdit, onDelete, onReturnToReader }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const importMenu = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<Section>("Biblioteca");
  const [appearanceSettings, showAppearanceSettings] = useState(false);
  const showingAppearance = appearanceSettings || !!onReturnToReader;
  const showingSettings = section === "Configurações";
  const [query, search] = useState("");
  const [filter, setFilter] = useState("Todos");
  const [details, setDetails] = useState(() => loadLibrary().books ?? {});
  const [view, setView] = useState<ViewOptions>(() => {
    const saved = loadLibrary().view;
    if (saved && "mode" in saved) return saved;
    return { mode: saved?.list ? "list" : "grid", order: saved?.order ?? "added" };
  });
  const [group, setGroup] = useState("");
  const [collections, setCollections] = useState<Collection[]>([]);
  const [selected, setSelected] = useState("");
  const [actions, setActions] = useState<Book | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [seriesDraft, setSeriesDraft] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setDetails(loadLibrary().books ?? {}); }, [books]);
  const statusOf = (book: Book): ReadingStatus => details[book.id]?.status ??
    (details[book.id]?.progress === 100 ? "Lidos" : book.cfi ? "Em leitura" : "Para ler");
  const authorOf = (book: Book) => book.author || "Autoria desconhecida";
  const grouping = section === "Autores" || section === "Séries";
  const groupOf = (book: Book) => section === "Autores" ? authorOf(book) : details[book.id]?.series ?? "";
  const members = collections.find(c => c.id === selected)?.books;
  const norm = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt");
  const needle = norm(query.trim());
  const scoped = books.filter(book => {
    if (section === "Favoritos" && !details[book.id]?.favorite) return false;
    if ((section === "Para ler" || section === "Lidos") && statusOf(book) !== section) return false;
    if (section === "Coleções" && members && !members.includes(book.id)) return false;
    if (grouping && (!groupOf(book) || (group && groupOf(book) !== group))) return false;
    return filter === "Todos" || statusOf(book) === filter;
  });
  const filtered = scoped.filter(book => norm([book.title, book.author, details[book.id]?.series].join(" ")).includes(needle));
  const order = view.order;
  if (order === "title" || order === "author") filtered.sort((a, b) => a[order].localeCompare(b[order], "pt"));
  if (order === "progress-desc" || order === "progress-asc") {
    const direction = order === "progress-asc" ? 1 : -1;
    filtered.sort((a, b) => direction * ((details[a.id]?.progress ?? 0) - (details[b.id]?.progress ?? 0)));
  }
  const groups = [...new Set(filtered.map(groupOf))].sort((a, b) => a.localeCompare(b, "pt"));
  function changeView(next: typeof view) {
    try { updateLibrary({ view: next }); setView(next); setError(""); }
    catch (e) { setError(String(e)); }
  }
  function changeDetails(id: string, data: BookDetails) {
    try {
      updateBookDetails(id, data);
      setDetails(loadLibrary().books ?? {});
      setError("");
      return true;
    } catch (e) { setError(String(e)); return false; }
  }
  function navigate(next: Section) {
    showAppearanceSettings(false); setSection(next); setGroup(""); search(""); setFilter("Todos"); drawer.current?.close();
  }
  return (
    <div className="library" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault();
      if (!importing && !onReturnToReader) onImport(Array.from(e.dataTransfer.files));
    }}>
      <header className="topbar">
        <button className="icon-button" aria-label={onReturnToReader ? "Voltar ao livro" : appearanceSettings ? "Voltar às configurações" :
          showingSettings ? "Voltar à biblioteca" : "Abrir menu lateral"}
          onClick={() => {
            if (onReturnToReader) onReturnToReader();
            else if (appearanceSettings) showAppearanceSettings(false);
            else if (showingSettings) navigate("Biblioteca");
            else drawer.current?.showModal();
          }}>
          <Icon name={showingAppearance || showingSettings ? "back" : "menu"}/>
        </button>
        <h1>{showingAppearance ? "Aparências" : section}</h1>
        {!showingAppearance && !showingSettings && <button className="icon-button top-actions" aria-label="Mais opções" popoverTarget="library-import"
          onClick={e => {
            const bounds = e.currentTarget.getBoundingClientRect();
            importMenu.current?.style.setProperty("--menu-top", bounds.bottom + "px");
            importMenu.current?.style.setProperty("--menu-right", window.innerWidth - bounds.right + "px");
          }}>
          <Icon name="more"/>
        </button>}
        <div className="import-menu" popover="auto" id="library-import" ref={importMenu}>
          <button disabled={importing} onClick={() => {
            importMenu.current?.hidePopover();
            picker.current?.click();
          }}><Icon name="import"/>Importar livro</button>
        </div>
        <input ref={picker} type="file" hidden multiple accept={/Android/i.test(navigator.userAgent) ? "application/epub+zip" : ".epub"} onChange={e => {
          onImport(Array.from(e.target.files ?? [])); e.target.value = "";
        }}/>
      </header>
      <dialog ref={drawer} className="library-drawer" aria-label="Seções da biblioteca"
        onClick={e => { if (e.target === e.currentTarget) drawer.current?.close(); }}>
        <nav aria-label="Seções">
          {sections.map(([name, icon]) => <button key={name} aria-current={section === name ? "page" : undefined}
            onClick={() => navigate(name)}><Icon name={icon}/>{name}</button>)}
        </nav>
      </dialog>
      <main className="shelf">
        {showingAppearance ? <Suspense fallback={<p role="status">Carregando aparências…</p>}>
          <AppearancePresets key={onReturnToReader ? "reader" : "settings"}/>
        </Suspense> : showingSettings ? <div className="settings">
          <section aria-labelledby="library-settings-reading">
            <h2 id="library-settings-reading">Leitura</h2>
            <div className="settings-card">
              <button className="settings-link" onClick={() => showAppearanceSettings(true)}>
                <span className="settings-icon"><Icon name="appearance"/></span>
                <span className="settings-label">Aparências<small>Cores da página e do texto</small></span>
                <Icon name="forward"/>
              </button>
            </div>
          </section>
        </div> : <>
          <label className="library-search"><Icon name="search"/><input type="search" aria-label="Buscar na biblioteca"
            placeholder="Buscar na biblioteca" value={query} onChange={e => search(e.target.value)}/></label>
          <div className="filters">
            <Choice label="Filtrar livros" value={filter} options={filters} onChange={setFilter} icon={<Icon name="filter"/>} compact/>
            <Choice label="Ordenar livros" value={order} options={orders} onChange={order => changeView({ ...view, order })} icon={<Icon name="sort"/>} compact/>
            <Picker label="Visualização" className="view-toggle" trigger={<Icon name={view.mode}/>}>
              {close => <div className="view-options">
                {viewModes.filter(({ mode }) => mode !== view.mode).map(({ mode, label, cards }) =>
                  <button key={mode} type="button" onClick={() => { changeView({ ...view, mode }); close(); }}>
                    <span className={`view-preview view-preview-${mode}`} aria-hidden="true">
                      {Array.from({ length: cards }, (_, index) => <i key={index}/>)}
                    </span>
                    <span>{label}</span>
                  </button>
                )}
              </div>}
            </Picker>
          </div>
          {section === "Coleções" && <Collections books={books} items={collections} selected={selected} select={setSelected} update={setCollections}/>}
          {grouping && group && <button className="group-back" onClick={() => setGroup("")}>← {section} · {group}</button>}
          {status && <p className="notice" role="status">{status}</p>}
          {filtered.length === 0 ? <div className="empty">
            <h2>{books.length ? (section === "Séries" && !query ? "Nenhuma série encontrada" : "Nenhum livro encontrado") : "Nenhum livro na biblioteca"}</h2>
            {!books.length && <button disabled={importing} onClick={() => picker.current?.click()}>Importar livro</button>}
            {section === "Séries" && books.length > 0 && !query && <p>Abra o menu de um livro para definir a série.</p>}
          </div> : grouping && !group ? <ul className="library-groups">
            {groups.map(name => <li key={name}><button onClick={() => setGroup(name)}>{name} <span>{filtered.filter(book => groupOf(book) === name).length}</span></button></li>)}
          </ul> : <div className={view.mode === "list" ? "books list" : view.mode === "gridThree" ? "books books-three" : "books"}>
            {filtered.map(book => {
              const progress = details[book.id]?.progress;
              return <article key={book.id}>
                <button className="book" disabled={opening} onClick={() => onOpen(book)}>
                  {book.cover ? <img alt="" src={book.cover} loading="lazy"/> :
                    <span className="placeholder" aria-hidden="true">{book.title.slice(0, 1)}</span>}
                  <span className="book-info"><strong>{book.title}</strong><em>{authorOf(book)}</em></span>
                </button>
                <button className="edit icon-button" aria-label={"Opções de " + book.title} onClick={() => {
                  setConfirmDelete(false); setError(""); setActions(book); setSeriesDraft(details[book.id]?.series ?? "");
                }}><Icon name="more"/></button>
                {progress != null && <div className="book-progress">
                  <progress value={progress} max={100} aria-label={"Progresso de " + book.title}/><span>{progress}%</span>
                </div>}
              </article>;
            })}
          </div>}
        </>}
        {error && !actions && <p role="alert">{error}</p>}
      </main>
      {actions && <dialog className="book-sheet book-actions" aria-label={confirmDelete ? "Excluir livro" : "Opções de " + actions.title}
        ref={el => { if (el && !el.open) el.showModal(); }} onCancel={e => { e.preventDefault(); if (!deleting) { if (confirmDelete) setConfirmDelete(false); else setActions(null); } }}
        onClick={e => { if (!deleting && e.target === e.currentTarget) setActions(null); }}>
        <div className="sheet-content">
          {confirmDelete ? <>
            <header className="sheet-header"><h2>Excluir livro?</h2></header>
            <p>“{actions.title}” será removido da biblioteca junto com o progresso, marcadores e citações.</p>
            <div className="sheet-actions">
              <button disabled={deleting} onClick={() => { setConfirmDelete(false); setError(""); }}>Cancelar</button>
              <button className="book-delete" disabled={deleting} onClick={async () => {
                setDeleting(true);
                setError("");
                try {
                  await onDelete(actions);
                  const localBooks = { ...loadLibrary().books };
                  delete localBooks[actions.id];
                  updateLibrary({ books: localBooks });
                  setDetails(localBooks);
                  setCollections(current => current.map(collection => ({ ...collection, books: collection.books.filter(id => id !== actions.id) })));
                  setActions(null);
                } catch (cause) {
                  setError(String(cause));
                } finally {
                  setDeleting(false);
                }
              }}>Excluir livro</button>
            </div>
          </> : <>
          <header className="sheet-header">
            {actions.cover && <img src={actions.cover} alt=""/>}
            <div><h2>{actions.title}</h2><p>{authorOf(actions)}</p></div>
            <button className="icon-button favorite-toggle" aria-label="Favorito" aria-pressed={!!details[actions.id]?.favorite}
              onClick={() => changeDetails(actions.id, { favorite: !details[actions.id]?.favorite })}><Icon name="heart"/></button>
            <button className="icon-button" aria-label="Fechar" onClick={() => setActions(null)}><Icon name="close"/></button>
          </header>
          <div className="sheet-actions">
            <button onClick={() => { setActions(null); onEdit(actions); }}><Icon name="pencil"/>Editar metadados</button>
            <button className="book-delete" onClick={() => { setError(""); setConfirmDelete(true); }}><Icon name="trash"/>Excluir livro</button>
          </div>
          <div className="sheet-status">Status de leitura
            <Choice label="Status de leitura" value={statusOf(actions)} options={readingOptions}
              onChange={status => changeDetails(actions.id, { status })}/>
          </div>
          <form className="sheet-series" onSubmit={e => { e.preventDefault(); if (changeDetails(actions.id, { series: seriesDraft.trim() })) setActions(null); }}>
            <label>Série <input value={seriesDraft} maxLength={200} onChange={e => setSeriesDraft(e.target.value)}/></label>
            <button type="submit">Salvar série</button>
          </form>
          </>}
          {error && <p role="alert">{error}</p>}
        </div>
      </dialog>}
    </div>
  );
}
