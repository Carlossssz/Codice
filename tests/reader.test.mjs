// Browser tests of the reader with the real EraEPUB engine behind a test
// bridge (tests/era-bridge.mjs). Set CODICE_ERAEPUB to an engine built for
// this machine; without it the tests are skipped.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import JSZip from 'jszip'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { createBridge, engineAvailable, eraBridgePlugin } from './era-bridge.mjs'
import { makeEpub } from './fixture.mjs'

const skip = !engineAvailable() && 'CODICE_ERAEPUB não aponta para o motor compilado (veja engine/README.md)'
let server, browser, url, bridge
// The Aa button exists only on Android; on the PC, Aparência is a toolbar.
const android = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
before(async () => {
  if (skip) return
  bridge = createBridge()
  server = await createServer({ plugins: [eraBridgePlugin(bridge)], cacheDir: 'node_modules/.vite-reader', optimizeDeps: { entries: ['tests/harness.html'] }, server: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' })
  await server.listen()
  url = server.resolvedUrls.local[0] + 'tests/harness.html'
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' })
})
after(async () => {
  await browser?.close()
  await server?.close()
  await bridge?.close()
})

async function openBook(context, name, buffer) {
  // On Android the app always animates, and without a graphics card the page
  // curl takes seconds a turn: without WebGL pages turn at once.
  await context.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return kind === 'webgl' ? null : get.call(this, kind, ...rest) }
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url)
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/epub+zip', buffer })
  await opened(page)
  return { page, errors }
}

// The reader mounts after the harness uploads the book; wait for a painted page.
async function opened(page) {
  await page.locator('.reader-page-canvas[aria-label]').first().waitFor({ state: 'attached', timeout: 20000 })
  await page.locator('.reader-opening').waitFor({ state: 'hidden', timeout: 20000 })
}

// The page count changes a moment before the turn is over, and a key pressed
// in between is ignored: wait until the reader takes the next one.
const free = page => page.waitForFunction(() => document.querySelector('.reader-footer [aria-label="Próxima página"]')?.disabled === false)

async function tapPage(page, fraction = .5, height = .47) {
  await opened(page)
  const area = await page.locator('.reader-page').boundingBox()
  await page.mouse.click(area.x + area.width * fraction, area.y + area.height * height)
}

const saved = (page, key) => page.evaluate(name => JSON.parse(localStorage.getItem(name) ?? 'null'), key)
const count = page => page.locator('.reader-fullscreen-count').textContent()

for (const version of [2, 3]) {
  test(`EPUB ${version} abre, vira páginas e restaura a posição pelo XPointer`, { skip }, async t => {
    const context = await browser.newContext({ locale: 'pt-BR', viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce', hasTouch: true })
    t.after(() => context.close())
    const name = `travessias-${version}.epub`
    const { page, errors } = await openBook(context, name, await makeEpub(version))
    await page.waitForFunction(key => localStorage.getItem(key), name)
    const first = await saved(page, name)
    assert.equal(first.version, 2)
    assert.match(first.xPath, /^\/body\/DocFragment\[1\]/)
    assert.equal(first.page, 0)
    assert.equal(await page.locator('.reader-toolbar').isVisible(), false)
    await tapPage(page, .88)
    await page.waitForFunction(([key, previous]) => localStorage.getItem(key) !== previous, [name, JSON.stringify(first)])
    const second = await saved(page, name)
    assert.equal(second.page, 1)
    assert.equal(await count(page), `2 / ${second.pagesCount}`)
    await page.reload()
    await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/epub+zip', buffer: await makeEpub(version) })
    await page.waitForFunction(text => document.querySelector('.reader-fullscreen-count')?.textContent === text, `2 / ${second.pagesCount}`)
    await tapPage(page, .12)
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).page === 0, name)
    // A swipe turns the page as a tap on the edge does.
    const area = await page.locator('.reader-page').boundingBox()
    const touch = await context.newCDPSession(page)
    const y = area.y + area.height * .5
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: area.x + area.width * .75, y }] })
    for (const fraction of [.65, .55, .45, .35, .25]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: area.x + area.width * fraction, y }] })
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).page === 1, name)
    assert.deepEqual(errors, [])
  })
}

