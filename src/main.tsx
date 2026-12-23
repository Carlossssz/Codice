import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { isDesktop } from "./platform";
import { onBackButtonPress } from "@tauri-apps/api/app";
import Library from "./library/Library";
import BookEditor from "./library/BookEditor";
import { loadBookStates, seedBookStates, updateBookDetails } from "./library/libraryState";
import { collectionRequests, listenForAndroidRead, listenForGoogle, refreshWidgets } from "./library/android";
import {
  listBooks,
  deleteBook,
  importBook,
  importReceivedBook,
  savePosition,
  type Book,
} from "./library/catalog";
import { cloudAccount, downloadBook, drivePending, exportToDrive, removeDownload, setAutoExport, setCloudAccount, syncDrive, syncProfiles, trashOnDrive } from "./library/cloud";
import {
  forgetOtherProfiles, leaveProfile, profileState, setProfileScope, type Profile, type ProfileState,
} from "./library/profiles";
import { ProfilesPage } from "./library/ProfilePicker";
import { connectGoogle, disconnectGoogle, googleAvailable, GoogleCancelled, prepareGoogle } from "./library/google";
import { Welcome, welcomeSeen } from "./library/Welcome";
import "./style.css";
import { BookPortal } from "./reader/BookPortal";
import { listReadingItems } from "./reader/readingItems";
import { ErrorBoundary } from "./ErrorBoundary";
import { t, tm } from "./i18n/index.ts";
const loadReader = () => import("./reader/Reader");
const Reader = lazy(loadReader);
const transferShare = .55;

/** Errors of a sync that never reached Google: the phone is offline. */
const offlineError = /Sem conexão/;

// The reading engine paginates the whole book when it opens, so imports no
// longer measure pages ahead of time.
async function preparePages(_id: string, _bytes: ArrayBuffer, report: (fraction: number) => void) {
  report(1);
  return null;
}

type ImportProgress = { name: string; percent: number | null };

function ImportIndicator({ name, percent }: ImportProgress) {
  const done = percent === 100;
  return <div className="import-indicator" role="progressbar" aria-label={done ? t("Importação concluída") : t("Baixando {0}", name)}
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} data-complete={done || undefined}>
    <svg viewBox="0 0 48 48" className="import-ring" aria-hidden="true">
      <circle cx="24" cy="24" r="21" className="import-ring-track"/>
      <circle cx="24" cy="24" r="21" pathLength="100" className="import-ring-value"
        strokeDasharray={percent === null ? "25 100" : `${percent} 100`} data-pending={percent === null || undefined}/>
    </svg>
    <svg viewBox="0 0 24 24" className="import-indicator-icon" aria-hidden="true">
      <path d={done ? "m5 12 4 4L19 6" : "M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4"}/>
    </svg>
  </div>;
}

