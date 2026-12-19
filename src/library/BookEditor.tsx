import { useState, type FormEvent } from "react";
import { editBook, readBook, type Book } from "./catalog";
import { readMetadata, readPdfMetadata, thumbnail } from "./metadata";
import { t, tm } from "../i18n/index.ts";

export default function BookEditor({
  book,
  close,
  refresh,
}: {
  book: Book;
  close: () => void;
  refresh: () => Promise<void>;
}) {
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const [cover, setCover] = useState(book.cover);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [restored, setRestored] = useState(false);
  // Back to the title, author and cover the EPUB itself gives, read again
  // from the file; kept only on Salvar.
  async function restore() {
    setBusy(true);
    setError("");
    try {
      const original = book.format === "pdf"
        ? await readPdfMetadata(book.id, book.title + ".pdf")
        : await readMetadata(await readBook(book.id), book.title + ".epub");
      setTitle(original.title);
      setAuthor(original.author);
      setCover(original.cover);
      setRestored(true);
    } catch (e) {
      setError(t("Não foi possível ler os dados do arquivo. {0}", String(e)));
    } finally {
      setBusy(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await editBook(book.id, title.trim(), author.trim(), cover);
      await refresh();
      close();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="book-sheet book-editor"
      aria-labelledby="book-editor-title"
      ref={(element) => {
        if (element && !element.open) element.showModal();
      }}
      onCancel={e => {
        if (busy) e.preventDefault();
        else close();
      }}
    >
      <form className="sheet-content" onSubmit={submit}>
        <header className="sheet-header"><h2 id="book-editor-title">{t("Editar metadados")}</h2></header>
        <div className="editor-cover-row">
          {cover ? <img className="edit-cover" src={cover} alt={t("Capa atual")} /> :
            <span className="edit-cover" aria-hidden="true">{book.title.slice(0, 1)}</span>}
          <label className="cover-picker">
            
            {t("Alterar capa")}
            <input
              type="file"
              disabled={busy}
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setBusy(true);
                setError("");
                try {
                  setCover(await thumbnail(file));
                } catch (err) {
                  setError(String(err));
                } finally {
                  setBusy(false);
                }
              }}
            />
          </label>
        </div>
        <label>
          
          {t("Título")}
          <input
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          
          {t("Autor")}
          <input value={author} onChange={(e) => setAuthor(e.target.value)} />
        </label>
        {(book.publisher || book.language) && (
          <p>
            {[book.publisher, book.language].filter(Boolean).join(" · ")}
          </p>
        )}
        {book.description && (
          <details>
            <summary>{t("Descrição")}</summary>
            <p>{book.description}</p>
          </details>
        )}
        {book.downloaded && <button type="button" className="editor-restore" disabled={busy} onClick={() => void restore()}>
          
          {t("Restaurar dados originais")}
        </button>}
        {restored && <p className="editor-restored" role="status">{t("Título, autor e capa voltaram aos do arquivo {0}. Toque em Salvar para manter.", book.format === "pdf" ? "PDF" : "EPUB")}</p>}
        {error && <p role="alert">{tm(error)}</p>}
        <footer>
          <button autoFocus type="button" disabled={busy} onClick={close}>
            
            {t("Cancelar")}
          </button>
          <button className="primary" disabled={busy || !title.trim()}>
            
            {t("Salvar")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
