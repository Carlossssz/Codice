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
