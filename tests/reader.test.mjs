import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { makeEpub } from './fixture.mjs'

let server, browser, url
before(async () => {
  server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' })
  await server.listen()
  url = server.resolvedUrls.local[0] + 'tests/harness.html'
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' })
})
after(async () => {
  await browser?.close()
  await server?.close()
})

async function tapPage(page, fraction = .5) {
  await page.locator('.reader-opening').waitFor({ state: 'hidden' })
  const area = await page.locator('.reader-page').boundingBox()
  await page.mouse.click(area.x + area.width * fraction, area.y + area.height * .47)
}

for (const version of [2, 3]) {
  test(`EPUB ${version} abre, pagina, seleciona texto e restaura CFI`, async t => {
    const context = await browser.newContext({ viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce', hasTouch: true })
    t.after(() => context.close())
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const fixture = { name: `travessias-${version}.epub`, mimeType: 'application/epub+zip', buffer: await makeEpub(version) }
    await page.goto(url)
    const open = () => page.locator('input[type=file]').setInputFiles(fixture)
    await open()
    const frame = page.frameLocator('.reader-host iframe').first()
    await frame.getByRole('heading', { name: 'Primeira travessia' }).waitFor({ state: 'attached' })
    const sandbox = await page.locator('.reader-host iframe').first().getAttribute('sandbox')
    assert.notEqual(sandbox, null)
    assert.ok(!sandbox.split(/\s+/).includes('allow-scripts'))
    const p = frame.locator('p').first()
    const selected = await p.evaluate(node => {
      const range = node.ownerDocument.createRange()
      range.selectNodeContents(node)
      const selection = node.ownerDocument.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      return selection.toString()
    })
    assert.match(selected, /Trecho 1 do capítulo 1/)
    await p.evaluate(node => node.ownerDocument.getSelection().removeAllRanges())
    await page.waitForFunction(key => localStorage.getItem(key)?.startsWith('epubcfi('), fixture.name)
    const readCfi = () => page.evaluate(key => localStorage.getItem(key), fixture.name)
    const first = await readCfi()
    assert.equal(await page.locator('.reader-toolbar').isVisible(), false)
    await tapPage(page, .88)
    await page.waitForFunction(([key, previous]) => localStorage.getItem(key) !== previous, [fixture.name, first])
    const second = await readCfi()
    await tapPage(page)
    await page.getByRole('button', { name: 'Biblioteca', exact: true }).click()
    await page.reload()
    await open()
    await frame.locator('body').waitFor({ state: 'attached' })
    await page.waitForFunction(expected => document.documentElement.dataset.relocated === expected, second)
    await tapPage(page, .12)
    await page.waitForFunction(([key, expected]) => localStorage.getItem(key) === expected, [fixture.name, first])
    const area = await page.locator('.reader-page').boundingBox()
    const touch = await context.newCDPSession(page)
    const y = area.y + area.height * .5
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: area.x + area.width * .75, y }] })
    for (const fraction of [.65, .55, .45, .35, .25]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: area.x + area.width * fraction, y }] })
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForFunction(([key, expected]) => localStorage.getItem(key) === expected, [fixture.name, second])
    assert.deepEqual(errors, [])
  })
}

