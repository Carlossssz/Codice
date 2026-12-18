import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import type { Book } from "./catalog";
import { NameDialog, type GroupKind } from "./Collections";
import { Icon } from "./Icon";

/** Categorias (pedido do Carlos, 18/12/2026): Fantasia, História… Kept by
 * the device (categories.rs), the same for every profile. A book can be in
 * as many as wanted. They start with the usual ones, and new ones can be made. */
export interface Category { id: string; name: string; books: string[] }
export const listCategories = () => invoke<Category[]>("list_categories");
export const createCategory = (name: string) => invoke<string>("create_category", { name });
export const setCategoryBook = (categoryId: string, bookId: string, included: boolean) =>
  invoke<void>("set_category_book", { categoryId, bookId, included });

/** An open category uses the collection's bar (CollectionBar). */
export const categoryKind: GroupKind = {
  noun: "categoria", toList: "às categorias", placeholder: "Nome da categoria",
  rename: (id, name) => invoke("rename_category", { id, name }),
  remove: id => invoke("delete_category", { id }),
  setBook: setCategoryBook,
};

const norm = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt");

/** The Categorias section with none open: one row per category, with how
 * many books it has, and a row to create one. */
export function CategoryRows({ books, items, open, refresh }: {
  books: Book[]; items: Category[]; open: (id: string) => void; refresh: () => Promise<void>;
}) {
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const here = new Set(books.map(book => book.id));
  const needle = norm(query.trim());
  const shown = needle ? items.filter(category => norm(category.name).includes(needle)) : items;
  return <>
    <label className="library-search"><Icon name="search"/><input type="search" aria-label="Buscar categoria"
      placeholder="Buscar categoria" value={query} onChange={e => setQuery(e.target.value)}/></label>
    {needle && !shown.length && <p className="collections-none">Nenhuma categoria encontrada.</p>}
    <ul className="library-groups category-rows">
      {shown.map(category => <li key={category.id}><button onClick={() => open(category.id)}>
        <span className="category-name"><Icon name="tag"/>{category.name}</span>
        <span>{category.books.filter(id => here.has(id)).length}</span>
      </button></li>)}
      <li><button className="category-new" onClick={() => setCreating(true)}>
        <span className="category-name"><Icon name="plus"/>Nova categoria</span>
      </button></li>
    </ul>
    {creating && <NameDialog title="Nova categoria" action="Criar" placeholder="Nome da categoria" initial={query.trim()}
      onClose={() => setCreating(false)}
      onSave={async name => { const id = await createCategory(name); await refresh(); open(id); }}/>}
  </>;
}
