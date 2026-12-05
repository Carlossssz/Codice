import ePub, { type Book, type Contents, type Location, type Rendition } from 'epubjs'
import type EpubSection from 'epubjs/types/section'

export type ColorPreset = { name: string; ink: string; paper: string }

export type Preferences = {
  alignment: 'original' | 'left' | 'center' | 'right' | 'justify'
  family: string
  size: number
  ink: string
  paper: string
  leading: number
  tracking: number
  spread: 'none' | 'always'
  horizontalMargin: number
  margins: boolean
  colorPresets: ColorPreset[]
}

export const defaults: Preferences = {
  alignment: 'original', family: 'Georgia, serif', size: 19, ink: '#342e26', paper: '#f6f0e5',
  leading: 1.6, tracking: 0, spread: 'none',
  horizontalMargin: 16, margins: true, colorPresets: [],
}

// The policy is installed on the detached XHTML before the iframe sees it.
// Keep URI-based navigation inside the publication and disable active elements.
function restrictDocument(doc: Document) {
  doc.querySelectorAll('script,iframe,frame,object,embed,form,base,meta[http-equiv],foreignObject').forEach(el => el.remove())
  doc.querySelectorAll('*').forEach(el => {
    for (const attr of Array.from(el.attributes)) {
      if (/^on/i.test(attr.name)) el.removeAttributeNode(attr)
      else if (el.localName === 'a' && attr.localName === 'href' &&
        /^(?:[a-z][a-z\d+.-]*:|\/\/|\\)/i.test(attr.value.replace(/[\u0000-\u0020]+/g, ''))) {
        el.removeAttributeNode(attr)
      }
    }
  })
  const head = doc.querySelector('head') ?? doc.createElementNS('http://www.w3.org/1999/xhtml', 'head')
  if (!head.parentNode) doc.documentElement.prepend(head)
  const meta = doc.createElementNS('http://www.w3.org/1999/xhtml', 'meta')
  meta.setAttribute('http-equiv', 'Content-Security-Policy')
  meta.setAttribute('content', "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob: data:; font-src blob: data:; media-src blob: data:; base-uri 'none'; form-action 'none'")
  head.prepend(meta)
}

export async function openBook(bytes: ArrayBuffer): Promise<Book> {
  const book = ePub()
  book.spine.hooks.content.register(restrictDocument)
  try {
    await book.open(bytes, 'binary')
    await book.ready
    // epub.js serializes the document element alone. Use standards layout in every WebView.
    book.spine.hooks.serialize.register((_output: string, section: EpubSection) => {
      section.output = '<!doctype html>' + section.output
    })
    return book
  } catch (error) {
    book.destroy()
    throw error
  }
}

function renditionWidth(width: number) {
  const ratio = window.devicePixelRatio || 1
  // A fractional device pixel at a column boundary can make epub.js count the previous page.
  for (let step = 1; step <= 8; step++) {
    if (Math.abs(step * ratio - Math.round(step * ratio)) < 0.0001) return Math.floor(width / step) * step || width
  }
  return width
}

export async function showPage(view: Rendition, target?: string) {
  // epub.js emits displayError on a failed iframe load without rejecting display().
  let timeout = 0
  let onError: (cause: unknown) => void = () => undefined
  const failure = new Promise<never>((_, reject) => {
    onError = reject
    view.on('displayError', onError)
    timeout = window.setTimeout(() => reject(new Error('A página demorou demais para abrir.')), 10000)
  })
  try {
    await Promise.race([view.display(target), failure])
  } finally {
    window.clearTimeout(timeout)
    view.off('displayError', onError)
  }
}

type PaginatedRendition = Rendition & { manager: {
    container: HTMLElement
    layout: { delta: number; divisor: number; name: string }
    settings: { axis: string; direction: string }
    scrollTo: (left: number, top: number, silent: boolean) => void
  }
}

export function canSnapPage(view: Rendition) {
  const { layout, settings } = (view as PaginatedRendition).manager
  return settings.axis === 'horizontal' && settings.direction !== 'rtl' && layout.name === 'reflowable' && layout.delta > 0
}

