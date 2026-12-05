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
import { onBackButtonPress } from "@tauri-apps/api/app";
import Library from "./library/Library";
import BookEditor from "./library/BookEditor";
import { updateBookDetails } from "./library/libraryState";
import { listenForAndroidRead, refreshWidgets } from "./library/android";
import {
  listBooks,
  deleteBook,
  importBook,
  importReceivedBook,
  readBook,
  savePosition,
  type Book,
} from "./library/catalog";
import "./style.css";
const loadReader = () => import("./reader/Reader");
const Reader = lazy(loadReader);
const transferShare = .55;

async function preparePages(id: string, bytes: ArrayBuffer, report: (fraction: number) => void) {
  report(transferShare);
  const { prepareImportedPages } = await import("./reader/pagination");
  return prepareImportedPages(id, bytes, fraction => report(transferShare + (1 - transferShare) * fraction));
}

type ImportProgress = { name: string; percent: number | null };

function ImportIndicator({ name, percent }: ImportProgress) {
  const done = percent === 100;
  return <div className="import-indicator" role="progressbar" aria-label={done ? "Importação concluída" : "Baixando " + name}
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

function App() {
  const [books, setBooks] = useState<Book[]>([]);
  const [opened, setOpened] = useState<{
    book: Book;
    bytes: ArrayBuffer;
  } | null>(null);
  const [editing, setEditing] = useState<Book | null>(null);
  const [readerSettings, setReaderSettings] = useState(false);
  const [libraryVisit, setLibraryVisit] = useState(0);
  const [importBusy, setImportBusy] = useState(false);
  const openIntent = useRef(0);
  const [importing, setImporting] = useState<ImportProgress | null>(null);
  const [receivingImport, setReceivingImport] = useState<ImportProgress | null>(null);
  const [errorNotice, setErrorNotice] = useState<{ title: string; message: string } | null>(null);
  const [writeError, setWriteError] = useState("");
  const writes = useRef(Promise.resolve());
  const pending = useRef<{ id: string; cfi: string } | null>(null);
  const refresh = useCallback(async () => {
    setBooks(await listBooks());
    refreshWidgets();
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
        const { id, bytes } = source.kind === "epub"
          ? await importReceivedBook(source.token, source.name, fraction => report(fraction * transferShare),
            (id, bytes) => preparePages(id, bytes, report))
          : { id: source.id, bytes: await readBook(source.id) };
        const catalog = await listBooks();
        const book = catalog.find(item => item.id === id);
        if (!book) throw new Error("Livro ausente da biblioteca.");
        if (request !== sequence) return;
        setBooks(catalog);
        refreshWidgets();
        if (intent !== openIntent.current) return;
        await flushPosition();
        if (request !== sequence || intent !== openIntent.current) return;
        setWriteError("");
        setEditing(null);
        setReaderSettings(false);
        setOpened(current => current?.book.id === book.id ? current : { book, bytes });
      } catch (error) {
        if (request === sequence) {
          setErrorNotice({ title: source.kind === "book" ? "Falha ao abrir o livro" : "Falha na importação",
            message: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        if (request === sequence) setReceivingImport(null);
      }
    });
    return () => { sequence++; disconnect?.(); };
  }, [flushPosition]);
  useEffect(() => {
    if (isTauri()) refresh().catch(e => setErrorNotice({ title: "Falha ao carregar a biblioteca", message: String(e) }));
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
      if (imported) await refresh();
    } catch (e) {
      errors.push(String(e));
    } finally {
      setImporting(imported && !errors.length ? { name: "", percent: 100 } : null);
      if (errors.length) setErrorNotice({ title: "Falha na importação", message: errors.join("\n") });
      setImportBusy(false);
    }
  }
  const [openingBook, setOpeningBook] = useState(false);
  async function open(book: Book) {
    if (openingBook) return;
    const intent = ++openIntent.current;
    setOpeningBook(true);
    try {
      const [bytes] = await Promise.all([readBook(book.id), loadReader()]);
      if (intent !== openIntent.current) return;
      setWriteError("");
      setOpened({ book, bytes });
    } catch (e) {
      setErrorNotice({ title: "Falha ao abrir o livro", message: String(e) });
    } finally {
      setOpeningBook(false);
    }
  }
  const bookId = opened?.book.id;
  const recordProgress = useCallback((progress: number) => {
    if (!bookId) return;
    try { updateBookDetails(bookId, { progress }); }
    catch (e) { setWriteError("Falha ao salvar o percentual de leitura. " + String(e)); }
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
        .catch((e) => setWriteError("Falha ao salvar a posição. " + String(e)));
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
    } catch (e) {
      setErrorNotice({ title: "Falha ao voltar à biblioteca", message: String(e) });
      setWriteError(String(e));
    } finally {
      closing.current = false;
    }
  }, [flushPosition, refresh]);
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
      else setReaderSettings(false);
    });
    void registration.catch(e => { if (active) setWriteError(String(e)); });
    return () => {
      active = false;
      void registration.then(listener => listener.unregister()).catch(() => undefined);
    };
  }, [opened, readerSettings, close]);
  const importProgress = importing ?? receivingImport;
  return (
    <>
      {openingBook && <div className="library-opening" role="status">Abrindo o livro…</div>}
      <div inert={openingBook} hidden={!!opened && !readerSettings} className={readerSettings ? "reader-settings-route" : undefined}>
        <Library
          key={libraryVisit}
          books={books}
          importing={importBusy || !!receivingImport || openingBook || !isTauri()}
          opening={openingBook || !isTauri()}
          status={isTauri() ? "" : "Abra o aplicativo Códice para acessar a biblioteca local."}
          onImport={importFiles}
          onOpen={open}
          onEdit={setEditing}
          onDelete={async book => {
            await deleteBook(book.id);
            setBooks(current => current.filter(item => item.id !== book.id));
            refreshWidgets();
          }}
          onReturnToReader={readerSettings ? () => setReaderSettings(false) : undefined}
        />
      </div>
      {opened && (
      <div inert={readerSettings}>
      <Suspense fallback={<p role="status">Abrindo o leitor…</p>}>
        {writeError && <p role="alert">{writeError}</p>}
        <Reader
          key={opened.book.id}
          bookId={opened.book.id}
          bytes={opened.bytes}
          initialCfi={opened.book.cfi}
          onPosition={record}
          onProgress={recordProgress}
          onClose={() => void close()}
          onCreatePreset={() => setReaderSettings(true)}
          appearanceSettingsOpen={readerSettings}
        />
      </Suspense>
      </div>
      )}
      {editing && (
        <BookEditor
          book={editing}
          refresh={refresh}
          close={() => setEditing(null)}
        />
      )}
      {!opened && !openingBook && importProgress && <ImportIndicator {...importProgress}/>}
      {errorNotice && <div className="app-error-toast">
        <div role="alert"><strong>{errorNotice.title}</strong><p>{errorNotice.message}</p></div>
        <button type="button" aria-label="Fechar aviso" onClick={() => setErrorNotice(null)}>×</button>
      </div>}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
