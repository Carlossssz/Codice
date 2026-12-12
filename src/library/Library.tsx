import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { Book } from "./catalog";
import { Choice, Picker } from "../Choice";
import { isTauri } from "@tauri-apps/api/core";
import { onBackButtonPress } from "@tauri-apps/api/app";
import { CollectionBar, CollectionTiles, listCollections, type Collection } from "./Collections";
import { BookPage } from "./BookPage";
import { openingAnimation, setOpeningAnimation } from "../reader/portalSetting";
import { useKeepAwakeChoice } from "../reader/keepAwake";
import { GoalCard, ReadingTime } from "./ReadingTime";
import { builtinFonts, deleteFont, importFont, pickFontFile, useUserFonts } from "../reader/fonts";
import { loadLibrary, updateBookDetails, updateLibrary, type BookDetails, type ReadingStatus, type ViewOptions } from "./libraryState";
import { Icon } from "./Icon";
import { PullToRefresh } from "./PullToRefresh";
import { bookFilesAvailable, collectionRequests, refreshWidgets, shareBooks, sendAppToBackground, setWidgetStyle, widgetsAvailable, widgetStyle, type WidgetStyle } from "./android";
import { checkForUpdate, installUpdate, UpdateDialog, updatesAvailable, updateSummary, useAppUpdate, useInstalledVersion } from "./UpdateDialog";
import { watchForUpdates } from "./updates";

const separateKey = "codice.separateRemote";
/** Whether books only in Google Drive come last, grey, under their own
 * marker (the default), or mixed with the others. Kept on the device. */
// Ordered by collection, Recentes and Todos os livros sit in one block that
// opens and closes; closed until opened, and then as it was left.
const highlightsKey = "codice.collectionHighlights";
function highlightsOpen() {
  try { return localStorage.getItem(highlightsKey) === "open"; } catch { return false; }
}
function separateRemote() {
  try { return localStorage.getItem(separateKey) !== "off"; } catch { return true; }
}
function setSeparateRemote(on: boolean) {
  try { localStorage.setItem(separateKey, on ? "on" : "off"); } catch { /* the default stays */ }
}

const widgetStyles: { style: WidgetStyle; label: string; detail: string }[] = [
  { style: "plain", label: "Sem moldura", detail: "A capa inteira, de cantos arredondados ou retos" },
  { style: "wood", label: "Moldura de quadro", detail: "Madeira escura e filete dourado" },
  { style: "gold", label: "Fitilho", detail: "Um fitilho em volta da capa, dourado ou na cor escolhida em Editar" },
  { style: "book", label: "Livro", detail: "O livro em pé, com a lombada e o título" },
  { style: "open", label: "Livro aberto", detail: "O livro em pé com a capa de trás entreaberta e as folhas em leque" },
];

const AppearancePresets = lazy(() => import("../reader/AppearancePresets").then(module => ({ default: module.AppearancePresets })));

