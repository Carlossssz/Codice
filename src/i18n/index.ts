// Translations of the interface. The Portuguese text itself is the key:
// t("Importar livro") gives the text in the language in use, and the
// placeholders {0}, {1}… take the arguments in order. A text missing from the
// table stays in Portuguese. Both tables are small (tens of KB) and bundled, so
// texts computed when a module loads are translated too; changing the language
// reloads the page. List the texts still missing with
// `node scripts/i18n-extract.mjs en`.
import en from "./en.json" with { type: "json" };
import es from "./es.json" with { type: "json" };

export type Language = "pt" | "en" | "es";
/** The choices in Configurações › Idioma ("auto" follows the device). */
export const LANGUAGES: { id: Language | "auto"; label: string }[] = [
  { id: "auto", label: "" },
  { id: "pt", label: "Português" },
  { id: "en", label: "English" },
  { id: "es", label: "Español" },
];
// The language belongs to the device (like codice.welcome), not to a profile:
// the profiles page comes before any profile is open.
const KEY = "codice.language";

function systemLanguage(): Language {
  // Outside a page (the tests in Node), the texts stay as written.
  if (typeof document === "undefined") return "pt";
  const tags = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of tags) {
    const base = (tag || "").toLowerCase().split("-")[0];
    if (base === "pt" || base === "en" || base === "es") return base;
  }
  return tags.length ? "en" : "pt";
}

export function chosenLanguage(): Language | "auto" {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "pt" || saved === "en" || saved === "es") return saved;
  } catch { /* storage unavailable */ }
  return "auto";
}

export const language: Language = (() => { const c = chosenLanguage(); return c === "auto" ? systemLanguage() : c; })();
/** BCP 47 tag for dates and numbers. */
export const locale = language === "pt" ? "pt-BR" : language;
const table: Record<string, string> | null = language === "en" ? en : language === "es" ? es : null;
if (typeof document !== "undefined") document.documentElement.lang = locale;

export function t(text: string, ...args: (string | number)[]): string {
  const found = table?.[text] || text;
  if (!args.length) return found;
  return found.replace(/\{(\d+)\}/g, (all, i: string) => {
    const at = Number(i);
    if (at >= args.length) return all;
    const arg = args[at];
    // An argument may be a message of its own (an error from the Rust side).
    return typeof arg === "string" ? tm(arg) : String(arg);
  });
}

// Texts with placeholders, as patterns, for messages that arrive already
// filled in (errors from the Rust side).
let patterns: { prefix: string; pattern: RegExp; key: string }[] | null = null;
function compiled() {
  if (patterns || !table) return patterns ?? [];
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  patterns = Object.keys(table).filter(key => /\{\d+\}/.test(key)).map(key => ({
    key,
    prefix: key.slice(0, key.search(/\{\d+\}/)),
    pattern: new RegExp("^" + key.split(/\{\d+\}/).map(escape).join("([\\s\\S]*?)") + "$"),
  })).filter(p => p.prefix.length >= 4).sort((a, b) => b.prefix.length - a.prefix.length);
  return patterns;
}

/** A message from elsewhere (an error from the Rust side) in the language in use. */
export function tm(message: string): string {
  if (!table || !message) return message;
  if (message.includes("\n")) return message.split("\n").map(tm).join("\n");
  if (table[message]) return table[message];
  for (const { prefix, pattern, key } of compiled()) {
    if (!message.startsWith(prefix)) continue;
    const match = pattern.exec(message);
    if (match) return t(key, ...match.slice(1));
  }
  return message;
}

export function setLanguage(next: Language | "auto") {
  try { if (next === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, next); } catch { /* ignore */ }
  location.reload();
}
