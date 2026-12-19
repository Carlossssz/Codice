import { useEffect, useRef, useState } from "react";
import { t } from "../i18n/index.ts";

const trigger = 72;
const most = 120;

/** Pulling the library down from its top syncs it, with a spinning ring that
 * follows the finger, as in Google's apps. The ring shows only for a sync the
 * pull started: the automatic ones run without it. */
export function PullToRefresh({ onRefresh }: { onRefresh: () => Promise<void> }) {
  const [pull, setPull] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const latest = useRef({ syncing, onRefresh });
  latest.current = { syncing, onRefresh };
  useEffect(() => {
    let start: { x: number; y: number } | null = null;
    let distance = 0;
    // Something scrolled down inside, between the finger and the page: the
    // pull goes back up through it first.
    const scrolledAbove = (target: EventTarget | null) => {
      for (let el = target as Element | null; el && el !== document.documentElement; el = el.parentElement) {
        if (el.scrollTop > 0) return true;
      }
      return false;
    };
    const blocked = (target: EventTarget | null) =>
      !!document.querySelector("dialog[open], :popover-open") ||
      // A book open over the library: its gestures are its own.
      !!document.querySelector(".reader-shell") || scrolledAbove(target) ||
      // A box or row that scrolls on its own (a shelf ordered by collection)
      // takes the gesture, even at its top or end.
      !!(target as Element | null)?.closest?.("input, textarea, [contenteditable], .books-column, .books-row");
    function down(event: TouchEvent) {
      start = null;
      if (event.touches.length !== 1 || window.scrollY > 0 || latest.current.syncing || blocked(event.target)) return;
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
      distance = 0;
    }
    function move(event: TouchEvent) {
      if (!start || event.touches.length !== 1) return;
      const dy = event.touches[0].clientY - start.y;
      const dx = event.touches[0].clientX - start.x;
      if (window.scrollY > 0 || (distance === 0 && Math.abs(dx) > Math.abs(dy))) { start = null; reset(); return; }
      // The ring moves at half the finger's speed, slower near the end.
      distance = dy <= 0 ? 0 : Math.min(most, dy * .5 * (1 - Math.min(dy, 400) / 1200));
      setDragging(true);
      setPull(distance);
      if (distance > 0 && event.cancelable) event.preventDefault();
    }
    function up() {
      if (!start) return;
      start = null;
      setDragging(false);
      if (distance >= trigger && !latest.current.syncing) {
        setPull(trigger);
        latest.current.syncing = true;
        setSyncing(true);
        void latest.current.onRefresh().finally(() => { setSyncing(false); setPull(0); });
      } else setPull(0);
      distance = 0;
    }
    function reset() { setDragging(false); setPull(0); distance = 0; }
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", move, { passive: false });
    window.addEventListener("touchend", up);
    window.addEventListener("touchcancel", up);
    return () => {
      window.removeEventListener("touchstart", down);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", up);
      window.removeEventListener("touchcancel", up);
    };
  }, []);
  const shown = syncing ? Math.max(pull, trigger) : pull;
  const ready = shown >= trigger;
  if (shown <= 0) return null;
  return <div className="pull-refresh" role={syncing ? "status" : undefined} aria-label={syncing ? t("Sincronizando com o Google Drive") : undefined}
    data-dragging={dragging || undefined} data-syncing={syncing || undefined}
    style={{ transform: `translate(-50%, ${shown - 46}px)`, opacity: Math.min(1, shown / (trigger * .7)) }}>
    <svg viewBox="0 0 24 24" aria-hidden="true" style={syncing ? undefined : { transform: `rotate(${shown * 3.2}deg)` }}>
      <circle cx="12" cy="12" r="8" pathLength="100" strokeDasharray={syncing ? "60 100" : `${Math.min(80, shown / trigger * 80)} 100`}/>
      {!syncing && <path d="M17.5 6.4 20 6.5l-.7 2.6" data-ready={ready || undefined}/>}
    </svg>
  </div>;
}