export function readPageLocation(view: Rendition, current = view.currentLocation() as unknown as Location | undefined) {
  if (!current?.start || !current.end || current.start.index !== current.end.index || !canSnapPage(view)) return current
  const { container, layout } = (view as PaginatedRendition).manager
  const offset = container.scrollLeft
  const spread = Math.round(offset / layout.delta)
  // The browser can clamp the last page just below its seam. Use the
  // nearest spread for page numbers while retaining epub.js's text anchors.
  if (Math.abs(offset - spread * layout.delta) > 1) return current
  const page = spread * layout.divisor + 1
  if (page > current.start.displayed.total) return current
  const endPage = Math.min(page + layout.divisor - 1, current.end.displayed.total)
  return {
    ...current,
    start: { ...current.start, displayed: { ...current.start.displayed, page } },
    end: { ...current.end, displayed: { ...current.end.displayed, page: endPage } },
    atStart: current.start.index === view.book.spine.first()?.index && page === 1,
    atEnd: current.end.index === view.book.spine.last()?.index && endPage === current.end.displayed.total,
  }
}

export function stabilizePageOffset(view: Rendition) {
  if (!canSnapPage(view)) return
  const { manager } = view as PaginatedRendition
  const { container, layout } = manager
  const pixel = 1 / (window.devicePixelRatio || 1)
  const offset = container.scrollLeft
  const seam = Math.round(offset / layout.delta) * layout.delta
  if (offset < seam && seam - offset <= pixel) manager.scrollTo(seam + pixel, 0, true)
  // Scrolling is quantized to physical pixels. Cancel only the residual in
  // the painted iframe, without moving the scroll position used for CFIs.
  const remainder = container.scrollLeft - seam
  const frame = container.querySelector('iframe')
  if (frame) frame.style.translate = Math.abs(remainder) <= 1 && remainder ? remainder + 'px' : ''
}

export function resizeRendition(view: Rendition, host: HTMLElement) {
  view.resize(renditionWidth(host.clientWidth), host.clientHeight)
}

export function attach(book: Book, host: HTMLElement, prefs: Preferences) {
  const options = {
    width: renditionWidth(host.clientWidth), height: host.clientHeight, flow: 'paginated', spread: prefs.spread, gap: 8,
    minSpreadWidth: 1, resizeOnOrientationChange: false, allowScriptedContent: false,
  }
  const view = book.renderTo(host, options)
  view.hooks.content.register((contents: Contents) => {
    contents.document.documentElement.setAttribute('data-folio-section', String(contents.sectionIndex))
  })
  view.themes.default({
    ...(book.packaging.metadata.layout !== 'pre-paginated' && {
      'body blockquote': { 'margin-inline': 'min(1em, 4%) !important' },
      'body blockquote blockquote': { 'margin-inline': '0 !important' },
      'p, li, blockquote, dt, dd, figcaption, h1, h2, h3, h4, h5, h6': { 'overflow-wrap': 'anywhere' },
      'body:not([style*="--folio-align: original"]) :is(p, li, dt, dd, blockquote, figcaption)': {
        'text-align': 'var(--folio-align) !important',
      },
    }),
    html: { 'text-size-adjust': 'none !important', '-webkit-text-size-adjust': 'none !important' },
    'p, li, dt, dd, blockquote, td, th, figcaption': {
      color: 'var(--folio-ink) !important',
      'font-family': 'var(--folio-family) !important',
      'font-size': 'var(--folio-size) !important',
      'line-height': 'var(--folio-leading) !important',
      'letter-spacing': 'var(--folio-tracking) !important',
    },
  })
  applyAppearance(view, prefs)
  if (book.packaging.metadata.layout !== 'pre-paginated') {
    view.hooks.content.register((contents: Contents) => {
      const doc = contents.document
      const body = doc.body
      if (!body) return
      const role = body.getAttribute('epub:type')?.split(/\s+/) ?? []
      const cover = role.includes('cover') && body.children.length === 1 ? body.querySelector<HTMLElement>(':scope > figure') : null
      if (cover && cover.querySelector('img, svg')) {
        const bodyStyle = getComputedStyle(body)
        const available = body.clientHeight - parseFloat(bodyStyle.paddingTop) - parseFloat(bodyStyle.paddingBottom)
        // Some covers size their figure to 100vh. The reading margins leave
        // less than that available inside the paginated document.
        if (available > 0 && parseFloat(getComputedStyle(cover).height) > available + 1) {
          cover.style.setProperty('height', 'auto', 'important')
        }
      }
      // epub.js limits images to the whole page. A floated wrapper can
      // reserve only a fraction of that width for its image.
      for (const image of Array.from(doc.images)) {
        const wrapper = image.parentElement
        if (!wrapper || getComputedStyle(wrapper).cssFloat === 'none') continue
        const available = wrapper.clientWidth
        if (available > 0 && image.getBoundingClientRect().width > available + 1) {
          image.style.setProperty('max-width', '100%', 'important')
          image.style.setProperty('height', 'auto', 'important')
        }
      }
      if (body.querySelector('img, svg, video, audio, table')) return
      const blocks = Array.from(body.children).filter(block => block.textContent?.trim())
      const title = blocks[0] as HTMLElement | undefined
      const text = title?.textContent?.trim()
      if (blocks.length !== 1 || !title?.matches('p, h1, h2, h3, h4, h5, h6') || !text || text.length > 160) return
      if (body.textContent?.trim() !== text || !host.clientHeight) return
      // Legacy EPUBs can simulate vertical centering with a margin taller
      // than the page. Fit the isolated title inside the live viewport.
      const margin = Number.parseFloat(getComputedStyle(title).marginBlockStart)
      if (margin > host.clientHeight * .55) {
        title.style.setProperty('margin-block-start', '32vh', 'important')
      }
    })
  }
  return view
}

