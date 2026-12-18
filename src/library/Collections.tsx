import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { createPortal } from "react-dom";
import type { Book } from "./catalog";
import { Icon } from "./Icon";

export interface Collection { id: string; name: string; books: string[] }
export const listCollections = () => invoke<Collection[]>("list_collections");
export const createCollection = (name: string) => invoke<string>("create_collection", { name });
export const setMembership = (collectionId: string, bookId: string, included: boolean) =>
  invoke<void>("set_membership", { collectionId, bookId, included });

/** What differs between an open collection and an open category. */
export interface GroupKind {
  noun: string; toList: string; placeholder: string;
  rename: (id: string, name: string) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
  setBook: (id: string, bookId: string, included: boolean) => Promise<unknown>;
}
const collectionKind: GroupKind = {
  noun: "coleção", toList: "às coleções", placeholder: "Nome da coleção",
  rename: (id, name) => invoke("rename_collection", { id, name }),
  remove: id => invoke("delete_collection", { id }),
  setBook: setMembership,
};

const norm = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt");
const count = (n: number) => n === 1 ? "1 livro" : n + " livros";
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

/** A small sheet that asks for a collection's name, to create or rename it. */
export function NameDialog({ title, initial = "", action, onSave, onClose, placeholder = "Nome da coleção" }: {
  title: string; initial?: string; action: string; placeholder?: string;
  onSave: (name: string) => Promise<void>; onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <dialog className="book-sheet collection-name" aria-label={title}
    ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}
    onClick={e => { if (!busy && e.target === e.currentTarget) onClose(); }}>
    <form className="sheet-content" onSubmit={async e => {
      e.preventDefault();
      setBusy(true); setError("");
      try { await onSave(name.trim()); onClose(); }
      catch (cause) { setError(errorText(cause)); }
      finally { setBusy(false); }
    }}>
      <header className="sheet-header"><h2>{title}</h2></header>
      <input value={name} maxLength={200} placeholder={placeholder} aria-label={placeholder} autoFocus
        onChange={e => setName(e.target.value)}/>
      {error && <p role="alert">{error}</p>}
      <div className="collection-buttons">
        <button type="button" disabled={busy} onClick={onClose}>Cancelar</button>
        <button type="submit" className="collection-primary" disabled={busy || !name.trim()}>{action}</button>
      </div>
    </form>
  </dialog>;
}

function Mosaic({ covers }: { covers: (string | null)[] }) {
  return <span className="collection-mosaic" aria-hidden="true" data-count={Math.min(covers.length, 3)}>
    {covers.length ? covers.slice(0, 3).map((cover, index) => cover ? <img key={index} alt="" src={cover}/> :
      <span key={index} className="collection-blank"/>) : <span className="collection-empty-cover"/>}
  </span>;
}

/** The Coleções section with no collection open: one tile per collection,
 * with its first covers, and a tile to create one. */
export function CollectionTiles({ books, items, open, refresh }: {
  books: Book[]; items: Collection[]; open: (id: string) => void; refresh: () => Promise<void>;
}) {
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const members = (collection: Collection) => collection.books
    .map(id => books.find(book => book.id === id)).filter((book): book is Book => !!book);
  // With more than 6 collections, a search by their names and the books in them.
  const searching = items.length > 6;
  const needle = searching ? norm(query.trim()) : "";
  const shown = !needle ? items : items.filter(collection =>
    norm([collection.name, ...members(collection).flatMap(book => [book.title, book.author])].join(" ")).includes(needle));
  return <>
    {!items.length && <div className="collections-intro">
      <span className="settings-icon"><Icon name="folder"/></span>
      <p>Coleções juntam livros do jeito que você quiser: um tema, um curso, uma estante para as férias. Um livro pode estar em várias.</p>
    </div>}
    {searching && <label className="library-search"><Icon name="search"/><input type="search" aria-label="Buscar coleção"
      placeholder="Buscar coleção ou livro" value={query} onChange={e => setQuery(e.target.value)}/></label>}
    {needle && !shown.length && <p className="collections-none">Nenhuma coleção encontrada.</p>}
    <div className="collection-tiles">
      {shown.map(collection => <button key={collection.id} className="collection-tile" onClick={() => open(collection.id)}>
        <Mosaic covers={members(collection).map(book => book.cover)}/>
        <span className="collection-tile-name">{collection.name}</span>
        <span className="collection-tile-count">{count(collection.books.length)}</span>
      </button>)}
      {!needle && <button className="collection-tile collection-new" onClick={() => setCreating(true)}>
        <span className="collection-mosaic" aria-hidden="true"><Icon name="plus"/></span>
        <span className="collection-tile-name">Nova coleção</span>
      </button>}
    </div>
    {creating && <NameDialog title="Nova coleção" action="Criar" onClose={() => setCreating(false)}
      onSave={async name => { const id = await createCollection(name); await refresh(); open(id); }}/>}
  </>;
}

