import { languageName, type Translated } from './translate'
import { t, tm } from "../i18n/index.ts";

export type TranslationState = { original: string } & (
  { state: 'loading' } | { state: 'done'; result: Translated } | { state: 'error'; message: string })

/** The translation of the selected passage, in a small window over the page.
 * A tap outside or "Fechar" closes it. */
export function TranslationCard({ value, copy, close, retry }: {
  value: TranslationState; copy: (text: string) => void; close: () => void; retry: () => void
}) {
  const from = value.state === 'done' && value.result.source ? t("Do {0}", languageName(value.result.source)) : t("Tradução")
  return <div className="reader-translation-backdrop" onClick={event => { if (event.target === event.currentTarget) close() }}>
    <section className="reader-translation" role="dialog" aria-label={t("Tradução")} aria-busy={value.state === 'loading'}>
      <header>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 5h9M8.5 3v2M6 5c.5 3 2.6 5.4 5.5 6.5M11 5c-.6 3.6-3 6.4-6.5 7.5"/><path d="m12 21 4.5-10 4.5 10M13.6 17.5h5.8"/>
        </svg>
        <span>{t("{0} para o português", from)}</span>
        {value.state === 'done' && value.result.offline && <small>{t("no aparelho")}</small>}
      </header>
      <p className="reader-translation-original">{value.original}</p>
      {value.state === 'loading' && <div className="reader-translation-loading" aria-label={t("Traduzindo")}><i/><i/><i/></div>}
      {value.state === 'done' && <p className="reader-translation-text">{value.result.text}</p>}
      {value.state === 'error' && <p className="reader-translation-error" role="alert">{tm(value.message)}</p>}
      <footer>
        {value.state === 'done' && <button type="button" onClick={() => copy(value.result.text)}>{t("Copiar tradução")}</button>}
        {value.state === 'error' && <button type="button" onClick={retry}>{t("Tentar de novo")}</button>}
        <button type="button" onClick={close}>{t("Fechar")}</button>
      </footer>
    </section>
  </div>
}
