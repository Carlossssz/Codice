import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Book } from "./catalog";
import { Choice } from "../Choice";

export interface Collection { id: string; name: string; books: string[] }
const list = () => invoke<Collection[]>("list_collections");

interface Props {
  books: Book[];
  selected: string;
  items: Collection[];
  select: (id: string) => void;
  update: (items: Collection[]) => void;
}
export function Collections({ books, selected, items, select, update }: Props) {
  const [dialog, show] = useState(false);
  const [editing, edit] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, confirm] = useState(false);
  const current = items.find(c => c.id === editing);
  const options = items.map(({ id, name }) => ({ value: id, label: name }));
  useEffect(() => {
    if (isTauri()) list().then(update).catch(e => setError(String(e)));
  }, [update]);
  async function action(run: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try { await run(); update(await list()); }
    catch(e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  function choose(id: string) {
    edit(id); setName(items.find(c=>c.id===id)?.name ?? ""); confirm(false);
  }
  return <>
    <div className="collection-controls">
      <Choice label="Filtrar coleção" value={selected}
        options={[{ value: "", label: "Todas as coleções" }, ...options]} onChange={select}/>
      <button disabled={!isTauri()} onClick={()=>{choose(selected);show(true)}}>Gerenciar coleções</button>
    </div>
    {error && !dialog && <p role="alert">{error}</p>}
    {dialog && <dialog className="collections-dialog" aria-label="Coleções" ref={el=>{if(el && !el.open) el.showModal()}} onCancel={()=>show(false)}>
      <h2>Coleções</h2>
      <fieldset disabled={busy}><Choice label="Editar coleção" value={editing}
        options={[{ value: "", label: "Nova coleção" }, ...options]} onChange={choose}/>
      <form onSubmit={e=>{e.preventDefault();void action(async()=>{
        if (editing) await invoke("rename_collection",{id:editing,name});
        else edit(await invoke<string>("create_collection",{name}));
      })}}>
        <label>Nome da coleção<input value={name} maxLength={200} required onChange={e=>setName(e.target.value)}/></label>
        <button disabled={!name.trim()} type="submit">{editing?"Salvar nome":"Criar coleção"}</button>
      </form>
      {current && <><h3>Livros da coleção</h3>
        <div className="membership-list">{books.length ? books.map(b=><label key={b.id}>
          <input type="checkbox" checked={current.books.includes(b.id)} onChange={e=>{
            const included=e.target.checked;
            void action(()=>invoke("set_membership",{collectionId:editing,bookId:b.id,included}));
          }}/>{b.title}
        </label>) : <p>Importe um EPUB para adicioná-lo à coleção.</p>}</div>
        {confirmDelete ? <div><p>Excluir a coleção “{current.name}”? Os livros continuarão na biblioteca.</p>
          <button onClick={()=>confirm(false)}>Cancelar</button> <button onClick={()=>void action(async()=>{
            await invoke("delete_collection",{id:editing});
            if (selected===editing) select(""); choose("");
          })}>Confirmar exclusão</button></div> :
          <button onClick={()=>confirm(true)}>Excluir coleção</button>}
      </>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer><button disabled={busy} onClick={()=>show(false)}>Fechar</button></footer>
    </dialog>}
  </>;
}
