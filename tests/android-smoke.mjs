// Run against a disposable emulator with the debug APK already installed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import JSZip from "jszip";
import { makeEpub } from "./fixture.mjs";

const serial = process.argv[2] || "emulator-5554";
assert.match(serial, /^emulator-\d+$/);
const app = "br.com.leitorepub.app";
const adb = (...args) => execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8", timeout: 25000 }).trim();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const filename = "folio-" + randomUUID().slice(0, 8) + ".epub";
const title = filename.slice(0, -5);
const temp = await mkdtemp(join(tmpdir(), "folio-android-"));
const remote = "/sdcard/Download/" + filename;
let browser, port;
async function connect() {
  adb("shell", "am", "start", "-n", app + "/.MainActivity");
  for (let i = 0; i < 50; i++) {
    const pid = adb("shell", "pidof", app);
    const socket = "webview_devtools_remote_" + pid;
    if (adb("shell", "cat", "/proc/net/unix").includes(socket)) {
      port = adb("forward", "tcp:0", "localabstract:" + socket);
      browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
      const context = browser.contexts()[0];
      const page = context.pages()[0] || await context.waitForEvent("page");
      await page.getByRole("heading", {name:"Biblioteca", exact:true}).waitFor();
      return page;
    }
    await delay(300);
  }
  throw new Error("WebView do APK de depuração indisponível.");
}
async function disconnect() {
  if (browser) { await browser.close(); browser=undefined; }
  if (port) { adb("forward","--remove","tcp:"+port); port=undefined; }
}
function tapNode(xml, pattern) {
  const node = (xml.match(/<node\b[^>]+>/g) || []).find(n => pattern.test(n));
  const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  if (!bounds) return false;
  const [x1,y1,x2,y2] = bounds.slice(1).map(Number);
  adb("shell","input","tap", String((x1+x2)>>1),String((y1+y2)>>1)); return true;
}
async function importFromPicker(page) {
  await page.getByRole("button",{name:"Mais opções"}).click();
  await page.locator("#library-import").getByRole("button",{name:"Importar livro"}).click();
  for (let i=0;i<12;i++) {
    const xml=adb("shell","uiautomator","dump","/dev/tty");
    if(tapNode(xml,new RegExp('text="'+title+'(?:\\.epub)?"'))) break;
    if(!tapNode(xml,/text="(?:Downloads|Transferências|Descargas)"/)) {
      tapNode(xml,/content-desc="(?:Show roots|Mostrar raízes|Mostrar locais|Open navigation drawer|Abrir gaveta de navegação)"/);
    }
    await delay(300);
  }
  await page.locator(".book").filter({hasText:title}).waitFor({timeout:15000});
}
try {
  const zip=await JSZip.loadAsync(await makeEpub(3));
  const opf=await zip.file("OPS/book.opf").async("string");
  zip.file("OPS/book.opf",opf.replace("Travessias 3",title));
  await writeFile(join(temp,filename),await zip.generateAsync({type:"nodebuffer"}));
  adb("push",join(temp,filename),remote);
  adb("shell","am","broadcast","-a","android.intent.action.MEDIA_SCANNER_SCAN_FILE","-d","file://"+remote);
  let page=await connect();
  await importFromPicker(page);
  await importFromPicker(page);
  const book=page.locator(".book").filter({hasText:title});
  assert.equal(await book.count(),1);
  await book.click();
  await page.locator(".reader-host iframe").first().waitFor();
  const area = await page.locator(".reader-page").boundingBox();
  await page.mouse.click(area.x + area.width / 2, area.y + area.height / 2);
  const next=page.getByRole("button",{name:"Próxima página"});
  await next.click();
  await page.waitForFunction(()=>/Página 2\s*\//.test(document.querySelector(".reader-page-number")?.textContent || ""));
  await page.getByRole("button",{name:"Biblioteca",exact:true}).click();
  await page.getByRole("heading",{name:"Biblioteca", exact:true}).waitFor();
  await disconnect(); adb("shell","am","force-stop",app);
  page=await connect();
  await page.locator(".book").filter({hasText:title}).click();
  await page.waitForFunction(()=>/Página 2\s*\//.test(document.querySelector(".reader-page-number")?.textContent || ""));
  console.log("Android: importação pelo seletor, deduplicação, leitura e restauração após reiniciar passaram.");
} finally {
  await disconnect();
  adb("shell","rm","-f",remote);
  await rm(temp,{recursive:true,force:true});
}
