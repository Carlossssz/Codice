// Browser tests of the library's clicks, without the native app or an engine.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const android = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
let server, browser, url
before(async () => {
  server = await createServer({ cacheDir: 'node_modules/.vite-library', optimizeDeps: { entries: ['tests/library-harness.html'] }, server: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' })
  await server.listen()
  url = server.resolvedUrls.local[0] + 'tests/library-harness.html'
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' })
})
after(async () => {
  await browser?.close()
  await server?.close()
})

async function library(t, options) {
  const context = await browser.newContext({ locale: 'pt-BR', reducedMotion: 'reduce', ...options })
  t.after(() => context.close())
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  await page.goto(url)
  await page.locator('.books .book').first().waitFor()
  const opened = () => page.evaluate(() => document.documentElement.dataset.opened ?? '')
  const more = name => page.getByRole('button', { name: 'Opções de ' + name })
  return { page, opened, more, panel: page.locator('aside.book-panel'), full: page.locator('dialog.book-page[open]') }
}

test('No Windows um clique abre ou baixa, e os três pontinhos abrem o painel ou a tela toda', async t => {
  const { page, opened, more, panel, full } = await library(t, { viewport: { width: 1300, height: 800 } })
  await page.locator('.book', { hasText: 'Baixado' }).click()
  await page.locator('.book', { hasText: 'Na nuvem' }).click()
  assert.equal(await opened(), 'ab')
  assert.equal(await panel.count(), 0)

  await more('Baixado').click()
  await panel.waitFor()
  assert.equal(await full.count(), 0)
  // The dots stay with the panel open: another book's change it, the same close it.
  for (const name of ['Baixado', 'Na nuvem', 'Outro']) assert.equal(await more(name).isVisible(), true)
  await more('Outro').click()
  await page.getByRole('complementary', { name: 'Livro: Outro' }).waitFor()
  // A click on a book still opens it.
  await page.locator('.book', { hasText: 'Baixado' }).click()
  assert.equal(await opened(), 'aba')

  // A smaller window: the same book over everything; larger again: the panel.
  await page.setViewportSize({ width: 800, height: 700 })
  await full.waitFor()
  assert.equal(await panel.count(), 0)
  await page.setViewportSize({ width: 1300, height: 800 })
  await panel.waitFor()
  assert.equal(await full.count(), 0)

  // With a book open, the hidden library never puts a modal page over it.
  await page.evaluate(() => window.setReading(true))
  await page.setViewportSize({ width: 800, height: 700 })
  await panel.waitFor({ state: 'detached' })
  assert.equal(await full.count(), 0)
  await page.setViewportSize({ width: 1300, height: 800 })
  await page.evaluate(() => window.setReading(false))
  await more('Outro').click()
  await panel.waitFor({ state: 'detached' })
})

test('No Android o toque abre e os três pontinhos abrem a tela toda', async t => {
  const { page, opened, more, panel, full } = await library(t, { userAgent: android, viewport: { width: 400, height: 800 } })
  await page.locator('.book', { hasText: 'Baixado' }).click()
  assert.equal(await opened(), 'a')
  await more('Baixado').click()
  await full.waitFor()
  assert.equal(await panel.count(), 0)
})

test('No Android o app anima mesmo com as animações do aparelho desligadas', async t => {
  for (const [userAgent, still] of [[android, false], [undefined, true]]) {
    const { page } = await library(t, { userAgent, viewport: { width: 400, height: 800 } })
    const seen = await page.evaluate(async () => {
      const { reducedMotion } = await import('/src/platform.ts')
      const ring = Object.assign(document.createElement('i'), { className: 'import-ring-value' })
      ring.dataset.pending = ''
      document.body.append(ring)
      return { asked: matchMedia('(prefers-reduced-motion: reduce)').matches, still: reducedMotion(), animation: getComputedStyle(ring).animationName }
    })
    assert.deepEqual(seen, { asked: true, still, animation: still ? 'none' : 'import-spin' })
  }
})

test('Cada perfil avalia o livro com estrelas e comentário, e as avaliações dos outros aparecem', async t => {
  for (const options of [{ userAgent: android, viewport: { width: 400, height: 860 } }, { viewport: { width: 1300, height: 900 } }]) {
    const { page, more } = await library(t, options)
    const kept = () => page.evaluate(() => window.reviews.a.find(review => review.current))
    await more('Baixado').click()
    const section = page.getByRole('region', { name: 'Avaliações' })
    await section.getByText('O final é ótimo.').waitFor()
    assert.equal(await section.getByRole('img', { name: '5 estrelas' }).count(), 1)
    await section.getByText('Todos os perfis veem a sua avaliação.').scrollIntoViewIfNeeded()
    await section.getByRole('radio', { name: '4 estrelas' }).click()
    await section.getByRole('button', { name: 'Escrever comentário' }).click()
    await page.getByRole('textbox', { name: 'Comentário' }).fill('  Gostei muito.  ')

    await page.getByRole('button', { name: 'Salvar', exact: true }).click()
    await section.getByText('Gostei muito.').waitFor()
    assert.deepEqual(await kept().then(({ stars, comment }) => ({ stars, comment })), { stars: 4, comment: 'Gostei muito.' })
    await section.getByText('4,5 de média, 2 avaliações').waitFor()
    // Other stars keep the comment.
    await section.getByRole('radio', { name: '1 estrela', exact: true }).click()
    await section.getByRole('radio', { name: '1 estrela', exact: true, checked: true }).waitFor()
    await page.waitForFunction(() => window.reviews.a[0].stars === 1)
    assert.equal((await kept()).comment, 'Gostei muito.')
    // One that arrives with a sync shows at once.
    await page.evaluate(() => { window.reviews.a.push({ id: 'p', name: 'Pedro', stars: 3, comment: 'Chegou agora.', updatedAt: 3, current: false }); dispatchEvent(new Event('codice-reviews')) })
    await section.getByText('Chegou agora.').waitFor()
    await section.getByRole('button', { name: 'Remover avaliação' }).click()
    await page.getByRole('dialog', { name: 'Remover avaliação' }).getByRole('button', { name: 'Remover avaliação' }).click()
    await section.getByText('Toque numa estrela').waitFor()
    assert.equal(await kept(), undefined)
    assert.equal(await section.getByText('O final é ótimo.').count(), 1)
  }
})
