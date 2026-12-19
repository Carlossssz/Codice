import { ColorChoice } from './ColorChoice'
import { t, tm } from "../i18n/index.ts";

const markers = [
  [t("Amarelo"), '#f4cc55'], [t("Verde"), '#8add87'], [t("Azul"), '#70c7f2'],
  [t("Rosa"), '#f39abc'], [t("Roxo"), '#c09bed'],
] as const

export function SelectionMenu({ text, copy, search, translate, mark, disabled, colorOpen, colorClose, error }: {
  text: string; copy: () => void; search: () => void; translate: () => void; mark?: (color: string) => void; disabled: boolean
  colorOpen: () => void; colorClose: () => void; error: string
}) {
  return <section className="reader-selection" aria-label={t("Texto selecionado")} onMouseDown={event => {
    if (event.currentTarget.contains(event.target as Node) && (event.target as Element).closest('button')) event.preventDefault()
  }}>
    <blockquote>{text}</blockquote>
    <div className="reader-selection-actions">
      <button type="button" onClick={copy}>{t("Copiar")}</button>
      <button type="button" onClick={search}>{t("Pesquisar na Web")}</button>
      <button type="button" onClick={translate}>{t("Traduzir")}</button>
    </div>
    {mark && <div className="reader-highlight-colors" role="group" aria-label={t("Salvar citação com marca-texto")}>
      {markers.map(([name, color]) => <button type="button" key={color} disabled={disabled} aria-label={t("Marcar em {0}", name.toLocaleLowerCase('pt'))}
        onClick={() => mark(color)}><span style={{ backgroundColor: color }}/></button>)}
      <ColorChoice label={t("Cor personalizada")} value={markers[0][1]} disabled={disabled} onChange={mark}
        onOpen={colorOpen} onClose={colorClose} trigger={<span className="highlight-rainbow" aria-hidden="true"/>}/>
    </div>}
    {error && <p role="alert">{tm(error)}</p>}
  </section>
}