test('Aparência muda o conteúdo e a pesquisa alcança o terceiro capítulo', async t => {
  const context = await browser.newContext({ viewport: { width: 1000, height: 760 } })
  t.after(() => context.close())
  const page = await context.newPage()
  await page.goto(url)
  await page.locator('input[type=file]').setInputFiles({
    name: 'aparencia.epub', mimeType: 'application/epub+zip', buffer: await makeEpub(3),
  })
  const frame = page.frameLocator('.reader-host iframe').first()
  await frame.locator('body').waitFor({ state: 'attached' })
  const progress = page.getByRole('slider', { name: 'Progresso no livro' })
  await tapPage(page)
  await progress.waitFor()
  const originalTotal = Number(await progress.getAttribute('max'))
  const displayed = await page.locator('.reader-host').evaluate(host =>
    Math.round(host.querySelector('iframe').clientWidth / host.clientWidth))
  assert.ok(displayed > 1)
  assert.ok(originalTotal > displayed)
  await page.getByRole('button', { name: 'Aparência' }).click()
  const margins = page.getByRole('switch', { name: 'Margens laterais' })
  const surface = page.locator('.reader-page')
  const padding = await surface.evaluate(node => getComputedStyle(node).padding)
  await margins.click()
  assert.equal(await surface.evaluate(node => getComputedStyle(node).padding), '16px 0px')
  await margins.click()
  assert.equal(await surface.evaluate(node => getComputedStyle(node).padding), padding)
  await page.getByRole('button', { name: 'Fonte', exact: true }).click()
  await page.getByRole('button', { name: 'Monoespaçada' }).click()
  await page.getByRole('button', { name: 'Aumentar margem horizontal' }).click()
  assert.equal(await surface.evaluate(node => getComputedStyle(node).padding), '16px 17px')
  await page.getByRole('button', { name: 'Diminuir margem horizontal' }).click()
  const increase = page.getByRole('button', { name: 'Aumentar tamanho da fonte' })
  for (let i = 0; i < 6; i++) await increase.click()
  await page.waitForFunction(() => {
    const doc = document.querySelector('.reader-host iframe')?.contentDocument
    const paragraph = doc?.querySelector('p')
    return paragraph && doc.defaultView.getComputedStyle(paragraph).fontSize === '25px'
  })
  const style = await frame.locator('p').first().evaluate(node => {
    const paragraph = getComputedStyle(node)
    return [paragraph.fontFamily, paragraph.fontSize]
  })
  assert.deepEqual(style, ['monospace', '25px'])
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
  await page.getByRole('button', { name: 'Duas páginas' }).click()
  assert.equal(await page.getByRole('button', { name: 'Transição' }).count(), 0)
  await page.getByRole('button', { name: 'Fechar aparência' }).click()
  await page.waitForFunction(initial => Number(document.querySelector('.reader-page-slider')?.max) > initial, originalTotal)
  await page.getByRole('button', { name: 'Próxima página', exact: true }).click()
  await page.keyboard.press('Control+f')
  await page.getByRole('searchbox').fill('A chegada')
  await page.getByRole('searchbox').press('Enter')
  await page.getByText('1 resultado', { exact: true }).waitFor()
  await page.frameLocator('.reader-host iframe').last().getByRole('heading', { name: 'A chegada', includeHidden: true }).waitFor({ state: 'attached' })
  await page.locator('.reader-search li button').first().click()
  await page.getByRole('searchbox').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.reader-toolbar').isVisible(), false)
})

