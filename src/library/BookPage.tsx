import { useEffect, useMemo, useState } from "react";
import type { Book } from "./catalog";
import { Icon } from "./Icon";
import { createCollection, NameDialog, setMembership, type Collection } from "./Collections";
import { createCategory, setCategoryBook, type Category } from "./Categories";
import type { ReadingStatus } from "./libraryState";
import { bookFile, bookFilesAvailable } from "./android";
import { bookStats, dayText, duration, finishText, loadSessions, RHYTHM_DAYS, type BookSession } from "./readingStats";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { isDesktop } from "../platform";
import { othersReading, type OtherReading } from "./profiles";
import { cloudAccount, fetchOthersReading } from "./cloud";
import { ProfileAvatar } from "./ProfilePicker";

const statuses: { value: ReadingStatus; label: string }[] = [
  { value: "Para ler", label: "Para ler" }, { value: "Em leitura", label: "Lendo" }, { value: "Lidos", label: "Lido" },
];

/** Days from the first session to the last, counting both. */
function spanText(first: number, last: number) {
  const days = Math.round((new Date(last).setHours(0, 0, 0, 0) - new Date(first).setHours(0, 0, 0, 0)) / 86_400_000) + 1;
  return days === 1 ? "1 dia" : `${days} dias`;
}

/** The text of a description that may come as HTML from the EPUB. */
function plain(text: string) {
  if (!/[<&]/.test(text)) return text.trim();
  return (new DOMParser().parseFromString(text, "text/html").body.textContent ?? "").trim();
}

interface Props {
  book: Book;
  favorite: boolean;
  status: ReadingStatus;
  progress: number | undefined;
  collections: Collection[];
  refreshCollections: () => Promise<void>;
  /** Categorias: the same for every profile (Categories.tsx). */
  categories: Category[];
  refreshCategories: () => Promise<void>;
  onClose: () => void;
  onRead: () => void;
  onFavorite: () => void;
  onStatus: (status: ReadingStatus) => void;
  onEdit: () => void;
  onNotice: (text: string) => void;
  onRemoveDownload: () => Promise<void>;
  /** Books go to Drive by hand ("Exportar automaticamente" off, an account connected). */
  canExport: boolean;
  onExport: () => Promise<void>;
  onDelete: () => Promise<void>;
  /** Windows: shown beside the library, as its right panel, not over it. */
  panel?: boolean;
}

/** What opens from a book's ⋮: the cover large, its reading state, the
 * collections it is in and everything that can be done with it. */
