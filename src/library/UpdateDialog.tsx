import { useEffect, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { checkForUpdate, dismissUpdate, installUpdate, noteLines, notesSince, updatesAvailable, useAppUpdate, type UpdateState } from "./updates";

function sizeLabel(bytes: number) {
  return bytes > 0 ? ` · ${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB` : "";
}

function Notes({ notes: all, current }: { notes: string; current?: string }) {
  const { notes, versions } = notesSince(all, current);
  const lines = noteLines(notes);
  if (!lines.length) return <p className="update-empty">Correções e melhorias.</p>;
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
  if (update.state === "downloading") return `Baixando… ${update.progress}%`;
  if (update.state === "installing") return "Instalando…";
  if (update.state === "permission") return "Permita a instalação nas configurações do Android e volte ao app.";
  return "";
}

/** The window offering a new version, with what it brings: shown each time
 * the app opens with internet until the reader updates. */
export function UpdateDialog() {
  const { update, offered, showing } = useAppUpdate();
  if (!showing || !offered) return null;
  const busy = update.state === "downloading" || update.state === "installing" || update.state === "permission";
  const progress = progressOf(update);
  return <dialog className="book-sheet update-dialog" aria-label={"Nova versão " + offered.version}
    ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => { e.preventDefault(); if (!busy) dismissUpdate(); }}>
    <div className="sheet-content">
      <header className="sheet-header">
        <div>
          <h2>Nova versão {offered.version}</h2>
          <p>{update.current ? `Você está na ${update.current}` : "Uma atualização está disponível"}{sizeLabel(offered.size)}</p>
        </div>
      </header>
      <Notes notes={offered.notes} current={update.current}/>
      {progress && <div className="update-progress" role="status">
        <span>{progress}</span>
        {update.state === "downloading" && <i style={{ width: update.progress + "%" }}/>}
      </div>}
      {update.state === "error" && <p role="alert">{update.message}</p>}
      <footer>
        <button disabled={busy} onClick={dismissUpdate}>Depois</button>
        <button className="primary" disabled={busy} onClick={installUpdate}>{update.state === "error" ? "Tentar de novo" : "Atualizar"}</button>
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
    case "checking": return "Verificando…";
    case "current": return "Você tem a versão mais recente";
    case "offline": return "Sem conexão para verificar";
    case "available": return `Versão ${update.version} disponível`;
    case "downloading": return `Baixando… ${update.progress}%`;
    case "installing": return "Instalando…";
    case "permission": return "Aguardando permissão para instalar";
    case "error": return update.message;
    default: return "Verificar atualizações";
  }
}

export { checkForUpdate, installUpdate, updatesAvailable, useAppUpdate };
