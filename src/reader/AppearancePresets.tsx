import { useEffect, useState } from 'react'
import { type ColorPreset, type Preferences } from './engine'
import { ColorChoice } from './ColorChoice'
import { loadPreferences, savePreferences } from './preferences'
import { t, tm } from "../i18n/index.ts";

type Colors = Pick<ColorPreset, 'paper' | 'ink'>

function AppearanceFields({ value, onChange, disabled }: {
  value: Colors; onChange: (colors: Colors) => void; disabled: boolean
}) {
  return <>
    <div className="preset-sample preset-reading-preview" style={{ color: value.ink, backgroundColor: value.paper }}>
      <span>{t("Prévia de leitura")}</span>
      <p>{t("A chuva diminuiu. Da janela, ela viu as luzes da rua se acenderem uma a uma.")}</p>
    </div>
    <div className="preset-colors">
      <ColorChoice label={t("Página")} buttonText={t("Página")} value={value.paper}
        disabled={disabled} onChange={paper => onChange({ ink: value.ink, paper })}/>
      <ColorChoice label={t("Texto")} buttonText={t("Texto")} value={value.ink}
        disabled={disabled} onChange={ink => onChange({ ink, paper: value.paper })}/>
    </div>
  </>
}

export function AppearancePresets() {
  const [prefs, setPrefs] = useState<Preferences | null>(null)
  const [saveName, setSaveName] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ name: string; draft: ColorPreset } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => {
    let mounted = true
    loadPreferences().then(value => { if (mounted) setPrefs(value) })
      .catch(cause => { if (mounted) setError(String(cause)) })
    return () => { mounted = false }
  }, [])

  async function save(update: (current: Preferences) => Preferences, message: string) {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const next = update(await loadPreferences())
      await savePreferences(next)
      setPrefs(next)
      setStatus(message)
      return true
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return false }
    finally { setBusy(false) }
  }

  function apply({ ink, paper }: Colors, message = '') {
    void save(current => ({ ...current, ink, paper }), message)
  }

  function savePreset(preset: ColorPreset, originalName?: string) {
    return save(current => {
      if (current.colorPresets.some(item => item.name !== originalName &&
        item.name.toLocaleLowerCase('pt') === preset.name.toLocaleLowerCase('pt'))) {
        throw new Error(t("Já existe uma predefinição com esse nome."))
      }
      const colorPresets = originalName === undefined ? [...current.colorPresets, preset] :
        current.colorPresets.map(item => item.name === originalName ? preset : item)
      return { ...current, colorPresets }
    }, originalName === undefined ? t("Predefinição salva.") : t("Predefinição atualizada."))
  }

  if (!prefs) return <p role={error ? 'alert' : 'status'}>{error || t("Carregando cores…")}</p>
  return <section className="appearance-presets" aria-label={t("Predefinições de cores")}>
    <section className="preset-editor" aria-labelledby="current-appearance-title">
      <h2 id="current-appearance-title">{t("Cores atuais")}</h2>
      <AppearanceFields value={prefs} onChange={apply} disabled={busy}/>
      <footer>
        <button className="primary" type="button" disabled={busy} onClick={() => {
          setSaveName(''); setError(''); setStatus('')
        }}>{t("Salvar como predefinição")}</button>
      </footer>
    </section>
    {!!prefs.colorPresets.length && <h2 className="preset-list-title">{t("Predefinições salvas")}</h2>}
    {!!prefs.colorPresets.length && <ul className="preset-list">
      {prefs.colorPresets.map(preset => <li key={preset.name}>
        <span className="preset-sample" style={{ color: preset.ink, backgroundColor: preset.paper }} aria-hidden="true">Aa</span>
        <strong>{preset.name}</strong>
        <div className="preset-actions">
          <button type="button" disabled={busy || (preset.ink === prefs.ink && preset.paper === prefs.paper)}
            aria-label={t("Aplicar {0}", preset.name)} onClick={() => apply(preset, t("Predefinição aplicada."))}>{t("Aplicar")}</button>
          <button className="preset-icon-action" type="button" disabled={busy} aria-label={t("Editar {0}", preset.name)} onClick={() => {
            setEditing({ name: preset.name, draft: preset }); setError(''); setStatus('')
          }}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14 6 4 4m-13 9 4-.9 11-11a1.4 1.4 0 0 0 0-2l-1.1-1.1a1.4 1.4 0 0 0-2 0l-11 11Z"/></svg>
          </button>
          <button className="preset-icon-action preset-danger" type="button" disabled={busy} aria-label={t("Excluir {0}", preset.name)}
            onClick={() => { setRemoving(preset.name); setError(''); setStatus('') }}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13m-8 3v7m4-7v7"/></svg>
          </button>
        </div>
      </li>)}
    </ul>}
    {saveName !== null && <dialog className="book-sheet preset-dialog" aria-labelledby="preset-save-title"
      ref={el => { if (el && !el.open) el.showModal() }} onCancel={event => {
        if (busy) event.preventDefault()
        else { setSaveName(null); setError('') }
      }}>
      <form className="sheet-content" onSubmit={async event => {
        event.preventDefault()
        const name = saveName.trim()
        if (!name || busy) return
        if (await savePreset({ name, ink: prefs.ink, paper: prefs.paper })) setSaveName(null)
      }}>
        <header className="sheet-header"><h2 id="preset-save-title">{t("Salvar predefinição")}</h2></header>
        <label>{t("Nome da predefinição")}<input required autoFocus maxLength={80} value={saveName}
          onChange={e => setSaveName(e.target.value)}/></label>
        {error && <p role="alert">{tm(error)}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={() => { setSaveName(null); setError('') }}>{t("Cancelar")}</button>
          <button className="primary" type="submit" disabled={busy || !saveName.trim()}>{t("Salvar")}</button>
        </footer>
      </form>
    </dialog>}
    {editing && <dialog className="book-sheet preset-dialog" aria-labelledby="preset-edit-title"
      ref={el => { if (el && !el.open) el.showModal() }} onCancel={event => {
        if (busy) event.preventDefault()
        else { setEditing(null); setError('') }
      }}>
      <form className="sheet-content" onSubmit={async event => {
        event.preventDefault()
        const name = editing.draft.name.trim()
        if (!name || busy) return
        if (await savePreset({ ...editing.draft, name }, editing.name)) setEditing(null)
      }}>
        <header className="sheet-header"><h2 id="preset-edit-title">{t("Editar predefinição")}</h2></header>
        <label>{t("Nome da predefinição")}<input required maxLength={80} value={editing.draft.name}
          onChange={e => setEditing({ ...editing, draft: { ...editing.draft, name: e.target.value } })}/></label>
        <AppearanceFields value={editing.draft} disabled={busy}
          onChange={colors => setEditing({ ...editing, draft: { ...editing.draft, ...colors } })}/>
        {error && <p role="alert">{tm(error)}</p>}
        <footer>
          <button type="button" autoFocus disabled={busy} onClick={() => { setEditing(null); setError('') }}>{t("Cancelar")}</button>
          <button className="primary" type="submit" disabled={busy || !editing.draft.name.trim()}>{t("Salvar alterações")}</button>
        </footer>
      </form>
    </dialog>}
    {removing && <dialog className="book-sheet preset-dialog" aria-labelledby="preset-delete-title"
      ref={el => { if (el && !el.open) el.showModal() }} onCancel={event => {
        if (busy) event.preventDefault()
        else { setRemoving(null); setError('') }
      }}>
      <div className="sheet-content">
        <header className="sheet-header"><h2 id="preset-delete-title">{t("Excluir predefinição?")}</h2></header>
        <p>{removing}</p>
        {error && <p role="alert">{tm(error)}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={() => { setRemoving(null); setError('') }}>{t("Cancelar")}</button>
          <button type="button" className="preset-danger" disabled={busy} onClick={async () => {
            if (await save(current => ({ ...current, colorPresets: current.colorPresets.filter(item => item.name !== removing) }), t("Predefinição excluída."))) setRemoving(null)
          }}>{t("Excluir")}</button>
        </footer>
      </div>
    </dialog>}
    {error && saveName === null && !removing && !editing && <p role="alert">{tm(error)}</p>}
    {status && <p role="status">{status}</p>}
  </section>
}