export function applyAppearance(view: Rendition, prefs: Preferences) {
  view.themes.override('--folio-align', prefs.alignment)
  view.themes.override('--folio-paper', prefs.paper)
  view.themes.override('--folio-ink', prefs.ink)
  view.themes.override('--folio-family', prefs.family)
  view.themes.override('--folio-size', prefs.size + 'px')
  view.themes.override('--folio-leading', String(prefs.leading))
  view.themes.override('--folio-tracking', prefs.tracking + 'px')
  view.themes.font(prefs.family)
  view.themes.fontSize(prefs.size + 'px')
  view.themes.override('color', prefs.ink, true)
  view.themes.override('background-color', prefs.paper, true)
  view.themes.override('line-height', String(prefs.leading), true)
  view.themes.override('letter-spacing', prefs.tracking + 'px', true)
}

export type SearchHit = { cfi: string; excerpt: string }

// Index only visible reading content. Keep DOM offsets so a phrase can cross
// a formatting element without losing the CFI for the matching text.
function findInBody(section: EpubSection, body: Element, pattern: RegExp) {
  const hits: SearchHit[] = []
  const nodes: { node: Text; start: number }[] = []
  const pieces: string[] = []
  let length = 0
  let previousBlock: Element | null = null
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!node.length || node.parentElement?.closest('script,style,template,[hidden]')) continue
    const block = node.parentElement?.closest('p,li,h1,h2,h3,h4,h5,h6,div,section,td') ?? body
    if (previousBlock && previousBlock !== block) { pieces.push('\n'); length++ }
    previousBlock = block
    nodes.push({ node, start: length })
    pieces.push(node.data)
    length += node.length
  }
  const text = pieces.join('')
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    const start = match.index!
    const end = start + match[0].length
    while (cursor + 1 < nodes.length && nodes[cursor + 1].start <= start) cursor++
    const first = nodes[cursor]
    while (cursor + 1 < nodes.length && nodes[cursor + 1].start < end) cursor++
    const last = nodes[cursor]
    const range = body.ownerDocument.createRange()
    range.setStart(first.node, start - first.start)
    range.setEnd(last.node, end - last.start)
    hits.push({ cfi: section.cfiFromRange(range), excerpt: text.slice(Math.max(0, start - 55), end + 55).trim() })
  }
  return hits
}

export async function searchBook(book: Book, query: string, signal: AbortSignal) {
  const matches: SearchHit[] = []
  const sections: EpubSection[] = []
  const escaped = Array.from(query.trim(), ch => /[a-z0-9]/i.test(ch) ? ch : '\\u{' + ch.codePointAt(0)!.toString(16) + '}').join('')
  if (!escaped) return matches
  const pattern = new RegExp(escaped, 'giu')
  book.spine.each((section: EpubSection) => sections.push(section))
  for (const section of sections) {
    if (signal.aborted) return []
    const document = await book.load(section.url) as Document
    if (signal.aborted) return []
    restrictDocument(document)
    const body = document.querySelector('body')
    if (body) for (const hit of findInBody(section, body, pattern)) matches.push(hit)
    await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
  return matches
}

export function selectedText(contents: Contents) {
  return contents.document.getSelection()?.toString().trim() ?? ''
}
