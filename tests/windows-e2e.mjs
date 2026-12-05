import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { makeEpub } from './fixture.mjs'

if (process.platform !== 'win32') throw new Error('Este ensaio requer Windows e o runtime WebView2.')
const testId = 'br.com.leitorepub.test.' + randomUUID()
const data = resolve(process.env.LOCALAPPDATA, testId)
const work = await mkdtemp(join(tmpdir(), 'leitor-e2e-'))
const profile = join(work, 'webview')
const binary = join(work, 'leitor-epub.exe')
let child, browser, db

async function until(check, description, timeout = 30000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  throw new Error('Tempo esgotado: ' + description)
}

async function launch() {
  const portFile = join(profile, 'DevToolsActivePort')
  if (existsSync(portFile)) await rm(portFile)
  child = spawn(binary, [], {
    windowsHide: true,
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0' },
    stdio: 'inherit',
  })
  const port = await until(async () => {
    if (child.exitCode !== null) throw new Error('Aplicativo encerrou: ' + child.exitCode)
    if (existsSync(portFile)) return (await readFile(portFile, 'utf8')).split(/\r?\n/)[0]
  }, 'inicialização de WebView2')
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port)
  const page = await until(() => browser.contexts().flatMap(c => c.pages()).find(p => /tauri\.localhost/.test(p.url())), 'frontend embarcado')
  page.on('pageerror', error => console.error('WebView2:', error.message))
  page.setDefaultTimeout(12000)
  await page.getByRole('heading', { name: 'Biblioteca', exact: true }).waitFor()
  assert.ok(existsSync(join(data, 'library.sqlite3')), 'O identificador de teste deve isolar a base SQLite')
  return page
}

async function stop() {
  if (browser) {
    await browser.close().catch(() => {})
    browser = undefined
  }
  if (child && child.exitCode === null && child.signalCode === null) {
    // Closing the process also exercises SQLite durability across termination.
    const ended = once(child, 'exit')
    child.kill()
    await ended
  }
  child = undefined
}

try {
  assert.ok(!existsSync(data), 'Cada ensaio usa um diretório de biblioteca novo')
  const result = spawnSync('cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--features', 'tauri/custom-protocol'], {
    env: { ...process.env, TAURI_CONFIG: JSON.stringify({ identifier: testId }) }, stdio: 'inherit',
  })
  assert.equal(result.status, 0, 'Compilação nativa com frontend embarcado')
  await copyFile(join(process.env.CARGO_TARGET_DIR || 'src-tauri/target', 'debug/leitor-epub.exe'), binary)
  const original = await makeEpub(3)
  const file = join(work, 'travessias.epub')
  await writeFile(file, original)
  const digest = createHash('sha256').update(original).digest('hex')
  let page = await launch()
  db = new DatabaseSync(join(data, 'library.sqlite3'), { readOnly: true })
  const sqliteCfi = () => db.prepare('SELECT cfi FROM positions WHERE book_id=?').get(digest)?.cfi
  async function pickBook() {
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Mais opções' }).click()
    await page.locator('#library-import').getByRole('button', { name: 'Importar livro' }).click()
    await (await chooser).setFiles(file)
    await page.getByRole('status').filter({ hasText: 'Acervo atualizado.' }).waitFor()
    assert.equal(await page.getByRole('status').textContent(), 'Acervo atualizado.')
  }
  await pickBook()
  await page.getByRole('button', { name: 'Opções de Travessias 3' }).click()
  await page.getByRole('button', { name: 'Editar metadados' }).click()
  await page.getByLabel('Título', { exact: true }).fill('Travessias revisadas')
  await page.getByLabel('Autor', { exact: true }).fill('Autoria revisada')
  await page.getByRole('button', { name: 'Salvar', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await pickBook()
  const book = () => page.getByRole('button', { name: 'Travessias revisadas Autoria revisada' })
  assert.equal(await book().count(), 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM books').get().n, 1)
  assert.deepEqual(await readdir(join(data, 'books')), [digest + '.epub'])
  assert.deepEqual(await readFile(join(data, 'books', digest + '.epub')), original)
  await book().click()
  const progress = () => page.getByRole('progressbar', { name: 'Progresso no livro' })
  await progress().waitFor()
  const first = await until(sqliteCfi, 'CFI inicial no SQLite')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Próxima página' }).click()
  const second = await until(() => sqliteCfi() !== first && sqliteCfi(), 'CFI da página seguinte')
  assert.match(second, /^epubcfi\(/)
  await until(async () => (await progress().getAttribute('value')) === '2', 'segunda página no leitor')
  const total = await progress().getAttribute('max')
  await page.getByRole('button', { name: 'Biblioteca', exact: true }).click()
  await book().waitFor()
  const version = browser.version()
  await stop()
  page = await launch()
  await book().click()
  await progress().waitFor()
  assert.equal(await progress().getAttribute('value'), '2')
  assert.equal(await progress().getAttribute('max'), total)
  assert.equal(sqliteCfi(), second)
  console.log('WebView2 ' + version + ': importação pelo input, edição, deduplicação física, integridade dos bytes e retomada do aplicativo na página 2/' + total + ' aprovadas.')
} finally {
  db?.close()
  await stop()
  if (dirname(data) === resolve(process.env.LOCALAPPDATA) && basename(data) === testId) {
    await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
  if (dirname(work) === resolve(tmpdir()) && basename(work).startsWith('leitor-e2e-')) {
    await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
}

