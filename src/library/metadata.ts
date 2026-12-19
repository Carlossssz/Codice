import JSZip from "jszip";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n/index.ts";

export interface Metadata {
  title: string;
  author: string;
  publisher: string;
  language: string;
  description: string;
  cover: string | null;
}

function parseXml(source: string) {
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.getElementsByTagName("parsererror").length)
    throw new Error(t("XML inválido no EPUB."));
  return doc;
}

export async function thumbnail(file: Blob): Promise<string> {
  if (file.size > 12 * 1024 * 1024)
    throw new Error(t("A imagem de capa excede 12 MB."));
  if (
    !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)
  ) {
    throw new Error(t("Escolha uma capa PNG, JPEG, WebP ou GIF."));
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(
      1,
      480 / image.naturalWidth,
      680 / image.naturalHeight,
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t("Falha ao preparar a capa."));
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A PDF starts with "%PDF-", sometimes after a few bytes. */
export function isPdf(bytes: ArrayBuffer) {
  const head = new Uint8Array(bytes, 0, Math.min(1024, bytes.byteLength));
  return new TextDecoder("latin1").decode(head).includes("%PDF-");
}

/** Title and author written in a PDF (or its file name), and its first page
 * as the cover. `id` is the book's hash, staged or already in the library. */
export async function readPdfMetadata(id: string, filename: string): Promise<Metadata> {
  const details = await invoke<{ title: string; author: string }>("pdf_details", { id })
    .catch(() => ({ title: "", author: "" }));
  let cover: string | null = null;
  try {
    const raw = await invoke<ArrayBuffer | number[]>("pdf_cover", { id });
    const packet = raw instanceof ArrayBuffer ? raw : Uint8Array.from(raw).buffer;
    const view = new DataView(packet);
    const width = view.getUint32(0, true), height = view.getUint32(4, true);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(packet, 8, width * height * 4), width, height), 0, 0);
    cover = canvas.toDataURL("image/jpeg", 0.82);
  } catch {
    cover = null;
  }
  return {
    title: details.title || filename.replace(/\.pdf$/i, ""),
    author: details.author,
    publisher: "",
    language: "",
    description: "",
    cover,
  };
}

export async function readMetadata(
  bytes: ArrayBuffer,
  filename: string,
): Promise<Metadata> {
  const zip = await JSZip.loadAsync(bytes);
  async function xml(path: string) {
    const entry = zip.file(path);
    if (!entry) throw new Error(t("Arquivo ausente no EPUB: {0}", path));
    return parseXml(await entry.async("string"));
  }
  const container = await xml("META-INF/container.xml");
  const path = container
    .getElementsByTagNameNS("*", "rootfile")[0]
    ?.getAttribute("full-path");
  if (!path) throw new Error(t("O EPUB não indica o documento de conteúdo."));
  const opf = await xml(path);
  const dc = (key: string) =>
    Array.from(
      opf.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", key),
    )
      .map((e) => e.textContent?.trim())
      .filter(Boolean)
      .join(", ");
  const items = Array.from(opf.getElementsByTagNameNS("*", "item"));
  const coverId = Array.from(opf.getElementsByTagNameNS("*", "meta"))
    .find((m) => m.getAttribute("name") === "cover")
    ?.getAttribute("content");
  const coverItem =
    items.find((i) =>
      i.getAttribute("properties")?.split(/\s+/).includes("cover-image"),
    ) ?? items.find((i) => coverId && i.getAttribute("id") === coverId);
  let cover = null;
  const href = coverItem?.getAttribute("href");
  const type = coverItem?.getAttribute("media-type") ?? "";
  if (
    href &&
    ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(type)
  ) {
    const location = new URL(href, "https://epub.invalid/" + path);
    const entry =
      location.origin === "https://epub.invalid" &&
      zip.file(decodeURIComponent(location.pathname.slice(1)));
    if (entry)
      cover = await thumbnail(
        new Blob([await entry.async("arraybuffer")], { type }),
      );
  }
  return {
    title: dc("title") || filename.replace(/\.epub$/i, ""),
    author: dc("creator"),
    publisher: dc("publisher"),
    language: dc("language"),
    description: dc("description"),
    cover,
  };
}
