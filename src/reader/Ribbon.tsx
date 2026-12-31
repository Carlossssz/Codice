import { useEffect, useRef, useState, type ReactNode } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { type Preferences } from './engine'
import { columnsOf, maxMargin, withSpread } from './pageArea'
import { useWindowSize } from '../platform'
import { Choice } from '../Choice'
import { ColorChoice } from './ColorChoice'
import { builtinFonts, importFont, pickFontFile, userPrefix, useUserFonts } from './fonts'
import { t, tm, locale } from "../i18n/index.ts";

/** Windows: the book's Aparência as a text editor's toolbar on top of the
 * page, shown with the reader's bars (pedido do Carlos). Colors and the font
 * size stay on the bar; the rest open in small menus below their button, as
 * in Google Docs. At the right end, the window's own buttons: the reader's
 * window has no frame, so nothing moves when the bars hide. `fixed`: a PDF. */
export function Ribbon({ value, onChange, onCreatePreset, onOpenSettings, fixed }: {
  value: Preferences; onChange: (prefs: Preferences) => void; onCreatePreset?: () => void; onOpenSettings?: () => void; fixed: boolean
}) {
  function change<K extends keyof Preferences>(key: K, next: Preferences[K]) {
    onChange({ ...value, [key]: next })
  }
  const widest = maxMargin(useWindowSize().width, value)
  const userFonts = useUserFonts()
  const [fontError, setFontError] = useState('')
  const fonts = [...builtinFonts, ...userFonts.map(font => ({ value: userPrefix + font.family, label: font.family }))]
  async function addFont() {
    setFontError('')
    try {
      const file = await pickFontFile()
      if (file) change('family', userPrefix + await importFont(file))
    } catch (cause) {
      setFontError(cause instanceof Error ? cause.message : String(cause))
    }
  }
  const number = (key: Numeric, label: string, disabled = false) => {
    const [min, limit, by] = limits[key]
    const max = key === 'horizontalMargin' ? widest : limit
    const current = Math.min(max, value[key])
    const step = (direction: number) => change(key, Math.min(max, Math.max(min, Number((current + direction * by).toFixed(1)))))
    return <span className="ribbon-number" role="group" aria-label={label} title={label}>
      <button type="button" aria-label={t("Diminuir {0}", label.toLocaleLowerCase('pt'))} disabled={disabled || current <= min} onClick={() => step(-1)}>−</button>
      {key === 'horizontalMargin' ? <TypedNumber label={label} value={current} max={max} disabled={disabled} onChange={next => change(key, next)}/>
        : <output>{format(current)}</output>}
      <button type="button" aria-label={t("Aumentar {0}", label.toLocaleLowerCase('pt'))} disabled={disabled || current >= max} onClick={() => step(1)}>+</button>
    </span>
  }
  const alignment = alignments.find(([align]) => align === value.alignment) ?? alignments[0]

  return <div className="ribbon" role="toolbar" aria-label={t("Aparência")} data-tauri-drag-region>
    <div className="ribbon-tools" data-tauri-drag-region>
      <span className="ribbon-list ribbon-colors" title={t("Cores")}>
        <Choice label={t("Cores")} dialogClassName="reader-colors" header={<div className="preset-colors">
            <ColorChoice label={t("Página")} buttonText={t("Página")} value={value.paper} onChange={paper => change('paper', paper)}/>
            <ColorChoice label={t("Texto")} buttonText={t("Texto")} value={value.ink} onChange={ink => change('ink', ink)}/>
          </div>} value={value.colorPresets.find(item => item.ink === value.ink && item.paper === value.paper)?.name ?? ''}
          placeholder={t("Personalizada")} options={value.colorPresets.map(item => ({
            value: item.name, label: item.name,
            icon: <span className="reader-preset-swatch" style={{ color: item.ink, backgroundColor: item.paper }} aria-hidden="true">Aa</span>,
          }))}
          action={onCreatePreset && { label: t("Criar predefinição"), run: onCreatePreset }}
          onChange={name => {
            const preset = value.colorPresets.find(item => item.name === name)
            if (preset) onChange({ ...value, ink: preset.ink, paper: preset.paper })
          }}/>
      </span>
      {!fixed && <>
        <i className="ribbon-divider" aria-hidden="true"/>
        <Menu label={t("Fonte")} className="ribbon-font" trigger={<span className="ribbon-font-name">
          {fonts.find(font => font.value === value.family)?.label ?? t("Fonte")}</span>}>
          {close => <>
            {fonts.map(font => <Item key={font.value} on={value.family === font.value} onClick={() => { change('family', font.value); close() }}>{font.label}</Item>)}
            <hr/>
            <Item onClick={() => { close(); void addFont() }}>{t("Importar fonte…")}</Item>
          </>}
        </Menu>
        {number('size', t("Tamanho da fonte"))}
        <i className="ribbon-divider" aria-hidden="true"/>
        <Menu label={t("Alinhamento")} trigger={icon(alignment[2])}>
          {() => <>
            <div className="ribbon-menu-icons" role="radiogroup" aria-label={t("Alinhamento")}>
              {alignments.map(([align, label, path]) => <button key={align} type="button" role="radio" aria-checked={value.alignment === align}
                aria-label={label} title={label} onClick={() => change('alignment', align)}>{icon(path)}</button>)}
            </div>
            {(value.alignment === 'justify' || value.alignment === 'original') && <>
              <hr/>
              <Switch on={value.hyphenation} onClick={() => change('hyphenation', !value.hyphenation)}>{t("Quebrar palavras no fim da linha")}</Switch>
            </>}
          </>}
        </Menu>
        <Menu label={t("Altura da linha")} trigger={icon(paths.leading)}>
          {close => <>
            {leadings.map(leading => <Item key={leading} on={Math.abs(value.leading - leading) < 0.05}
              onClick={() => { change('leading', leading); close() }}>{format(leading)}</Item>)}
            <hr/>
            <div className="ribbon-menu-row">{t("Personalizada")} {number('leading', t("Altura da linha"))}</div>
          </>}
        </Menu>
        <Menu label={t("Margens")} trigger={icon(paths.margins)}>
          {close => <>
            <Switch on={value.margins} onClick={() => change('margins', !value.margins)}>{t("Margens laterais")}</Switch>
            <hr/>
            {margins.filter(margin => margin <= widest).map(margin => <Item key={margin} on={value.margins && value.horizontalMargin === margin} disabled={!value.margins}
              onClick={() => { change('horizontalMargin', margin); close() }}>{margin} px</Item>)}
            <hr/>
            <div className="ribbon-menu-row" aria-disabled={!value.margins}>{t("Personalizada")} {number('horizontalMargin', t("Margem horizontal"), !value.margins)}</div>
          </>}
        </Menu>
      </>}
      <i className="ribbon-divider" aria-hidden="true"/>
      <Menu label={t("Página")} trigger={icon(columnsOf(value) === 2 ? paths.twoPages : paths.onePage)}>
        {close => <>
          <Item on={columnsOf(value) === 1} onClick={() => { onChange(withSpread(value, 'none')); close() }}>{t("Uma página")}</Item>
          <Item on={columnsOf(value) === 2} onClick={() => { onChange(withSpread(value, 'always')); close() }}>{t("Duas páginas")}</Item>
          <hr/>
          <Item on={!value.scroll} onClick={() => { change('scroll', false); close() }}>{t("Virar para o lado")}</Item>
          <Item on={value.scroll} onClick={() => { change('scroll', true); close() }}>{t("Rolar para baixo")}</Item>
        </>}
      </Menu>
    </div>
    {fontError && <p className="ribbon-error" role="alert">{tm(fontError)}</p>}
    {onOpenSettings && <button type="button" className="ribbon-settings" aria-label={t("Configurações")} title={t("Configurações")}
      onClick={onOpenSettings}>{icon('M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4')}</button>}
    <WindowButtons/>
  </div>
}

