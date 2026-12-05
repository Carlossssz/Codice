import { useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { Picker } from '../Choice'

type Color = { hue: number; saturation: number; light: number }

const swatches = [
  ['Preto', '#000000'], ['Carvão', '#202020'], ['Azul escuro', '#192b44'],
  ['Sépia', '#e9d6b1'], ['Creme', '#f5ebd6'], ['Branco', '#ffffff'],
]

function fromHex(hex: string): Color {
  const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const chroma = max - min
  const light = (max + min) / 2
  let hue = 0
  if (chroma) {
    if (max === r) hue = (g - b) / chroma
    else if (max === g) hue = (b - r) / chroma + 2
    else hue = (r - g) / chroma + 4
  }
  return {
    hue: (hue * 60 + 360) % 360,
    saturation: chroma ? 100 * chroma / (1 - Math.abs(2 * light - 1)) : 0,
    light: light * 100,
  }
}

function toHex({ hue, saturation, light }: Color) {
  const l = light / 100
  const chroma = (1 - Math.abs(2 * l - 1)) * saturation / 100
  const second = chroma * (1 - Math.abs((hue / 60) % 2 - 1))
  const sectors = [[chroma, second, 0], [second, chroma, 0], [0, chroma, second],
    [0, second, chroma], [second, 0, chroma], [chroma, 0, second]]
  return '#' + sectors[Math.floor(hue / 60)].map(value =>
    Math.round((value + l - chroma / 2) * 255).toString(16).padStart(2, '0')).join('')
}

function withTemperature(color: Color, temperature: number) {
  if (!temperature) return color
  const target = temperature > 0 ? 32 : 218
  const distance = (target - color.hue + 540) % 360 - 180
  const amount = Math.abs(temperature) / 100
  return {
    ...color,
    hue: (color.hue + distance * amount * .6 + 360) % 360,
    saturation: Math.max(color.saturation, amount * 24),
  }
}

export function ColorChoice({ label, value, onChange, trigger, buttonText = 'Escolher cor', disabled, onOpen, onClose }: {
  label: string; value: string; onChange: (color: string) => void; trigger?: ReactNode; disabled?: boolean
  buttonText?: string
  onOpen?: () => void; onClose?: () => void
}) {
  const [draft, setDraft] = useState(value)
  const [color, setColor] = useState(() => fromHex(value))
  const [temperature, setTemperature] = useState(0)
  const candidate = '#' + draft.trim().replace(/^#/, '')
  const valid = /^#[\da-f]{6}$/i.test(candidate)
  const shown = withTemperature(color, temperature)
  const angle = shown.hue * Math.PI / 180

  function chooseHex(hex: string) {
    setDraft(hex)
    setColor(fromHex(hex))
    setTemperature(0)
  }
  function adjust(patch: Partial<Color>, warmth = temperature) {
    const next = { ...color, ...patch }
    setColor(next)
    setTemperature(warmth)
    setDraft(toHex(withTemperature(next, warmth)))
  }
  function pick(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left - rect.width / 2
    const y = event.clientY - rect.top - rect.height / 2
    adjust({
      hue: (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360,
      saturation: Math.min(100, 200 * Math.hypot(x, y) / rect.width),
      light: color.light <= 2 || color.light >= 98 ? 50 : color.light,
    }, 0)
  }
  const controls = [
    { label: 'Tonalidade', value: shown.hue, min: 0, max: 359, suffix: '°',
      track: 'linear-gradient(to right,red,#ff0,#0f0,cyan,blue,magenta,red)',
      change: (hue: number) => adjust({ hue }, 0) },
    { label: 'Saturação', value: color.saturation, min: 0, max: 100, suffix: '%',
      track: `linear-gradient(to right,hsl(${shown.hue} 0% 50%),hsl(${shown.hue} 100% 50%))`,
      change: (saturation: number) => adjust({ saturation }) },
    { label: 'Luminosidade', value: color.light, min: 0, max: 100, suffix: '%',
      track: `linear-gradient(to right,#000,hsl(${shown.hue} ${shown.saturation}% 50%),#fff)`,
      change: (light: number) => adjust({ light }) },
    { label: 'Temperatura', value: temperature, min: -100, max: 100, suffix: '',
      track: 'linear-gradient(to right,#4f85d9,#c5c1bb,#f5a35d)',
      change: (warmth: number) => adjust({}, warmth) },
  ]

  return <Picker label={label} dialogClassName="color-picker" className={trigger ? 'highlight-custom' : undefined} disabled={disabled}
    trigger={trigger ?? <><span className="color-dot" style={{ backgroundColor: value }}/>{buttonText}</>}
    onOpen={() => { chooseHex(value); onOpen?.() }} onClose={onClose}>
    {close => <form className="color-editor" onSubmit={e => {
      e.preventDefault()
      e.stopPropagation()
      if (valid) { onChange(candidate.toLowerCase()); close() }
    }}>
      <div className="color-wheel" aria-label="Círculo cromático"
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); pick(e) }}
        onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) pick(e) }}
        style={{ background: 'radial-gradient(circle closest-side, #fff, transparent), conic-gradient(red, #ff0, #0f0, cyan, blue, magenta, red)' }}>
        <span style={{
          left: (50 + Math.sin(angle) * shown.saturation * .48) + '%',
          top: (50 - Math.cos(angle) * shown.saturation * .48) + '%',
        }}/>
      </div>
      <div className="color-controls">
        {controls.map(({ label, value, min, max, suffix, track, change }) => <label key={label}>
          <span className="color-control-name"><span>{label}</span><span aria-hidden="true">{Math.min(max, Math.round(value))}{suffix}</span></span>
          <input type="range" min={min} max={max} value={Math.min(max, Math.round(value))} aria-label={label}
            style={{ '--color-track': track } as CSSProperties} onChange={e => change(e.target.valueAsNumber)}/>
        </label>)}
      </div>
      <div className="color-swatches" role="group" aria-label="Cores rápidas">
        {swatches.map(([name, hex]) => <button key={hex} type="button" aria-label={name} aria-pressed={candidate.toLowerCase() === hex}
          style={{ backgroundColor: hex }} onClick={() => chooseHex(hex)}/>)}
      </div>
      <div className="color-result">
        <span className="color-preview" aria-label="Prévia da cor" style={{ backgroundColor: valid ? candidate : value }}/>
        <label>Código hexadecimal<input value={draft} onChange={e => {
          const hex = '#' + e.target.value.trim().replace(/^#/, '')
          setDraft(e.target.value)
          if (/^#[\da-f]{6}$/i.test(hex)) { setColor(fromHex(hex)); setTemperature(0) }
        }} maxLength={7} autoComplete="off" spellCheck={false}/></label>
        <button type="submit" className="primary" disabled={!valid}>Aplicar</button>
      </div>
    </form>}
  </Picker>
}
