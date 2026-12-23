import { reducedMotion } from '../platform'
import { t } from "../i18n/index.ts";
// A page turn drawn as a sheet that lifts off the spine and rolls over it,
// in the manner of the Google Play Books 3D turn (docs/ANIMACAO-VIRADA.md):
// the sheet is a 2D profile seen from above, stretched along the page height,
// seen through a mild perspective (the raised paper grows a little and its
// lines fan out) and lit softly by its slope. As in Play Books, the outer part
// stays low, sloping gently down to the page, while a soft rise by the spine
// grows and rolls over. The shape is our own formula, not Play Books' data.

/** Columns of the sheet mesh. */
const columns = 80

const smooth = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)

// The shape of the sheet, tuned so it bends gently (fitted to the overall
// look of the Play Books turn: low edge, a rounded rise by the spine).
/** How fast the part by the spine turns over. */
const leadPower = 1.658
/** When the free edge starts following it over. */
const trailStart = 0.798
/** How hard the outer part is pulled down towards the page. */
const droop = 5.293
/** How the bend is spread from the spine to the free edge. */
const spread = 1.464
/** Height (sheet widths) below which a falling sheet levels off, so it comes
 * down onto the page softly instead of creasing. */
const landing = 0.516

export type Profile = { x: Float32Array; z: Float32Array; phi: Float32Array; edge: number; min: number; max: number }

/** The sheet at stage `stage` (0 flat, 1 lying on the other side), in sheet
 * widths from the spine: x across, z up, phi the slope. */
function shape(stage: number): Profile {
  const x = new Float32Array(columns + 1)
  const z = new Float32Array(columns + 1)
  const phi = new Float32Array(columns + 1)
  const ds = 1 / columns
  const lead = Math.PI * (1 - (1 - stage) ** leadPower)
  const trail = Math.PI * smooth((stage - trailStart) / (1 - trailStart)) - droop * Math.sin(Math.PI * stage)
  for (let i = 0; i <= columns; i++) phi[i] = lead + (trail - lead) * (i / columns) ** spread
  for (let i = 1; i <= columns; i++) {
    phi[i] = Math.max(phi[i], -Math.asin(Math.min(1, z[i - 1] / landing)))
    z[i] = Math.max(0, z[i - 1] + Math.sin((phi[i] + phi[i - 1]) / 2) * ds)
  }
  // Paper bends smoothly: round off what is left of any sharp turn.
  for (let pass = 0; pass < 3; pass++) {
    const source = phi.slice()
    for (let i = 1; i <= columns; i++) {
      let sum = 0, count = 0
      for (let j = Math.max(0, i - 2); j <= Math.min(columns, i + 2); j++) { sum += source[j]; count++ }
      phi[i] = sum / count
    }
  }
  for (let i = 1; i <= columns; i++) {
    const mid = (phi[i] + phi[i - 1]) / 2
    x[i] = x[i - 1] + Math.cos(mid) * ds
    z[i] = Math.max(0, z[i - 1] + Math.sin(mid) * ds)
  }
  let min = Infinity, max = -Infinity
  for (const value of x) { min = Math.min(min, value); max = Math.max(max, value) }
  return { x, z, phi, edge: x[columns], min, max }
}

// The free edge moves at an even pace over the turn, as in Play Books: the
// turn at `t` is the stage at which the edge is at 1 - 2t.
const stages = (() => {
  const table = Array.from({ length: 401 }, (_, i) => ({ stage: i / 400, edge: shape(i / 400).edge }))
  // Keep it one-way, in case the edge ever pauses.
  for (let i = 1; i < table.length; i++) table[i].edge = Math.min(table[i].edge, table[i - 1].edge - 1e-6)
  return table
})()

function stageAt(t: number) {
  const edge = 1 - 2 * Math.min(Math.max(t, 0), 1)
  for (let i = 1; i < stages.length; i++) {
    const a = stages[i - 1], b = stages[i]
    if (b.edge <= edge) return a.stage + (b.stage - a.stage) * (a.edge - edge) / (a.edge - b.edge)
  }
  return 1
}

