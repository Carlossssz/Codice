import { useEffect, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { checkForUpdate, dismissUpdate, installUpdate, noteLines, notesSince, updatesAvailable, useAppUpdate, type UpdateState } from "./updates";
import { t, tm } from "../i18n/index.ts";

function sizeLabel(bytes: number) {
  return bytes > 0 ? t(" · {0} MB", (bytes / 1024 / 1024).toFixed(1).replace(".", ",")) : "";
}

function Notes({ notes: all, current }: { notes: string; current?: string }) {
  const { notes, versions } = notesSince(all, current);
  const lines = noteLines(notes);
  if (!lines.length) return <p className="update-empty">{t("Correções e melhorias.")}</p>;
  const blocks: ReactNode[] = [];
  let items: string[] = [];
  const flush = () => {
    if (items.length) blocks.push(<ul key={blocks.length}>{items.map((text, index) => <li key={index}>{text}</li>)}</ul>);
    items = [];
  };
  for (const line of lines) {
    if (line.item) { items.push(line.text); continue; }
    flush();
    blocks.push(versions.includes(line.text) ? <h3 key={blocks.length}>{line.text}</h3> : <p key={blocks.length}>{line.text}</p>);
  }
  flush();
  return <div className="update-notes">{blocks}</div>;
}

function progressOf(update: UpdateState) {
  if (update.state === "downloading") return t("Baixando… {0}%", update.progress);
  if (update.state === "installing") return t("Instalando…");
  if (update.state === "permission") return t("Permita a instalação nas configurações do Android e volte ao app.");
  return "";
}

/** The window offering a new version, with what it brings: shown each time
 * the app opens with internet until the reader updates. */
export function UpdateDialog() {
  const { update, offered, showing } = useAppUpdate();
  if (!showing || !offered) return null;
  const busy = update.state === "downloading" || update.state === "installing" || update.state === "permission";
  const progress = progressOf(update);
  return <dialog className="book-sheet update-dialog" aria-label={t("Nova versão {0}", offered.version)}
    ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => { e.preventDefault(); if (!busy) dismissUpdate(); }}>
    <div className="sheet-content">
      <header className="sheet-header">
        <div>
          <h2>{t("Nova versão {0}", offered.version)}</h2>
          <p>{update.current ? t("Você está na {0}", update.current) : t("Uma atualização está disponível")}{sizeLabel(offered.size)}</p>
        </div>
      </header>
      <Notes notes={offered.notes} current={update.current}/>
      {progress && <div className="update-progress" role="status">
        <span>{progress}</span>
        {update.state === "downloading" && <i style={{ width: update.progress + "%" }}/>}
      </div>}
      {update.state === "error" && <p role="alert">{tm(update.message)}</p>}
      <footer>
        <button disabled={busy} onClick={dismissUpdate}>{t("Depois")}</button>
        <button className="primary" disabled={busy} onClick={installUpdate}>{update.state === "error" ? t("Tentar de novo") : t("Atualizar")}</button>
      </footer>
    </div>
  </dialog>;
}

/** The version installed and, on Android, a button to update. */
export function useInstalledVersion() {
  const { update } = useAppUpdate();
  const [version, setVersion] = useState("");
  useEffect(() => {
    if (isTauri()) getVersion().then(setVersion).catch(() => {});
  }, []);
  return update.current || version;
}

export function updateSummary(update: UpdateState) {
  switch (update.state) {
    case "checking": return t("Verificando…");
    case "current": return t("Você tem a versão mais recente");
    case "offline": return t("Sem conexão para verificar");
    case "available": return t("Versão {0} disponível", update.version);
    case "downloading": return t("Baixando… {0}%", update.progress);
    case "installing": return t("Instalando…");
    case "permission": return t("Aguardando permissão para instalar");
    case "error": return update.message;
    default: return t("Verificar atualizações");
  }
}

export { checkForUpdate, installUpdate, updatesAvailable, useAppUpdate };
