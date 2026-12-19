import { invoke } from "@tauri-apps/api/core";
import { isPdf, readMetadata, readPdfMetadata, type Metadata } from "./metadata";
import { t } from "../i18n/index.ts";

export interface Book extends Metadata {
  id: string;
  cfi: string | null;
  /** The EPUB is on this device; otherwise the book is a preview of one in Google Drive. */
  downloaded: boolean;
  /** Saved in the connected Google Drive account. */
  onDrive: boolean;
  /** Asked to go to Google Drive; the next sync sends it. */
  exporting?: boolean;
  /** The kind of file. */
  format?: "epub" | "pdf";
}
export const deleteBook = (id: string) => invoke<void>("delete_book", { id });
export const listBooks = () => invoke<Book[]>("list_books");
export async function readBook(id: string): Promise<ArrayBuffer> {
  const bytes = await invoke<ArrayBuffer | number[]>("read_book", { id });
  return bytes instanceof ArrayBuffer ? bytes : Uint8Array.from(bytes).buffer;
}
export const savePosition = (id: string, cfi: string) =>
  invoke<void>("save_position", { id, cfi });
export const editBook = (
  id: string,
  title: string,
  author: string,
  cover: string | null,
) => invoke<void>("edit_book", { id, title, author, cover });

type PreparedPages = { layoutKey: string; mapJson: string }
type PreparePages = (id: string, bytes: ArrayBuffer) => Promise<PreparedPages | null>

function readImportFile(file: File, onProgress: (fraction: number) => void) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = event => { if (event.lengthComputable && event.total) onProgress(event.loaded / event.total); };
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error(t("Não foi possível ler o arquivo.")));
    reader.onabort = () => reject(new Error(t("A leitura do arquivo foi interrompida.")));
    reader.readAsArrayBuffer(file);
  });
}

export async function importBook(file: File, onProgress: (fraction: number) => void, prepare: PreparePages) {
  if (!/\.(epub|pdf)$/i.test(file.name)) throw new Error(t("Selecione um arquivo .epub ou .pdf."));
  if (file.size > 64 * 1024 * 1024)
    throw new Error(
      t("O limite de importação desta versão é 64 MiB por arquivo."),
    );
  const buffer = await readImportFile(file, fraction => onProgress(fraction * .4));
  onProgress(.4);
  let id: string;
  if (/Android/i.test(navigator.userAgent) && buffer.byteLength > 0) {
    // Android WebView transports IPC request bodies through a JSON bridge.
    // Bound each message so JSON serialization cannot expand a whole EPUB.
    const transfer = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, "0")).join("");
    const size = 256 * 1024;
    id = "";
    for (let offset = 0; offset < buffer.byteLength; offset += size) {
      const end = Math.min(offset + size, buffer.byteLength);
      id = await invoke<string>("preflight_chunk", {
        transfer, offset, total: buffer.byteLength,
        bytes: new Uint8Array(buffer, offset, end - offset),
      });
      onProgress(.4 + .45 * end / buffer.byteLength);
    }
  } else {
    id = await invoke<string>("preflight_epub", buffer);
  }
  onProgress(.85);
  return commitBook(id, buffer, file.name, prepare, () => onProgress(.94));
}

async function commitBook(id: string, buffer: ArrayBuffer, filename: string, prepare: PreparePages, onMetadata?: () => void) {
  const metadata = isPdf(buffer) ? await readPdfMetadata(id, filename) : await readMetadata(buffer, filename);
  onMetadata?.();
  const pages = await prepare(id, buffer);
  return invoke<string>("import_book", { id, ...metadata, pages });
}

export async function importReceivedBook(token: string, filename: string, onProgress: (fraction: number) => void, prepare: PreparePages) {
  const payload = await invoke<ArrayBuffer | number[]>("receive_external_epub", { token });
  const packet = payload instanceof ArrayBuffer ? payload : Uint8Array.from(payload).buffer;
  const id = new TextDecoder().decode(packet.slice(0, 64));
  if (!/^[a-f0-9]{64}$/.test(id) || packet.byteLength <= 64) throw new Error(t("EPUB recebido inválido."));
  const bytes = packet.slice(64);
  onProgress(.85);
  await commitBook(id, bytes, filename, prepare, () => onProgress(.94));
  await invoke<void>("record_book_open", { id });
  return { id, bytes };
}