/** The sheet at turn `t`, in sheet widths from the spine: x across, z up. */
export function profile(t: number): Profile {
  return shape(stageAt(t))
}

/** Perspective: a point raised `z` reading-area widths is drawn `1 / (1 -
 * depth * z)` times larger about the middle of the screen. Measured on Play
 * Books, where the middle of a half-turned page grows by about 8%. */
const depth = 0.17

/** Where a point of the sheet lands, across the reading area (0 to 1). */
function project(x: number, z: number, spread: boolean) {
  const spine = spread ? 0.5 : 0, width = spread ? 0.5 : 1
  return 0.5 + (spine + x * width - 0.5) / (1 - depth * z * width)
}

// Turn positions where the sheet reaches given places, sampled once.
const samples = Array.from({ length: 201 }, (_, i) => {
  const p = profile(i / 200)
  const edge = (spread: boolean) => project(p.edge, p.z[columns], spread)
  return { t: i / 200, max: p.max, single: edge(false), spread: (edge(true) - 0.5) * 2 }
})

/** The turn at which the free edge is drawn at `x` (sheet widths from the spine). */
export function turnForEdge(x: number, spread = false) {
  const key = spread ? 'spread' : 'single'
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1][key], b = samples[i][key]
    if ((a - x) * (b - x) <= 0 && a !== b) return samples[i - 1].t + (samples[i].t - samples[i - 1].t) * (a - x) / (a - b)
  }
  return x >= 1 ? 0 : 1
}

/** The first turn position at which no part of the sheet is right of the spine. */
export const hiddenTurn = samples.find(sample => sample.max <= 0.002)?.t ?? 1

const sheetVertex = `
attribute vec3 aPos;
attribute vec3 aSheet;
uniform vec2 uFront;
uniform vec2 uBack;
uniform float uDepth;
varying vec2 vFront;
varying vec2 vBack;
void main() {
  float w = 1.0 - uDepth * aPos.z;
  gl_Position = vec4(aPos.xy, (0.5 - aPos.z * 0.4) * w, w);
  vFront = vec2(uFront.x + aSheet.x * uFront.y, aSheet.z);
  vBack = vec2(uBack.x + aSheet.x * uBack.y, aSheet.z);
}`

const sheetFragment = `
precision mediump float;
uniform vec2 uTexel;
// The sheet is resampled throughout the turn, and plain linear filtering
// softens the letters into looking bold; a light unsharp mask restores their
// edges.
vec3 page(sampler2D image, vec2 at) {
  vec3 c = texture2D(image, at).rgb;
  vec3 around = texture2D(image, at + vec2(uTexel.x, 0.0)).rgb + texture2D(image, at - vec2(uTexel.x, 0.0)).rgb
    + texture2D(image, at + vec2(0.0, uTexel.y)).rgb + texture2D(image, at - vec2(0.0, uTexel.y)).rgb;
  return clamp(c + 0.6 * (c - around * 0.25), 0.0, 1.0);
}
uniform sampler2D uA;
uniform sampler2D uB;
uniform float uSpread;
uniform vec3 uPaper;
varying vec2 vFront;
varying vec2 vBack;
void main() {
  vec3 color;
  if (gl_FrontFacing) color = page(uA, vFront);
  else if (uSpread > 0.5) color = page(uB, vBack);
  // A single sheet shows the print of its front faintly through the paper.
  else color = mix(uPaper, page(uA, vFront), 0.12);
  // The sheet is not shaded: only the page under it gets a shadow.
  gl_FragColor = vec4(color, 1.0);
}`

const baseVertex = `
attribute vec2 aPos;
varying vec2 vTex;
void main() {
  gl_Position = vec4(aPos, 0.9, 1.0);
  vTex = vec2((aPos.x + 1.0) / 2.0, (1.0 - aPos.y) / 2.0);
}`

