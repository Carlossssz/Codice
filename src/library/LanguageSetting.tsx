import { useRef } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { t, LANGUAGES, chosenLanguage, language, setLanguage } from "../i18n/index.ts";

/** Configurações › Idioma: the language of the app, or the device's. */
export function LanguageSetting() {
  const dialog = useRef<HTMLDialogElement>(null);
  const chosen = chosenLanguage();
  const name = (id: string) => LANGUAGES.find(item => item.id === id)?.label ?? id;
  const label = (id: string) => id === "auto" ? t("Igual ao aparelho") : name(id);
  return <section aria-labelledby="library-settings-language">
    <h2 id="library-settings-language">{t("Idioma")}</h2>
    <div className="settings-card">
      <button className="settings-link" onClick={() => dialog.current?.showModal()}>
        <span className="settings-icon"><Icon name="language"/></span>
        <span className="settings-label">{chosen === "auto" ? `${label("auto")} · ${name(language)}` : name(chosen)}<small>{t("Idioma do app")}</small></span>
      </button>
    </div>
    {createPortal(<dialog ref={dialog} className="book-sheet app-picker" aria-label={t("Idioma")}
      onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <div className="sheet-content">
        <header className="sheet-header"><h2>{t("Idioma")}</h2>
          <button type="button" className="picker-close" aria-label={t("Fechar")} onClick={() => dialog.current?.close()}>×</button>
        </header>
        <div className="picker-options">
          {LANGUAGES.map(item => <button type="button" key={item.id} aria-pressed={item.id === chosen}
            onClick={() => { dialog.current?.close(); if (item.id !== chosen) setLanguage(item.id); }}>
            <span className="choice-option-label">{label(item.id)}</span>
            {item.id === chosen && <span aria-hidden="true">✓</span>}
          </button>)}
        </div>
      </div>
    </dialog>, document.body)}
  </section>;
}
