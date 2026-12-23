// Test bridge: runs the real EraEPUB engine for the browser harness and
// answers the same `era_*` commands as src-tauri/src/era. The harness sends
// Tauri invocations here instead of to the native app.
//
// Set CODICE_ERAEPUB to an engine built for this machine (see engine/README.md).
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

export const engineAvailable = () => !!process.env.CODICE_ERAEPUB && existsSync(process.env.CODICE_ERAEPUB)

const T = { WORDS: 2, INT: 3, FLOAT: 4, ARRAY: 5 }
const text = value => Buffer.concat([Buffer.from(value, 'utf8'), Buffer.from([0])])

function encode(cmd, args) {
  const parts = [Buffer.from([cmd | (args.length ? 0x80 : 0)])]
  args.forEach((arg, i) => {
    const next = i + 1 < args.length ? 0x80 : 0
    if (typeof arg === 'number') {
      const b = Buffer.alloc(5); b[0] = T.INT | next; b.writeUInt32LE(arg >>> 0, 1); parts.push(b)
    } else {
      const bytes = typeof arg === 'string' ? text(arg) : arg
      const b = Buffer.alloc(5); b[0] = T.ARRAY | next; b.writeUInt32LE(bytes.length, 1); parts.push(b, bytes)
    }
  })
  return Buffer.concat(parts)
}

/** Windows: a named pipe the engine opens as a file, as in process.rs. It has
 * the read, write and close of a file handle. */
async function namedPipe(name) {
  const server = createServer()
  const connected = new Promise(resolve => server.once('connection', resolve))
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(name, resolve) })
  let chunks = Buffer.alloc(0), ended = false, wake = () => undefined
  const socket = connected.then(it => {
    it.on('data', data => { chunks = chunks.length ? Buffer.concat([chunks, data]) : data; wake() })
    const end = () => { ended = true; wake() }
    it.on('end', end); it.on('close', end); it.on('error', end)
    return it
  })
  return {
    async read(out, at, length) {
      while (!chunks.length && !ended) await new Promise(resolve => { wake = resolve })
      const bytesRead = chunks.copy(out, at, 0, length)
      chunks = chunks.subarray(bytesRead)
      return { bytesRead }
    },
    async write(data) { (await socket).write(data) },
    async close() { void socket.then(it => it.destroy()); server.close() },
  }
}

class Engine {
  static async start(program, fonts) {
    const dir = mkdtempSync(join(tmpdir(), 'era-'))
    const windows = process.platform === 'win32'
    const place = windows ? '\\\\.\\pipe\\' + basename(dir) + '-' : dir + '/'
    const requests = place + 'requests', replies = place + 'replies'
    const pipes = windows && [await namedPipe(requests), await namedPipe(replies)]
    if (!windows) execFileSync('mkfifo', [requests, replies])
    const child = spawn(program, [requests, replies], { stdio: 'ignore', windowsHide: true })
    const engine = new Engine(dir, child)
    engine.replies = pipes ? pipes[1] : await open(replies, 'r')
    engine.requests = pipes ? pipes[0] : await open(requests, 'w')
    const [ready] = await engine.read()
    if (ready !== 1) throw new Error('Motor não ficou pronto.')
    await engine.call(18, fonts.flatMap((file, i) => [i, file]))
    return engine
  }
  constructor(dir, child) { this.dir = dir; this.child = child; this.queue = Promise.resolve() }
  async exact(n) {
    const out = Buffer.alloc(n)
    let at = 0
    while (at < n) {
      const { bytesRead } = await this.replies.read(out, at, n - at, null)
      if (!bytesRead) throw new Error('O motor de leitura foi interrompido.')
      at += bytesRead
    }
    return out
  }
  async read() {
    const [cmd, result] = await this.exact(2)
    const data = []
    let more = cmd & 0x80
    while (more) {
      const head = await this.exact(5)
      more = head[0] & 0x80
      const type = head[0] & 0x7f
      if (type === T.INT) data.push(head.readUInt32LE(1))
      else if (type === T.FLOAT) data.push(head.readFloatLE(1))
      else if (type === T.WORDS) data.push([head.readUInt16LE(1), head.readUInt16LE(3)])
      else data.push(await this.exact(head.readUInt32LE(1)))
    }
    return [cmd & 0x7f, result, data]
  }
  call(cmd, args = []) {
    const run = this.queue.then(async () => {
      await this.requests.write(encode(cmd, args))
      const [reply, result, data] = await this.read()
      if (reply !== cmd + 1) throw new Error('Resposta inesperada do motor.')
      if (result) throw new Error(`O motor recusou o pedido (código ${result}).`)
      return data
    })
    this.queue = run.catch(() => undefined)
    return run
  }
  async close() {
    try { await this.requests.write(encode(4, [])) } catch { /* already gone */ }
    this.child.kill()
    await this.requests?.close().catch(() => undefined)
    await this.replies?.close().catch(() => undefined)
    rmSync(this.dir, { recursive: true, force: true })
  }
}

