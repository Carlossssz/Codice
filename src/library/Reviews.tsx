import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./Icon";
import { ProfileAvatar } from "./ProfilePicker";
import { t, tm, locale } from "../i18n/index.ts";

/** Avaliações (pedido do Carlos, 23/12/2026): each profile gives the book one
 * to five stars and, if it wants, a comment, and every profile sees them all
 * (reviews.rs). */
interface Review {
  id: string; name: string; icon?: string | null;
  stars: number; comment: string; updatedAt: number;
  /** Of the profile in use. */
  current: boolean;
}
const LONGEST = 2000;
const steps = [1, 2, 3, 4, 5];
const starsText = (stars: number) => stars === 1 ? t("1 estrela") : t("{0} estrelas", stars);
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

function Stars({ value }: { value: number }) {
  return <span className="review-stars" role="img" aria-label={starsText(value)}>
    {steps.map(step => <Icon key={step} name={step <= value ? "starFull" : "star"}/>)}
  </span>;
}

export function BookReviews({ bookId }: { bookId: string }) {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [dialog, setDialog] = useState<"" | "comment" | "remove">("");
  const [error, setError] = useState("");
  // Stars just touched, shown before they are saved.
  const [touched, setTouched] = useState(0);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++request.current;
    const found = await invoke<Review[]>("book_reviews", { bookId });
    if (mine === request.current) { setReviews(found); setLoaded(true); }
  }, [bookId]);
  useEffect(() => {
    const load = () => void refresh().catch(cause => setError(errorText(cause)));
    load();
    // Reviews that came with a sync.
    window.addEventListener("codice-reviews", load);
    return () => { request.current++; window.removeEventListener("codice-reviews", load); };
  }, [refresh]);

  const own = reviews.find(review => review.current);
  const others = reviews.filter(review => !review.current);
  const shown = touched || own?.stars || 0;
  const average = reviews.reduce((sum, review) => sum + review.stars, 0) / reviews.length;
  const save = async (stars: number, comment: string) => {
    await invoke("set_book_review", { bookId, stars, comment });
    await refresh();
  };
  async function rate(stars: number) {
    if (touched || stars === own?.stars) return;
    setError(""); setTouched(stars);
    try { await save(stars, own?.comment ?? ""); }
    catch (cause) { setError(errorText(cause)); }
    finally { setTouched(0); }
  }

  return <section className="book-page-section" aria-labelledby="book-page-reviews">
    <h3 id="book-page-reviews">{t("Avaliações")}
      {reviews.length > 1 && <span className="review-average"><Icon name="starFull"/>{t("{0} de média, {1} avaliações",
        average.toLocaleString(locale, { maximumFractionDigits: 1 }), reviews.length)}</span>}</h3>
    <div className="review-own">
      <div className="review-rate" role="radiogroup" aria-label={t("Sua avaliação")}>
        {steps.map(step => <button key={step} type="button" role="radio" aria-checked={shown === step} aria-label={starsText(step)}
          data-on={step <= shown || undefined} disabled={!loaded} onClick={() => void rate(step)}>
          <Icon name={step <= shown ? "starFull" : "star"}/></button>)}
      </div>
      {own?.comment && <p className="review-comment">{own.comment}</p>}
      {own ? <div className="book-page-chips">
        <button type="button" onClick={() => setDialog("comment")}><Icon name="pencil"/>{own.comment ? t("Editar comentário") : t("Escrever comentário")}</button>
        <button type="button" aria-label={t("Remover avaliação")} onClick={() => setDialog("remove")}><Icon name="trash"/>{t("Remover")}</button>
      </div> : <p className="review-hint">{t("Toque numa estrela para avaliar. Todos os perfis veem a sua avaliação.")}</p>}
      {error && <p role="alert">{tm(error)}</p>}
    </div>
    {others.length > 0 && <ul className="book-page-others review-others">
      {others.map(review => <li key={review.id}>
        <ProfileAvatar name={review.name} icon={review.icon}/>
        <div>
          <span className="review-who"><span>{review.name}</span><Stars value={review.stars}/></span>
          {review.comment && <p className="review-comment">{review.comment}</p>}
        </div>
      </li>)}
    </ul>}
    {dialog === "comment" && own && <CommentDialog initial={own.comment} onClose={() => setDialog("")} onSave={comment => save(own.stars, comment)}/>}
    {dialog === "remove" && <RemoveDialog comment={!!own?.comment} onClose={() => setDialog("")}
      onRemove={async () => { await invoke("remove_book_review", { bookId }); await refresh(); }}/>}
  </section>;
}

/** Runs a dialog's task: busy meanwhile, and closed once done. */
function useTask(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<void>) {
    setBusy(true); setError("");
    try { await task(); onClose(); }
    catch (cause) { setError(errorText(cause)); setBusy(false); }
  }
  return { busy, error, run };
}

function CommentDialog({ initial, onSave, onClose }: { initial: string; onSave: (comment: string) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState(initial);
  const { busy, error, run } = useTask(onClose);
  // Outside the box closes it only with nothing written to lose.
  return <dialog className="book-sheet collection-name" aria-label={t("Comentário")}
    ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); if (!busy) onClose(); }}
    onClick={e => { if (!busy && e.target === e.currentTarget && text === initial) onClose(); }}>
    <form className="sheet-content" onSubmit={e => { e.preventDefault(); void run(() => onSave(text.trim())); }}>
      <header className="sheet-header"><h2>{t("Comentário")}</h2></header>
      <textarea className="review-text" value={text} maxLength={LONGEST} rows={6} autoFocus aria-label={t("Comentário")}
        placeholder={t("O que você achou do livro?")} onChange={e => setText(e.target.value)}/>
      {error && <p role="alert">{tm(error)}</p>}
      <div className="collection-buttons">
        <button type="button" disabled={busy} onClick={onClose}>{t("Cancelar")}</button>
        <button type="submit" className="collection-primary" disabled={busy || text.trim() === initial}>{t("Salvar")}</button>
      </div>
    </form>
  </dialog>;
}

function RemoveDialog({ comment, onRemove, onClose }: { comment: boolean; onRemove: () => Promise<void>; onClose: () => void }) {
  const { busy, error, run } = useTask(onClose);
  return <dialog className="book-sheet book-actions" aria-label={t("Remover avaliação")}
    ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); if (!busy) onClose(); }}
    onClick={e => { if (!busy && e.target === e.currentTarget) onClose(); }}>
    <div className="sheet-content">
      <header className="sheet-header"><h2>{t("Remover avaliação?")}</h2></header>
      <p className="sheet-text">{comment ? t("As suas estrelas e o seu comentário somem para todos os perfis.") : t("As suas estrelas somem para todos os perfis.")}</p>
      {error && <p role="alert">{tm(error)}</p>}
      <div className="collection-buttons">
        <button type="button" disabled={busy} onClick={onClose}>{t("Cancelar")}</button>
        <button type="button" className="collection-danger" disabled={busy} onClick={() => void run(onRemove)}>{t("Remover avaliação")}</button>
      </div>
    </div>
  </dialog>;
}
