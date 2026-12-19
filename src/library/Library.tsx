import { profileStorage } from "./profileStorage";
import { Fragment, lazy, Suspense, useEffect, useRef, useState } from "react";
import type { Book } from "./catalog";
import { Choice, Picker } from "../Choice";
import { isTauri } from "@tauri-apps/api/core";
import { autoExport } from "./cloud";
import { onBackButtonPress } from "@tauri-apps/api/app";
import { CollectionBar, CollectionTiles, listCollections, type Collection } from "./Collections";
import { categoryKind, CategoryRows, listCategories, type Category } from "./Categories";
import { BookPage } from "./BookPage";
import { openingAnimation, setOpeningAnimation } from "../reader/portalSetting";
import { useKeepAwakeChoice } from "../reader/keepAwake";
import { useGoalTimerChoice } from "../reader/GoalCountdown";
import { Sparkle } from "../reader/FocusNudge";
import { nudgeTime, useFocusNudge } from "../reader/nudgePrefs";
import { FocusNudgeSettings } from "./FocusNudgeSettings";
import { GoalCard, ReadingTime } from "./ReadingTime";
import { builtinFonts, deleteFont, importFont, pickFontFile, useUserFonts } from "../reader/fonts";
import { loadLibrary, updateBookDetails, updateLibrary, type BookDetails, type ReadingStatus, type ViewOptions } from "./libraryState";
import { Icon } from "./Icon";
import { ProfileAvatar } from "./ProfilePicker";
import { PullToRefresh } from "./PullToRefresh";
import { bookFilesAvailable, collectionRequests, refreshWidgets, shareBooks, sendAppToBackground, widgetsAvailable } from "./android";
import { checkForUpdate, installUpdate, UpdateDialog, updatesAvailable, updateSummary, useAppUpdate, useInstalledVersion } from "./UpdateDialog";
import { watchForUpdates } from "./updates";
import { isDesktop, useFullscreen, useWindowSize } from "../platform";
import { WindowButtons } from "../reader/Ribbon";
import { t, tm } from "../i18n/index.ts";
import { LanguageSetting } from "./LanguageSetting";

const separateKey = "codice.separateRemote";
/** Windows: the sidebar folded to its icons, or open (the default). */
const railKey = "codice.sidebarRail";
/** Whether books only in Google Drive come last, grey, under their own
 * marker (the default), or mixed with the others. Kept on the device. */
// Ordered by collection, Recentes and Todos os livros sit in one block that
// opens and closes; closed until opened, and then as it was left.
const highlightsKey = "codice.collectionHighlights";
function highlightsOpen() {
  try { return profileStorage.getItem(highlightsKey) === "open"; } catch { return false; }
}
function separateRemote() {
  try { return profileStorage.getItem(separateKey) !== "off"; } catch { return true; }
}
function setSeparateRemote(on: boolean) {
  try { profileStorage.setItem(separateKey, on ? "on" : "off"); } catch { /* the default stays */ }
}

const AppearancePresets = lazy(() => import("../reader/AppearancePresets").then(module => ({ default: module.AppearancePresets })));

const sections = [ // i18n-keys: shown through t()
  ["Biblioteca", "library"], ["Favoritos", "heart"], ["Para ler", "bookmark"], ["Lidos", "check"],
  ["Autores", "person"], ["Coleções", "folder"], ["Categorias", "tag"], ["Tempo de leitura", "clock"], ["Configurações", "settings"],
] as const;
type Section = typeof sections[number][0];
const readingStatuses = ["Para ler", "Em leitura", "Lidos"] as const; // i18n-keys
const readingOptions = readingStatuses.map(value => ({ value, label: t(value) }));
const filters = [{ value: "Todos", label: t("Todos") }, ...readingOptions];
/** With Google Drive, books can also be picked by whether they are on this device. */
const driveFilters = [...filters, { value: "Baixados", label: t("Baixados") }, { value: "Não baixados", label: t("Não baixados") },
  // Books only on this device, not yet in Drive (Carlos, 16/12/2026).
  { value: "Não enviados", label: t("Não enviados") }];
