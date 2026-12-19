import { useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { t } from "../i18n/index.ts";

// The same color dialog as the widget editor's "Cor da lombada"
// (ColorPicker.kt): a square of saturation (across) and brightness (down)
// over a hue bar, the color and its hex code, and Cancelar / Usar.

type Hsv = { hue: number; saturation: number; value: number }

function fromHex(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const chroma = max - Math.min(r, g, b)
  let hue = 0
  if (chroma) {
    if (max === r) hue = (g - b) / chroma
    else if (max === g) hue = (b - r) / chroma + 2
    else hue = (r - g) / chroma + 4
  }
  return { hue: (hue * 60 + 360) % 360, saturation: max ? chroma / max : 0, value: max }
}

function toHex({ hue, saturation, value }: Hsv) {
  const channel = (n: number) => {
    const k = (n + hue / 60) % 6
    return value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1))
  }
  return '#' + [5, 3, 1].map(n => Math.round(channel(n) * 255).toString(16).padStart(2, '0')).join('')
}

const pure = (hue: number) => toHex({ hue, saturation: 1, value: 1 })

export function ColorChoice({ label, value, onChange, trigger, buttonText = t("Escolher cor"), disabled, onOpen, onClose }: {
  label: string; value: string; onChange: (color: string) => void; trigger?: ReactNode; disabled?: boolean
  buttonText?: string
  onOpen?: () => void; onClose?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [color, setColor] = useState(() => fromHex(value))
  const [draft, setDraft] = useState(value.toUpperCase())
  const dragging = useRef<'square' | 'bar' | null>(null)
  const hex = toHex(color)

  function open() {
    const start = /^#[\da-f]{6}$/i.test(value) ? value : '#000000'
    setColor(fromHex(start))
    setDraft(start.toUpperCase())
    onOpen?.()
    dialog.current?.showModal()
    // As on Android, the keyboard waits for a tap on the code.
    ;(document.activeElement as HTMLElement | null)?.blur()
  }
  function move(next: Hsv) {
    setColor(next)
    setDraft(toHex(next).toUpperCase())
  }
  function drag(event: PointerEvent<HTMLDivElement>, target: 'square' | 'bar') {
    const rect = event.currentTarget.getBoundingClientRect()
    const clamp = (n: number) => Math.min(1, Math.max(0, n))
    if (target === 'square') {
      move({ ...color, saturation: clamp((event.clientX - rect.left) / rect.width), value: 1 - clamp((event.clientY - rect.top) / rect.height) })
    } else {
      const knob = rect.height / 2
      move({ ...color, hue: Math.min(359.9, clamp((event.clientX - rect.left - knob) / (rect.width - 2 * knob)) * 360) })
    }
  }
  const handlers = (target: 'square' | 'bar') => ({
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => { dragging.current = target; e.currentTarget.setPointerCapture(e.pointerId); drag(e, target) },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => { if (dragging.current === target) drag(e, target) },
    onPointerUp: () => { dragging.current = null },
    onPointerCancel: () => { dragging.current = null },
  })
  const close = () => dialog.current?.close()

  return <>
    <button type="button" className={`picker-trigger ${trigger ? 'highlight-custom' : ''}`} aria-label={label}
      aria-haspopup="dialog" disabled={disabled} onClick={open}>
      {trigger ?? <><span className="color-dot" style={{ backgroundColor: value }}/>{buttonText}</>}
    </button>
    {createPortal(<dialog className="color-dialog" aria-label={label} ref={dialog} onClose={onClose}
      onClick={e => { if (e.target === e.currentTarget) close() }}>
      <h2>{label}</h2>
      <div className="color-square" role="slider" aria-label={t("Saturação e brilho")} aria-valuetext={hex.toUpperCase()}
        style={{ backgroundColor: pure(color.hue) }} {...handlers('square')}>
        <span className="color-ring" style={{ left: color.saturation * 100 + '%', top: (1 - color.value) * 100 + '%', backgroundColor: hex }}/>
      </div>
      <div className="color-hue" role="slider" aria-label={t("Matiz")} aria-valuemin={0} aria-valuemax={360} aria-valuenow={Math.round(color.hue)} {...handlers('bar')}>
        <span className="color-ring" style={{ left: `calc(13px + ${color.hue / 360} * (100% - 26px))`, backgroundColor: pure(color.hue) }}/>
      </div>
      <div className="color-code">
        <span className="color-swatch" style={{ backgroundColor: hex }} aria-hidden="true"/>
        <input value={draft} aria-label={t("Código da cor")} maxLength={7} autoComplete="off" spellCheck={false}
          onChange={e => {
            const typed = e.target.value.toUpperCase()
            setDraft(typed)
            const code = typed.replace(/^#/, '')
            if (/^[\dA-F]{6}$/.test(code)) setColor(fromHex('#' + code))
          }}/>
      </div>
      <div className="color-actions">
        <button type="button" onClick={close}>{t("Cancelar")}</button>
        <button type="button" className="color-use" onClick={() => { onChange(hex); close() }}>{t("Usar")}</button>
      </div>
    </dialog>, document.body)}
  </>
}
