// Tests the reader on a phone connected by USB, with the debug APK installed.
//   node tests/android-usb.mjs [serial] [pasta-das-capturas]
// Real touches go through `adb shell input`; Playwright reads the WebView over
// CDP (adb forward to webview_devtools_remote_<pid>). A generated test book is
// imported through the system file picker and removed at the end, and the
// reader preferences are put back as they were, so the phone's library is left
// as it was found.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import JSZip from "jszip";
import { makeEpub } from "./fixture.mjs";

const serial = process.argv[2] || execFileSync("adb", ["get-serialno"], { encoding: "utf8" }).trim();
const out = process.argv[3] || join(tmpdir(), "codice-android-usb");
mkdirSync(out, { recursive: true });
const app = "br.com.leitorepub.app";
const title = "Codice Teste USB";
const file = "codice-teste-usb.epub";
const adb = (...args) => execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8", timeout: 60000 }).trim();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const shot = name => writeFileSync(join(out, name + ".png"), execFileSync("adb", ["-s", serial, "exec-out", "screencap", "-p"], { maxBuffer: 64 << 20 }));
const [W, H] = adb("shell", "wm", "size").match(/(\d+)x(\d+)/).slice(1).map(Number);
const Y = Math.round(H * 0.54);
const tap = (x, y = Y) => adb("shell", "input", "tap", String(Math.round(x)), String(y));
const swipe = (x1, x2) => adb("shell", "input", "swipe", String(Math.round(x1)), String(Y), String(Math.round(x2)), String(Y), "150");
const invoke = (page, cmd, args = {}) => page.evaluate(([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args), [cmd, args]);
const results = [];
const check = (ok, message) => { results.push((ok ? "OK    " : "FALHA ") + message); console.log(results.at(-1)); };

let browser, port;
async function connect() {
  if (!adb("shell", `pidof ${app} || true`)) adb("shell", "am", "start", "-n", app + "/.MainActivity");
  for (let i = 0; i < 60; i++) {
    const pid = adb("shell", `pidof ${app} || true`);
    const socket = "webview_devtools_remote_" + pid;
    if (pid && adb("shell", "cat", "/proc/net/unix").includes(socket)) {
      port = adb("forward", "tcp:0", "localabstract:" + socket);
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
      const context = browser.contexts()[0];
      const page = context.pages()[0] || await context.waitForEvent("page");
      await page.getByRole("heading", { name: "Biblioteca", exact: true }).waitFor({ timeout: 30000 });
      return page;
    }
    await delay(300);
  }
  throw new Error("WebView do APK de depuração indisponível.");
}
async function disconnect() {
  if (browser) { await browser.close(); browser = undefined; }
  if (port) { adb("forward", "--remove", "tcp:" + port); port = undefined; }
}
function tapNode(xml, pattern) {
  const node = (xml.match(/<node\b[^>]+>/g) || []).find(n => pattern.test(n));
  const b = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  if (!b) return false;
  const [x1, y1, x2, y2] = b.slice(1).map(Number);
  tap((x1 + x2) / 2, Math.round((y1 + y2) / 2));
  return true;
}
async function importBook(page) {
  const zip = await JSZip.loadAsync(await makeEpub(3));
  const opf = await zip.file("OPS/book.opf").async("string");
  zip.file("OPS/book.opf", opf.replace("Travessias 3", title).replace("f0e3", "f0e9"));
  const local = join(out, file);
  writeFileSync(local, await zip.generateAsync({ type: "nodebuffer" }));
  adb("push", local, "/sdcard/Download/" + file);
  adb("shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE", "-d", "file:///sdcard/Download/" + file);
  await page.getByRole("button", { name: "Mais opções" }).click();
  await page.locator("#library-import").getByRole("button", { name: "Importar livro" }).click();
  await delay(1500);
  for (let i = 0; i < 15; i++) {
    const xml = adb("shell", "uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml");
    if (tapNode(xml, /text="codice-teste-usb(?:\.epub)?"/)) break;
    if (!tapNode(xml, /text="(?:Downloads|Download|Transferências|Descargas)"/))
      tapNode(xml, /content-desc="(?:Show roots|Mostrar raízes|Mostrar locais|Open navigation drawer|Abrir gaveta de navegação)"/);
    await delay(800);
  }
  await page.locator(".book").filter({ hasText: title }).waitFor({ timeout: 20000 });
}
async function bookId(page) {
  const books = await invoke(page, "list_books");
  return (Array.isArray(books) ? books : books.books).find(b => b.title === title)?.id;
}
async function settled(page) {
  await page.waitForFunction(() => /Página \d+ de \d+/.test(document.querySelector(".reader-page-canvas")?.getAttribute("aria-label") || "")
    && !document.querySelector(".reader-opening"), null, { timeout: 90000 });
  await delay(1000);
}
// The page on screen: number shown, engine spread, its text and its XPointer,
// and where the saved position falls.
async function state(page, id) {
  return page.evaluate(async id => {
    const inv = window.__TAURI_INTERNALS__.invoke;
    const prefs = JSON.parse(await inv("get_preferences", {}) || "{}");
    const columns = prefs.spread === "always" ? 2 : 1;
    const [, ui, total] = document.querySelector(".reader-page-canvas").getAttribute("aria-label").match(/Página (\d+) de (\d+)/).map(Number);
    const spread = Math.floor((ui - 1) / columns);
    const text = (await inv("era_page_text", { bookId: id, page: spread })).text.join("").replace(/\s+/g, " ").trim();
    const books = await inv("list_books", {});
    const saved = JSON.parse((Array.isArray(books) ? books : books.books).find(b => b.id === id).cfi || "{}");
    const savedPage = saved.xPath ? (await inv("era_pages_of", { bookId: id, xpaths: [saved.xPath] }))[0] : -1;
    return { ui, total, spread, text, xPath: saved.xPath, savedPage };
  }, id);
}
async function controls(page) {
  if (!(await page.locator(".reader-toolbar").isVisible())) { tap(W / 2); await delay(700); }
}
async function appearance(page, change) {
  await controls(page);
  await page.getByRole("button", { name: "Aparência" }).click();
  await page.locator(".reader-appearance[open]").waitFor();
  await change(page.locator(".reader-appearance"));
  await page.getByRole("button", { name: "Fechar aparência" }).click();
  await settled(page);
}
async function choose(page, label, option) {
  await page.locator(".reader-appearance").getByRole("button", { name: label, exact: true }).click();
  await page.locator("dialog.app-picker[open]").getByRole("button", { name: option }).click();
  await page.waitForFunction(() => !document.querySelector("dialog.app-picker[open]"));
}
const anchored = s => s.savedPage === s.spread;

let original, page;
try {
  page = await connect();
  original = await invoke(page, "get_preferences");
  if (!await bookId(page)) await importBook(page);
  const id = await bookId(page);
  await page.locator(".book").filter({ hasText: title }).click();
  await settled(page);

  await appearance(page, () => choose(page, "Layout", "Uma página"));
  let s = await state(page, id);
  shot("01-uma-pagina");
  check(anchored(s), `uma página: ${s.ui}/${s.total}, posição salva na página da tela`);

  for (const [name, act, step] of [
    ["toque na borda direita", () => tap(W * 0.92), 1], ["toque na borda direita", () => tap(W * 0.92), 1],
    ["toque na borda esquerda", () => tap(W * 0.08), -1], ["deslizar para a esquerda", () => swipe(W * 0.8, W * 0.2), 1],
    ["deslizar para a esquerda", () => swipe(W * 0.8, W * 0.2), 1], ["deslizar para a direita", () => swipe(W * 0.2, W * 0.8), -1],
  ]) {
    const before = s.ui;
    act(); await delay(1300);
    s = await state(page, id);
    check(s.ui - before === step, `${name}: ${before} -> ${s.ui}`);
  }
  shot("02-virar");

  const closed = s;
  await controls(page);
  await page.getByRole("button", { name: "Biblioteca", exact: true }).click();
  await page.getByRole("heading", { name: "Biblioteca", exact: true }).waitFor();
  await disconnect();
  adb("shell", "am", "force-stop", app);
  await delay(1000);
  page = await connect();
  await page.locator(".book").filter({ hasText: title }).click();
  await settled(page);
  s = await state(page, id);
  shot("03-reaberto");
  check(s.ui === closed.ui && s.text === closed.text, `reabrir após encerrar o app: ${closed.ui} -> ${s.ui}`);

  const before = s;
  await appearance(page, () => choose(page, "Fonte", "Sem serifa"));
  s = await state(page, id);
  check(s.xPath === before.xPath && anchored(s), `fonte Sem serifa: ${before.ui}/${before.total} -> ${s.ui}/${s.total}, mesmo trecho`);
  await appearance(page, async sheet => {
    for (let i = 0; i < 4; i++) { await sheet.getByRole("button", { name: "Aumentar tamanho da fonte" }).click(); await delay(200); }
    shot("04-aparencia");
  });
  s = await state(page, id);
  shot("05-fonte-tamanho");
  check(s.xPath === before.xPath && anchored(s), `tamanho +4 em sequência rápida: ${s.ui}/${s.total}, mesmo trecho`);
  await appearance(page, async sheet => {
    for (let i = 0; i < 4; i++) { await sheet.getByRole("button", { name: "Diminuir tamanho da fonte" }).click(); await delay(200); }
  });
  s = await state(page, id);
  check(s.ui === before.ui && s.xPath === before.xPath, `tamanho -4 (ida e volta): ${before.ui}/${before.total} -> ${s.ui}/${s.total}`);

  const term = "Trecho 40 do capítulo 2";
  await controls(page);
  await page.getByRole("button", { name: "Pesquisar" }).click();
  await page.getByRole("searchbox", { name: "Texto a pesquisar" }).fill(term);
  await page.getByRole("button", { name: "Buscar", exact: true }).click();
  await page.locator(".reader-search [role=status]").filter({ hasText: /resultado/ }).waitFor({ timeout: 30000 });
  const found = await page.locator(".reader-search [role=status]").innerText();
  const highlighted = await page.locator(".reader-marks *").count();
  shot("06-busca");
  await page.locator(".reader-search li button").first().click();
  await delay(1500);
  s = await state(page, id);
  shot("07-resultado-busca");
  check(s.text.includes(term) && highlighted > 0, `busca "${term}": ${found}, destaque=${highlighted > 0}, abriu a página ${s.ui}`);

  if (await page.locator(".reader-toolbar").isVisible()) { tap(W / 2); await delay(600); }
  adb("shell", "input", "swipe", String(Math.round(W * 0.39)), String(Math.round(H * 0.375)), String(Math.round(W * 0.39)), String(Math.round(H * 0.375)), "1100");
  await delay(1000);
  const menu = page.locator(".reader-selection");
  const quote = await menu.isVisible() ? await menu.locator("blockquote").innerText() : "";
  shot("08-selecao");
  check(quote.length > 0, `toque longo selecionou "${quote}"`);
  if (quote) {
    await page.getByRole("button", { name: "Marcar em amarelo" }).click();
    await page.locator(".reader-notice").filter({ hasText: "Citação salva" }).waitFor({ timeout: 10000 });
    await delay(700);
    shot("09-citacao-salva");
    await controls(page);
    await page.getByRole("button", { name: "Conteúdo do livro" }).click();
    await page.getByRole("tab", { name: "Citações" }).click().catch(() => page.getByRole("button", { name: "Citações" }).click());
    await delay(600);
    const listed = await page.locator(".reader-saved-items").innerText().catch(() => "");
    shot("10-indice-citacoes");
    check(listed.includes(quote), "citação salva e listada no índice");
    await page.getByRole("button", { name: "Voltar ao livro" }).click();
    await delay(600);
  }

  const single = await state(page, id);
  await appearance(page, () => choose(page, "Layout", "Duas páginas"));
  s = await state(page, id);
  shot("11-duas-paginas");
  check(s.total === 2 * Math.ceil(s.total / 2) && s.xPath === single.xPath && anchored(s), `duas páginas: ${single.ui}/${single.total} -> ${s.ui}/${s.total}, mesmo trecho`);
} finally {
  if (page) {
    if (original !== undefined) await invoke(page, "set_preferences", { json: original }).catch(() => undefined);
    const id = await bookId(page).catch(() => undefined);
    if (id) await invoke(page, "delete_book", { id }).catch(() => undefined);
  }
  await disconnect();
  adb("shell", "rm", "-f", "/sdcard/Download/" + file, "/sdcard/ui.xml");
  adb("shell", "am", "force-stop", app);
  console.log("Capturas em " + out);
}
assert.ok(results.length && results.every(line => line.startsWith("OK")), "Há verificações com falha.");