const orders = [
  { value: "added", label: t("Mais recentes") },
  { value: "title", label: t("Título") },
  { value: "author", label: t("Autor") },
  { value: "collection", label: t("Coleção") },
  { value: "progress-desc", label: t("Porcentagem lida"), compactLabel: t("% lida"), icon: <Icon name="sortUp"/>,
    ariaLabel: "Porcentagem lida, mais lidos primeiro" },
  { value: "progress-asc", label: t("Porcentagem lida"), compactLabel: t("% lida"), icon: <Icon name="sortDown"/>,
    ariaLabel: "Porcentagem lida, menos lidos primeiro" },
];
const viewModes = [
  { mode: "grid", label: t("Grade"), cards: 4 },
  { mode: "gridThree", label: t("Grade de 3"), cards: 6 },
  { mode: "list", label: t("Lista"), cards: 3 },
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
  /** Sends books to Google Drive on request; answers how many were marked. */
  onExport: (ids: string[]) => Promise<number>;
  /** "Exportar automaticamente" changed: on again, the books left here go. */
  onAutoExport: (on: boolean) => Promise<void>;
  onReturnToReader?: () => void;
  /** The page opened from the book: its appearances or Configurações. */
  readerPage?: "appearance" | "settings";
  /** Android's back is the library's: no book is open or opening. */
  handlesBack?: boolean;
  /** A short message at the bottom of the screen. */
  onNotice: (text: string) => void;
  /** The profile in use, and going back to the list of profiles. */
  profileName: string;
  profileIcon?: string | null;
  onSwitchProfile: () => Promise<void>;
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

export default function Library({ books, importing, opening, status, onImport, onOpen, onEdit, onDelete, onRemoveDownload, onExport, onAutoExport, onReturnToReader, readerPage, onNotice, handlesBack,
  account, accountAvailable, syncing, onSync, onConnect, onDisconnect, downloads, profileName, profileIcon, onSwitchProfile }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const importMenu = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<Section>("Biblioteca");
  const [appearanceSettings, showAppearanceSettings] = useState(false);
  const showingAppearance = appearanceSettings || readerPage === "appearance";
  const showingSettings = section === "Configurações";
  const [fontSettings, showFontSettings] = useState(false);
  const showingFonts = showingSettings && fontSettings;
  const [nudgeSettings, showNudgeSettings] = useState(false);
  const showingNudge = showingSettings && nudgeSettings;
  const [nudge] = useFocusNudge();
  const [accountSettings, showAccountSettings] = useState(false);
  const showingAccount = showingSettings && accountSettings;
  const [accountBusy, setAccountBusy] = useState(false);
  async function accountTask(run: () => Promise<void>) {
    setAccountBusy(true);
    try { await run(); } finally { setAccountBusy(false); }
  }
  const [animatedOpening, setAnimatedOpening] = useState(openingAnimation);
  const [screenOn, setScreenOn] = useKeepAwakeChoice();
  const [goalTimer, setGoalTimer] = useGoalTimerChoice();
  const [separated, setSeparated] = useState(separateRemote);
  const [highlights, setHighlights] = useState(highlightsOpen);
  function toggleHighlights() {
    setHighlights(!highlights);
    try { profileStorage.setItem(highlightsKey, highlights ? "closed" : "open"); } catch { /* stays for this session */ }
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
  const [categories, setCategories] = useState<Category[]>([]);
  // Filtrar por categoria, apart from the other filter ("" = every book).
  const [categoryFilter, setCategoryFilter] = useState("");
  const [selected, setSelected] = useState("");
  const [actions, setActions] = useState<Book | null>(null);
  // Windows: the book shown in the right panel, and the sidebar folded to its icons.
  const [focusId, setFocusId] = useState<string | null>(null);
  const [fullscreen, switchFullscreen] = useFullscreen();
  // Windows: "Grade de 3" is not offered; a choice saved before shows as "Grade".
  const viewMode = isDesktop && view.mode === "gridThree" ? "grid" : view.mode;
  const [railed, setRailed] = useState(() => { try { return profileStorage.getItem(railKey) === "on"; } catch { return false; } });
  function fold(on: boolean) {
    setRailed(on);
    try { profileStorage.setItem(railKey, on ? "on" : "off"); } catch { /* stays for this session */ }
  }
  // The books chosen with a long press, to share or remove their downloads
  // together; null outside the selection.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  // An open collection's own top bar, filled by CollectionBar.
  const [collectionHeader, setCollectionHeader] = useState<HTMLElement | null>(null);
  const [removing, setRemoving] = useState<"" | "ask" | "busy">("");
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  // Windows: the last click on a book, to open it on a quick second one.
  const lastClick = useRef<{ id: string; at: number } | null>(null);
  const pickedBooks = picked ? books.filter(book => picked.has(book.id)) : [];
  const shareable = pickedBooks.filter(book => book.downloaded);
  const removable = pickedBooks.filter(book => book.downloaded && book.onDrive);
  // "Exportar automaticamente" (on by default). Off, books go to Drive only
  // when exported here: from the selection or the book's page.
  const [autoExporting, setAutoExporting] = useState(true);
  useEffect(() => {
    if (!isTauri() || !account) return;
    let active = true;
    autoExport().then(on => { if (active) setAutoExporting(on); }, () => undefined);
    return () => { active = false; };
  }, [account]);
  async function changeAutoExport(on: boolean) {
    setAutoExporting(on);
    try { await onAutoExport(on); }
    catch (cause) { setAutoExporting(!on); onNotice(cause instanceof Error ? cause.message : String(cause)); }
  }
  // Books that can go to Drive: downloaded, not there yet and not on their way.
  const exportable = account && !autoExporting ? pickedBooks.filter(book => book.downloaded && !book.onDrive && !book.exporting) : [];
  const [exporting, setExporting] = useState<"" | "ask" | "busy">("");
  async function exportChosen() {
    setExporting("busy");
    try {
      const marked = await onExport(exportable.map(book => book.id));
      onNotice(marked === 1 ? t("1 livro vai para o Google Drive.") : t("{0} livros vão para o Google Drive.", marked));
      setPicked(null);
    } catch (cause) { onNotice(cause instanceof Error ? cause.message : String(cause)); }
    finally { setExporting(""); }
  }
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
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      // Windows: the right button goes on choosing books once it started.
      if (!picked) startPicking(book); else if (isDesktop) toggle(book);
    },
  });
  async function shareChosen() {
    if (!shareable.length) { onNotice(t("Baixe os livros antes de compartilhar.")); return; }
    try {
      await shareBooks(shareable);
      const left = pickedBooks.length - shareable.length;
      if (left) onNotice(left === 1 ? t("1 livro não baixado ficou de fora.") : t("{0} livros não baixados ficaram de fora.", left));
    } catch (cause) { onNotice(cause instanceof Error ? cause.message : String(cause)); }
  }
  async function removeChosen() {
    setRemoving("busy");
    try {
      for (const book of removable) await onRemoveDownload(book);
      onNotice(removable.length === 1 ? t("Download removido.") : t("{0} downloads removidos.", removable.length));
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
  const refreshCategories = async () => {
    if (!isTauri()) return;
    setCategories(await listCategories());
  };
  useEffect(() => {
    const load = () => void refreshCategories().catch(cause => setError(String(cause)));
    load();
    // Categories changed on another device and came with a sync.
    window.addEventListener("codice-categories", load);
    return () => window.removeEventListener("codice-categories", load);
  }, []);
  const openCollection = section === "Coleções" ? collections.find(c => c.id === selected) : undefined;
  const openCategory = section === "Categorias" ? categories.find(c => c.id === selected) : undefined;
  // An open collection or category: the same bar on top, with its books.
  const openGroup = openCollection ?? openCategory;
  const collectionTiles = section === "Coleções" && !openCollection;
  const categoryRows = section === "Categorias" && !openCategory;
  const groupList = collectionTiles || categoryRows;
  const filterCategory = categoryFilter ? categories.find(c => c.id === categoryFilter) : undefined;
  // Filtrar por categoria: apart from "Filtrar livros"; only its icon while none is chosen.
  const categoryChoice = section !== "Categorias" && categories.length > 0 && <Choice label={t("Filtrar por categoria")} value={filterCategory ? categoryFilter : ""}
    options={[{ value: "", label: t("Todas as categorias"), compactLabel: "" }, ...categories.map(category => ({ value: category.id, label: category.name }))]}
    onChange={setCategoryFilter} icon={<Icon name="tag"/>} compact/>;
  const emptyGroup = !!openGroup && !books.some(book => openGroup.books.includes(book.id));
  const statusOf = (book: Book): ReadingStatus => details[book.id]?.status ??
    (details[book.id]?.progress === 100 ? "Lidos" : book.cfi ? "Em leitura" : "Para ler");
  const authorOf = (book: Book) => book.author || t("Autoria desconhecida");
  const grouping = section === "Autores";
  const groupOf = authorOf;
  const members = openCollection?.books;
  const norm = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt");
  const needle = norm(query.trim());
  const scoped = books.filter(book => {
    if (section === "Favoritos" && !details[book.id]?.favorite) return false;
    if ((section === "Para ler" || section === "Lidos") && statusOf(book) !== section) return false;
    if (section === "Coleções" && !members?.includes(book.id)) return false;
    if (section === "Categorias" && !openCategory?.books.includes(book.id)) return false;
    if (filterCategory && !filterCategory.books.includes(book.id)) return false;
    if (grouping && (!groupOf(book) || (group && groupOf(book) !== group))) return false;
    if (filter === "Baixados") return book.downloaded;
    if (filter === "Não baixados") return !book.downloaded;
    if (filter === "Não enviados") return book.downloaded && !book.onDrive;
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
    { key: "recent", name: t("Recentes"), icon: "clock" as const, small: true, books: filtered.filter(book => book.cfi).slice(0, 10) },
    { key: "all", name: t("Todos os livros"), icon: "library" as const, small: true, books: filtered },
    ...collections.map(collection => ({ key: collection.id, name: collection.name, icon: "folder" as const, books: filtered.filter(book => collection.books.includes(book.id)) })),
    { key: "", name: t("Sem coleção"), icon: "folder" as const, books: filtered.filter(book => !collections.some(collection => collection.books.includes(book.id))) },
  ].filter(shelf => shelf.books.length) : [];
  // Books only in Google Drive come last, under their own marker, unless
  // that was turned off in Configurações or the books go by collection.
  const separate = separated && !byCollection && !byAuthor;
  const shelfView = (shelf: typeof shelves[number]) => <section key={shelf.key} className="books-shelf" data-small={shelf.small || undefined} aria-label={shelf.name}>
    <h2 className="books-divider"><Icon name={shelf.icon}/>{shelf.name} <span>{shelf.books.length}</span></h2>
    <div className={viewMode === "list" ? "books list books-column" : "books books-three books-row"}>{shelf.books.map(card)}</div>
  </section>;
  const local = separate ? filtered.filter(book => book.downloaded) : filtered;
  const remote = separate ? filtered.filter(book => !book.downloaded) : [];
  const groups = [...new Set(filtered.map(groupOf))].sort((a, b) => a.localeCompare(b, "pt"));
  const shelfClass = viewMode === "list" ? "books list" : viewMode === "gridThree" ? "books books-three" : "books";
  const card = (book: Book) => {
    const progress = details[book.id]?.progress;
    const read = statusOf(book) === "Lidos";
    const loading = downloads[book.id];
    const chosen = picked?.has(book.id);
    return <article key={book.id} data-picked={chosen || undefined} data-focused={(showPanel && focusBook?.id === book.id) || undefined}>
      <button className="book" disabled={opening} data-preview={(separate && !book.downloaded) || undefined} aria-pressed={picked ? !!chosen : undefined}
        {...longPress(book)}
        aria-label={book.downloaded ? undefined : book.title + (loading == null ? t(", no Google Drive, toque para baixar") : t(", baixando {0}%", loading))} onClick={e => {
          if (press.current?.fired) { press.current = null; return; }
          // Windows: Ctrl or Shift and a click choose books, as in the Explorer.
          if (isDesktop && (e.ctrlKey || e.shiftKey || e.metaKey)) { if (picked) toggle(book); else setPicked(new Set([book.id])); return; }
          if (picked) toggle(book);
          // One click shows the book beside the list, another on it hides it.
          else if (wideWindow) {
            // A second click soon after (300 ms, shorter than Windows' own
            // double click) opens the book; otherwise the panel opens or closes.
            const last = lastClick.current;
            if (last?.id === book.id && e.timeStamp - last.at < 300) { lastClick.current = null; onOpen(book); return; }
            lastClick.current = { id: book.id, at: e.timeStamp };
            setFocusId(focusBook?.id === book.id ? null : book.id);
          }
          else onOpen(book);
        }}
        onKeyDown={e => { if (e.key === "Enter" && !picked && wideWindow) { e.preventDefault(); onOpen(book); } }}>
        {picked && <span className="book-check" aria-hidden="true">{chosen && <Icon name="tick"/>}</span>}
        {book.cover ? <img alt="" src={book.cover} loading="lazy"/> :
          <span className="placeholder" aria-hidden="true">{book.title.slice(0, 1)}</span>}
        {!book.downloaded && <span className="book-cloud" title={loading == null ? t("No Google Drive, toque para baixar") : t("Baixando…")} data-loading={loading == null ? undefined : loading > 0 ? "progress" : "waiting"}>
          {loading == null ? <Icon name="cloudDown"/> : <svg aria-hidden="true" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="8.5" pathLength="100" strokeDasharray={loading > 0 ? loading + " 100" : "30 100"}/>
          </svg>}
        </span>}
        {account && book.downloaded && !book.onDrive && !picked && <span className="book-pending"
          title={book.exporting ? t("Sobe para o Google Drive na próxima sincronização") : t("Só neste aparelho, ainda não está no Google Drive")}>
          <Icon name="cloudUp"/></span>}
        {read && book.downloaded && <span className="book-read" aria-hidden="true"><span>{t("Lido")}</span></span>}
        <span className="book-info"><strong>{book.title}</strong><em>{authorOf(book)}</em></span>
      </button>
      {picked ? <span aria-hidden="true"/> : <button className="edit icon-button" aria-label={t("Opções de {0}", book.title)} onClick={() => { setError(""); setActions(book); }}><Icon name="more"/></button>}
      {read ? <div className="book-progress book-finished"><Icon name="check"/>
        <span>{t("Lido")}</span>
      </div> : progress != null && <div className="book-progress">
        <progress value={progress} max={100} aria-label={t("Progresso de {0}", book.title)}/><span>{progress}%</span>
      </div>}
    </article>;
  };
  // Counts beside the sections on the Windows sidebar.
  const counts: Partial<Record<Section, number>> = {
    "Biblioteca": books.length,
    "Favoritos": books.filter(book => details[book.id]?.favorite).length,
    "Para ler": books.filter(book => statusOf(book) === "Para ler").length,
    "Lidos": books.filter(book => statusOf(book) === "Lidos").length,
  };
  // What the book's page needs, for the sheet and for the Windows panel.
  const pageProps = (book: Book) => ({
    book, favorite: !!details[book.id]?.favorite, status: statusOf(book), progress: details[book.id]?.progress,
    collections, refreshCollections, categories, refreshCategories, onRead: () => onOpen(book), onEdit: () => onEdit(book), onNotice,
    onFavorite: () => { changeDetails(book.id, { favorite: !details[book.id]?.favorite }); },
    onStatus: (status: ReadingStatus) => { changeDetails(book.id, { status }); },
    onRemoveDownload: () => onRemoveDownload(book),
    canExport: !!account && !autoExporting,
    onExport: async () => { await onExport([book.id]); },
    onDelete: async () => {
      await onDelete(book);
      const localBooks = { ...loadLibrary().books };
      delete localBooks[book.id];
      updateLibrary({ books: localBooks });
      setDetails(localBooks);
      setCollections(current => current.map(collection => ({ ...collection, books: collection.books.filter(id => id !== book.id) })));
      void refreshCategories().catch(() => undefined);
    },
  });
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
    showAppearanceSettings(false); showFontSettings(false); showAccountSettings(false); showNudgeSettings(false); setFontNotice(""); setSection(next); setGroup(""); setSelected(""); search(""); setFilter("Todos"); setCategoryFilter(""); setPicked(null); drawer.current?.close();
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
    else if (showingNudge) showNudgeSettings(false);
    else if (group) setGroup("");
    else if (openGroup) setSelected("");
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
  // Configurações opened from the book: shown over it, and on the way back
  // the library is left on the section it was.
  const before = useRef<Section | null>(null);
  useEffect(() => {
    if (readerPage !== "settings") return;
    before.current = section;
    setSection("Configurações");
    return () => {
      showAppearanceSettings(false); showFontSettings(false); showAccountSettings(false); showNudgeSettings(false); setFontNotice("");
      if (before.current) setSection(before.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readerPage]);
  const subpageOpen = appearanceSettings || showingFonts || showingAccount || showingNudge;
  // Windows: the sections stay on a sidebar, and the search and "Importar
  // livro" go up to the top bar. Not over a book (Configurações from the reader).
  const sidebar = isDesktop && !onReturnToReader;
  const searchable = !showingAppearance && !showingSettings && section !== "Tempo de leitura" && !groupList;
  // Beside the books, on a window wide enough, the page of the book chosen
  // with a click (at first the last one opened); a double click opens it.
  const windowSize = useWindowSize();
  const listing = sidebar && searchable && !(grouping && !group);
  const wideWindow = listing && windowSize.width >= 900;
  const focusBook = wideWindow ? filtered.find(book => book.id === focusId) : undefined;
  const showPanel = !!focusBook;
  function closeSubpage() {
    showAppearanceSettings(false); showFontSettings(false); showAccountSettings(false); showNudgeSettings(false); setFontNotice("");
  }
  const readerBack = useRef(() => {});
  readerBack.current = () => { if (readerPage === "settings" && subpageOpen) closeSubpage(); else onReturnToReader?.(); };
  useEffect(() => {
    const step = () => readerBack.current();
    window.addEventListener("codice-settings-back", step);
    return () => window.removeEventListener("codice-settings-back", step);
  }, []);
  useEffect(() => {
    if (!handlesBack || onReturnToReader || !isTauri() || !/Android/i.test(navigator.userAgent)) return;
    const registration = onBackButtonPress(() => back.current());
    return () => { void registration.then(listener => listener.unregister()).catch(() => undefined); };
  }, [handlesBack, onReturnToReader]);
  return (
    <div className={sidebar ? "library library-desktop" + (showPanel ? " with-panel" : "") : "library"} onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault();
      if (!importing && !onReturnToReader) onImport(Array.from(e.dataTransfer.files));
    }}>
      {/* Windows: the window has no frame of its own. Beside the sidebar, a
          strip of its own on top, with the window's buttons and full screen (it moves the
          window); over a book, the buttons in the corner. */}
      {sidebar ? <div className="window-strip" data-tauri-drag-region>
        <button type="button" className="strip-full" aria-label={fullscreen ? t("Sair da tela cheia") : t("Tela cheia")} title={(fullscreen ? t("Sair da tela cheia") : t("Tela cheia")) + " (F11)"}
          aria-pressed={fullscreen} onClick={switchFullscreen}><Icon name={fullscreen ? "shrink" : "expand"}/></button>
        <WindowButtons/></div>
        : isDesktop && <div className="top-window"><WindowButtons/></div>}
      {picked ? <header className="topbar selection-bar">
        <button className="icon-button" aria-label={t("Cancelar seleção")} onClick={() => setPicked(null)}><Icon name="close"/></button>
        <h1>{picked.size === 1 ? t("1 selecionado") : t("{0} selecionados", picked.size)}</h1>
        {/* Every book on screen (this section, filter and search), or none again. */}
        {filtered.length > 0 && (filtered.every(book => picked.has(book.id))
          ? <button className="icon-button top-actions" aria-label={t("Desmarcar todos")} onClick={() => setPicked(null)}><Icon name="selectNone"/></button>
          : <button className="icon-button top-actions" aria-label={t("Selecionar todos")} onClick={() => setPicked(new Set([...picked, ...filtered.map(book => book.id)]))}><Icon name="selectAll"/></button>)}
        {bookFilesAvailable() && <button className={"icon-button" + (filtered.length > 0 ? "" : " top-actions")} aria-label={t("Compartilhar")} onClick={() => void shareChosen()}><Icon name="share"/></button>}
        {exportable.length > 0 && <button className={"icon-button" + (bookFilesAvailable() || filtered.length > 0 ? "" : " top-actions")} aria-label={t("Exportar para o Google Drive")}
          onClick={() => setExporting("ask")}><Icon name="cloudUp"/></button>}
        {removable.length > 0 && <button className={"icon-button" + (bookFilesAvailable() || filtered.length > 0 || exportable.length > 0 ? "" : " top-actions")} aria-label={t("Remover download")}
          onClick={() => setRemoving("ask")}><Icon name="cloudOff"/></button>}
      </header> : openGroup && !showingSettings ? <header className="topbar collection-topbar" ref={setCollectionHeader}/> :
      <header className="topbar" data-tauri-drag-region={isDesktop || undefined}>
        {!(sidebar && !subpageOpen && section === "Biblioteca") && <button className="icon-button" aria-label={onReturnToReader && !(readerPage === "settings" && subpageOpen) ? t("Voltar ao livro") : appearanceSettings || showingFonts || showingAccount || showingNudge ? t("Voltar às configurações") :
          sidebar && group ? t("Voltar a {0}", t(section)) : showingSettings || sidebar ? t("Voltar à biblioteca") : t("Abrir menu lateral")}
          onClick={() => {
            if (onReturnToReader) readerBack.current();
            else if (appearanceSettings) showAppearanceSettings(false);
            else if (showingFonts) { showFontSettings(false); setFontNotice(""); }
            else if (showingAccount) showAccountSettings(false);
            else if (showingNudge) showNudgeSettings(false);
            else if (sidebar && group) setGroup("");
            else if (showingSettings || sidebar) navigate("Biblioteca");
            else drawer.current?.showModal();
          }}>
          <Icon name={showingAppearance || showingSettings || sidebar ? "back" : "menu"}/>
        </button>}
        <h1 data-tauri-drag-region={isDesktop || undefined}>{showingAppearance ? t("Cores") : showingFonts ? t("Fontes") : showingAccount ? t("Conta") : showingNudge ? t("Lembrete de atenção") : t(section)}</h1>
        {syncing && !showingAppearance && !showingSettings && <span className="title-sync" role="status" aria-label={t("Sincronizando com o Google Drive")}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" pathLength="100" strokeDasharray="28 100"/></svg>
        </span>}
        {sidebar && searchable && <label className="library-search top-search"><Icon name="search"/><input type="search" aria-label={t("Buscar na biblioteca")}
          placeholder={t("Buscar na biblioteca")} value={query} onChange={e => search(e.target.value)}/></label>}
        {sidebar && <div className="top-end">
          {!showingAppearance && !showingSettings && section !== "Tempo de leitura" && <button className="top-import" aria-label={t("Importar livro")} title={t("Importar livro")} disabled={importing} onClick={() => picker.current?.click()}><Icon name="import"/><span>{t("Importar livro")}</span></button>}</div>}
        {!sidebar && !showingAppearance && !showingSettings && section !== "Tempo de leitura" && <button className="icon-button top-actions" aria-label={t("Mais opções")} popoverTarget="library-import"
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
          }}><Icon name="import"/>{t("Importar livro")}</button>
        </div>
        <input ref={picker} type="file" hidden multiple accept={/Android/i.test(navigator.userAgent) ? "application/epub+zip,application/pdf" : ".epub,.pdf"} onChange={e => {
          onImport(Array.from(e.target.files ?? [])); e.target.value = "";
        }}/>
      </header>}
      {(() => {
        const nav = <nav aria-label={t("Seções")}>
          <button className="drawer-profile" disabled={accountBusy} aria-label={t("Perfil {0}: trocar, renomear ou excluir", profileName)}
            onClick={() => { drawer.current?.close(); void accountTask(onSwitchProfile); }}>
            <ProfileAvatar name={profileName} icon={profileIcon}/>

            <span className="drawer-profile-name">{profileName}<small>{t("Trocar de perfil")}</small></span>
          </button>
          {sections.map(([name, icon]) => <Fragment key={name}><button aria-current={section === name && !(sidebar && openCollection) ? "page" : undefined}
            title={sidebar ? name : undefined} data-end={name === "Tempo de leitura" || undefined} onClick={() => navigate(name)}>
            <Icon name={icon}/>{sidebar ? <span className="nav-label">{t(name)}</span> : t(name)}
            {sidebar && counts[name] != null && <span className="nav-count">{counts[name]}</span>}
          </button>
          {/* Windows: each collection on the sidebar, under Coleções. */}
          {sidebar && name === "Coleções" && collections.map(collection => <button key={collection.id} className="nav-collection" title={collection.name}
            aria-current={openCollection?.id === collection.id ? "page" : undefined}
            onClick={() => { navigate("Coleções"); setSelected(collection.id); }}>
            <Icon name="folder"/><span className="nav-label">{collection.name}</span>
          </button>)}
          </Fragment>)}
        </nav>;
        return sidebar ? <aside className="library-sidebar" data-tauri-drag-region data-rail={railed || undefined} aria-label={t("Seções da biblioteca")}>
            <button className="sidebar-toggle icon-button" aria-label={railed ? t("Abrir o menu") : t("Recolher o menu")} title={railed ? t("Abrir o menu") : t("Recolher o menu")}
              aria-expanded={!railed} onClick={() => fold(!railed)}><Icon name={railed ? "sidebarOpen" : "sidebarClose"}/></button>
            {nav}
          </aside>
          : <dialog ref={drawer} className="library-drawer" aria-label={t("Seções da biblioteca")}
            onClick={e => { if (e.target === e.currentTarget) drawer.current?.close(); }}>{nav}</dialog>;
      })()}
      <main className="shelf">
        {showingAppearance ? <Suspense fallback={<p role="status">{t("Carregando cores…")}</p>}>
          <AppearancePresets key={onReturnToReader ? "reader" : "settings"}/>
        </Suspense> : showingAccount ? <div className="settings">
          <section aria-labelledby="account-google">
            <h2 id="account-google">{t("Conta Google")}</h2>
            <div className="settings-card">
              <div className="settings-account">
                <span className="settings-icon"><Icon name={account ? "account" : "cloudOff"}/></span>
                <span className="settings-label">{account ?? t("Nenhuma conta conectada")}
                  <small>{account ? t("Os livros ficam na pasta Códice do Google Drive desta conta.") : t("Os livros ficam só neste aparelho.")}</small>
                </span>
              </div>
              {accountAvailable ? <>
                <button className="settings-link" disabled={accountBusy} onClick={() => void accountTask(onConnect)}>
                  <span className="settings-icon"><Icon name="person"/></span>
                  <span className="settings-label">{account ? t("Trocar de conta") : t("Conectar uma conta")}
                    <small>{account ? t("Escolher outra conta Google") : t("Guardar os livros no Google Drive")}</small>
                  </span>
                  <Icon name="forward"/>
                </button>
                {account && <button className="settings-link" disabled={accountBusy || syncing} onClick={() => void accountTask(onSync)}>
                  <span className="settings-icon"><Icon name="cloud"/></span>
                  <span className="settings-label">{syncing ? t("Sincronizando…") : t("Sincronizar agora")}
                    <small>{t("Também dá para puxar a biblioteca para baixo")}</small>
                  </span>
                </button>}
                {account && <button className="settings-link" role="switch" aria-checked={autoExporting} disabled={accountBusy}
                  onClick={() => void changeAutoExport(!autoExporting)}>
                  <span className="settings-icon"><Icon name="cloudUp"/></span>
                  <span className="settings-label">{t("Exportar automaticamente")}
                    <small>{autoExporting ? t("Todo livro deste aparelho vai para o Google Drive")
                      : t("Só vão para o Google Drive os livros que você exportar, na página do livro ou selecionando vários")}</small>
                  </span>
                  <span className="settings-switch" aria-hidden="true"/>
                </button>}
                {account && <button className="settings-link settings-danger" disabled={accountBusy} onClick={() => void accountTask(onDisconnect)}>
                  <span className="settings-icon"><Icon name="cloudOff"/></span>
                  <span className="settings-label">{t("Desconectar")}
                    <small>{t("Os livros baixados continuam neste aparelho; os do Drive não são apagados")}</small>
                  </span>
                </button>}
              </> : <p className="settings-notice">{t("A conta Google não está disponível nesta versão.")}</p>}
            </div>
            <p className="settings-notice">{t("Na pasta “Códice” do Drive ficam só os livros. O progresso, as citações, os marcadores e as cores das páginas são guardados numa área oculta do Drive, só do Códice, e acompanham você em outros aparelhos.")}</p>
          </section>
        </div> : section === "Tempo de leitura" ? <ReadingTime/> : showingNudge ? <FocusNudgeSettings/> : showingFonts ? <div className="settings">
          <section aria-label={t("Fontes")}>
            <div className="settings-card">
              {builtinFonts.map(font => <div key={font.value} className="settings-font">
                <span className="settings-label" style={{ fontFamily: font.value }}>{font.label}<small>{t("Padrão do app")}</small></span>
              </div>)}
              {userFonts.map(font => <div key={font.family} className="settings-font">
                <span className="settings-label">{font.family}<small>{font.files === 1 ? t("Importada") : t("Importada · {0} estilos", font.files)}</small></span>
                <button type="button" className="settings-font-delete" aria-label={t("Excluir a fonte {0}", font.family)} disabled={fontBusy}
                  onClick={() => void fontTask(async () => { await deleteFont(font.family); return t("Fonte {0} excluída.", font.family); })}>
                  <Icon name="trash"/>
                </button>
              </div>)}
              <button className="settings-link" disabled={fontBusy} onClick={() => void fontTask(async () => {
                const file = await pickFontFile();
                return file ? t("Fonte {0} importada.", await importFont(file)) : "";
              })}>
                <span className="settings-icon"><Icon name="import"/></span>
                <span className="settings-label">{t("Importar fonte")}<small>{t("Arquivo .ttf ou .otf")}</small></span>
              </button>
            </div>
            {fontNotice && <p className="settings-notice" role="status">{tm(fontNotice)}</p>}
          </section>
        </div> : showingSettings ? <div className="settings settings-main">

          <section aria-labelledby="library-settings-account">

            <h2 id="library-settings-account">{t("Conta")}</h2>
            <div className="settings-card">
              <button className="settings-link" onClick={() => showAccountSettings(true)}>
                <span className="settings-icon"><Icon name="account"/></span>
                <span className="settings-label">{t("Conta")}<small>{account ?? t("Conectar ao Google Drive")}</small></span>
                <Icon name="forward"/>
              </button>
            </div>
          </section>
          {(account || books.some(book => !book.downloaded)) && <section aria-labelledby="library-settings-shelf">
            <h2 id="library-settings-shelf">{t("Biblioteca")}</h2>
            <div className="settings-card">
              <button className="settings-link" role="switch" aria-checked={separated}
                onClick={() => { setSeparateRemote(!separated); setSeparated(!separated); }}>
                <span className="settings-icon"><Icon name="cloud"/></span>
                <span className="settings-label">{t("Separar os não baixados")}<small>{t("Livros só no Google Drive ficam no fim, em cinza")}</small></span>
                <span className="settings-switch" aria-hidden="true"/>
              </button>
            </div>
          </section>}
          <section className="settings-reading" aria-labelledby="library-settings-reading">
            <h2 id="library-settings-reading">{t("Leitura")}</h2>
            <div className="settings-card">
              <button className="settings-link" onClick={() => showAppearanceSettings(true)}>
                <span className="settings-icon"><Icon name="appearance"/></span>
                <span className="settings-label">{t("Cores")}<small>{t("Predefinições da página e do texto")}</small></span>
                <Icon name="forward"/>
              </button>
              <button className="settings-link" role="switch" aria-checked={animatedOpening}
                onClick={() => { setOpeningAnimation(!animatedOpening); setAnimatedOpening(!animatedOpening); }}>
                <span className="settings-icon"><Icon name="openBook"/></span>
                <span className="settings-label">{t("Animação de abertura")}<small>{t("Páginas folheadas ao abrir um livro")}</small></span>
                <span className="settings-switch" aria-hidden="true"/>
              </button>
              <button className="settings-link" onClick={() => showFontSettings(true)}>
                <span className="settings-icon"><Icon name="font"/></span>
                <span className="settings-label">{t("Fontes")}<small>{t("Importar e excluir fontes")}</small></span>
                <Icon name="forward"/>
              </button>
              <button className="settings-link" role="switch" aria-checked={goalTimer} onClick={() => setGoalTimer(!goalTimer)}>
                <span className="settings-icon"><Icon name="clock"/></span>
                <span className="settings-label">{t("Tempo da meta no livro")}<small>{t("No rodapé da página, quanto falta para a meta de hoje")}</small></span>
                <span className="settings-switch" aria-hidden="true"/>
              </button>
              <button className="settings-link" onClick={() => showNudgeSettings(true)}>
                <span className="settings-icon"><Sparkle className="sparkle-icon"/></span>
                <span className="settings-label">{t("Lembrete de atenção")}<small>{nudge.on ? t("Depois de {0} na mesma página", nudgeTime(nudge.seconds)) : t("Desligado")}</small></span>
                <Icon name="forward"/>
              </button>
              {widgetsAvailable() && <button className="settings-link" role="switch" aria-checked={screenOn}
                onClick={() => setScreenOn(!screenOn)}>
                <span className="settings-icon"><Icon name="screenOn"/></span>
                <span className="settings-label">{t("+10 min de tela")}<small>{isDesktop ? t("Lendo, a tela só apaga depois de 10 min sem usar o mouse ou o teclado") : t("Lendo, a tela só apaga depois de 10 min sem tocar")}</small></span>
                <span className="settings-switch" aria-hidden="true"/>
              </button>}
            </div>
          </section>
          <LanguageSetting/>
          <section aria-labelledby="library-settings-about">
            <h2 id="library-settings-about">{t("Sobre")}</h2>
            <div className="settings-card">
              {updatesAvailable() ? <button className="settings-link" disabled={update.state === "checking" || update.state === "downloading" || update.state === "installing"}
                onClick={() => update.state === "available" || update.state === "error" ? installUpdate() : checkForUpdate()}>
                <span className="settings-icon"><Icon name="update"/></span>
                <span className="settings-label">Códice {installedVersion}<small>{updateSummary(update)}</small></span>
                {update.state === "available" || update.state === "error"
                  ? <span className="settings-action">{update.state === "error" ? t("Tentar de novo") : t("Atualizar")}</span>
                  : <span className="settings-action">{t("Verificar")}</span>}
              </button> : <div className="settings-link">
                <span className="settings-icon"><Icon name="update"/></span>
                <span className="settings-label">Códice {installedVersion}<small>{t("Versão instalada")}</small></span>
              </div>}
            </div>
          </section>
        </div> : <>
          {account && <PullToRefresh onRefresh={onSync}/>}
          {openCollection && <CollectionBar books={books} collection={openCollection} close={() => setSelected("")} refresh={refreshCollections}
            header={picked ? null : collectionHeader}/>}
          {openCategory && <CollectionBar books={books} collection={openCategory} close={() => setSelected("")} refresh={refreshCategories}
            header={picked ? null : collectionHeader} kind={categoryKind}/>}
          {section === "Biblioteca" && !query && !sidebar && <GoalCard onOpen={() => navigate("Tempo de leitura")}/>}
          {!groupList && <>
          {!sidebar && <div className="library-search-row">
            <label className="library-search"><Icon name="search"/><input type="search" aria-label={t("Buscar na biblioteca")}
              placeholder={t("Buscar na biblioteca")} value={query} onChange={e => search(e.target.value)}/></label>
            {/* On the phone the filters' line has no room left: beside the search. */}
            {categoryChoice}
          </div>}
          <div className="filters">
            <Choice label={t("Filtrar livros")} value={filter} options={account || books.some(book => !book.downloaded) ? driveFilters : filters} onChange={setFilter} icon={<Icon name="filter"/>} compact/>
            {sidebar && categoryChoice}
            <Choice label={t("Ordenar livros")} value={order} options={orders} onChange={order => changeView({ ...view, order })} icon={<Icon name="sort"/>} compact/>
            {/* Windows: only Grade and Lista, so a click just switches to the other (pedido do Carlos). */}
            {isDesktop ? <button type="button" className="picker-trigger view-toggle"
              aria-label={viewMode === "list" ? t("Mostrar em grade") : t("Mostrar em lista")} title={viewMode === "list" ? t("Mostrar em grade") : t("Mostrar em lista")}
              onClick={() => changeView({ ...view, mode: viewMode === "list" ? "grid" : "list" })}><Icon name={viewMode}/></button> :
            <Picker label={t("Visualização")} className="view-toggle" trigger={<Icon name={viewMode}/>}>
              {close => <div className="view-options">
                {viewModes.filter(({ mode }) => mode !== viewMode && !(isDesktop && mode === "gridThree")).map(({ mode, label, cards }) =>
                  <button key={mode} type="button" onClick={() => { changeView({ ...view, mode }); close(); }}>
                    <span className={`view-preview view-preview-${mode}`} aria-hidden="true">
                      {Array.from({ length: cards }, (_, index) => <i key={index}/>)}
                    </span>
                    <span>{label}</span>
                  </button>
                )}
              </div>}
            </Picker>}
          </div>
          </>}
          {grouping && group && <button className="group-back" onClick={() => setGroup("")}>← {t(section)} · {group}</button>}
          {status && <p className="notice" role="status">{status}</p>}
          {collectionTiles ? <CollectionTiles books={books} items={collections} open={setSelected} refresh={refreshCollections}/> :
          categoryRows ? <CategoryRows books={books} items={categories} open={setSelected} refresh={refreshCategories}/> :
          filtered.length === 0 ? <div className="empty">
            <h2>{!books.length ? t("Nenhum livro na biblioteca") : emptyGroup ? (openCategory ? t("Categoria vazia") : t("Coleção vazia")) : t("Nenhum livro encontrado")}</h2>
            {!books.length && <button disabled={importing} onClick={() => picker.current?.click()}>{t("Importar livro")}</button>}
            {books.length > 0 && emptyGroup && <p>{t("Toque em “Adicionar livros” ou abra a página de um livro pelo ⋮.")}</p>}
          </div> : grouping && !group ? <ul className="library-groups">
            {groups.map(name => <li key={name}><button onClick={() => setGroup(name)}>{name} <span>{filtered.filter(book => groupOf(book) === name).length}</span></button></li>)}
          </ul> : byAuthor ? shelves.map(shelfView) : byCollection ? <>
            <div className="books-highlights" data-open={highlights || undefined}>
              <button type="button" className="books-highlights-toggle" aria-expanded={highlights} onClick={toggleHighlights}>
                <Icon name="library"/><span>{t("Recentes e todos os livros")}</span><Icon name="forward"/>
              </button>
              {highlights && shelves.filter(shelf => shelf.small).map(shelfView)}
            </div>
            {shelves.filter(shelf => !shelf.small).map(shelfView)}
          </> : <>
            {local.length > 0 && <div className={shelfClass}>{local.map(card)}</div>}
            {remote.length > 0 && local.length > 0 && <h2 className="books-divider"><Icon name="cloud"/>{t("Não baixados")} <span>{remote.length}</span></h2>}
            {remote.length > 0 && <div className={shelfClass}>{remote.map(card)}</div>}
          </>}
        </>}
        {error && !actions && <p role="alert">{tm(error)}</p>}
      </main>
      <UpdateDialog/>
      {removing && <dialog className="book-sheet book-actions" aria-label={t("Remover downloads")}
        ref={el => { if (el && !el.open) el.showModal(); }}
        onCancel={e => { e.preventDefault(); if (removing !== "busy") setRemoving(""); }}
        onClick={e => { if (removing !== "busy" && e.target === e.currentTarget) setRemoving(""); }}>
        <div className="sheet-content">
          <header className="sheet-header"><h2>{removable.length === 1 ? t("Remover download?") : t("Remover {0} downloads?", removable.length)}</h2></header>
          <p className="sheet-text">{removable.length === 1 ? t("O arquivo de “{0}” sai deste aparelho e continua no Google Drive. O progresso, os marcadores e as citações ficam salvos; para ler de novo, toque no livro para baixá-lo.", removable[0].title) : t("Os arquivos saem deste aparelho e continuam no Google Drive. O progresso, os marcadores e as citações ficam salvos; para ler de novo, toque no livro para baixá-lo.")}{removable.length < pickedBooks.length ? " " + t("Livros que não estão no Google Drive ou não foram baixados ficam como estão.") : ""}</p>
          <div className="collection-buttons">
            <button disabled={removing === "busy"} onClick={() => setRemoving("")}>{t("Cancelar")}</button>
            <button className="collection-primary" disabled={removing === "busy"} onClick={() => void removeChosen()}>{t("Remover download")}</button>
          </div>
        </div>
      </dialog>}
      {exporting && <dialog className="book-sheet book-actions" aria-label={t("Exportar para o Google Drive")}
        ref={el => { if (el && !el.open) el.showModal(); }}
        onCancel={e => { e.preventDefault(); if (exporting !== "busy") setExporting(""); }}
        onClick={e => { if (exporting !== "busy" && e.target === e.currentTarget) setExporting(""); }}>
        <div className="sheet-content">
          <header className="sheet-header"><h2>{exportable.length === 1 ? t("Exportar para o Google Drive?") : t("Exportar {0} livros para o Google Drive?", exportable.length)}</h2></header>
          <p className="sheet-text">{(exportable.length === 1 ? t("“{0}” vai para a pasta Códice do Google Drive, junto com o progresso, os marcadores e as citações deste perfil.", exportable[0].title) : t("Os livros vão para a pasta Códice do Google Drive, junto com o progresso, os marcadores e as citações deste perfil.")) + (exportable.length < pickedBooks.length ? " " + t("Livros que já estão no Google Drive ou não foram baixados ficam como estão.") : "")}</p>
          <div className="collection-buttons">
            <button disabled={exporting === "busy"} onClick={() => setExporting("")}>{t("Cancelar")}</button>
            <button className="collection-primary" disabled={exporting === "busy"} onClick={() => void exportChosen()}>{t("Exportar")}</button>
          </div>
        </div>
      </dialog>}
      {showPanel && focusBook && <BookPage key={"panel:" + focusBook.id} panel {...pageProps(focusBook)} onClose={() => setFocusId(null)}/>}
      {actions && <BookPage key={actions.id} book={actions} favorite={!!details[actions.id]?.favorite} status={statusOf(actions)}
        progress={details[actions.id]?.progress} collections={collections} refreshCollections={refreshCollections}
        categories={categories} refreshCategories={refreshCategories}
        onClose={() => setActions(null)} onRead={() => onOpen(actions)} onEdit={() => onEdit(actions)} onNotice={onNotice}
        onFavorite={() => changeDetails(actions.id, { favorite: !details[actions.id]?.favorite })}
        onStatus={status => changeDetails(actions.id, { status })}
        onRemoveDownload={() => onRemoveDownload(actions)}
        canExport={!!account && !autoExporting}
        onExport={async () => { await onExport([actions.id]); }}
        onDelete={async () => {
          await onDelete(actions);
          const localBooks = { ...loadLibrary().books };
          delete localBooks[actions.id];
          updateLibrary({ books: localBooks });
          setDetails(localBooks);
          setCollections(current => current.map(collection => ({ ...collection, books: collection.books.filter(id => id !== actions.id) })));
          void refreshCategories().catch(() => undefined);
        }}/>}
    </div>
  );
}
