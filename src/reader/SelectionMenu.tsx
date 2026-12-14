import { ColorChoice } from './ColorChoice'

const markers = [
  ['Amarelo', '#f4cc55'], ['Verde', '#8add87'], ['Azul', '#70c7f2'],
  ['Rosa', '#f39abc'], ['Roxo', '#c09bed'],
] as const

export function SelectionMenu({ text, copy, search, translate, mark, disabled, colorOpen, colorClose, error }: {
  text: string; copy: () => void; search: () => void; translate: () => void; mark?: (color: string) => void; disabled: boolean
  colorOpen: () => void; colorClose: () => void; error: string
}) {
  return <section className="reader-selection" aria-label="Texto selecionado" onMouseDown={event => {
    if (event.currentTarget.contains(event.target as Node) && (event.target as Element).closest('button')) event.preventDefault()
  }}>
    <blockquote>{text}</blockquote>
    <div className="reader-selection-actions">
      <button type="button" onClick={copy}>Copiar</button>
      <button type="button" onClick={search}>Pesquisar na Web</button>
      <button type="button" onClick={translate}>Traduzir</button>
    </div>
    {mark && <div className="reader-highlight-colors" role="group" aria-label="Salvar citação com marca-texto">
      {markers.map(([name, color]) => <button type="button" key={color} disabled={disabled} aria-label={'Marcar em ' + name.toLocaleLowerCase('pt')}
        onClick={() => mark(color)}><span style={{ backgroundColor: color }}/></button>)}
      <ColorChoice label="Cor personalizada" value={markers[0][1]} disabled={disabled} onChange={mark}
        onOpen={colorOpen} onClose={colorClose} trigger={<span className="highlight-rainbow" aria-hidden="true"/>}/>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>
}