/** The top of an open collection: its name, how many books, and the
 * buttons to add books, rename and delete it. */
export function CollectionBar({ books, collection, close, refresh, header, kind: k = collectionKind }: {
  books: Book[]; collection: Collection; close: () => void; refresh: () => Promise<void>;
  /** The library's top bar, which becomes the collection's own while it is
   * open (Carlos, 16/12/2026); none while books are being selected. */
  header: HTMLElement | null;
  /** A collection, or a category (Categories.tsx), which opens the same way. */
  kind?: GroupKind;
}) {
  const [dialog, setDialog] = useState<"" | "rename" | "delete" | "add">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  async function run(task: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await task(); await refresh(); }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  const shown = books.filter(book => norm(book.title + " " + book.author).includes(norm(query.trim())));
  return <>
    {header && createPortal(<>
      <button className="icon-button" aria-label={"Voltar " + k.toList} onClick={close}><Icon name="back"/></button>
      <div className="collection-bar-title"><h1>{collection.name}</h1><span>{count(collection.books.length)}</span></div>
      <button className="icon-button" aria-label={"Renomear " + k.noun} onClick={() => setDialog("rename")}><Icon name="pencil"/></button>
      <button className="icon-button" aria-label={"Excluir " + k.noun} onClick={() => setDialog("delete")}><Icon name="trash"/></button>
    </>, header)}
    <button className="collection-add" aria-label="Adicionar livros" title="Adicionar livros"
      onClick={() => { setQuery(""); setDialog("add"); }}><Icon name="plus"/></button>
    {error && !dialog && <p role="alert">{error}</p>}
    {dialog === "rename" && <NameDialog title={"Renomear " + k.noun} placeholder={k.placeholder} initial={collection.name} action="Salvar"
      onClose={() => setDialog("")}
      onSave={async name => { await k.rename(collection.id, name); await refresh(); }}/>}
    {dialog === "delete" && <dialog className="book-sheet" aria-label={"Excluir " + k.noun}
      ref={el => { if (el && !el.open) el.showModal(); }}
      onCancel={e => { e.preventDefault(); if (!busy) setDialog(""); }}
      onClick={e => { if (!busy && e.target === e.currentTarget) setDialog(""); }}>
      <div className="sheet-content">
        <header className="sheet-header"><h2>Excluir “{collection.name}”?</h2></header>
        <p className="sheet-text">Só a {k.noun} é excluída. Os livros continuam na biblioteca.</p>
        {error && <p role="alert">{error}</p>}
        <div className="collection-buttons">
          <button disabled={busy} onClick={() => setDialog("")}>Cancelar</button>
          <button className="collection-danger" disabled={busy} onClick={() => void run(async () => {
            await k.remove(collection.id);
            setDialog(""); close();
          })}>Excluir {k.noun}</button>
        </div>
      </div>
    </dialog>}
    {dialog === "add" && <dialog className="book-sheet collection-picker" aria-label={"Livros de " + collection.name}
      ref={el => { if (el && !el.open) { el.showModal(); (document.activeElement as HTMLElement | null)?.blur(); } }}
      onCancel={e => { e.preventDefault(); setDialog(""); }}
      onClick={e => { if (e.target === e.currentTarget) setDialog(""); }}>
      <div className="sheet-content">
        <header className="sheet-header"><div><h2>Livros da {k.noun}</h2><p>Toque para pôr ou tirar de “{collection.name}”</p></div></header>
        {books.length > 6 && <input type="search" value={query} placeholder="Buscar livro" aria-label="Buscar livro" onChange={e => setQuery(e.target.value)}/>}
        <div className="collection-picker-list">
          {shown.map(book => {
            const included = collection.books.includes(book.id);
            return <button key={book.id} role="checkbox" aria-checked={included} disabled={busy}
              onClick={() => void run(() => k.setBook(collection.id, book.id, !included))}>
              {book.cover ? <img alt="" src={book.cover}/> : <span className="collection-blank"/>}
              <span className="collection-picker-text"><strong>{book.title}</strong><small>{book.author || "Autoria desconhecida"}</small></span>
              <span className="collection-check" aria-hidden="true">{included && <Icon name="tick"/>}</span>
            </button>;
          })}
          {!books.length && <p className="sheet-text">Importe um livro para adicioná-lo à {k.noun}.</p>}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="collection-buttons"><button className="collection-primary" onClick={() => setDialog("")}>Pronto</button></div>
      </div>
    </dialog>}
  </>;
}