test('A aparência pagina de novo sem perder o trecho, e a pesquisa alcança o terceiro capítulo', { skip }, async t => {
  const context = await browser.newContext({ userAgent: android, locale: 'pt-BR', viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' })
  t.after(() => context.close())
  const name = 'aparencia.epub'
  const { page, errors } = await openBook(context, name, await makeEpub(3))
  for (let i = 0; i < 4; i++) {
    const before = await page.evaluate(key => localStorage.getItem(key), name)
    await free(page)
    await tapPage(page, .9)
    await page.waitForFunction(([key, value]) => localStorage.getItem(key) !== value, [name, before])
  }
  const original = await saved(page, name)
  await tapPage(page)
  await page.getByRole('button', { name: 'Aparência' }).click()
  const surface = page.locator('.reader-page')
  const padding = await surface.evaluate(node => getComputedStyle(node).padding)
  const margins = page.getByRole('switch', { name: 'Margens laterais' })
  await margins.click()
  assert.equal(await surface.evaluate(node => getComputedStyle(node).padding), '16px 0px')
  await margins.click()
  assert.equal(await surface.evaluate(node => getComputedStyle(node).padding), padding)
  assert.equal(await page.getByRole('group', { name: 'Espaço entre letras' }).count(), 0)
  const increase = page.getByRole('button', { name: 'Aumentar tamanho da fonte' })
  for (let i = 0; i < 6; i++) await increase.click()
  await page.getByRole('button', { name: 'Fechar aparência' }).click()
  await page.waitForFunction(([key, pages]) => JSON.parse(localStorage.getItem(key)).pagesCount > pages, [name, original.pagesCount])
  const larger = await saved(page, name)
  assert.notEqual(larger.configHash, original.configHash)
  // The page now starts at or just before the text that opened the old one.
  assert.ok(larger.page >= original.page, `${larger.page} < ${original.page}`)
  assert.ok(Math.abs(larger.ratio - original.ratio) < .05)
  await page.keyboard.press('Control+f')
  await page.getByRole('searchbox').fill('A chegada')
  await page.getByRole('searchbox').press('Enter')
  await page.getByText('1 resultado', { exact: true }).waitFor()
  await page.locator('.reader-search li button').first().click()
  await page.getByRole('searchbox').waitFor({ state: 'hidden' })
  const found = await saved(page, name)
  assert.ok(found.ratio > .6, String(found.ratio))
  assert.equal(await page.locator('.reader-toolbar').isVisible(), false)
  assert.deepEqual(errors, [])
})

test('A barra mantém a página durante o arraste e só navega ao soltar', { skip }, async t => {
  const context = await browser.newContext({ locale: 'pt-BR', viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' })
  t.after(() => context.close())
  const name = 'arraste.epub'
  const { page } = await openBook(context, name, await makeEpub(3))
  await page.waitForFunction(key => localStorage.getItem(key), name)
  const initial = await page.evaluate(key => localStorage.getItem(key), name)
  await tapPage(page)
  const slider = page.getByRole('slider', { name: 'Progresso no livro' })
  const { x, y, width, height } = await slider.boundingBox()
  const move = fraction => page.mouse.move(x + 12 + (width - 24) * fraction, y + height / 2)
  await move(0)
  await page.mouse.down()
  for (const fraction of [.95, .1, .5]) await move(fraction)
  assert.equal(await page.evaluate(key => localStorage.getItem(key), name), initial)
  const destination = Number(await slider.inputValue())
  await page.mouse.up()
  await page.waitForFunction(([key, value]) => localStorage.getItem(key) !== value, [name, initial])
  await page.locator('[data-jumping]').waitFor({ state: 'detached' })
  assert.equal((await saved(page, name)).page, destination - 1)
  assert.equal(await page.locator('.reader-toolbar').isVisible(), true)
})

test('Um toque longo seleciona a palavra e a citação fica marcada na página', { skip }, async t => {
  const context = await browser.newContext({ locale: 'pt-BR', viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' })
  t.after(() => context.close())
  const { page, errors } = await openBook(context, 'citacao.epub', await makeEpub(3))
  const area = await page.locator('.reader-host').boundingBox()
  await page.mouse.move(area.x + area.width * .3, area.y + area.height * .3)
  await page.mouse.down()
  await page.waitForTimeout(650)
  await page.mouse.move(area.x + area.width * .7, area.y + area.height * .35, { steps: 4 })
  await page.mouse.up()
  const menu = page.getByRole('region', { name: 'Texto selecionado' })
  await menu.waitFor()
  // The menu shows the first word at once and follows the drag.
  await page.waitForFunction(() => document.querySelector('.reader-selection blockquote')?.textContent.trim().includes(' '))
  const quote = (await menu.locator('blockquote').textContent()).trim()
  await page.getByRole('button', { name: 'Marcar em amarelo' }).click()
  await page.getByText('Citação salva').waitFor()
  await menu.waitFor({ state: 'detached' })
  await page.locator('.reader-host .reader-marks span').first().waitFor()
  await tapPage(page)
  await page.getByRole('button', { name: 'Conteúdo do livro' }).click()
  await page.getByRole('button', { name: 'Citações' }).click()
  await page.locator('.reader-saved-items').getByText(quote).waitFor()
  assert.deepEqual(errors, [])
})

for (const spread of ['none', 'always']) {
  test(`A contagem confere com todas as viradas em layout ${spread}`, { skip }, async t => {
    const context = await browser.newContext({ userAgent: android, locale: 'pt-BR', viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' })
    t.after(() => context.close())
    const name = `contagem-${spread}.epub`
    const { page, errors } = await openBook(context, name, await makeEpub(2))
    if (spread === 'always') {
      await page.waitForFunction(key => localStorage.getItem(key), name)
      const single = await saved(page, name)
      await tapPage(page)
      await page.getByRole('button', { name: 'Aparência' }).click()
      // From the scroll, two pages go back to turning sideways.
      const reading = page.getByRole('button', { name: 'Leitura', exact: true })
      await reading.click()
      await page.getByRole('button', { name: 'Rolar para baixo' }).click()
      await page.locator('.reader-scroll').waitFor()
      await page.getByRole('button', { name: 'Layout', exact: true }).click()
      await page.getByRole('button', { name: 'Duas páginas' }).click()
      await reading.getByText('Virar para o lado').waitFor()
      await page.getByRole('button', { name: 'Fechar aparência' }).click()
      // Two columns are a new pagination; wait until it is in place.
      await page.waitForFunction(([key, hash]) => JSON.parse(localStorage.getItem(key)).configHash !== hash, [name, single.configHash])
      await tapPage(page)
    }
    const step = spread === 'always' ? 2 : 1
    await page.waitForFunction(() => /^1 \/ \d+$/.test(document.querySelector('.reader-fullscreen-count')?.textContent ?? ''))
    const total = Number((await count(page)).split('/')[1])
    let turns = 0
    for (let shown = 1; shown + step <= total; shown += step) {
      await free(page)
      await page.keyboard.press('ArrowRight')
      await page.waitForFunction(text => document.querySelector('.reader-fullscreen-count')?.textContent === text, `${shown + step} / ${total}`)
      turns++
    }
    assert.equal(turns, Math.ceil(total / step) - 1)
    assert.deepEqual(errors, [])
  })
}

test('No Windows as barras só abrem com clique, e a página única e a rolagem ficam no centro', { skip }, async t => {
  const context = await browser.newContext({ locale: 'pt-BR', viewport: { width: 1600, height: 900 }, reducedMotion: 'reduce' })
  t.after(() => context.close())
  const { page, errors } = await openBook(context, 'janela.epub', await makeEpub(3))
  const box = async selector => { const { x, width } = await page.locator(selector).first().boundingBox(); return [x, width] }
  const settles = (selector, expected) => page.waitForFunction(([css, x, width]) => {
    const at = document.querySelector(css)?.getBoundingClientRect()
    return at && at.x === x && at.width === width
  }, [selector, ...expected], { timeout: 5000 })
  await page.locator('.reader-fullscreen-count').waitFor()
  // A page of 720 px in the middle, 25 px of margin on each side.
  assert.deepEqual(await box('.reader-host'), [465, 670])
  for (const y of [400, 60, 5, 700, 895]) await page.mouse.move(800, y)
  await page.waitForTimeout(200)
  assert.equal(await page.locator('.reader-toolbar').isVisible(), false)
  await tapPage(page)
  await page.locator('.reader-toolbar').waitFor()
  // The settings are on the top bar, not on the book's bar.
  assert.equal(await page.locator('.reader-toolbar').getByRole('button', { name: 'Configurações' }).count(), 0)
  await page.locator('.ribbon').getByRole('button', { name: 'Configurações' }).click()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.settings), 'open')
  await page.getByRole('button', { name: 'Margens', exact: true }).click()
  const margin = page.getByRole('textbox', { name: 'Margem horizontal' })
  await margin.fill('150')
  await margin.press('Enter')
  await settles('.reader-host', [590, 420])
  // Any size is taken, as long as some text still fits.
  await margin.fill('9999')
  await margin.press('Enter')
  await settles('.reader-host', [720, 160])
  await margin.fill('25')
  await margin.press('Enter')
  await settles('.reader-host', [465, 670])
  // The side margins are a switch in the menu, which stays open.
  const sides = page.getByRole('menuitemcheckbox', { name: 'Margens laterais' })
  await sides.click()
  await settles('.reader-host', [440, 720])
  assert.equal(await sides.getAttribute('aria-checked'), 'false')
  await sides.click()
  await settles('.reader-host', [465, 670])
  const layout = async name => {
    await page.locator('.ribbon-menu-button[aria-label="Página"]').click()
    await page.getByRole('menuitemcheckbox', { name }).click()
  }
  await layout('Duas páginas')
  await settles('.reader-host', [25, 1550])
  await layout('Rolar para baixo')
  await settles('.reader-scroll-page', [465, 670])
  await page.locator('.reader-opening').waitFor({ state: 'hidden' })
  // Two pages leave the scroll and turn sideways.
  await layout('Duas páginas')
  await settles('.reader-host', [25, 1550])
  await page.locator('.reader-scroll').waitFor({ state: 'detached', timeout: 5000 })
  await page.locator('.ribbon-menu-button[aria-label="Página"]').click()
  assert.equal(await page.getByRole('menuitemcheckbox', { name: 'Virar para o lado' }).getAttribute('aria-checked'), 'true')
  await page.keyboard.press('Escape')
  await layout('Rolar para baixo')
  await settles('.reader-scroll-page', [465, 670])
  await page.locator('.reader-opening').waitFor({ state: 'hidden' })
  // The wheel also scrolls with the mouse beside the page.
  await page.mouse.move(100, 500)
  await page.mouse.wheel(0, 500)
  await page.waitForFunction(() => document.querySelector('.reader-scroll').scrollTop > 100)
  // A small window is filled, not split in half.
  await page.setViewportSize({ width: 600, height: 800 })
  await settles('.reader-scroll-page', [25, 550])
  assert.deepEqual(errors, [])
})

test('A fonte escolhida vale também num livro com fonte embutida', { skip }, async t => {
  const plain = await makeEpub(3)
  const zip = await JSZip.loadAsync(plain)
  zip.file('OPS/book.ttf', readFileSync(new URL('../src-tauri/fonts/Gelasio-BoldItalic.ttf', import.meta.url)))
  zip.file('OPS/book.css', '@font-face { font-family: "Do Livro"; src: url(book.ttf) } .corpo { font-family: "Do Livro"; }')
  const opf = await zip.file('OPS/book.opf').async('string')
  zip.file('OPS/book.opf', opf.replace('<manifest>', '<manifest><item id="css" href="book.css" media-type="text/css"/><item id="ttf" href="book.ttf" media-type="application/x-font-ttf"/>'))
  for (const i of [0, 1, 2]) {
    const chapter = await zip.file(`OPS/ch${i}.xhtml`).async('string')
    zip.file(`OPS/ch${i}.xhtml`, chapter.replace('</head>', '<link rel="stylesheet" type="text/css" href="book.css"/></head>').replaceAll('<p>', '<p class="corpo">'))
  }
  const engine = createBridge()
  t.after(() => engine.close())
  engine.addBook('sem', plain)
  engine.addBook('com', await zip.generateAsync({ type: 'nodebuffer' }))
  const layout = { width: 480, height: 620, fontSize: 16, interline: 100, family: 'serif', hyphenation: false, columns: 1, ink: '#000000', paper: '#ffffff', marginX: 20, marginY: 12, scroll: false }
  for (const align of ['original', 'left']) {
    const pages = []
    for (const bookId of ['sem', 'com']) {
      await engine.handle('era_open', { bookId, layout: { ...layout, align } })
      pages.push(await engine.handle('era_render', { page: 1 }))
    }
    assert.ok(pages[0].equals(pages[1]), align)
  }
})