function App({ profile, onProfileChanged }: { profile: Profile; onProfileChanged: () => void }) {
  const [profilesOpen, setProfilesOpen] = useState(false);
  const [books, setBooks] = useState<Book[]>([]);
  // The book open; "at", a quote to open at (the quote widget).
  const [opened, setOpened] = useState<{ book: Book; at?: string } | null>(null);
  const [editing, setEditing] = useState<Book | null>(null);
  // A page of the library opened from the book: its appearances (Criar, in
  // Aparência) or Configurações (the toolbar's button); false while reading.
  const [readerSettings, setReaderSettings] = useState<false | "appearance" | "settings">(false);
  const [libraryVisit, setLibraryVisit] = useState(0);
  const [importBusy, setImportBusy] = useState(false);
  const openIntent = useRef(0);
  const [importing, setImporting] = useState<ImportProgress | null>(null);
  const [receivingImport, setReceivingImport] = useState<ImportProgress | null>(null);
  const [errorNotice, setErrorNotice] = useState<{ title: string; message: string } | null>(null);
  // Short messages that go away by themselves, such as having no internet.
  const [toast, setToast] = useState<{ text: string; key: number } | null>(null);
  const flash = useCallback((text: string) => setToast({ text, key: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);
  // Books being downloaded from Google Drive, with their percentage.
  const [downloads, setDownloads] = useState<Record<string, number>>({});
  const downloading = useRef(new Set<string>());
  const [writeError, setWriteError] = useState("");
  const writes = useRef(Promise.resolve());
  const pending = useRef<{ id: string; cfi: string } | null>(null);
  const refresh = useCallback(async () => {
    setBooks(await listBooks());
    refreshWidgets();
  }, []);

  // Google Drive: the connected account, and a sync on every start, after
  // each change to the library and when the library is pulled down.
  const [account, setAccount] = useState<string | null>(null);
  const accountRef = useRef<string | null>(null);
  const [welcome, setWelcome] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const syncRun = useRef<{ done: Promise<void>; again: boolean } | null>(null);
  const changeAccount = useCallback((next: string | null) => { accountRef.current = next; setAccount(next); }, []);
  // A sync that could not reach Google waits for the connection to come back:
  // the changes stay marked in the database, and Android tells the page when
  // the network returns, so nothing runs in the meantime.
  const offlinePending = useRef(false);
  const lastSync = useRef(0);
  const sync = useCallback((quiet = false): Promise<void> => {
    if (!accountRef.current) return Promise.resolve();
    if (quiet && !navigator.onLine) { offlinePending.current = true; return Promise.resolve(); }
    // A change made during a sync is sent by one more round right after it.
    if (syncRun.current) { syncRun.current.again = true; return syncRun.current.done; }
    setSyncing(true);
    const run = { again: false, done: Promise.resolve() };
    run.done = (async () => {
      try {
        do {
          run.again = false;
          const current = accountRef.current;
          if (!current) break;
          offlinePending.current = false;
          const report = await syncDrive(current);
          lastSync.current = Date.now();
          // Deleted on another device: back to the list of profiles.
          if (report.profileGone) { location.reload(); return; }
          if (report.reading) await loadBookStates();
          if (report.collections) window.dispatchEvent(new Event("codice-collections"));
          if (report.categories) window.dispatchEvent(new Event("codice-categories"));
          if (report.reviews) window.dispatchEvent(new Event("codice-reviews"));
          await refresh();
          const offline = report.failed.length > 0 && report.failed.every(failure => offlineError.test(failure));
          if (offline) offlinePending.current = true;
          if (offline) { if (!quiet) flash(t("Sem internet para sincronizar.")); }
          else if (report.failed.length) setErrorNotice({ title: t("Alguns livros não foram sincronizados"), message: report.failed.join("\n") });
        } while (run.again);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (offlineError.test(message)) offlinePending.current = true;
        // Any other failure waits as long as a sync that worked: coming back
        // to the app does not try again right away (a screen Google opened
        // and closed also brings the app back), so errors can't repeat.
        else lastSync.current = Date.now();
        if (offlineError.test(message)) { if (!quiet) flash(t("Sem internet para sincronizar.")); }
        else if (!(e instanceof GoogleCancelled)) setErrorNotice({ title: t("Falha na sincronização com o Google Drive"), message });
      } finally {
        syncRun.current = null;
        setSyncing(false);
      }
    })();
    syncRun.current = run;
    return run.done;
  }, [refresh, flash]);
  // Reading, quotes and colors reach Drive when there is something to send:
  // on leaving a book or the app. Coming back after a while brings what other
  // devices sent meanwhile.
  const syncIfPending = useCallback(() => {
    if (!accountRef.current) return;
    drivePending().then(pending => { if (pending) void sync(true); }).catch(() => undefined);
  }, [sync]);
  useEffect(() => {
    const retry = () => {
      if (document.visibilityState === "hidden") { syncIfPending(); return; }
      if (!navigator.onLine) return;
      if (offlinePending.current || Date.now() - lastSync.current > 5 * 60_000) void sync(true);
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => { window.removeEventListener("online", retry); document.removeEventListener("visibilitychange", retry); };
  }, [sync, syncIfPending]);
  useEffect(() => {
    if (!isTauri()) return;
    cloudAccount().then(async saved => {
      await seedBookStates().catch(() => undefined);
      // The dates books were finished, which the database keeps.
      await loadBookStates().then(refresh).catch(() => undefined);
      changeAccount(saved);
      if (saved) void sync(true);
      else if (googleAvailable() && !welcomeSeen()) setWelcome(true);
    }).catch(e => setErrorNotice({ title: t("Falha ao ler a conta Google"), message: String(e) }));
  }, [changeAccount, sync]);
  const connectAccount = useCallback(async () => {
    try {
      const chosen = await connectGoogle(accountRef.current);
      await syncRun.current?.done;
      // What this profile changed goes to the account it was in, if any.
      if (accountRef.current && await drivePending().catch(() => false)) await sync(true);
      await setCloudAccount(chosen);
      changeAccount(chosen);
      setWelcome(false);
      // Signed in: the user picks one of the account's profiles, or makes one.
      await leaveProfile();
      location.reload();
    } catch (e) {
      if (!(e instanceof GoogleCancelled)) setErrorNotice({ title: t("Falha ao conectar a conta Google"), message: e instanceof Error ? e.message : String(e) });
    }
  }, [changeAccount, refresh, sync]);
  /** The list of profiles opens over the library, in this profile; it is left
   * only when another opens, and what is still to reach Drive goes first. */
  const switchProfile = useCallback(async () => { setProfilesOpen(true); }, []);
  const beforeSwitch = useCallback(async () => {
    await flushPosition();
    await syncRun.current?.done;
    if (accountRef.current && navigator.onLine && await drivePending().catch(() => false)) await sync(true);
  }, [sync]);
  const disconnectAccount = useCallback(async () => {
    const current = accountRef.current;
    if (!current) return;
    try {
      await syncRun.current?.done;
      await disconnectGoogle(current);
      await setCloudAccount(null);
      changeAccount(null);
      await refresh();
    } catch (e) {
      setErrorNotice({ title: t("Falha ao desconectar a conta"), message: String(e) });
    }
  }, [changeAccount, refresh]);
  /** The book with its EPUB on the device, downloaded from Drive if needed. */
  const ensureDownloaded = useCallback(async (book: Book, report?: (percent: number) => void) => {
    if (book.downloaded) return book;
    // The saved account, also when this runs before it was first read.
    const current = accountRef.current ?? await cloudAccount().catch(() => null);
    if (!current || !book.onDrive) throw new Error(t("Conecte a conta Google para baixar este livro."));
    report?.(0);
    await downloadBook(current, book.id, fraction => report?.(Math.min(99, Math.round(fraction * 100))));
    const catalog = await listBooks();
    setBooks(catalog);
    refreshWidgets();
    return catalog.find(item => item.id === book.id) ?? { ...book, downloaded: true };
  }, []);
  const flushPosition = useCallback(async () => {
    await writes.current;
    const unsaved = pending.current;
    if (!unsaved) return;
    await savePosition(unsaved.id, unsaved.cfi);
    if (pending.current === unsaved) pending.current = null;
  }, []);
  useEffect(() => {
    let sequence = 0;
    const disconnect = listenForAndroidRead(async source => {
      const request = ++sequence;
      const intent = ++openIntent.current;
      setErrorNotice(null);
      setReceivingImport(source.kind === "epub" ? { name: source.name, percent: null } : null);
      try {
        if (source.kind === "epub-error") throw new Error(source.message);
        const report = (fraction: number) => {
          if (request === sequence && source.kind === "epub") {
            setReceivingImport({ name: source.name, percent: Math.min(99, Math.round(fraction * 100)) });
          }
        };
        const { id } = source.kind === "epub"
          ? await importReceivedBook(source.token, source.name, fraction => report(fraction * transferShare),
            (id, bytes) => preparePages(id, bytes, report))
          : { id: source.id };
        const catalog = await listBooks();
        const found = catalog.find(item => item.id === id);
        if (!found) throw new Error(t("Livro ausente da biblioteca."));
        if (request !== sequence) return;
        setBooks(catalog);
        refreshWidgets();
        if (source.kind === "epub") void sync(true);
        const book = await ensureDownloaded(found);
        if (request !== sequence) return;
        if (intent !== openIntent.current) return;
        await flushPosition();
        if (request !== sequence || intent !== openIntent.current) return;
        setWriteError("");
        setEditing(null);
        setReaderSettings(false);
        const at = source.kind === "book" && source.item !== undefined
          ? (await listReadingItems(book.id).catch(() => [])).find(item => item.id === source.item)?.cfi
          : undefined;
        if (request !== sequence || intent !== openIntent.current) return;
        setOpened(current => at ? { book: current?.book.id === book.id ? current.book : book, at }
          : current?.book.id === book.id ? current : { book });
      } catch (error) {
        if (request === sequence && offlineError.test(String(error))) flash(t("Sem internet para baixar o livro."));
        else if (request === sequence) {
          setErrorNotice({ title: source.kind === "book" ? t("Falha ao abrir o livro") : t("Falha na importação"),
            message: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        if (request === sequence) setReceivingImport(null);
      }
    });
    return () => { sequence++; disconnect?.(); };
  }, [flushPosition, ensureDownloaded, sync, flash]);
  useEffect(() => {
    if (isTauri()) refresh().catch(e => setErrorNotice({ title: t("Falha ao carregar a biblioteca"), message: String(e) }));
  }, [refresh]);
  useEffect(() => {
    if (importing?.percent !== 100) return;
    const timer = window.setTimeout(() => setImporting(null), 700);
    return () => window.clearTimeout(timer);
  }, [importing]);
  async function importFiles(files: File[]) {
    if (!files.length || importBusy || receivingImport) return;
    setImportBusy(true);
    setErrorNotice(null);
    const errors: string[] = [];
    const total = files.reduce((sum, file) => sum + Math.max(1, file.size), 0);
    let completed = 0;
    let imported = 0;
    for (const file of files) {
      const size = Math.max(1, file.size);
      function report(fraction: number) {
        const percent = Math.min(99, Math.floor(100 * (completed + fraction * size) / total));
        setImporting(previous => previous?.name === file.name && previous.percent === percent ? previous : { name: file.name, percent });
      }
      report(0);
      try {
        await importBook(file, fraction => report(fraction * transferShare), (id, bytes) => preparePages(id, bytes, report));
        imported++;
      } catch (e) {
        errors.push(file.name + " · " + (e instanceof Error ? e.message : String(e)));
      }
      completed += size;
    }
    try {
      if (imported) { await refresh(); void sync(true); }
    } catch (e) {
      errors.push(String(e));
    } finally {
      setImporting(imported && !errors.length ? { name: "", percent: 100 } : null);
      if (errors.length) setErrorNotice({ title: t("Falha na importação"), message: errors.join("\n") });
      setImportBusy(false);
    }
  }
  const [openingBook, setOpeningBook] = useState(false);
  const [openingStatus, setOpeningStatus] = useState(t("Abrindo o livro…"));
  async function open(book: Book) {
    if (openingBook) return;
    const intent = ++openIntent.current;
    setOpeningBook(true);
    setOpeningStatus(t("Abrindo o livro…"));
    try {
      const local = await ensureDownloaded(book, percent => {
        if (intent === openIntent.current) setOpeningStatus(t("Baixando do Google Drive… {0}%", percent));
      });
      if (intent !== openIntent.current) return;
      setOpeningStatus(t("Abrindo o livro…"));
      await loadReader();
      if (intent !== openIntent.current) return;
      setWriteError("");
      setOpened({ book: local });
    } catch (e) {
      if (offlineError.test(String(e))) flash(t("Sem internet para baixar o livro."));
      else setErrorNotice({ title: t("Falha ao abrir o livro"), message: String(e) });
    } finally {
      setOpeningBook(false);
    }
  }
  /** A book only in Google Drive is downloaded when touched, not opened. */
  async function download(book: Book) {
    if (downloading.current.has(book.id)) return;
    if (!navigator.onLine) { flash(t("Sem internet para baixar o livro.")); return; }
    downloading.current.add(book.id);
    setDownloads(current => ({ ...current, [book.id]: 0 }));
    try {
      await ensureDownloaded(book, percent => setDownloads(current => ({ ...current, [book.id]: percent })));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      flash(offlineError.test(message) ? t("Sem internet para baixar o livro.") : t("Falha ao baixar “{0}”. {1}", book.title, message));
    } finally {
      downloading.current.delete(book.id);
      setDownloads(current => { const next = { ...current }; delete next[book.id]; return next; });
    }
  }
  const bookId = opened?.book.id;
  const recordProgress = useCallback((progress: number) => {
    if (!bookId) return;
    try { updateBookDetails(bookId, { progress }); }
    catch (e) { setWriteError(t("Falha ao salvar o percentual de leitura. {0}", String(e))); }
  }, [bookId]);
  const record = useCallback(
    (cfi: string) => {
      if (!bookId || !cfi) return;
      const update = { id: bookId, cfi };
      pending.current = update;
      writes.current = writes.current
        .then(async () => {
          if (pending.current !== update) return;
          await savePosition(update.id, update.cfi);
          if (pending.current === update) pending.current = null;
          setWriteError("");
        })
        .catch((e) => setWriteError(t("Falha ao salvar a posição. {0}", String(e))));
    },
    [bookId],
  );
  const closing = useRef(false);
  const close = useCallback(async (returnHome = false) => {
    if (closing.current) return;
    closing.current = true;
    try {
      await flushPosition();
      if (returnHome) setLibraryVisit(visit => visit + 1);
      setOpened(null);
      setReaderSettings(false);
      await refresh();
      syncIfPending();
    } catch (e) {
      setErrorNotice({ title: t("Falha ao voltar à biblioteca"), message: String(e) });
      setWriteError(String(e));
    } finally {
      closing.current = false;
    }
  }, [flushPosition, refresh, syncIfPending]);
  useEffect(() => {
    if (!opened || !isTauri() || !/Android/i.test(navigator.userAgent)) return;
    let active = true;
    const registration = onBackButtonPress(() => {
      if (!active) return;
      if (!readerSettings) {
        const appearance = document.querySelector<HTMLDialogElement>(".reader-appearance[open]");
        if (appearance) {
          document.querySelector<HTMLDialogElement>(".app-picker[open]")?.requestClose();
          appearance.requestClose();
        } else {
          void close(true);
        }
        return;
      }
      const dialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
      const dialog = dialogs.item(dialogs.length - 1);
      if (dialog) dialog.requestClose();
      // Configurações steps back through its own pages first (Library.tsx).
      else if (readerSettings === "settings") window.dispatchEvent(new Event("codice-settings-back"));
      else setReaderSettings(false);
    });
    void registration.catch(e => { if (active) setWriteError(String(e)); });
    return () => {
      active = false;
      void registration.then(listener => listener.unregister()).catch(() => undefined);
    };
  }, [opened, readerSettings, close]);
  // A collection's widget shows its collection in the library (Library.tsx):
  // an open book is closed first, its position saved.
  useEffect(() => {
    const leaveReader = () => { if (opened) void close(); };
    collectionRequests.addEventListener("open", leaveReader);
    return () => collectionRequests.removeEventListener("open", leaveReader);
  }, [opened, close]);
  const importProgress = importing ?? receivingImport;
  return (
    <>
      {openingBook && <div className="library-opening">
        <BookPortal leaving={false} status={openingStatus} error=""
          onBack={() => { openIntent.current++; setOpeningBook(false); }}/>
      </div>}
      {profilesOpen && <ProfilesPage current={profile} onClose={() => setProfilesOpen(false)}
        onBeforeSwitch={beforeSwitch} onChanged={onProfileChanged}/>}
      <div inert={openingBook || profilesOpen} hidden={!!opened && !readerSettings} className={readerSettings ? "reader-settings-route" : undefined}>
        <Library
          key={libraryVisit}
          books={books}
          importing={importBusy || !!receivingImport || openingBook || !isTauri()}
          opening={openingBook || !isTauri()}
          status={isTauri() ? "" : t("Abra o aplicativo Códice para acessar a biblioteca local.")}
          onImport={importFiles}
          onOpen={book => void (book.downloaded ? open(book) : download(book))}
          downloads={downloads}
          onEdit={setEditing}
          onDelete={async book => {
            await deleteBook(book.id);
            setBooks(current => current.filter(item => item.id !== book.id));
            refreshWidgets();
            // Its Drive files go to the Drive trash now, or on the next sync.
            const current = accountRef.current;
            if (current) void trashOnDrive(current).catch(() => undefined);
          }}
          onRemoveDownload={async book => {
            await removeDownload(book.id);
            await refresh();
          }}
          onExport={async ids => {
            const marked = await exportToDrive(ids);
            await refresh();
            if (marked) void sync();
            return marked;
          }}
          onAutoExport={async on => {
            await setAutoExport(on);
            await refresh();
            if (on) void sync();
          }}
          account={account}
          accountAvailable={googleAvailable()}
          syncing={syncing}
          onSync={() => sync()}
          onConnect={connectAccount}
          onDisconnect={disconnectAccount}
          profileName={profile.name}
          profileIcon={profile.icon}
          onSwitchProfile={switchProfile}
          onReturnToReader={readerSettings ? () => setReaderSettings(false) : undefined}
          readerPage={readerSettings || undefined}
          handlesBack={!opened && !openingBook && !profilesOpen}

          onNotice={flash}
        />
      </div>
      {opened && (
      <div inert={!!readerSettings}>
      <Suspense fallback={<div className="library-opening">
        <BookPortal leaving={false} status={t("Abrindo o leitor…")} error="" intro={false} onBack={() => void close()}/>
      </div>}>
        {writeError && <p role="alert">{tm(writeError)}</p>}
        <ErrorBoundary key={opened.book.id} fallback={message => <div className="library-opening">
          <BookPortal leaving={false} status="" intro={false} onBack={() => void close()}
            error={t("O leitor encontrou um erro e foi fechado. {0}", message)}/>
        </div>}>
        <Reader
          key={opened.book.id + (opened.at ?? "")}
          bookId={opened.book.id}
          title={opened.book.title}
          initialCfi={opened.at ?? opened.book.cfi}
          onPosition={record}
          onProgress={recordProgress}
          onClose={() => void close()}
          onCreatePreset={() => setReaderSettings("appearance")}
          onOpenSettings={() => setReaderSettings("settings")}
          appearanceSettingsOpen={!!readerSettings}
          pdf={opened.book.format === "pdf"}
        />
        </ErrorBoundary>
      </Suspense>
      </div>
      )}
      {editing && (
        <BookEditor
          book={editing}
          refresh={async () => { await refresh(); void sync(true); }}
          close={() => setEditing(null)}
        />
      )}
      {!opened && !openingBook && importProgress && <ImportIndicator {...importProgress}/>}
      {welcome && !opened && <Welcome onConnect={connectAccount} onSkip={() => setWelcome(false)}/>}
      {errorNotice && <div className="app-error-toast">
        <div role="alert"><strong>{errorNotice.title}</strong><p>{tm(errorNotice.message)}</p></div>
        <button type="button" aria-label={t("Fechar aviso")} onClick={() => setErrorNotice(null)}>×</button>
      </div>}
      {toast && <div key={toast.key} className="app-toast" role="status">{toast.text}</div>}
    </>
  );
}
/** Who is reading. The library opens in a profile; without one, the list of
 * profiles comes first (after signing in to Google, the account's). Opening
 * another profile reloads the page, so nothing of the previous one stays. */
function Root() {
  const [state, setState] = useState<ProfileState | null>(null);
  const [welcome, setWelcome] = useState(false);
  const [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    const next = await profileState();
    forgetOtherProfiles(next.known);
    setState(next);
    return next;
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    // The library listens to Android once a profile is open; here, only Google.
    const stop = listenForGoogle();
    load().then(next => {
      if (!next.active && !next.account && googleAvailable() && !welcomeSeen()) setWelcome(true);
    }).catch(e => setNotice(e instanceof Error ? e.message : String(e)));
    return stop;
  }, [load]);

  if (!isTauri()) return <App profile={{ id: "web", name: "Navegador", legacy: true, createdAt: 0, updatedAt: 0 }} onProfileChanged={() => undefined}/>;
  if (state?.active) {
    setProfileScope(state.active.id);
    return <App profile={state.active} onProfileChanged={() => void load()}/>;
  }
  if (!state) return notice ? <div className="library-opening">
    <BookPortal leaving={false} status="" intro={false} onBack={() => location.reload()} error={t("Os perfis não abriram. {0}", notice)}/>
  </div> : null;
  if (welcome) return <Welcome onSkip={() => setWelcome(false)} onConnect={async () => {
    try {
      const chosen = await connectGoogle(null);
      await setCloudAccount(chosen);
      await load();
    } catch (e) {
      if (!(e instanceof GoogleCancelled)) setNotice(e instanceof Error ? e.message : String(e));
    }
    setWelcome(false);
  }}/>;
  return <>
    <ProfilesPage/>
    {notice && <div className="app-error-toast">
      <div role="alert"><strong>{t("Perfis")}</strong><p>{tm(notice)}</p></div>
      <button type="button" aria-label={t("Fechar aviso")} onClick={() => setNotice("")}>×</button>
    </div>}
  </>;
}
// Anything else that fails reloads the app on the way back to the library.
// Windows asks the native side whether Google sign-in is set up before showing.
void prepareGoogle().finally(() => createRoot(document.getElementById("root")!).render(
  <ErrorBoundary fallback={message => <div className="library-opening">
    <BookPortal leaving={false} status="" intro={false} onBack={() => location.reload()}
      error={t("O Códice encontrou um erro. {0}", message)}/>
  </div>}>
    <Root />
  </ErrorBoundary>,
));

