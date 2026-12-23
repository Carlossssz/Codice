import { type Preferences } from './engine'
import { columnsOf, maxMargin } from './pageArea'
import { useWindowSize } from '../platform'
import { useState } from 'react'
import { Choice, type Option } from '../Choice'
import { ColorChoice } from './ColorChoice'
import { builtinFonts, importFont, pickFontFile, userPrefix, useUserFonts } from './fonts'
import { t, tm, locale } from "../i18n/index.ts";

/** `fixed`: a PDF, whose pages keep their own fonts and margins. */
type Props = { value: Preferences; onChange: (prefs: Preferences) => void; onCreatePreset?: () => void; fixed?: boolean }

const layouts: Option<Preferences['spread']>[] = [
  { value: 'none', label: t("Uma página") }, { value: 'always', label: t("Duas páginas") }
]
const readings: Option<'pages' | 'scroll'>[] = [
  { value: 'pages', label: t("Virar para o lado") }, { value: 'scroll', label: t("Rolar para baixo") }
]
const alignments: Option<Preferences['alignment']>[] = [
  { value: 'original', label: t("Original do livro") }, { value: 'left', label: t("À esquerda") },
  { value: 'center', label: t("Centro") }, { value: 'right', label: t("À direita") },
  { value: 'justify', label: t("Justificado") },
]
const adjustments = [
  ['size', t("Tamanho da fonte"), 12, 40, 1, 'px'],
  ['leading', t("Altura da linha"), 1, 2.5, 0.1, ''],
  ['horizontalMargin', t("Margem horizontal"), 0, Infinity, 1, 'px'],
] as const

export function Appearance({ value, onChange, onCreatePreset, fixed = false }: Props) {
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
  return <section className="reader-settings" aria-label={t("Personalização")}>
    <div className="reader-choice reader-preset-choice">{t("Cores")}
      <Choice label={t("Cores")} dialogClassName="reader-colors" header={<div className="preset-colors">
          <ColorChoice label={t("Página")} buttonText={t("Página")} value={value.paper} onChange={paper => change('paper', paper)}/>
          <ColorChoice label={t("Texto")} buttonText={t("Texto")} value={value.ink} onChange={ink => change('ink', ink)}/>
        </div>} value={value.colorPresets.find(item => item.ink === value.ink && item.paper === value.paper)?.name ?? ''}
        placeholder={t("Personalizada")} options={value.colorPresets.map(item => ({
          value: item.name,
          label: item.name,
          icon: <span className="reader-preset-swatch" style={{ color: item.ink, backgroundColor: item.paper }} aria-hidden="true">Aa</span>,
        }))}
        action={onCreatePreset && { label: t("Criar predefinição"), run: onCreatePreset }}
        onChange={name => {
          const preset = value.colorPresets.find(item => item.name === name)
          if (preset) onChange({ ...value, ink: preset.ink, paper: preset.paper })
        }}/>
    </div>
    {!fixed && <>
    <div className="reader-choice">{t("Fonte")}<Choice label={t("Fonte")} value={value.family} options={fonts} onChange={next => change('family', next)}
      action={{ label: t("Importar fonte"), run: () => void addFont() }}/>
      {fontError && <p className="reader-font-error" role="alert">{tm(fontError)}</p>}</div>
    <div className="reader-choice">{t("Alinhamento")}<Choice label={t("Alinhamento")} value={value.alignment} options={alignments} onChange={next => change('alignment', next)}/></div>
    {(value.alignment === 'justify' || value.alignment === 'original') &&
      <button className="reader-margin-toggle" type="button" role="switch" aria-checked={value.hyphenation}
        onClick={() => change('hyphenation', !value.hyphenation)}>{t("Quebrar palavras")} <span aria-hidden="true"/></button>}
    </>}
    <div className="reader-choice">{t("Layout")}<Choice label={t("Layout")} value={columnsOf(value) === 2 ? 'always' : 'none'} disabled={value.scroll} options={layouts} onChange={next => change('spread', next)}/></div>
    <div className="reader-choice">{t("Leitura")}<Choice label={t("Leitura")} value={value.scroll ? 'scroll' : 'pages'} options={readings} onChange={next => change('scroll', next === 'scroll')}/></div>
    {!fixed && <button className="reader-margin-toggle" type="button" role="switch" aria-checked={value.margins}
      onClick={() => change('margins', !value.margins)}>{t("Margens laterais")} <span aria-hidden="true"/></button>}
    {!fixed && adjustments.map(([key, label, min, limit, step, unit]) => {
      const max = key === 'horizontalMargin' ? widest : limit
      const current = Math.min(max, value[key])
      const disabled = key === 'horizontalMargin' && !value.margins
      const stepValue = (direction: number) => {
        const next = Number((current + direction * step).toFixed(1))
        change(key, Math.min(max, Math.max(min, next)))
      }
      return <div key={key} className="reader-adjustment" role="group" aria-label={label}>
        <span>{label}</span>
        <div className="reader-stepper">
          <button type="button" aria-label={t("Diminuir {0}", label.toLocaleLowerCase('pt'))} disabled={disabled || current <= min}
            onClick={() => stepValue(-1)}>−</button>
          <output>{current.toLocaleString(locale, { maximumFractionDigits: 1 })}{unit ? ' ' + unit : ''}</output>
          <button type="button" aria-label={t("Aumentar {0}", label.toLocaleLowerCase('pt'))} disabled={disabled || current >= max}
            onClick={() => stepValue(1)}>+</button>
        </div>
      </div>
    })}
  </section>
}