const str = value => value.subarray(0, value.indexOf(0) < 0 ? value.length : value.indexOf(0)).toString('utf8')

function fontFiles() {
  const own = fileURLToPath(new URL('../src-tauri/fonts/', import.meta.url))
  const files = readdirSync(own).filter(f => f.endsWith('.ttf')).map(f => own + f)
  for (const sys of ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
    'C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/times.ttf']) {
    if (existsSync(sys)) files.push(sys)
  }
  return files
}
const faces = { 'Georgia, serif': 'Gelasio', ...(process.platform === 'win32' ? { serif: 'Times New Roman', 'sans-serif': 'Arial' } : { serif: 'DejaVu Serif', 'sans-serif': 'DejaVu Sans' }) }

// Mirrors Layout::config in src-tauri/src/era/mod.rs.
function config(layout) {
  const original = layout.align === 'original'
  const justified = original || layout.align === 'justify'
  const align = { left: 1, center: 2, right: 3 }[layout.align] ?? 0
  const rgb = hex => parseInt(hex.slice(1), 16)
  const entries = [[117, layout.width], [118, layout.height], [122, 0], [106, layout.fontSize], [110, layout.interline],
    [103, faces[layout.family] ?? 'Gelasio'], [119, align], [120, +justified], [121, +justified], [101, +original], [102, 1],
    [201, original ? 4 : 2], [206, 0], [204, 1], [205, 0], [203, 0], [108, 2], [107, '1.0'], [112, layout.columns],
    [105, rgb(layout.ink)], [111, rgb(layout.paper)], [115, layout.marginX], [116, layout.marginX], [113, layout.marginY], [114, layout.marginY]]
  return entries.flatMap(([key, value]) => [key, String(value)])
}

