import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import './portal.css'
import { openingAnimation, rememberPaper, rememberedInk, rememberedPaper } from './portalSetting'
import { t, tm } from "../i18n/index.ts";

// The library shows the portal while the reader's code loads, and the reader
// shows its own until the first page is ready. Sharing the start time keeps
// the pages turning instead of starting over between the two.
let openedAt = 0
/** How long the camera takes to move into the book at the end, in milliseconds. */
export const exitTime = 1500
/** A page starts turning this often, in seconds. */
const interval = 0.12
/** How long one page takes to turn over, in seconds. */
const turning = 0.45
/** Stands for the last page, the one with the message. */
const finalPage = -1000

/** The screen shown while a book opens: an open book on a table, large on the
 * screen, its pages turned quickly as if someone were leafing through it, in
 * the paper color of the reader's appearance, while the camera slowly comes
 * closer. When the pages are ready (`leaving`), no new page starts and the
 * camera moves onto the right-hand page until it fits the screen exactly.
 * That last page carries the book's title in its middle and stays a moment
 * before the real page takes its place. */
export function BookPortal({ paper, ink, leaving, status, error, onBack, intro = true, title = '' }: {
  /** The page color; the library leaves it out and the last one used is shown. */
  paper?: string
  /** The text color; the library leaves it out and the last one used is shown. */
  ink?: string
  leaving: boolean
  status: string
  error: string
  onBack: () => void
  /** False when this continues the portal the library showed while the reader loaded. */
  intro?: boolean
  /** The book's title, shown in the middle of the last page. */
  title?: string
}) {
  const [animated] = useState(openingAnimation)
  const canvas = useRef<HTMLCanvasElement>(null)
  const color = paper ?? rememberedPaper()
  const textColor = ink ?? (paper ? '' : rememberedInk())
  const state = useRef({ leaving, paper: color, ink: textColor, leftAt: 0, title })
  if (leaving && !state.current.leaving) state.current.leftAt = performance.now()
  state.current.leaving = leaving
  state.current.paper = color
  state.current.ink = textColor
  state.current.title = title
  useEffect(() => { if (paper && leaving) rememberPaper(paper, ink) }, [paper, ink, leaving])

  // Drawn before the screen paints, so the portal never shows up empty.
  useLayoutEffect(() => {
    const target = canvas.current
    if (!animated) return
    const context = target?.getContext('2d', { alpha: false })
    if (!target || !context) return
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const begin = performance.now()
    if (intro || begin - openedAt > 15000) openedAt = begin
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    let width = 0, height = 0, pw = 0, ph = 0, spread = false
    // Pages with text are drawn once into canvases and reused.
    let sheets = new Map<string, HTMLCanvasElement>()
    const resize = () => {
      width = target.clientWidth
      height = target.clientHeight
      target.width = Math.round(width * ratio)
      target.height = Math.round(height * ratio)
      // Pages shaped like the screen, so the last one can fill it exactly. A
      // window lying down (the PC) is shaped like the open book instead, two
      // pages, so the pages are not wide and short.
      spread = width > height
      const aspect = height / Math.max(1, spread ? width / 2 : width)
      pw = Math.min(width * 0.44, (height * 0.7) / aspect)
      ph = pw * aspect
      sheets = new Map()
    }
    resize()
    // Resizing clears the canvas: paint it again at once.
    const observer = new ResizeObserver(() => { resize(); paint(performance.now()) })
    observer.observe(target)

    const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) || 0)
    const ease = (t: number) => t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
    // A cheap, repeatable random number.
    const noise = (n: number, i: number) => { const x = Math.sin(n * 127.1 + i * 311.7) * 43758.5453; return x - Math.floor(x) }
    const shade = (amount: number) => `rgba(0, 0, 0, ${Math.max(0, amount).toFixed(3)})`
    const syllables = ['a', 'de', 'ra', 'que', 'se', 'lo', 'na', 'men', 'to', 'ca', 'po', 'dor', 'es', 'ti', 'ver', 'ma', 'li', 'gua', 'em', 'ou', 'tra', 'sa', 'vi', 'do', 'mos', 'pe', 'ri', 'nho', 'ção', 'al', 'um', 'bem', 'luz', 'mar', 'fo', 'gu']
    /** A made-up word, the same for the same n and i: it reads like text at
     * a glance without being any real text. */
    const word = (n: number, i: number) => {
      const count = 1 + Math.floor(noise(n, i) * noise(n, i + 7) * 4.2)
      let text = ''
      for (let k = 0; k < count; k++) text += syllables[Math.floor(noise(n * 3 + k, i) * syllables.length)]
      return text
    }

    /** Page n set in type, page sized: justified lines, paragraphs with an
     * indent and a short last line, and the page number at the foot. Drawn
     * sharp enough for the camera to come close. */
    const sheet = (n: number, paper: string, ink: string) => {
      const key = `${n % 6}:${paper}:${ink}`
      const cached = sheets.get(key)
      if (cached) return cached
      const scale = ratio * 2
      const page = document.createElement('canvas')
      page.width = Math.max(1, Math.round(pw * scale))
      page.height = Math.max(1, Math.round(ph * scale))
      const g = page.getContext('2d')!
      g.scale(scale, scale)
      g.fillStyle = paper
      g.fillRect(0, 0, pw, ph)
      g.fillStyle = ink
      const size = pw * 0.05
      g.font = `${size}px Gelasio, Georgia, 'Noto Serif', serif`
      const outer = n % 2 ? pw * 0.11 : pw * 0.09, inner = n % 2 ? pw * 0.09 : pw * 0.11
      const left = n % 2 ? outer : inner, right = pw - (n % 2 ? inner : outer)
      const gap = size * 1.5, space = g.measureText(' ').width
      let y = ph * 0.085 + size, i = 0, indent = true, w = 0
      while (y < ph * 0.9) {
        const last = noise(n, i) < 0.14
        const start = left + (indent ? size * 1.5 : 0)
        const room = last ? (right - left) * (0.3 + 0.45 * noise(n, i + 50)) : right - start
        const words: string[] = []
        let used = 0
        while (true) {
          const next = word(n, w)
          const length = g.measureText(next).width
          if (used + length > room && words.length) break
          words.push(next); used += length + space; w++
          if (used > room) break
        }
        // Justified, except the last line of a paragraph.
        const widths = words.map(text => g.measureText(text).width)
        const total = widths.reduce((sum, value) => sum + value, 0)
        const between = !last && words.length > 1 ? (right - start - total) / (words.length - 1) : space
        let x = start
        words.forEach((text, k) => { g.fillText(text, x, y); x += widths[k] + between })
        indent = last
        y += gap
        i++
      }
      g.textAlign = 'center'
      g.font = `${size * 0.85}px Gelasio, Georgia, 'Noto Serif', serif`
      g.fillText(String(n + 12), pw / 2, ph * 0.955)
      sheets.set(key, page)
      return page
    }

    /** The last page: the book's title in the middle. */
    const finale = (paper: string, ink: string) => {
      const { title } = state.current
      const key = `finale:${paper}:${ink}:${title}`
      const cached = sheets.get(key)
      if (cached) return cached
      const scale = ratio * 2
      const page = document.createElement('canvas')
      page.width = Math.max(1, Math.round(pw * scale))
      page.height = Math.max(1, Math.round(ph * scale))
      const g = page.getContext('2d')!
      g.scale(scale, scale)
      g.fillStyle = paper
      g.fillRect(0, 0, pw, ph)
      g.fillStyle = ink
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      const serif = "Gelasio, Georgia, 'Noto Serif', serif"
      // Only the title, in the middle of the page, on up to four lines.
      const size = pw * 0.08
      g.font = `italic ${size}px ${serif}`
      const lines: string[] = []
      for (const part of title.trim().split(/\s+/).filter(Boolean)) {
        const line = lines.length ? lines[lines.length - 1] + ' ' + part : part
        if (lines.length && g.measureText(line).width <= pw * 0.76) lines[lines.length - 1] = line
        else lines.push(part)
      }
      const shown = lines.slice(0, 4)
      const gap = size * 1.3
      shown.forEach((line, i) => g.fillText(line, pw / 2, ph * 0.45 + (i - (shown.length - 1) / 2) * gap, pw * 0.84))
      sheets.set(key, page)
      return page
    }

    let frame = 0
    const paint = (now: number) => {
      const age = (now - openedAt) / 1000
      const { leaving: out, leftAt, paper, ink: chosen } = state.current
      const exit = out ? Math.min(1, (now - leftAt) / exitTime) : 0
      // No new page starts turning once the book is ready.
      const clock = still ? 0 : age
      const stop = out ? (leftAt - openedAt) / 1000 : Infinity
      const started = Math.floor(Math.min(clock, stop) / interval)
      const [pr, pg, pb] = rgb(paper)
      const light = (pr * 0.3 + pg * 0.59 + pb * 0.11) > 128
      // The reader's text color; before one is known, a dark or light ink.
      const ink = chosen || (light ? 'rgba(35, 26, 18, 0.85)' : 'rgba(240, 232, 215, 0.82)')
      const tone = (k: number) => `rgb(${Math.round(pr * k)}, ${Math.round(pg * k)}, ${Math.round(pb * k)})`

      // The camera: it comes slowly closer while the pages turn, and at the
      // end moves onto the right page until it fits the screen exactly.
      const drift = 1 + 0.06 * (1 - Math.exp(-clock / 3))
      const close = spread ? Math.min(width / (2 * pw), height / ph) : width / pw
      // The camera takes almost the whole end to arrive, then holds briefly.
      const zoom = ease(Math.min(1, exit / 0.88))
      const scale = drift + (close - drift) * zoom
      context.setTransform(ratio, 0, 0, ratio, 0, 0)

      // The table, under a warm lamp.
      context.fillStyle = '#140f0b'
      context.fillRect(0, 0, width, height)
      const lamp = context.createRadialGradient(width / 2, height * 0.42, 0, width / 2, height * 0.5, Math.hypot(width, height) * 0.6)
      lamp.addColorStop(0, 'rgba(255, 205, 150, 0.2)')
      lamp.addColorStop(0.6, 'rgba(120, 70, 30, 0.06)')
      lamp.addColorStop(1, 'rgba(0, 0, 0, 0)')
      context.fillStyle = lamp
      context.fillRect(0, 0, width, height)

      const focus = spread ? 0 : (pw / 2) * zoom
      context.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * (width / 2 - focus * scale), ratio * height * 0.5)
      // From here on, the middle of the spine is the origin.
      // The book leans back a little, so its lower edge shows: the block of
      // pages and the curve of the spine. It straightens as the camera
      // arrives, so the last page fits the screen exactly.
      const lean = 1 - zoom
      context.scale(1, 1 - 0.035 * lean)
      const thick = ph * 0.024 * lean

      // The book's shadow on the table, the hard cover and its spine.
      context.save()
      context.shadowColor = 'rgba(0, 0, 0, 0.6)'
      context.shadowBlur = 24 * scale * ratio
      context.shadowOffsetY = 8 * scale * ratio
      context.fillStyle = '#3b2216'
      context.beginPath()
      context.roundRect(-pw - 9, -ph / 2 - 7, pw * 2 + 18, ph + 14 + thick, 5)
      context.fill()
      context.restore()
      const cover = context.createLinearGradient(-pw - 9, 0, pw + 9, 0)
      cover.addColorStop(0, '#2c180f'); cover.addColorStop(0.5, '#4a2b1b'); cover.addColorStop(1, '#2c180f')
      context.fillStyle = cover
      context.beginPath(); context.roundRect(-pw - 9, -ph / 2 - 7, pw * 2 + 18, ph + 14 + thick, 5); context.fill()
      if (thick > 0.5) {
        // The bottom of the page block, sagging toward the spine, with the
        // rounded spine showing below it in the middle.
        const bottom = ph / 2
        context.fillStyle = tone(0.72)
        context.beginPath()
        context.moveTo(-pw - 5, bottom)
        context.lineTo(pw + 5, bottom)
        context.lineTo(pw + 4, bottom + thick)
        context.quadraticCurveTo(pw * 0.3, bottom + thick, 0, bottom + thick * 0.7)
        context.quadraticCurveTo(-pw * 0.3, bottom + thick, -pw - 4, bottom + thick)
        context.closePath()
        context.fill()
        context.strokeStyle = shade(0.12)
        context.lineWidth = 0.5
        for (let k = 1; k < 4; k++) {
          const y = bottom + thick * k / 4
          context.beginPath(); context.moveTo(-pw - 4, y); context.quadraticCurveTo(0, y - thick * 0.25, pw + 4, y); context.stroke()
        }
        const spine = context.createLinearGradient(-pw * 0.07, 0, pw * 0.07, 0)
        spine.addColorStop(0, '#2a160d'); spine.addColorStop(0.5, '#563220'); spine.addColorStop(1, '#2a160d')
        context.fillStyle = spine
        context.beginPath()
        context.ellipse(0, bottom + thick * 0.75, pw * 0.07, thick * 0.6, 0, 0, Math.PI)
        context.fill()
      }
      // The edges of the page block, layer on layer.
      for (let k = 5; k >= 1; k--) {
        context.fillStyle = tone(0.74 + k * 0.03)
        context.fillRect(-pw - k * 1.1, -ph / 2 + k * 0.5, pw * 2 + k * 2.2, ph + k * 0.6)
      }

      // Which pages are in the air: page n starts at n * interval.
      const flying: { n: number, angle: number }[] = []
      let landed = -1
      for (let n = Math.max(0, started - Math.ceil(turning / interval) - 1); n <= started; n++) {
        const t = (clock - n * interval) / turning
        if (n * interval > Math.min(clock, stop) || t < 0) continue
        if (t >= 1) { landed = Math.max(landed, n); continue }
        flying.push({ n, angle: ease(t) * Math.PI })
      }
      if (landed < 0) landed = started - Math.ceil(turning / interval) - 1

      /** A page lying flat, with the gutter darkening toward the spine and
       * a little shade at its outer edge. */
      const flat = (side: -1 | 1, n: number) => {
        const x = side < 0 ? -pw : 0
        context.drawImage(n === finalPage ? finale(paper, ink) : sheet(Math.max(0, n), paper, ink), x, -ph / 2, pw, ph)
        const gutter = context.createLinearGradient(0, 0, side * pw * 0.2, 0)
        gutter.addColorStop(0, shade(0.32))
        gutter.addColorStop(0.35, shade(0.1))
        gutter.addColorStop(1, shade(0))
        context.fillStyle = gutter
        context.fillRect(side < 0 ? -pw * 0.2 : 0, -ph / 2, pw * 0.2, ph)
        const edge = context.createLinearGradient(side * pw, 0, side * pw * 0.85, 0)
        edge.addColorStop(0, shade(0.1))
        edge.addColorStop(1, shade(0))
        context.fillStyle = edge
        context.fillRect(side < 0 ? -pw : pw * 0.85, -ph / 2, pw * 0.15, ph)
      }
      flat(-1, landed * 2 + 3)
      // Once the book is ready, the page left underneath is the last one.
      flat(1, out ? finalPage : started * 2 + 4)

      // Shadows the turning pages throw on the flat ones.
      for (const { angle } of flying) {
        const reach = Math.cos(angle) * pw
        const side = reach >= 0 ? 1 : -1
        const fall = context.createLinearGradient(reach, 0, reach + side * pw * 0.3, 0)
        fall.addColorStop(0, shade(0.22 * Math.sin(angle)))
        fall.addColorStop(1, shade(0))
        context.fillStyle = fall
        context.fillRect(Math.min(reach, reach + side * pw * 0.3), -ph / 2, pw * 0.3, ph)
      }

      // The turning pages. On the right, the one that lifted first is on
      // top; on the left, the one that landed last is.
      const right = flying.filter(f => f.angle < Math.PI / 2).sort((a, b) => b.n - a.n)
      const left = flying.filter(f => f.angle >= Math.PI / 2).sort((a, b) => a.n - b.n)
      for (const { n, angle } of [...right, ...left]) {
        const c = Math.cos(angle), s = Math.sin(angle)
        const reach = c * pw
        // The free edge comes toward the eye, so it looks a little taller,
        // and the paper bends near the spine.
        const lift = ph * 0.045 * s
        const bow = pw * 0.12 * s * Math.sign(c || 1)
        context.save()
        context.beginPath()
        context.moveTo(0, -ph / 2)
        context.quadraticCurveTo(reach * 0.5 + bow, -ph / 2 - lift * 1.2, reach, -ph / 2 - lift)
        context.lineTo(reach, ph / 2 + lift)
        context.quadraticCurveTo(reach * 0.5 + bow, ph / 2 + lift * 1.2, 0, ph / 2)
        context.closePath()
        context.fillStyle = paper
        context.fill()
        context.clip()
        if (Math.abs(c) > 0.06) {
          // The front of the page on the right, its back on the left, read
          // from its outer edge.
          context.save()
          context.transform(Math.abs(c), 0, 0, 1 + 0.09 * s, Math.min(0, reach), 0)
          context.drawImage(sheet(c >= 0 ? n * 2 + 2 : n * 2 + 3, paper, ink), 0, -ph / 2, pw, ph)
          context.restore()
        }
        // Matte paper: darker as it stands up, deepest at the spine.
        const light = context.createLinearGradient(0, 0, reach, 0)
        light.addColorStop(0, shade(0.34 * s))
        light.addColorStop(0.5, shade(0.1 * s))
        light.addColorStop(1, shade(0.16 * s))
        context.fillStyle = light
        context.fillRect(Math.min(0, reach) - 2, -ph, Math.abs(reach) + 4, ph * 2)
        context.restore()
      }

      // The spine's crease.
      const crease = context.createLinearGradient(-3, 0, 3, 0)
      crease.addColorStop(0, shade(0)); crease.addColorStop(0.5, shade(0.35)); crease.addColorStop(1, shade(0))
      context.fillStyle = crease
      context.fillRect(-3, -ph / 2, 6, ph)

      // At the end the paper fills the view; the real page replaces it.
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      if (exit > 0) {
        context.fillStyle = `rgba(${pr}, ${pg}, ${pb}, ${Math.max(0, (exit - 0.9) / 0.1).toFixed(3)})`
        context.fillRect(0, 0, width, height)
      }
    }
    const draw = (now: number) => {
      paint(now)
      if (!still || state.current.leaving) frame = requestAnimationFrame(draw)
    }
    draw(begin)
    return () => { cancelAnimationFrame(frame); observer.disconnect() }
  }, [intro, animated])

  useEffect(() => {
    // A still screen draws once; leaving needs it drawn again.
    if (leaving && matchMedia('(prefers-reduced-motion: reduce)').matches) state.current.leftAt = performance.now() - exitTime
  }, [leaving])

  // With the animation turned off, the plain opening screen from before.
  if (!animated) return leaving ? null : <div className="reader-opening" role="status">
    <p>{tm(error) || status}</p>
    {error && <button onClick={onBack}>{t("Voltar à biblioteca")}</button>}
  </div>

  return <div className={'reader-portal' + (leaving ? ' leaving' : ' reader-opening')}>
    <canvas ref={canvas} className="reader-portal-sky" aria-hidden="true"/>
    <p role="status" className={'reader-portal-status' + (error ? ' error' : '')}>{tm(error) || status}</p>
    {/* Hidden at first; it fades in if opening takes long, or at once on an error. */}
    {!leaving && <button className={'reader-portal-back' + (error ? ' now' : '')} onClick={onBack}>{t("Voltar à biblioteca")}</button>}
  </div>
}