test('A barra mantém a página e o menu durante o arraste e só navega ao soltar', async t => {
  const context = await browser.newContext({ viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' })
  t.after(() => context.close())
  const page = await context.newPage()
  await page.goto(url)
  const name = 'arraste.epub'
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/epub+zip', buffer: await makeEpub(3) })
  await page.locator('.reader-fullscreen-count').waitFor()
  const saved = () => page.evaluate(key => localStorage.getItem(key), name)
  const initial = await saved()
  await tapPage(page)
  const slider = page.getByRole('slider', { name: 'Progresso no livro' })
  const { x, y, width, height } = await slider.boundingBox()
  const move = fraction => page.mouse.move(x + 12 + (width - 24) * fraction, y + height / 2)
  const chapter = heading => page.frameLocator('.reader-host iframe').first()
    .getByRole('heading', { name: heading, includeHidden: true }).waitFor({ state: 'attached' })
  await move(0)
  await page.mouse.down()
  await move(.95)
  await chapter('Primeira travessia')
  await move(.1)
  await chapter('Primeira travessia')
  await move(.5)
  await chapter('Primeira travessia')
  assert.equal(await saved(), initial)
  const destination = await slider.inputValue()
  await page.mouse.up()
  await page.waitForFunction(([key, cfi]) => localStorage.getItem(key) !== cfi, [name, initial])
  await chapter('Depois da ponte')
  await page.locator('[data-jumping]').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.reader-toolbar').isVisible(), true)
  assert.equal(await slider.inputValue(), destination)
})

for (const spread of ['none', 'always']) {
  test(`Contagem global confere com todas as viradas em layout ${spread}`, async t => {
    const context = await browser.newContext({ viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' })
    t.after(() => context.close())
    const page = await context.newPage()
    await page.goto(url)
    await page.locator('input[type=file]').setInputFiles({
      name: 'paginas.epub', mimeType: 'application/epub+zip', buffer: await makeEpub(3),
    })
    const progress = page.getByRole('slider', { name: 'Progresso no livro' })
    await page.locator('.reader-host iframe').first().waitFor()
    await tapPage(page)
    await progress.waitFor()
    if (spread === 'always') {
      await page.getByRole('button', { name: 'Aparência' }).click()
      await page.getByRole('button', { name: 'Layout', exact: true }).click()
      await page.getByRole('button', { name: 'Duas páginas' }).click()
      await page.getByRole('button', { name: 'Fechar aparência' }).click()
      await progress.waitFor()
    }
    const total = Number(await progress.getAttribute('max'))
    const next = page.getByRole('button', { name: 'Próxima página', exact: true })
    const stride = spread === 'always' ? 2 : 1
    if (spread === 'none') {
      await progress.press('End')
      await page.frameLocator('.reader-host iframe').last().getByRole('heading', { name: 'A chegada', includeHidden: true }).waitFor({ state: 'attached' })
      await page.waitForFunction(() => document.querySelector('.reader-page-slider').value === document.querySelector('.reader-page-slider').max)
      await page.locator('[data-jumping]').waitFor({ state: 'detached' })
      await progress.fill('1')
      await page.frameLocator('.reader-host iframe').first().getByRole('heading', { name: 'Primeira travessia', includeHidden: true }).waitFor({ state: 'attached' })
      await page.locator('[data-jumping]').waitFor({ state: 'detached' })
      await progress.press('ArrowRight')
      await page.waitForFunction(() => document.querySelector('.reader-page-number')?.textContent?.startsWith('Página 2 /'))
      await page.getByRole('button', { name: 'Conteúdo do livro' }).click()
      await page.getByRole('button', { name: 'Depois da ponte' }).click()
      await page.locator('.reader-opening').waitFor({ state: 'hidden' })
      await page.frameLocator('.reader-host iframe').last().getByRole('heading', { name: 'Depois da ponte', includeHidden: true }).waitFor({ state: 'attached' })
      await page.locator('[data-jumping]').waitFor({ state: 'detached' })
      await progress.fill('1')
      await page.frameLocator('.reader-host iframe').first().getByRole('heading', { name: 'Primeira travessia', includeHidden: true }).waitFor({ state: 'attached' })
    }
    let current = Number(await progress.inputValue())
    assert.equal(current, 1)
    let turns = 0
    while (await next.isEnabled()) {
      await next.click()
      await page.waitForFunction(previous => Number(document.querySelector('.reader-page-slider')?.value) > previous, current)
      const newPage = Number(await progress.inputValue())
      assert.ok(newPage - current <= stride)
      current = newPage
      assert.ok(++turns < total)
    }
    assert.ok(current <= total && current + stride > total)
    assert.equal(await progress.getAttribute('max'), String(total))
  })
}

for (const [width, height, density] of [[320, 568, 2], [397, 800, 2.625], [430, 932, 3], [800, 430, 2.75], [768, 1024, 1.5]]) {
  test(`Virada entre capítulos em ${width} × ${height} com densidade ${density}`, async t => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, deviceScaleFactor: density })
    t.after(() => context.close())
    const page = await context.newPage()
    await page.goto(url)
    const name = 'fronteira.epub'
    const book = { name, mimeType: 'application/epub+zip', buffer: await makeEpub(3) }
    // Start at chapter two before the global page map is available.
    await page.evaluate(key => localStorage.setItem(key, 'epubcfi(/6/4[ch1]!/4/2/1:0)'), name)
    await page.locator('input[type=file]').setInputFiles(book)
    await page.locator('.reader-shell').waitFor()
    await page.locator('.reader-opening').waitFor({ state: 'hidden' })
    const touch = await context.newCDPSession(page)
    const sectionOf = selector => page.locator(selector + ' iframe').first().evaluate(f => f.contentDocument.documentElement.dataset.folioSection)
    assert.equal(await sectionOf('.reader-host'), '1')
    for (const forward of [false, true]) {
      const expected = forward ? '1' : '0'
      const side = '.reader-preview-' + (forward ? 'right' : 'left')
      await page.waitForFunction(([side, section]) => {
        const f = document.querySelector(side + ' iframe')
        return f?.dataset.previewReady === 'true' && f.contentDocument.documentElement.dataset.folioSection === section
      }, [side, expected])
      const start = Math.round(width * (forward ? .78 : .22))
      const y = Math.round(height * .44)
      const sign = forward ? -1 : 1
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start, y }] })
      for (const delta of [28, 65, 95]) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start + sign * delta, y }] })
      }
      await page.locator('.reader-preview-deck[data-revealing]').waitFor()
      const incoming = await page.locator('[data-turn-role=incoming] iframe').elementHandle()
      assert.equal(await incoming.evaluate(f => f.contentDocument.documentElement.dataset.folioSection), expected)
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start + sign * 140, y }] })
      assert.ok(await incoming.evaluate(f => f === document.querySelector('[data-turn-role=incoming] iframe')))
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForFunction(section => document.querySelector('.reader-host iframe')?.contentDocument?.documentElement?.dataset.folioSection === section, expected)
      await page.locator('.reader-preview-deck[data-revealing]').waitFor({ state: 'detached' })
      const offset = await page.locator('.reader-host .epub-container').evaluate((el, forward) =>
        forward ? el.scrollLeft : el.scrollWidth - el.clientWidth - el.scrollLeft, forward)
      assert.ok(Math.abs(offset) <= 1, 'A virada deve abrir a primeira ou a última página do capítulo')
    }
  })
}
