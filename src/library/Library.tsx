import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { Book } from "./catalog";
import { Choice, Picker } from "../Choice";
import { Collections, type Collection } from "./Collections";
import { openingAnimation, setOpeningAnimation } from "../reader/portalSetting";
import { builtinFonts, deleteFont, importFont, pickFontFile, useUserFonts } from "../reader/fonts";
import { loadLibrary, updateBookDetails, updateLibrary, type BookDetails, type ReadingStatus, type ViewOptions } from "./libraryState";
import { PullToRefresh } from "./PullToRefresh";
import { setWidgetStyle, widgetsAvailable, widgetStyle, type WidgetStyle } from "./android";
import { checkForUpdate, installUpdate, UpdateDialog, updatesAvailable, updateSummary, useAppUpdate, useInstalledVersion } from "./UpdateDialog";
import { watchForUpdates } from "./updates";

const separateKey = "codice.separateRemote";
/** Whether books only in Google Drive come last, grey, under their own
 * marker (the default), or mixed with the others. Kept on the device. */
function separateRemote() {
  try { return localStorage.getItem(separateKey) !== "off"; } catch { return true; }
}
function setSeparateRemote(on: boolean) {
  try { localStorage.setItem(separateKey, on ? "on" : "off"); } catch { /* the default stays */ }
}

const widgetStyles: { style: WidgetStyle; label: string; detail: string }[] = [
  { style: "plain", label: "Sem moldura", detail: "A capa inteira, com cantos arredondados" },
  { style: "wood", label: "Moldura de quadro", detail: "Madeira escura e filete dourado" },
  { style: "gold", label: "Borda dourada", detail: "Só o filete dourado, cantos retos" },
  { style: "book", label: "Livro", detail: "O livro em pé, com a lombada e o título" },
];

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
  font: "M4 7V5h16v2M12 5v14M9 19h6",
  widget: "M5 3h14v18H5ZM8 6h8v12H8Z",
  openBook: "M2 5c3-1.3 6.5-1.3 10 1 3.5-2.3 7-2.3 10-1v14c-3-1.3-6.5-1.3-10 1-3.5-2.3-7-2.3-10-1ZM12 6v14",
  cloud: "M7 18a5 5 0 0 1-.6-10A6.5 6.5 0 0 1 19 9.5a4.3 4.3 0 0 1-.5 8.5Z",
  cloudDown: "M7 18a5 5 0 0 1-.6-10A6.5 6.5 0 0 1 19 9.5a4.3 4.3 0 0 1-.5 8.5M12 11v8m-3-3 3 3 3-3",
  cloudOff: "M7 18a5 5 0 0 1-.6-10A6.5 6.5 0 0 1 19 9.5a4.3 4.3 0 0 1-.5 8.5ZM3 3l18 18",
  account: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM6.5 18a6.3 6.3 0 0 1 11 0",
  update: "M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5M12 8v5l3 2",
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
/** With Google Drive, books can also be picked by whether they are on this device. */
const driveFilters = [...filters, { value: "Baixados", label: "Baixados" }, { value: "Não baixados", label: "Não baixados" }];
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
  onRemoveDownload: (book: Book) => Promise<void>;
  onReturnToReader?: () => void;
  /** The connected Google account, whose Drive keeps the books. */
  account: string | null;
  /** Google sign-in works on this device (Android). */
  accountAvailable: boolean;
  syncing: boolean;
  onSync: () => Promise<void>;
  onConnect: () => Promise<void>;
  onDisconnect: () => Promise<void>;
  /** Books being downloaded from Google Drive, with their percentage. */
  downloads: Record<string, number>;
}

