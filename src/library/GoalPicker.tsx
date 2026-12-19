import { useEffect, useRef, useState } from "react";
import { duration } from "./readingStats";
import { t } from "../i18n/index.ts";

const ITEM = 48;
/** Copies of the numbers in a wheel: it is brought back to the middle copy
 * whenever it stops near an end, so it turns forever either way. */
const COPIES = 41;
const MIDDLE = Math.floor(COPIES / 2);

/** A wheel of the numbers 0 to [count] - 1 that turns forever, starting at 0. */
export function Wheel({ count, label, onChange }: { count: number; label: string; onChange: (value: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(MIDDLE * count);
  const settle = useRef(0);
  useEffect(() => {
    if (list.current) list.current.scrollTop = MIDDLE * count * ITEM;
  }, [count]);
  function scrolled() {
    const element = list.current;
    if (!element) return;
    const at = Math.round(element.scrollTop / ITEM);
    if (at !== index) { setIndex(at); onChange(((at % count) + count) % count); }
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      const now = Math.round(element.scrollTop / ITEM);
      if (now < count * 5 || now > count * (COPIES - 5)) {
        const same = MIDDLE * count + (((now % count) + count) % count);
        element.scrollTop = same * ITEM;
        setIndex(same);
      }
    }, 160);
  }
  return <div className="goal-wheel" role="spinbutton" aria-label={label} aria-valuenow={((index % count) + count) % count}
    aria-valuemin={0} aria-valuemax={count - 1}>
    <div className="goal-wheel-list" ref={list} onScroll={scrolled}>
      {Array.from({ length: COPIES * count }, (_, i) =>
        <div key={i} className="goal-wheel-item" data-selected={i === index || undefined}
          onClick={() => list.current?.scrollTo({ top: i * ITEM, behavior: "smooth" })}>
          {String(i % count).padStart(2, "0")}
        </div>)}
    </div>
  </div>;
}

/** The daily goal's picker: hours and minutes on two wheels, from 00:00. */
export function GoalPicker({ current, note, onClose, onPick }: {
  current: number; note: (minutes: number) => string; onClose: () => void; onPick: (minutes: number) => void;
}) {
  const [hours, setHours] = useState(0);
  const [minutes, setMinutes] = useState(0);
  const total = hours * 60 + minutes;
  const changed = total > 0 && total !== current;
  return <dialog className="book-sheet goal-picker" aria-label={t("Meta diária")}
    ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="sheet-content">
      <header className="sheet-header"><h2>{t("Meta diária")}</h2></header>
      <p className="goal-picker-current">{t("Agora: {0} por dia", duration(current * 60))}</p>
      <div className="goal-wheels">
        <div className="goal-wheels-band" aria-hidden="true"/>
        <Wheel count={24} label={t("Horas")} onChange={setHours}/>
        <span className="goal-wheels-unit">h</span>
        <Wheel count={60} label={t("Minutos")} onChange={setMinutes}/>
        <span className="goal-wheels-unit">min</span>
      </div>
      <p className="goal-picker-note">{total === 0 ? t("Gire as rodas para escolher o tempo por dia.")
        : changed ? note(total) : t("Essa já é a meta atual.")}</p>
      <div className="collection-buttons">
        <button onClick={onClose}>{t("Cancelar")}</button>
        <button className="collection-primary" disabled={!changed} onClick={() => onPick(total)}>{t("Definir meta")}</button>
      </div>
    </div>
  </dialog>;
}