const sections = [
  ["Biblioteca", "library"], ["Favoritos", "heart"], ["Para ler", "bookmark"], ["Lidos", "check"],
  ["Autores", "person"], ["Coleções", "folder"], ["Tempo de leitura", "clock"], ["Configurações", "settings"],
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
  { value: "collection", label: "Coleção" },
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
  /** Android's back is the library's: no book is open or opening. */
  handlesBack?: boolean;
  /** A short message at the bottom of the screen. */
  onNotice: (text: string) => void;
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

export default function Library({ books, importing, opening, status, onImport, onOpen, onEdit, onDelete, onRemoveDownload, onReturnToReader, onNotice, handlesBack,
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
  const [animatedOpening, setAnimatedOpening] = useState(openingAnimation);
  const [screenOn, setScreenOn] = useKeepAwakeChoice();
  const [separated, setSeparated] = useState(separateRemote);
  const [highlights, setHighlights] = useState(highlightsOpen);
  function toggleHighlights() {
    setHighlights(!highlights);
    try { localStorage.setItem(highlightsKey, highlights ? "closed" : "open"); } catch { /* stays for this session */ }
  }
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
  // The books chosen with a long press, to share or remove their downloads
  // together; null outside the selection.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [removing, setRemoving] = useState<"" | "ask" | "busy">("");
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  const pickedBooks = picked ? books.filter(book => picked.has(book.id)) : [];
  const shareable = pickedBooks.filter(book => book.downloaded);
  const removable = pickedBooks.filter(book => book.downloaded && book.onDrive);
  function toggle(book: Book) {
    setPicked(current => {
      const next = new Set(current ?? []);
      if (next.has(book.id)) next.delete(book.id); else next.add(book.id);
      return next.size ? next : null;
    });
  }
  // A press held a moment starts the selection with that book; moving the
  // finger (scrolling) cancels it. Android's WebView sees the long press
  // itself at about 500 ms and then cancels the pointer, so its contextmenu
  // starts the selection too, whichever comes first.
  function startPicking(book: Book) {
    if (press.current) { clearTimeout(press.current.timer); press.current.fired = true; }
    else press.current = { timer: 0, x: 0, y: 0, fired: true };
    if (picked) return;
    navigator.vibrate?.(20);
    setPicked(new Set([book.id]));
  }
  const longPress = (book: Book) => ({
    onPointerDown: (e: React.PointerEvent) => {
      press.current = null; // a new touch: the long press before it is over
      if (picked || (e.pointerType === "mouse" && e.button !== 0)) return;
      const state = { timer: 0, x: e.clientX, y: e.clientY, fired: false };
      state.timer = window.setTimeout(() => startPicking(book), 400);
      press.current = state;
    },
    onPointerMove: (e: React.PointerEvent) => {
      const state = press.current;
      if (state && !state.fired && Math.hypot(e.clientX - state.x, e.clientY - state.y) > 10) { clearTimeout(state.timer); press.current = null; }
    },
    onPointerUp: () => { if (press.current && !press.current.fired) { clearTimeout(press.current.timer); press.current = null; } },
    onPointerCancel: () => { if (press.current && !press.current.fired) { clearTimeout(press.current.timer); press.current = null; } },
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); if (!picked) startPicking(book); },
  });
  async function shareChosen() {
    if (!shareable.length) { onNotice("Baixe os livros antes de compartilhar."); return; }
    try {
      await shareBooks(shareable);
      const left = pickedBooks.length - shareable.length;
      if (left) onNotice(left === 1 ? "1 livro não baixado ficou de fora." : left + " livros não baixados ficaram de fora.");
    } catch (cause) { onNotice(cause instanceof Error ? cause.message : String(cause)); }
  }
  async function removeChosen() {
    setRemoving("busy");
    try {
      for (const book of removable) await onRemoveDownload(book);
      onNotice(removable.length === 1 ? "Download removido." : removable.length + " downloads removidos.");
      setPicked(null);
    } catch (cause) { onNotice(cause instanceof Error ? cause.message : String(cause)); }
    finally { setRemoving(""); }
  }
  const [error, setError] = useState("");
  useEffect(() => { setDetails(loadLibrary().books ?? {}); }, [books]);
  const refreshCollections = async () => {
    if (!isTauri()) return;
    setCollections(await listCollections());
    // The collections' widgets show their first covers.
    refreshWidgets();
  };
  useEffect(() => {
    const load = () => void refreshCollections().catch(cause => setError(String(cause)));
    load();
    // Collections changed on another device and came with a sync.
    window.addEventListener("codice-collections", load);
    return () => window.removeEventListener("codice-collections", load);
  }, []);
  const openCollection = section === "Coleções" ? collections.find(c => c.id === selected) : undefined;
  const collectionTiles = section === "Coleções" && !openCollection;
  const statusOf = (book: Book): ReadingStatus => details[book.id]?.status ??
    (details[book.id]?.progress === 100 ? "Lidos" : book.cfi ? "Em leitura" : "Para ler");
  const authorOf = (book: Book) => book.author || "Autoria desconhecida";
  const grouping = section === "Autores";
  const groupOf = authorOf;
  const members = openCollection?.books;
  const norm = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt");
  const needle = norm(query.trim());
  const scoped = books.filter(book => {
    if (section === "Favoritos" && !details[book.id]?.favorite) return false;
    if ((section === "Para ler" || section === "Lidos") && statusOf(book) !== section) return false;
    if (section === "Coleções" && !members?.includes(book.id)) return false;
    if (grouping && (!groupOf(book) || (group && groupOf(book) !== group))) return false;
    if (filter === "Baixados") return book.downloaded;
    if (filter === "Não baixados") return !book.downloaded;
    return filter === "Todos" || statusOf(book) === filter;
  });
  const filtered = scoped.filter(book => norm(book.title + " " + book.author).includes(needle));
  const order = view.order;
  if (order === "title" || order === "author") filtered.sort((a, b) => a[order].localeCompare(b[order], "pt"));
  if (order === "progress-desc" || order === "progress-asc") {
    const direction = order === "progress-asc" ? 1 : -1;
    filtered.sort((a, b) => direction * ((details[a.id]?.progress ?? 0) - (details[b.id]?.progress ?? 0)));
  }
  // By collection: first, smaller, the last 10 books opened (the books come
  // in order of activity, the last opened first; a book with a position was
  // opened) and all books; then one shelf per collection, in the order of
  // Coleções, and the books in none at the end. A book in two collections is
  // on both. Books not downloaded stay with their collection.
  const byCollection = order === "collection" && section !== "Coleções";
  // By author (outside Autores, which has its own list): one shelf per
  // author, in alphabetical order, the books by title.
  const byAuthor = order === "author" && !grouping;
  const authorShelves = byAuthor ? [...new Set(filtered.map(authorOf))].sort((a, b) => a.localeCompare(b, "pt")).map(name => ({
    key: "author:" + name, name, icon: "person" as const,
    books: filtered.filter(book => authorOf(book) === name).sort((a, b) => a.title.localeCompare(b.title, "pt")),
  })) : [];
  const shelves: { key: string; name: string; icon: "clock" | "library" | "folder" | "person"; small?: boolean; books: Book[] }[] = byAuthor ? authorShelves : byCollection ? [
    { key: "recent", name: "Recentes", icon: "clock" as const, small: true, books: filtered.filter(book => book.cfi).slice(0, 10) },
    { key: "all", name: "Todos os livros", icon: "library" as const, small: true, books: filtered },
    ...collections.map(collection => ({ key: collection.id, name: collection.name, icon: "folder" as const, books: filtered.filter(book => collection.books.includes(book.id)) })),
    { key: "", name: "Sem coleção", icon: "folder" as const, books: filtered.filter(book => !collections.some(collection => collection.books.includes(book.id))) },
  ].filter(shelf => shelf.books.length) : [];
  // Books only in Google Drive come last, under their own marker, unless
  // that was turned off in Configurações or the books go by collection.
  const separate = separated && !byCollection && !byAuthor;
  const shelfView = (shelf: typeof shelves[number]) => <section key={shelf.key} className="books-shelf" data-small={shelf.small || undefined} aria-label={shelf.name}>
    <h2 className="books-divider"><Icon name={shelf.icon}/>{shelf.name} <span>{shelf.books.length}</span></h2>
    <div className={view.mode === "list" ? "books list books-column" : "books books-three books-row"}>{shelf.books.map(card)}</div>
  </section>;
  const local = separate ? filtered.filter(book => book.downloaded) : filtered;
  const remote = separate ? filtered.filter(book => !book.downloaded) : [];
  const groups = [...new Set(filtered.map(groupOf))].sort((a, b) => a.localeCompare(b, "pt"));
  const shelfClass = view.mode === "list" ? "books list" : view.mode === "gridThree" ? "books books-three" : "books";
  const card = (book: Book) => {
    const progress = details[book.id]?.progress;
    const read = statusOf(book) === "Lidos";
    const loading = downloads[book.id];
    const chosen = picked?.has(book.id);
    return <article key={book.id} data-picked={chosen || undefined}>
      <button className="book" disabled={opening} data-preview={(separate && !book.downloaded) || undefined} aria-pressed={picked ? !!chosen : undefined}
        {...longPress(book)}
        aria-label={book.downloaded ? undefined : book.title + (loading == null ? ", no Google Drive, toque para baixar" : ", baixando " + loading + "%")} onClick={() => {
          if (press.current?.fired) { press.current = null; return; }
          if (picked) toggle(book); else onOpen(book);
        }}>
        {picked && <span className="book-check" aria-hidden="true">{chosen && <Icon name="tick"/>}</span>}
        {book.cover ? <img alt="" src={book.cover} loading="lazy"/> :
          <span className="placeholder" aria-hidden="true">{book.title.slice(0, 1)}</span>}
        {!book.downloaded && <span className="book-cloud" title={loading == null ? "No Google Drive, toque para baixar" : "Baixando…"} data-loading={loading == null ? undefined : loading > 0 ? "progress" : "waiting"}>
          {loading == null ? <Icon name="cloudDown"/> : <svg aria-hidden="true" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="8.5" pathLength="100" strokeDasharray={loading > 0 ? loading + " 100" : "30 100"}/>
          </svg>}
        </span>}
        {read && book.downloaded && <span className="book-read" aria-hidden="true"><span>Lido</span></span>}
        <span className="book-info"><strong>{book.title}</strong><em>{authorOf(book)}</em></span>
      </button>
      {picked ? <span aria-hidden="true"/> : <button className="edit icon-button" aria-label={"Opções de " + book.title} onClick={() => { setError(""); setActions(book); }}><Icon name="more"/></button>}
      {read ? <div className="book-progress book-finished"><Icon name="check"/>
        <span>Lido</span>
      </div> : progress != null && <div className="book-progress">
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
    showAppearanceSettings(false); showFontSettings(false); showAccountSettings(false); showWidgetSettings(false); setFontNotice(""); setSection(next); setGroup(""); setSelected(""); search(""); setFilter("Todos"); setPicked(null); drawer.current?.close();
  }
  // Android's back steps back toward the Biblioteca: first an open sheet or
  // menu, then a page inside Configurações, an author or a collection, then
  // the section itself. On the Biblioteca, the app goes to the background.
  const back = useRef(() => {});
  back.current = () => {
    const popover = document.querySelector<HTMLElement>(":popover-open");
    const dialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
    if (popover) popover.hidePopover();
    else if (dialogs.length) dialogs.item(dialogs.length - 1).requestClose();
    else if (picked) setPicked(null);
    else if (appearanceSettings) showAppearanceSettings(false);
    else if (showingFonts) { showFontSettings(false); setFontNotice(""); }
    else if (showingAccount) showAccountSettings(false);
    else if (showingWidget) showWidgetSettings(false);
    else if (group) setGroup("");
    else if (openCollection) setSelected("");
    else if (section !== "Biblioteca") navigate("Biblioteca");
    else sendAppToBackground();
  };
  // A collection's widget, tapped: that collection, open in Coleções.
  useEffect(() => {
    const show = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      navigate("Coleções");
      setSelected(id);
      void refreshCollections().catch(cause => setError(String(cause)));
    };
    collectionRequests.addEventListener("open", show);
    return () => collectionRequests.removeEventListener("open", show);
  }, []);
  useEffect(() => {
    if (!handlesBack || onReturnToReader || !isTauri() || !/Android/i.test(navigator.userAgent)) return;
    const registration = onBackButtonPress(() => back.current());
    return () => { void registration.then(listener => listener.unregister()).catch(() => undefined); };
  }, [handlesBack, onReturnToReader]);
  return (
    <div className="library" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault();
      if (!importing && !onReturnToReader) onImport(Array.from(e.dataTransfer.files));
    }}>
      {picked ? <header className="topbar selection-bar">
        <button className="icon-button" aria-label="Cancelar seleção" onClick={() => setPicked(null)}><Icon name="close"/></button>
        <h1>{picked.size === 1 ? "1 selecionado" : picked.size + " selecionados"}</h1>
        {bookFilesAvailable() && <button className="icon-button top-actions" aria-label="Compartilhar" onClick={() => void shareChosen()}><Icon name="share"/></button>}
        {removable.length > 0 && <button className={"icon-button" + (bookFilesAvailable() ? "" : " top-actions")} aria-label="Remover download"
          onClick={() => setRemoving("ask")}><Icon name="cloudOff"/></button>}
      </header> :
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
        {syncing && !showingAppearance && !showingSettings && <span className="title-sync" role="status" aria-label="Sincronizando com o Google Drive">
          <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" pathLength="100" strokeDasharray="28 100"/></svg>
        </span>}
        {!showingAppearance && !showingSettings && section !== "Tempo de leitura" && <button className="icon-button top-actions" aria-label="Mais opções" popoverTarget="library-import"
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
      </header>}
      <dialog ref={drawer} className="library-drawer" aria-label="Seções da biblioteca"
        onClick={e => { if (e.target === e.currentTarget) drawer.current?.close(); }}>
        <nav aria-label="Seções">
          {sections.map(([name, icon]) => <button key={name} aria-current={section === name ? "page" : undefined}
            data-end={name === "Tempo de leitura" || undefined} onClick={() => navigate(name)}><Icon name={icon}/>{name}</button>)}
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
                    {(style === "book" || style === "open") && <span className="widget-spine">{sampleCover ? <img alt="" src={sampleCover}/> : <span className="widget-blank"/>}</span>}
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
        </div> : section === "Tempo de leitura" ? <ReadingTime/> : showingFonts ? <div className="settings">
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
              {widgetsAvailable() && <button className="settings-link" role="switch" aria-checked={screenOn}
                onClick={() => setScreenOn(!screenOn)}>
                <span className="settings-icon"><Icon name="screenOn"/></span>
                <span className="settings-label">+10 min de tela<small>Lendo, a tela só apaga depois de 10 min sem tocar</small></span>
                <span className="settings-switch" aria-hidden="true"/>
              </button>}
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
          {openCollection && <CollectionBar books={books} collection={openCollection} close={() => setSelected("")} refresh={refreshCollections}/>}
          {section === "Biblioteca" && !query && <GoalCard onOpen={() => navigate("Tempo de leitura")}/>}
          {!collectionTiles && <>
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
          </>}
          {grouping && group && <button className="group-back" onClick={() => setGroup("")}>← {section} · {group}</button>}
          {status && <p className="notice" role="status">{status}</p>}
          {collectionTiles ? <CollectionTiles books={books} items={collections} open={setSelected} refresh={refreshCollections}/> :
          filtered.length === 0 ? <div className="empty">
            <h2>{!books.length ? "Nenhum livro na biblioteca" : openCollection && !openCollection.books.length ? "Coleção vazia" : "Nenhum livro encontrado"}</h2>
            {!books.length && <button disabled={importing} onClick={() => picker.current?.click()}>Importar livro</button>}
            {books.length > 0 && openCollection && !openCollection.books.length && <p>Toque em “Adicionar livros” ou abra a página de um livro pelo ⋮.</p>}
          </div> : grouping && !group ? <ul className="library-groups">
            {groups.map(name => <li key={name}><button onClick={() => setGroup(name)}>{name} <span>{filtered.filter(book => groupOf(book) === name).length}</span></button></li>)}
          </ul> : byAuthor ? shelves.map(shelfView) : byCollection ? <>
            <div className="books-highlights" data-open={highlights || undefined}>
              <button type="button" className="books-highlights-toggle" aria-expanded={highlights} onClick={toggleHighlights}>
                <Icon name="library"/><span>Recentes e todos os livros</span><Icon name="forward"/>
              </button>
              {highlights && shelves.filter(shelf => shelf.small).map(shelfView)}
            </div>
            {shelves.filter(shelf => !shelf.small).map(shelfView)}
          </> : <>
            {local.length > 0 && <div className={shelfClass}>{local.map(card)}</div>}
            {remote.length > 0 && local.length > 0 && <h2 className="books-divider"><Icon name="cloud"/>Não baixados <span>{remote.length}</span></h2>}
            {remote.length > 0 && <div className={shelfClass}>{remote.map(card)}</div>}
          </>}
        </>}
        {error && !actions && <p role="alert">{error}</p>}
      </main>
      <UpdateDialog/>
      {removing && <dialog className="book-sheet book-actions" aria-label="Remover downloads"
        ref={el => { if (el && !el.open) el.showModal(); }}
        onCancel={e => { e.preventDefault(); if (removing !== "busy") setRemoving(""); }}
        onClick={e => { if (removing !== "busy" && e.target === e.currentTarget) setRemoving(""); }}>
        <div className="sheet-content">
          <header className="sheet-header"><h2>{removable.length === 1 ? "Remover download?" : `Remover ${removable.length} downloads?`}</h2></header>
          <p className="sheet-text">{removable.length === 1 ? `O arquivo de “${removable[0].title}” sai` : "Os arquivos saem"} deste aparelho e continuam no Google Drive. O progresso, os marcadores e as citações ficam salvos; para ler de novo, toque no livro para baixá-lo.{removable.length < pickedBooks.length ? " Livros que não estão no Google Drive ou não foram baixados ficam como estão." : ""}</p>
          <div className="collection-buttons">
            <button disabled={removing === "busy"} onClick={() => setRemoving("")}>Cancelar</button>
            <button className="collection-primary" disabled={removing === "busy"} onClick={() => void removeChosen()}>Remover download</button>
          </div>
        </div>
      </dialog>}
      {actions && <BookPage key={actions.id} book={actions} favorite={!!details[actions.id]?.favorite} status={statusOf(actions)}
        progress={details[actions.id]?.progress} collections={collections} refreshCollections={refreshCollections}
        onClose={() => setActions(null)} onRead={() => onOpen(actions)} onEdit={() => onEdit(actions)} onNotice={onNotice}
        onFavorite={() => changeDetails(actions.id, { favorite: !details[actions.id]?.favorite })}
        onStatus={status => changeDetails(actions.id, { status })}
        onRemoveDownload={() => onRemoveDownload(actions)}
        onDelete={async () => {
          await onDelete(actions);
          const localBooks = { ...loadLibrary().books };
          delete localBooks[actions.id];
          updateLibrary({ books: localBooks });
          setDetails(localBooks);
          setCollections(current => current.map(collection => ({ ...collection, books: collection.books.filter(id => id !== actions.id) })));
        }}/>}
    </div>
  );
}