export function BookPage({ book, favorite, status, progress, collections, refreshCollections, categories, refreshCategories, onClose, onRead, onFavorite,
  onStatus, onEdit, onNotice, onRemoveDownload, canExport, onExport, onDelete, panel }: Props) {
  const [confirm, setConfirm] = useState<"" | "delete" | "remove" | "export">("");
  // Exported from this page: shown at once, before the library's list comes back.
  const [exported, setExported] = useState(false);
  const exporting = book.exporting || exported;
  const [creating, setCreating] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState(false);
  // Only the categories the book is in, until "Escolher" shows them all.
  const [allCategories, setAllCategories] = useState(false);
  const bookCategories = categories.filter(category => category.books.includes(book.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [moreText, setMoreText] = useState(false);
  const description = useMemo(() => plain(book.description ?? ""), [book.description]);
  const read = status === "Lidos";
  const readLabel = !book.downloaded ? "Baixar do Google Drive" : read ? "Ler de novo" : book.cfi ? "Continuar leitura" : "Começar a ler";
  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const [sessions, setSessions] = useState<BookSession[]>([]);
  useEffect(() => {
    let active = true;
    loadSessions().then(found => { if (active) setSessions(found); }, () => undefined);
    return () => { active = false; };
  }, [book.id]);
  const stats = useMemo(() => bookStats(sessions, book.id, progress, read), [sessions, book.id, progress, read]);
  // The other profiles' reading of this book: what was last seen here at
  // once, then, online, what Drive has now (this book only, only now).
  const [others, setOthers] = useState<OtherReading[]>([]);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const show = (found: OtherReading[]) => { if (active) setOthers(found); };
    othersReading(book.id).then(show, () => undefined);
    if (navigator.onLine) {
      void cloudAccount().then(account => account ? fetchOthersReading(account, book.id).then(show) : undefined)
        .catch(() => undefined);
    }
    return () => { active = false; };
  }, [book.id]);


  async function toggle(collection: Collection) {
    setError("");
    try { await setMembership(collection.id, book.id, !collection.books.includes(book.id)); await refreshCollections(); }
    catch (cause) { fail(cause); }
  }
  async function toggleCategory(category: Category) {
    setError("");
    try { await setCategoryBook(category.id, book.id, !category.books.includes(book.id)); await refreshCategories(); }
    catch (cause) { fail(cause); }
  }
  async function confirmed() {
    setBusy(true); setError("");
    try {
      if (confirm === "export") { await onExport(); setExported(true); setConfirm(""); onNotice("O livro vai para o Google Drive."); return; }
      await (confirm === "delete" ? onDelete() : onRemoveDownload()); setConfirm(""); onClose();
    }
    catch (cause) { fail(cause); }
    finally { setBusy(false); }
  }

  const content = <>
    {book.cover && <div className="book-page-glow" style={{ backgroundImage: `url("${book.cover}")` }} aria-hidden="true"/>}
    <header className="book-page-bar">
      {!panel && <button className="icon-button" aria-label="Voltar" onClick={onClose}><Icon name="back"/></button>}
      <button className="icon-button book-page-favorite" aria-label="Favorito" aria-pressed={favorite} onClick={onFavorite}><Icon name="heart"/></button>
      {/* Windows panel: the heart on the left and the X on the right. */}
      {panel && <button className="icon-button" aria-label="Fechar o painel" title="Fechar o painel" onClick={onClose}><Icon name="close"/></button>}
    </header>
    <div className="book-page-body">
      <section className="book-page-hero">
        <div className="book-page-cover">
          {book.cover ? <img alt="" src={book.cover}/> : <span className="placeholder" aria-hidden="true">{book.title.slice(0, 1)}</span>}
          {read && <span className="book-read" aria-hidden="true"><span>Lido</span></span>}
        </div>
        <h2>{book.title}</h2>
        <p className="book-page-author">{book.author || "Autoria desconhecida"}</p>
        {book.publisher && <p className="book-page-publisher">{book.publisher}</p>}
        {read ? <p className="book-page-progress book-finished"><Icon name="check"/>Lido</p> :
          progress != null && <div className="book-page-progress">
            <progress value={progress} max={100} aria-label="Progresso"/><span>{progress}% lido</span>
          </div>}
        <button className="book-page-read" onClick={() => { if (!panel) onClose(); onRead(); }}>
          <Icon name={book.downloaded ? "openBook" : "cloudDown"}/>{readLabel}
        </button>
      </section>

      <section className="book-page-section" aria-labelledby="book-page-status">
        <h3 id="book-page-status">Status de leitura</h3>
        <div className="book-page-status" role="radiogroup" aria-labelledby="book-page-status">
          {statuses.map(({ value, label }) => <button key={value} role="radio" aria-checked={status === value}
            onClick={() => onStatus(value)}>{label}</button>)}
        </div>
      </section>

      {others.length > 0 && <section className="book-page-section" aria-labelledby="book-page-others">
        <h3 id="book-page-others">Outros perfis</h3>
        <ul className="book-page-others">
          {others.map(other => {
            const finished = other.status === "Lidos";
            const percent = finished ? 100 : other.progress ?? 0;
            return <li key={other.id}>
              <ProfileAvatar name={other.name} icon={other.icon}/>
              <span className="book-page-other-name"><span>{other.name}</span>
                {other.seconds > 0 && <small>{duration(other.seconds)} de leitura</small>}</span>

              {finished ? <span className="book-page-other-done"><Icon name="check"/>Lido</span> : <>
                <progress value={percent} max={100} aria-label={`Progresso de ${other.name}`}/>
                <span className="book-page-other-percent">{percent}%</span>
              </>}
            </li>;
          })}
        </ul>
      </section>}

      {stats && <section className="book-page-section" aria-labelledby="book-page-stats">

        <h3 id="book-page-stats">Sua leitura</h3>
        <div className="book-page-stats">
          {([
            ["Tempo lido", duration(stats.seconds)],
            ["Ritmo", stats.pagesPerHour != null ? `${Math.round(stats.pagesPerHour)} págs/h` : null],
            read ? ["Do início ao fim", spanText(stats.firstAt, stats.lastAt)] : ["Falta", stats.remainingSeconds != null ? duration(stats.remainingSeconds) : null],
            read ? ["Sessões", String(stats.sessions)] : ["Termina", stats.finishDays != null ? finishText(stats.finishDays) : null],
          ] as const).filter(([, value]) => value != null).map(([label, value]) =>
            <div key={label}><small>{label}</small><strong>{value}</strong></div>)}
        </div>
        <p className="book-page-hint">{stats.sessions === 1 ? "1 sessão" : `${stats.sessions} sessões`}, a última {dayText(stats.lastAt)}.
          {!read && (stats.finishDays != null && stats.dailySeconds != null
            ? ` A previsão usa o ritmo deste livro e o quanto você leu por dia nos últimos ${RHYTHM_DAYS} dias (${duration(stats.dailySeconds)}).`
            : stats.pagesPerHour == null ? " O ritmo e a previsão aparecem depois de alguns minutos virando páginas." : "")}</p>
      </section>}

      <section className="book-page-section" aria-labelledby="book-page-collections">
        <h3 id="book-page-collections">Coleções</h3>
        <div className="book-page-chips">
          {collections.map(collection => {
            const included = collection.books.includes(book.id);
            return <button key={collection.id} role="checkbox" aria-checked={included} onClick={() => void toggle(collection)}>
              {included && <Icon name="tick"/>}{collection.name}
            </button>;
          })}
          <button className="book-page-chip-new" onClick={() => setCreating(true)}><Icon name="plus"/>Nova coleção</button>
        </div>
        {!collections.length && <p className="book-page-hint">Crie uma coleção para juntar este livro a outros.</p>}
      </section>

      <section className="book-page-section" aria-labelledby="book-page-categories">
        <h3 id="book-page-categories">Categorias</h3>
        <div className="book-page-chips">
          {(allCategories ? categories : bookCategories).map(category => {
            const included = category.books.includes(book.id);
            return <button key={category.id} role="checkbox" aria-checked={included} onClick={() => void toggleCategory(category)}>
              {included && <Icon name="tick"/>}{category.name}
            </button>;
          })}
          {allCategories
            ? <button className="book-page-chip-new" onClick={() => setCreatingCategory(true)}><Icon name="plus"/>Nova categoria</button>
            : <button className="book-page-chip-new" onClick={() => setAllCategories(true)}><Icon name="tag"/>{bookCategories.length ? "Mudar categorias" : "Escolher categorias"}</button>}
        </div>
      </section>

      {description && <section className="book-page-section" aria-labelledby="book-page-about">
        <h3 id="book-page-about">Sinopse</h3>
        <p className="book-page-description" data-open={moreText || undefined}>{description}</p>
        {description.length > 280 && <button className="book-page-more" onClick={() => setMoreText(!moreText)}>
          {moreText ? "Mostrar menos" : "Mostrar mais"}</button>}
      </section>}

      <section className="book-page-section">
        <div className="settings-card book-page-actions">
          <button className="settings-link" onClick={() => { if (!panel) onClose(); onEdit(); }}>
            <span className="settings-icon"><Icon name="pencil"/></span>
            <span className="settings-label">Editar detalhes<small>Título, autoria e capa</small></span>
            <Icon name="forward"/>
          </button>
          {book.downloaded && bookFilesAvailable() && <>
            <button className="settings-link" onClick={() =>
              bookFile("save", book.id, book.title).then(onNotice, cause => onNotice(cause instanceof Error ? cause.message : String(cause)))}>
              <span className="settings-icon"><Icon name="save"/></span>
              <span className="settings-label">Salvar nos arquivos<small>Uma cópia do EPUB em Download/Códice</small></span>
            </button>
            <button className="settings-link" onClick={() =>
              bookFile("share", book.id, book.title).catch(cause => onNotice(cause instanceof Error ? cause.message : String(cause)))}>
              <span className="settings-icon"><Icon name="share"/></span>
              <span className="settings-label">Compartilhar<small>Enviar o EPUB para outro app</small></span>
            </button>
          </>}
          {/* Windows: a copy in Downloads\Códice, and the Explorer on it to send it. */}
          {book.downloaded && isDesktop && <>
            <button className="settings-link" onClick={() =>
              invoke<string>("book_file_save", { id: book.id, title: book.title }).then(() => onNotice("Livro salvo em Downloads\\Códice."),
                cause => onNotice(cause instanceof Error ? cause.message : String(cause)))}>
              <span className="settings-icon"><Icon name="save"/></span>
              <span className="settings-label">Salvar nos arquivos<small>Uma cópia em Downloads\Códice</small></span>
            </button>
            <button className="settings-link" onClick={() =>
              invoke("book_file_show", { id: book.id, title: book.title }).catch(cause => onNotice(cause instanceof Error ? cause.message : String(cause)))}>
              <span className="settings-icon"><Icon name="share"/></span>
              <span className="settings-label">Compartilhar<small>Abre a pasta com o arquivo, para enviar ou mover</small></span>
            </button>
          </>}
          {book.downloaded && !book.onDrive && canExport && <button className="settings-link" disabled={exporting}
            onClick={() => { setError(""); setConfirm("export"); }}>
            <span className="settings-icon"><Icon name="cloudUp"/></span>
            <span className="settings-label">{exporting ? "Indo para o Google Drive" : "Exportar para o Google Drive"}
              <small>{exporting ? "Sobe na próxima sincronização" : "Guarda o livro e a sua leitura na pasta Códice do Drive"}</small></span>
          </button>}
          {book.downloaded && book.onDrive && <button className="settings-link" onClick={() => { setError(""); setConfirm("remove"); }}>
            <span className="settings-icon"><Icon name="cloudOff"/></span>
            <span className="settings-label">Remover download<small>Libera espaço; o livro continua no Google Drive</small></span>
          </button>}
          <button className="settings-link settings-danger" onClick={() => { setError(""); setConfirm("delete"); }}>
            <span className="settings-icon"><Icon name="trash"/></span>
            <span className="settings-label">Excluir livro<small>Tira o livro da biblioteca{book.onDrive ? " e do Google Drive" : ""}</small></span>
          </button>
        </div>
        {error && !confirm && <p role="alert">{error}</p>}
      </section>
    </div>

    {creating && <NameDialog title="Nova coleção" action="Criar e adicionar" onClose={() => setCreating(false)}
      onSave={async name => { const id = await createCollection(name); await setMembership(id, book.id, true); await refreshCollections(); }}/>}

    {creatingCategory && <NameDialog title="Nova categoria" action="Criar e adicionar" placeholder="Nome da categoria" onClose={() => setCreatingCategory(false)}
      onSave={async name => { const id = await createCategory(name); await setCategoryBook(id, book.id, true); await refreshCategories(); }}/>}

    {confirm && <dialog className="book-sheet book-actions" aria-label={confirm === "delete" ? "Excluir livro" : confirm === "export" ? "Exportar para o Google Drive" : "Remover download"}
      ref={el => { if (el && !el.open) el.showModal(); }}
      onCancel={e => { e.preventDefault(); if (!busy) setConfirm(""); }}
      onClick={e => { if (!busy && e.target === e.currentTarget) setConfirm(""); }}>
      <div className="sheet-content">
        <header className="sheet-header"><h2>{confirm === "delete" ? "Excluir livro?" : confirm === "export" ? "Exportar para o Google Drive?" : "Remover download?"}</h2></header>
        <p className="sheet-text">{confirm === "delete"
          ? `“${book.title}” será removido da biblioteca de todos os perfis, junto com o progresso, marcadores e citações deste perfil${book.onDrive ? ", e o arquivo vai para a lixeira do Google Drive" : ""}.`
          : confirm === "export"
          ? `“${book.title}” vai para a pasta Códice do Google Drive, junto com o progresso, os marcadores e as citações deste perfil.`
          : `O arquivo de “${book.title}” sai deste aparelho e continua no Google Drive. O progresso, os marcadores e as citações ficam salvos; para ler de novo, toque no livro para baixá-lo.`}</p>
        {error && <p role="alert">{error}</p>}
        <div className="collection-buttons">
          <button disabled={busy} onClick={() => { setConfirm(""); setError(""); }}>Cancelar</button>
          <button className={confirm === "delete" ? "collection-danger" : "collection-primary"} disabled={busy} onClick={() => void confirmed()}>
            {confirm === "delete" ? "Excluir livro" : confirm === "export" ? "Exportar" : "Remover download"}</button>
        </div>
      </div>
    </dialog>}
  </>;
  return panel ? <aside className="book-page book-panel" aria-label={"Livro: " + book.title}>{content}</aside>
    : <dialog className="book-page" aria-label={book.title}
      ref={el => { if (el && !el.open) el.showModal(); }}
      onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>{content}</dialog>;
}