/** Minimize, maximize and close, for the reader's frameless window. */
export function WindowButtons() {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (!isTauri()) return
    const window = getCurrentWindow()
    let active = true
    const check = () => void window.isMaximized().then(value => { if (active) setMaximized(value) }, () => undefined)
    check()
    addEventListener('resize', check)
    return () => { active = false; removeEventListener('resize', check) }
  }, [])
  if (!isTauri()) return null
  const window = getCurrentWindow()
  return <div className="ribbon-window">
    <button type="button" aria-label={t("Minimizar")} title={t("Minimizar")} onClick={() => void window.minimize()}>{icon("M5 12h14")}</button>
    <button type="button" aria-label={maximized ? t("Restaurar") : t("Maximizar")} title={maximized ? t("Restaurar") : t("Maximizar")}
      onClick={() => void window.toggleMaximize()}>{icon(maximized ? "M8 8h11v11H8ZM5 16V5h11" : "M5 5h14v14H5Z")}</button>
    <button type="button" className="ribbon-close" aria-label={t("Fechar")} title={t("Fechar")} onClick={() => void window.close()}>{icon("m6 6 12 12M18 6 6 18")}</button>
  </div>
}

/** A button with a small menu below it; it closes on a click outside or Esc. */
function Menu({ label, trigger, className, children }: {
  label: string; trigger: ReactNode; className?: string; children: (close: () => void) => ReactNode
}) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!at) return
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) setAt(null)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setAt(null) } }
    addEventListener('pointerdown', outside, true)
    addEventListener('keydown', escape, true)
    return () => { removeEventListener('pointerdown', outside, true); removeEventListener('keydown', escape, true) }
  }, [at])
  // Kept inside the window: a menu near the right edge opens to the left.
  useEffect(() => {
    const el = menu.current
    if (!at || !el) return
    const over = el.getBoundingClientRect().right - (innerWidth - 8)
    if (over > 0) setAt({ ...at, left: at.left - over })
  }, [at])
  return <span className={'ribbon-menu-anchor ' + (className ?? '')}>
    <button ref={button} type="button" className="ribbon-menu-button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={!!at}
      onClick={() => {
        if (at) { setAt(null); return }
        const rect = button.current!.getBoundingClientRect()
        setAt({ left: rect.left, top: rect.bottom + 4 })
      }}>
      {trigger}{icon("m7 10 5 5 5-5")}
    </button>
    {at && <div ref={menu} className="ribbon-menu" role="menu" aria-label={label} style={at}>{children(() => setAt(null))}</div>}
  </span>
}