/** Books by id, as uploaded by the harness. */
export function createBridge() {
  const books = new Map()
  let session = null
  let queue = Promise.resolve()
  const dir = mkdtempSync(join(tmpdir(), 'era-books-'))
  async function open(bookId, layout) {
    if (session?.bookId === bookId) {
      if (JSON.stringify(session.layout) !== JSON.stringify(layout)) {
        const [pages] = await session.engine.call(20, config(layout))
        session.layout = layout
        session.pages = pages
      }
      return { pages: session.pages }
    }
    await session?.engine.close()
    session = null
    const engine = await Engine.start(process.env.CODICE_ERAEPUB, fontFiles())
    await engine.call(20, config(layout))
    const [pages] = await engine.call(2, ['', 1, books.get(bookId), 0])
    session = { bookId, engine, layout, pages }
    return { pages }
  }
  const handlers = {
    era_open: ({ bookId, layout }) => open(bookId, layout),
    era_close: async ({ bookId }) => { if (session?.bookId !== bookId) return; const closing = session; session = null; await closing.engine.close() },
    era_render: async ({ page }) => (await session.engine.call(10, [page, session.layout.width, session.layout.height]))[0],
    era_outline: async () => {
      const data = await session.engine.call(16)
      const out = []
      for (let i = 1; i < data.length; i += 4) {
        out.push({ page: data[i][1], level: data[i + 1], title: str(data[i + 2]), xpath: str(data[i + 3]) })
      }
      return out
    },
    era_page_xpath: async ({ page }) => str((await session.engine.call(26, [page]))[0]),
    era_pages_of: async ({ xpaths }) => {
      const out = []
      for (const xpath of xpaths) {
        try { out.push((await session.engine.call(24, [xpath]))[0]) } catch { out.push(-1) }
      }
      return out
    },
    era_page_text: async ({ page }) => {
      const data = await session.engine.call(14, [page])
      const boxes = [], text = []
      for (let i = 0; i < data.length; i += 5) { boxes.push(...data.slice(i, i + 4)); text.push(str(data[i + 4])) }
      return { boxes, text }
    },
    era_xpath_at: async ({ page, index, end }) => str((await session.engine.call(46, [`${page}:${index}:${end ? 1 : 0}`]))[0]),
    era_range_boxes: async ({ page, start, end }) => {
      let data
      try { data = await session.engine.call(40, [`${page};${start};${end}`]) } catch { return [] }
      const out = []
      for (let i = 0; i < data.length; i += 5) out.push(...data.slice(i, i + 4))
      return out
    },
    era_links: async ({ page }) => {
      const data = await session.engine.call(32, [page])
      const out = []
      for (let i = 0; i < data.length;) {
        const [kind, target] = data[i++]
        if (kind === 1) { out.push({ page: target, left: data[i], top: data[i + 1], right: data[i + 2], bottom: data[i + 3] }); i += 6 }
        else i += 5
      }
      return out
    },
    era_search: async ({ query, from, to }) => {
      const data = await session.engine.call(48, [`${from}-${Math.min(to, session.pages - 1)}:${query.trim()}`])
      const out = []
      for (let i = 0; i < data.length; i += 3) {
        const xpaths = str(data[i + 1]).split(';')
        out.push({ page: data[i], start: xpaths[0], end: xpaths.at(-1), excerpt: str(data[i + 2]) })
      }
      return out
    },
    era_search_boxes: async ({ page, query }) => {
      const data = await session.engine.call(50, [`${page}:${query.trim()}`])
      const out = []
      for (let i = 0; i < data.length; i += 5) out.push(...data.slice(i, i + 4))
      return out
    },
    era_legacy_ratio: async () => 0,
    list_reading_items: async ({ bookId }) => books.get(bookId + ':items') ?? [],
    add_reading_item: async ({ bookId, cfi, label, excerpt, color }) => {
      const items = books.get(bookId + ':items') ?? []
      items.unshift({ id: items.length + 1, cfi, label, excerpt, color: excerpt ? color ?? '#f4cc55' : null })
      books.set(bookId + ':items', items)
    },
    remove_reading_item: async ({ bookId, id }) => books.set(bookId + ':items', (books.get(bookId + ':items') ?? []).filter(i => i.id !== id)),
  }
  return {
    addBook(id, bytes) {
      const path = join(dir, id + '.epub')
      writeFileSync(path, bytes)
      books.set(id, path)
    },
    // One request at a time, as the app's Mutex around the engine does.
    handle(cmd, args) {
      const handler = handlers[cmd]
      if (!handler) return Promise.reject(new Error('Comando sem simulação: ' + cmd))
      const run = queue.then(() => handler(args ?? {}))
      queue = run.catch(() => undefined)
      return run
    },
    async close() { await session?.engine.close(); rmSync(dir, { recursive: true, force: true }) },
  }
}

/** Vite plugin: POST /__era/<command> with JSON arguments, or /__era/book/<id> with EPUB bytes. */
export function eraBridgePlugin(bridge) {
  return {
    name: 'era-bridge',
    configureServer(server) {
      server.middlewares.use('/__era/', async (req, res) => {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const body = Buffer.concat(chunks)
        const name = decodeURIComponent(req.url.slice(1))
        try {
          if (name.startsWith('book/')) { bridge.addBook(name.slice(5), body); res.end('{}'); return }
          const result = await bridge.handle(name, body.length ? JSON.parse(body.toString('utf8')) : {})
          if (Buffer.isBuffer(result)) { res.setHeader('content-type', 'application/octet-stream'); res.end(result); return }
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify(result ?? null))
        } catch (error) {
          res.statusCode = 500
          res.end(String(error?.message ?? error))
        }
      })
    },
  }
}