export default function Library({ books, importing, opening, status, onImport, onOpen, onEdit, onDelete, onRemoveDownload, onReturnToReader,
  account, accountAvailable, syncing, onSync, onConnect, onDisconnect, downloads }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const importMenu = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<Section>("Biblioteca");
  const [appearanceSettings, showAppearanceSettings] = useState(false);
  const showingAppearance = appearanceSettings || !!onReturnToReader;
  const showingSettings = section === "Configurações";
  const [fontSettings, showFontSettings] = useState(false);
  const showingFonts = showingSettings && fontSettings;
  const [widgetSettings, showWidgetSettings] = useState(false);
  const showingWidget = showingSettings && widgetSettings;
  const [chosenWidget, setChosenWidget] = useState<WidgetStyle>(widgetStyle);
  const [accountSettings, showAccountSettings] = useState(false);
  const showingAccount = showingSettings && accountSettings;
  const [accountBusy, setAccountBusy] = useState(false);
  async function accountTask(run: () => Promise<void>) {
    setAccountBusy(true);
    try { await run(); } finally { setAccountBusy(false); }
  }
  const [removing, setRemoving] = useState(false);
  const [animatedOpening, setAnimatedOpening] = useState(openingAnimation);
  const [separated, setSeparated] = useState(separateRemote);
  const { update } = useAppUpdate();
  const installedVersion = useInstalledVersion();
  useEffect(() => { watchForUpdates(); }, []);
  const userFonts = useUserFonts();
  const [fontNotice, setFontNotice] = useState("");
  const [fontBusy, setFontBusy] = useState(false);
  async function fontTask(run: () => Promise<string>) {
    setFontBusy(true);
    setFontNotice("");
    try { setFontNotice(await run()); }
    catch (cause) { setFontNotice(cause instanceof Error ? cause.message : String(cause)); }
    finally { setFontBusy(false); }
  }
  // A cover from the library for the widget previews.
  const sampleCover = books.find(book => book.cover && book.downloaded)?.cover ?? books.find(book => book.cover)?.cover;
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
  const [confirmRemove, setConfirmRemove] = useState(false);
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
    if (filter === "Baixados") return book.downloaded;
    if (filter === "Não baixados") return !book.downloaded;
    return filter === "Todos" || statusOf(book) === filter;
  });
  const filtered = scoped.filter(book => norm([book.title, book.author, details[book.id]?.series].join(" ")).includes(needle));
  const order = view.order;
  if (order === "title" || order === "author") filtered.sort((a, b) => a[order].localeCompare(b[order], "pt"));
  if (order === "progress-desc" || order === "progress-asc") {
    const direction = order === "progress-asc" ? 1 : -1;
    filtered.sort((a, b) => direction * ((details[a.id]?.progress ?? 0) - (details[b.id]?.progress ?? 0)));
  }
  // Books only in Google Drive come last, under their own marker, unless
  // that was turned off in Configurações.
  const local = separated ? filtered.filter(book => book.downloaded) : filtered;
  const remote = separated ? filtered.filter(book => !book.downloaded) : [];
  const groups = [...new Set(filtered.map(groupOf))].sort((a, b) => a.localeCompare(b, "pt"));
  const shelfClass = view.mode === "list" ? "books list" : view.mode === "gridThree" ? "books books-three" : "books";
  const card = (book: Book) => {
    const progress = details[book.id]?.progress;
    const loading = downloads[book.id];
    return <article key={book.id}>
      <button className="book" disabled={opening} data-preview={(separated && !book.downloaded) || undefined}
        aria-label={book.downloaded ? undefined : book.title + (loading == null ? ", no Google Drive, toque para baixar" : ", baixando " + loading + "%")} onClick={() => onOpen(book)}>
        {book.cover ? <img alt="" src={book.cover} loading="lazy"/> :
          <span className="placeholder" aria-hidden="true">{book.title.slice(0, 1)}</span>}
        {!book.downloaded && <span className="book-cloud" title={loading == null ? "No Google Drive, toque para baixar" : "Baixando…"} data-loading={loading == null ? undefined : loading > 0 ? "progress" : "waiting"}>
          {loading == null ? <Icon name="cloudDown"/> : <svg aria-hidden="true" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="8.5" pathLength="100" strokeDasharray={loading > 0 ? loading + " 100" : "30 100"}/>
          </svg>}
        </span>}
        <span className="book-info"><strong>{book.title}</strong><em>{authorOf(book)}</em></span>
      </button>
      <button className="edit icon-button" aria-label={"Opções de " + book.title} onClick={() => {
        setConfirmDelete(false); setConfirmRemove(false); setError(""); setActions(book); setSeriesDraft(details[book.id]?.series ?? "");
      }}><Icon name="more"/></button>
      {progress != null && <div className="book-progress">
        <progress value={progress} max={100} aria-label={"Progresso de " + book.title}/><span>{progress}%</span>
      </div>}
    </article>;
  };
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
    showAppearanceSettings(false); showFontSettings(false); showAccountSettings(false); showWidgetSettings(false); setFontNotice(""); setSection(next); setGroup(""); search(""); setFilter("Todos"); drawer.current?.close();
  }
  return (
    <div className="library" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault();
      if (!importing && !onReturnToReader) onImport(Array.from(e.dataTransfer.files));
    }}>
      <header className="topbar">
        <button className="icon-button" aria-label={onReturnToReader ? "Voltar ao livro" : appearanceSettings || showingFonts || showingAccount || showingWidget ? "Voltar às configurações" :
          showingSettings ? "Voltar à biblioteca" : "Abrir menu lateral"}
          onClick={() => {
            if (onReturnToReader) onReturnToReader();
            else if (appearanceSettings) showAppearanceSettings(false);
            else if (showingFonts) { showFontSettings(false); setFontNotice(""); }
            else if (showingAccount) showAccountSettings(false);
            else if (showingWidget) showWidgetSettings(false);
            else if (showingSettings) navigate("Biblioteca");
            else drawer.current?.showModal();
          }}>
          <Icon name={showingAppearance || showingSettings ? "back" : "menu"}/>
        </button>
        <h1>{showingAppearance ? "Cores" : showingFonts ? "Fontes" : showingAccount ? "Conta" : showingWidget ? "Widget" : section}</h1>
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
        {showingAppearance ? <Suspense fallback={<p role="status">Carregando cores…</p>}>
          <AppearancePresets key={onReturnToReader ? "reader" : "settings"}/>
        </Suspense> : showingAccount ? <div className="settings">
          <section aria-labelledby="account-google">
            <h2 id="account-google">Conta Google</h2>
            <div className="settings-card">
              <div className="settings-account">
                <span className="settings-icon"><Icon name={account ? "account" : "cloudOff"}/></span>
                <span className="settings-label">{account ?? "Nenhuma conta conectada"}
                  <small>{account ? "Os livros ficam na pasta Códice do Google Drive desta conta." : "Os livros ficam só neste aparelho."}</small>
                </span>
              </div>
              {accountAvailable ? <>
                <button className="settings-link" disabled={accountBusy} onClick={() => void accountTask(onConnect)}>
                  <span className="settings-icon"><Icon name="person"/></span>
                  <span className="settings-label">{account ? "Trocar de conta" : "Conectar uma conta"}
                    <small>{account ? "Escolher outra conta Google" : "Guardar os livros no Google Drive"}</small>
                  </span>
                  <Icon name="forward"/>
                </button>
                {account && <button className="settings-link" disabled={accountBusy || syncing} onClick={() => void accountTask(onSync)}>
                  <span className="settings-icon"><Icon name="cloud"/></span>
                  <span className="settings-label">{syncing ? "Sincronizando…" : "Sincronizar agora"}
                    <small>Também dá para puxar a biblioteca para baixo</small>
                  </span>
                </button>}
                {account && <button className="settings-link settings-danger" disabled={accountBusy} onClick={() => void accountTask(onDisconnect)}>
                  <span className="settings-icon"><Icon name="cloudOff"/></span>
                  <span className="settings-label">Desconectar
                    <small>Os livros baixados continuam neste aparelho; os do Drive não são apagados</small>
                  </span>
                </button>}
              </> : <p className="settings-notice">A conta Google por enquanto só está disponível no Android.</p>}
            </div>
            <p className="settings-notice">Na pasta “Códice” do Drive ficam só os livros. O progresso, as citações, os marcadores e as cores das páginas são guardados numa área oculta do Drive, só do Códice, e acompanham você em outros aparelhos.</p>
          </section>
        </div> : showingWidget ? <div className="settings">
          <section aria-label="Aparência do widget">
            <div className="widget-styles" role="radiogroup" aria-label="Aparência do widget">
              {widgetStyles.map(({ style, label, detail }) => <button key={style} type="button" role="radio" aria-checked={chosenWidget === style}
                onClick={() => { setWidgetStyle(style); setChosenWidget(style); }}>
                <span className="widget-sample" aria-hidden="true">
                  <span className="widget-face" data-style={style}>
                    {style === "book" && <span className="widget-spine">{sampleCover ? <img alt="" src={sampleCover}/> : <span className="widget-blank"/>}</span>}
                    <span className="widget-liner">
                      {sampleCover ? <img alt="" src={sampleCover}/> : <span className="widget-blank"/>}
                    </span>
                  </span>
                </span>
                <span className="settings-label">{label}<small>{detail}</small></span>
              </button>)}
            </div>
            <p className="settings-notice">Vale para todas as capas na tela inicial. Para mudar o modelo, girar ou espelhar só uma delas, segure o widget e toque em Editar.</p>
          </section>
        </div> : showingFonts ? <div className="settings">
          <section aria-label="Fontes">
            <div className="settings-card">
              {builtinFonts.map(font => <div key={font.value} className="settings-font">
                <span className="settings-label" style={{ fontFamily: font.value }}>{font.label}<small>Padrão do app</small></span>
              </div>)}
              {userFonts.map(font => <div key={font.family} className="settings-font">
                <span className="settings-label">{font.family}<small>{font.files === 1 ? "Importada" : `Importada · ${font.files} estilos`}</small></span>
                <button type="button" className="settings-font-delete" aria-label={"Excluir a fonte " + font.family} disabled={fontBusy}
                  onClick={() => void fontTask(async () => { await deleteFont(font.family); return "Fonte " + font.family + " excluída."; })}>
                  <Icon name="trash"/>
                </button>
              </div>)}
              <button className="settings-link" disabled={fontBusy} onClick={() => void fontTask(async () => {
                const file = await pickFontFile();
                return file ? "Fonte " + await importFont(file) + " importada." : "";
              })}>
                <span className="settings-icon"><Icon name="import"/></span>
                <span className="settings-label">Importar fonte<small>Arquivo .ttf ou .otf</small></span>
              </button>
            </div>
            {fontNotice && <p className="settings-notice" role="status">{fontNotice}</p>}
          </section>
        </div> : showingSettings ? <div className="settings">
          <section aria-labelledby="library-settings-account">
            <h2 id="library-settings-account">Conta</h2>
            <div className="settings-card">
              <button className="settings-link" onClick={() => showAccountSettings(true)}>
                <span className="settings-icon"><Icon name="account"/></span>
                <span className="settings-label">Conta<small>{account ?? "Conectar ao Google Drive"}</small></span>
                <Icon name="forward"/>
              </button>
            </div>
          </section>
          {(account || books.some(book => !book.downloaded)) && <section aria-labelledby="library-settings-shelf">
            <h2 id="library-settings-shelf">Biblioteca</h2>
            <div className="settings-card">
              <button className="settings-link" role="switch" aria-checked={separated}
                onClick={() => { setSeparateRemote(!separated); setSeparated(!separated); }}>
                <span className="settings-icon"><Icon name="cloud"/></span>
                <span className="settings-label">Separar os não baixados<small>Livros só no Google Drive ficam no fim, em cinza</small></span>
                <span className="settings-switch" aria-hidden="true"/>
              </button>
            </div>
          </section>}
          <section aria-labelledby="library-settings-reading">
            <h2 id="library-settings-reading">Leitura</h2>
            <div className="settings-card">
              <button className="settings-link" onClick={() => showAppearanceSettings(true)}>
                <span className="settings-icon"><Icon name="appearance"/></span>
                <span className="settings-label">Cores<small>Predefinições da página e do texto</small></span>
                <Icon name="forward"/>
              </button>
              <button className="settings-link" role="switch" aria-checked={animatedOpening}
                onClick={() => { setOpeningAnimation(!animatedOpening); setAnimatedOpening(!animatedOpening); }}>
                <span className="settings-icon"><Icon name="openBook"/></span>
                <span className="settings-label">Animação de abertura<small>Páginas folheadas ao abrir um livro</small></span>
                <span className="settings-switch" aria-hidden="true"/>
              </button>
              <button className="settings-link" onClick={() => showFontSettings(true)}>
                <span className="settings-icon"><Icon name="font"/></span>
                <span className="settings-label">Fontes<small>Importar e excluir fontes</small></span>
                <Icon name="forward"/>
              </button>
            </div>
          </section>
          {widgetsAvailable() && <section aria-labelledby="library-settings-look">
            <h2 id="library-settings-look">Aparência</h2>
            <div className="settings-card">
              <button className="settings-link" onClick={() => showWidgetSettings(true)}>
                <span className="settings-icon"><Icon name="widget"/></span>
                <span className="settings-label">Widget da tela inicial<small>{widgetStyles.find(item => item.style === chosenWidget)?.label}</small></span>
                <Icon name="forward"/>
              </button>
            </div>
          </section>}
          <section aria-labelledby="library-settings-about">
            <h2 id="library-settings-about">Sobre</h2>
            <div className="settings-card">
              {updatesAvailable() ? <button className="settings-link" disabled={update.state === "checking" || update.state === "downloading" || update.state === "installing"}
                onClick={() => update.state === "available" || update.state === "error" ? installUpdate() : checkForUpdate()}>
                <span className="settings-icon"><Icon name="update"/></span>
                <span className="settings-label">Códice {installedVersion}<small>{updateSummary(update)}</small></span>
                {update.state === "available" || update.state === "error"
                  ? <span className="settings-action">{update.state === "error" ? "Tentar de novo" : "Atualizar"}</span>
                  : <span className="settings-action">Verificar</span>}
              </button> : <div className="settings-link">
                <span className="settings-icon"><Icon name="update"/></span>
                <span className="settings-label">Códice {installedVersion}<small>Versão instalada</small></span>
              </div>}
            </div>
          </section>
        </div> : <>
          {account && <PullToRefresh onRefresh={onSync}/>}
          <label className="library-search"><Icon name="search"/><input type="search" aria-label="Buscar na biblioteca"
            placeholder="Buscar na biblioteca" value={query} onChange={e => search(e.target.value)}/></label>
          <div className="filters">
            <Choice label="Filtrar livros" value={filter} options={account || books.some(book => !book.downloaded) ? driveFilters : filters} onChange={setFilter} icon={<Icon name="filter"/>} compact/>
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
          </ul> : <>
            {local.length > 0 && <div className={shelfClass}>{local.map(card)}</div>}
            {remote.length > 0 && local.length > 0 && <h2 className="books-divider"><Icon name="cloud"/>Não baixados <span>{remote.length}</span></h2>}
            {remote.length > 0 && <div className={shelfClass}>{remote.map(card)}</div>}
          </>}
        </>}
        {error && !actions && <p role="alert">{error}</p>}
      </main>
      <UpdateDialog/>
      {actions && <dialog className="book-sheet book-actions" aria-label={confirmDelete ? "Excluir livro" : confirmRemove ? "Remover download" : "Opções de " + actions.title}
        ref={el => { if (el && !el.open) el.showModal(); }} onCancel={e => { e.preventDefault(); if (!deleting && !removing) { if (confirmDelete) setConfirmDelete(false); else if (confirmRemove) setConfirmRemove(false); else setActions(null); } }}
        onClick={e => { if (!deleting && !removing && e.target === e.currentTarget) setActions(null); }}>
        <div className="sheet-content">
          {confirmDelete ? <>
            <header className="sheet-header"><h2>Excluir livro?</h2></header>
            <p>“{actions.title}” será removido da biblioteca junto com o progresso, marcadores e citações{actions.onDrive ? ", e o arquivo vai para a lixeira do Google Drive" : ""}.</p>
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
          </> : confirmRemove ? <>
            <header className="sheet-header"><h2>Remover download?</h2></header>
            <p>O arquivo de “{actions.title}” sai deste aparelho e continua no Google Drive. O progresso, os marcadores e as citações ficam salvos; para ler de novo, toque no livro para baixá-lo.</p>
            <div className="sheet-actions">
              <button disabled={removing} onClick={() => { setConfirmRemove(false); setError(""); }}>Cancelar</button>
              <button disabled={removing} onClick={async () => {
                setRemoving(true);
                setError("");
                try { await onRemoveDownload(actions); setActions(null); }
                catch (cause) { setError(String(cause)); }
                finally { setRemoving(false); }
              }}><Icon name="cloudOff"/>Remover download</button>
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
            {actions.downloaded && actions.onDrive && <button onClick={() => { setError(""); setConfirmRemove(true); }}><Icon name="cloudOff"/>Remover download</button>}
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