const baseFragment = `
precision mediump float;
vec3 page(sampler2D image, vec2 at) { return texture2D(image, at).rgb; }
uniform sampler2D uA;
uniform sampler2D uB;
uniform float uSpine;
uniform vec2 uEdges;
uniform float uShadow;
uniform float uReach;
varying vec2 vTex;
void main() {
  vec3 color = vTex.x < uSpine ? page(uA, vTex) : page(uB, vTex);
  // A short straight fall-off beside the sheet, on the page under it only.
  float shade = 0.0;
  // It fades out smoothly, so its end does not show as a line.
  if (vTex.x > uEdges.y) shade = 1.0 - smoothstep(0.0, uReach, vTex.x - uEdges.y);
  else if (vTex.x < uEdges.x) shade = 1.0 - smoothstep(0.0, uReach, uEdges.x - vTex.x);
  gl_FragColor = vec4(color * (1.0 - uShadow * shade), 1.0);
}`

function compile(gl: WebGLRenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram()!
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader')
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'program')
  return program
}

/** Draws a turn between two pictures of the reading area: `a` (the earlier
 * page, shown at t = 0) and `b` (the later one, shown at t = 1). */
export class CurlRenderer {
  private gl: WebGLRenderingContext
  private sheet: WebGLProgram
  private base: WebGLProgram
  private mesh: WebGLBuffer
  private quad: WebGLBuffer
  private textures: [WebGLTexture, WebGLTexture]
  private spread = false
  private texel: [number, number] = [0, 0]
  private paper: [number, number, number] = [1, 1, 1]
  private vertices = new Float32Array((columns + 1) * 2 * 6)

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: true, preserveDrawingBuffer: false })
    if (!gl) throw new Error(t("WebGL indisponível"))
    this.gl = gl
    this.sheet = compile(gl, sheetVertex, sheetFragment)
    this.base = compile(gl, baseVertex, baseFragment)
    this.mesh = gl.createBuffer()!
    this.quad = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    this.textures = [this.texture(), this.texture()]
  }

  private texture() {
    const gl = this.gl
    const texture = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return texture
  }

  /** `spread`: two pages side by side, turning about the middle. */
  load(a: TexImageSource, b: TexImageSource, spread: boolean, paper: string) {
    const gl = this.gl
    for (const [i, image] of [a, b].entries()) {
      gl.bindTexture(gl.TEXTURE_2D, this.textures[i])
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image)
    }
    this.spread = spread
    this.texel = [1 / ((a as { width: number }).width || 1), 1 / ((a as { height: number }).height || 1)]
    const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(paper)
    this.paper = hex ? [1, 2, 3].map(i => parseInt(hex[i], 16) / 255) as [number, number, number] : [1, 1, 1]
  }

  draw(t: number) {
    const gl = this.gl
    const { width, height } = this.canvas
    gl.viewport(0, 0, width, height)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LESS)
    gl.clearColor(...this.paper, 1)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    // In texture units (0 to 1 across the reading area).
    const spine = this.spread ? 0.5 : 0
    const sheetWidth = 1 - spine
    const p = profile(t)
    // Where the sheet is drawn, for the shadow beside it.
    let left = Infinity, right = -Infinity
    for (let i = 0; i <= columns; i++) {
      const x = project(p.x[i], p.z[i], this.spread)
      left = Math.min(left, x); right = Math.max(right, x)
    }

    for (const [i, texture] of this.textures.entries()) {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, texture)
    }

    gl.useProgram(this.base)
    gl.uniform1i(gl.getUniformLocation(this.base, 'uA'), 0)
    gl.uniform1i(gl.getUniformLocation(this.base, 'uB'), 1)
    gl.uniform1f(gl.getUniformLocation(this.base, 'uSpine'), spine)
    gl.uniform2f(gl.getUniformLocation(this.base, 'uEdges'), left, right)
    // About 9.5% of the width, as on Play Books, but lighter: darkening the
    // page by up to 22% once the edge has moved a quarter of the way.
    gl.uniform1f(gl.getUniformLocation(this.base, 'uReach'), 0.095 * sheetWidth)
    gl.uniform1f(gl.getUniformLocation(this.base, 'uShadow'), 0.22 * Math.max(0, Math.min(1, (1 - p.edge) / 0.28, (1 + p.edge) / 0.28)))
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad)
    const basePos = gl.getAttribLocation(this.base, 'aPos')
    gl.enableVertexAttribArray(basePos)
    gl.vertexAttribPointer(basePos, 2, gl.FLOAT, false, 0, 0)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    gl.disableVertexAttribArray(basePos)

    const v = this.vertices
    for (let i = 0; i <= columns; i++) {
      const x = (spine + p.x[i] * sheetWidth) * 2 - 1
      for (const row of [0, 1]) {
        const o = (i * 2 + row) * 6
        v[o] = x; v[o + 1] = row ? -1 : 1; v[o + 2] = p.z[i]
        v[o + 3] = i / columns; v[o + 4] = 0; v[o + 5] = row
      }
    }
    gl.useProgram(this.sheet)
    gl.uniform1i(gl.getUniformLocation(this.sheet, 'uA'), 0)
    gl.uniform1i(gl.getUniformLocation(this.sheet, 'uB'), 1)
    gl.uniform1f(gl.getUniformLocation(this.sheet, 'uSpread'), this.spread ? 1 : 0)
    gl.uniform3f(gl.getUniformLocation(this.sheet, 'uPaper'), ...this.paper)
    gl.uniform2f(gl.getUniformLocation(this.sheet, 'uTexel'), ...this.texel)
    gl.uniform1f(gl.getUniformLocation(this.sheet, 'uDepth'), depth * sheetWidth)
    // The front shows the right part of `a`; the back of a spread's sheet is
    // the left page of `b`, which lands mirrored about the spine.
    gl.uniform2f(gl.getUniformLocation(this.sheet, 'uFront'), spine, sheetWidth)
    gl.uniform2f(gl.getUniformLocation(this.sheet, 'uBack'), spine, -sheetWidth)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.mesh)
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.DYNAMIC_DRAW)
    const pos = gl.getAttribLocation(this.sheet, 'aPos')
    const sheet = gl.getAttribLocation(this.sheet, 'aSheet')
    gl.enableVertexAttribArray(pos)
    gl.enableVertexAttribArray(sheet)
    gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 24, 0)
    gl.vertexAttribPointer(sheet, 3, gl.FLOAT, false, 24, 12)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, (columns + 1) * 2)
    gl.disableVertexAttribArray(pos)
    gl.disableVertexAttribArray(sheet)
  }

  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

