// Browser tests of the reader with the real EraEPUB engine behind a test
// bridge (tests/era-bridge.mjs). Set CODICE_ERAEPUB to an engine built for
// this machine; without it the tests are skipped.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { createBridge, engineAvailable, eraBridgePlugin } from './era-bridge.mjs'
import { makeEpub } from './fixture.mjs'

const skip = !engineAvailable() && 'CODICE_ERAEPUB não aponta para o motor compilado (veja engine/README.md)'
let server, browser, url, bridge
before(async () => {
  if (skip) return
  bridge = createBridge()
  server = await createServer({ plugins: [eraBridgePlugin(bridge)], server: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' })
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
  const context = await browser.newContext({ locale: 'pt-BR', viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' })
  t.after(() => context.close())
  const name = 'aparencia.epub'
  const { page, errors } = await openBook(context, name, await makeEpub(3))
  for (let i = 0; i < 4; i++) {
    const before = await page.evaluate(key => localStorage.getItem(key), name)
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
  await page.locator('.reader-preview-center .reader-marks span').first().waitFor()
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
    const context = await browser.newContext({ locale: 'pt-BR', viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' })
    t.after(() => context.close())
    const name = `contagem-${spread}.epub`
    const { page, errors } = await openBook(context, name, await makeEpub(2))
    if (spread === 'always') {
      await page.waitForFunction(key => localStorage.getItem(key), name)
      const single = await saved(page, name)
      await tapPage(page)
      await page.getByRole('button', { name: 'Aparência' }).click()
      await page.getByRole('button', { name: 'Layout', exact: true }).click()
      await page.getByRole('button', { name: 'Duas páginas' }).click()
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
      await page.keyboard.press('ArrowRight')
      await page.waitForFunction(text => document.querySelector('.reader-fullscreen-count')?.textContent === text, `${shown + step} / ${total}`)
      turns++
    }
    assert.equal(turns, Math.ceil(total / step) - 1)
    assert.deepEqual(errors, [])
  })
}
