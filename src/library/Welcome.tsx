import { useState } from "react";
import { isDesktop } from "../platform";
import { WindowButtons } from "../reader/Ribbon";
import { t } from "../i18n/index.ts";

const seenKey = "codice.welcome";

/** Whether the first-run screen was already answered on this device. */
export function welcomeSeen() {
  try { return localStorage.getItem(seenKey) === "1"; } catch { return true; }
}
function markSeen() {
  try { localStorage.setItem(seenKey, "1"); } catch { /* It shows again next time. */ }
}

/** The first screen of the app: keep the books in Google Drive, or not. */
export function Welcome({ onConnect, onSkip }: { onConnect: () => Promise<void>; onSkip: () => void }) {
  const [busy, setBusy] = useState(false);
  return <div className="welcome" data-tauri-drag-region={isDesktop || undefined} role="dialog" aria-modal="true" aria-labelledby="welcome-title">
    {isDesktop && <div className="top-window"><WindowButtons/></div>}
    <div className="welcome-content">
      <svg className="welcome-mark" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 5c3-1.3 6.5-1.3 10 1 3.5-2.3 7-2.3 10-1v14c-3-1.3-6.5-1.3-10 1-3.5-2.3-7-2.3-10-1ZM12 6v14"/>
      </svg>
      <h1 id="welcome-title">{t("Bem-vindo ao Códice")}</h1>
      <p>{t("Conecte sua conta Google para guardar seus livros no Google Drive. Eles ficam numa pasta “Códice” e aparecem na biblioteca de qualquer aparelho conectado; cada livro é baixado quando você toca nele.")}</p>
      <p className="welcome-small">{t("Na pasta “Códice” ficam só os livros; o progresso, as citações, os marcadores e as cores das páginas vão para uma área oculta do Drive, só do Códice. Você pode conectar ou trocar de conta depois em Configurações › Conta.")}</p>
      <div className="welcome-actions">
        <button className="primary" disabled={busy} onClick={async () => {
          setBusy(true);
          markSeen();
          try { await onConnect(); } finally { setBusy(false); }
        }}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path fill="#4285F4" d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3Z"/><path fill="#34A853" d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22Z"/><path fill="#FBBC05" d="M6.4 14c-.2-.6-.3-1.3-.3-2s.1-1.4.3-2V7.4H3.1a10 10 0 0 0 0 9.2L6.4 14Z"/><path fill="#EA4335" d="M12 5.9c1.5 0 2.8.5 3.8 1.5l2.9-2.9A10 10 0 0 0 3.1 7.4L6.4 10c.8-2.4 3-4.1 5.6-4.1Z"/></svg>
          {busy ? t("Conectando…") : t("Conectar com o Google")}
        </button>
        <button disabled={busy} onClick={() => { markSeen(); onSkip(); }}>{t("Agora não")}</button>
      </div>
    </div>
  </div>;
}