export type TurnPictures = {
  /** Pictures of the whole reading area, for the earlier and the later page. */
  earlier: () => Promise<TexImageSource>
  later: () => Promise<TexImageSource>
  spread: boolean
  paper: string
}

/** One turn at a time on a canvas over the page: follows a drag, then plays
 * the rest at a steady speed, as Play Books does (400 ms for a whole single
 * page, 250 ms for a spread). */
export class CurlTurn {
  private renderer: CurlRenderer | null = null
  private turn: { forward: boolean; spread: boolean; t: number; offset: number; ready: Promise<boolean>; shown: boolean } | null = null
  private frame = 0

  constructor(private canvas: HTMLCanvasElement) {}

  active() { return this.turn !== null }

  /** The canvas fills its parent and is not laid out while hidden. */
  private size() {
    // Exact, not clientWidth: that is rounded to whole CSS pixels, and with a
    // fractional pixel ratio the canvas would come out a pixel off and be
    // rescaled on screen, blurring the text into looking bold.
    const area = this.canvas.parentElement?.getBoundingClientRect()
    return { width: area?.width ?? 0, height: area?.height ?? 0 }
  }

  private start(forward: boolean, pictures: TurnPictures) {
    if (reducedMotion()) return null
    try { this.renderer ??= new CurlRenderer(this.canvas) } catch { return null }
    const renderer = this.renderer
    const turn = {
      forward, spread: pictures.spread, t: this.rest(forward, pictures.spread), offset: 0, shown: false,
      ready: Promise.resolve(false),
    }
    turn.ready = Promise.all([pictures.earlier(), pictures.later()]).then(([a, b]) => {
      if (this.turn !== turn) return false
      const { width, height } = this.size()
      this.canvas.width = Math.round(width * devicePixelRatio)
      this.canvas.height = Math.round(height * devicePixelRatio)
      renderer.load(a, b, pictures.spread, pictures.paper)
      return true
    }, () => false)
    this.turn = turn
    return turn
  }