function Item({ on, disabled, onClick, children }: { on?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="ribbon-item" role={on == null ? 'menuitem' : 'menuitemcheckbox'} aria-checked={on}
    disabled={disabled} onClick={onClick}>
    <span className="ribbon-check" aria-hidden="true">{on ? '✓' : ''}</span>{children}
  </button>
}

/** Something to turn on or off, not one of a list: a switch, as in the
 * phone's Aa. With only a check mark, off it looked like a heading. */
function Switch({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="ribbon-item ribbon-switch" role="menuitemcheckbox" aria-checked={on} onClick={onClick}>
    {children}<span aria-hidden="true"/>
  </button>
}

/** A number that can also be typed: it is used a moment after the last key, or on Enter. */
function TypedNumber({ label, value, max, disabled, onChange }: { label: string; value: number; max: number; disabled: boolean; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value))
  const apply = useRef(onChange)
  apply.current = onChange
  const timer = useRef(0)
  useEffect(() => setText(String(value)), [value])
  function use(typed: string) {
    clearTimeout(timer.current)
    if (!typed) return
    const next = Math.min(max, Number(typed))
    setText(String(next))
    if (next !== value) apply.current(next)
  }
  return <input type="text" inputMode="numeric" aria-label={label} value={text} disabled={disabled}
    onFocus={event => event.target.select()}
    onChange={event => {
      const typed = event.target.value.replace(/\D/g, '').slice(0, 4)
      setText(typed)
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => use(typed), 700)
    }}
    onKeyDown={event => { if (event.key === 'Enter') use(text) }}/>
}

type Numeric = 'size' | 'leading' | 'horizontalMargin'
const limits = { size: [12, 40, 1], leading: [1, 2.5, 0.1], horizontalMargin: [0, Infinity, 1] } as const
const leadings = [1.2, 1.4, 1.6, 1.8, 2, 2.4]
const margins = [0, 10, 25, 40, 64, 100, 150, 200]
const format = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 1 })

const paths = {
  original: 'M6 3h9l3 3v15H6ZM9 9h6M9 12.5h6M9 16h4',
  left: 'M4 6h16M4 10h10M4 14h16M4 18h10',
  center: 'M4 6h16M7 10h10M4 14h16M7 18h10',
  right: 'M4 6h16M10 10h10M4 14h16M10 18h10',
  justify: 'M4 6h16M4 10h16M4 14h16M4 18h16',
  leading: 'M10 6h10M10 12h10M10 18h10M5 4v16M3 6l2-2 2 2M3 18l2 2 2-2',
  margins: 'M4 4v16M20 4v16M8 8h8M8 12h8M8 16h6',
  onePage: 'M7 4h10v16H7Z',
  twoPages: 'M3 5h8v14H3ZM13 5h8v14h-8Z',
}

const alignments: [Preferences['alignment'], string, string][] = [
  ['original', t("Original do livro"), paths.original], ['left', t("À esquerda"), paths.left], ['center', t("Centro"), paths.center],
  ['right', t("À direita"), paths.right], ['justify', t("Justificado"), paths.justify],
]

function icon(path: string) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg>
}