  /** Where a turn starts: the earlier page flat, or the later one out of sight. */
  private rest(forward: boolean, spread: boolean) { return forward ? 0 : spread ? 1 : hiddenTurn }
  /** Where it ends. */
  private end(forward: boolean, spread: boolean) { return this.rest(!forward, spread) }

  private draw() {
    const turn = this.turn
    if (!turn || !this.renderer) return
    this.renderer.draw(turn.t)
    if (!turn.shown) { turn.shown = true; this.canvas.hidden = false }
  }

  /** Follows a finger `offset` CSS pixels from where it went down. */
  follow(forward: boolean, offset: number, pictures: TurnPictures) {
    const turn = this.turn?.forward === forward ? this.turn : this.start(forward, pictures)
    if (!turn) return
    turn.offset = offset
    const width = this.size().width * (turn.spread ? 0.5 : 1)
    if (!width) return
    const edge = (forward ? 1 : turn.spread ? -1 : 0) + offset / width
    const from = this.rest(forward, turn.spread), to = this.end(forward, turn.spread)
    turn.t = Math.min(Math.max(from, to), Math.max(Math.min(from, to), turnForEdge(edge, turn.spread)))
    void turn.ready.then(ready => {
      if (!ready || this.turn !== turn) return
      cancelAnimationFrame(this.frame)
      this.frame = requestAnimationFrame(() => this.draw())
    })
  }

  private async play(to: number, spread: boolean) {
    const turn = this.turn
    if (!turn || !(await turn.ready) || this.turn !== turn) return
    const whole = spread ? 250 : 400
    const span = Math.abs(this.end(true, spread) - this.rest(true, spread))
    const from = turn.t
    const duration = whole * Math.abs(to - from) / span
    const started = performance.now()
    cancelAnimationFrame(this.frame)
    await new Promise<void>(resolve => {
      const step = (now: number) => {
        if (this.turn !== turn) { resolve(); return }
        const progress = duration ? Math.min(1, (now - started) / duration) : 1
        turn.t = from + (to - from) * progress
        this.draw()
        if (progress < 1) this.frame = requestAnimationFrame(step)
        else resolve()
      }
      this.frame = requestAnimationFrame(step)
    })
  }

  /** Plays the rest of a turn (the whole of it after a tap). `moving` is
   * called as it starts, to bring the next page in under the canvas. Returns
   * whether the turn was drawn; the canvas stays up until `hide`. */
  async finish(forward: boolean, pictures: TurnPictures, moving: () => void) {
    if (this.turn && this.turn.forward !== forward) this.hide()
    const turn = this.turn ?? this.start(forward, pictures)
    if (!turn || !(await turn.ready) || this.turn !== turn) { moving(); return false }
    moving()
    await this.play(this.end(forward, turn.spread), turn.spread)
    return this.turn === turn
  }

  /** Lets a dragged page fall back. */
  async cancel() {
    const turn = this.turn
    if (!turn) return
    await this.play(this.rest(turn.forward, turn.spread), turn.spread)
    if (this.turn === turn) this.hide()
  }

  hide() {
    cancelAnimationFrame(this.frame)
    this.turn = null
    this.canvas.hidden = true
  }

  dispose() {
    this.hide()
    this.renderer?.dispose()
    this.renderer = null
  }
}
