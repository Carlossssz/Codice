import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Icon } from "./Icon";
import { cutPicture, type Picture } from "./avatarImage";
import { t, tm } from "../i18n/index.ts";

type Props = { picture: Picture; onCancel: () => void; onDone: (icon: string) => void };
type Point = { x: number; y: number };

const MAX_ZOOM = 5;

/** Frames a photo or GIF for the profile: drag to move it, pinch or slide to
 * bring it closer. What shows inside the circle is what is kept. */
export function AvatarCropper({ picture, onCancel, onDone }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<{ distance: number; zoom: number } | null>(null);

  useLayoutEffect(() => {
    const measure = () => setSide(stage.current?.clientWidth ?? 0);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  useEffect(() => () => URL.revokeObjectURL(picture.url), [picture.url]);

  // The picture covers the circle at zoom 1.
  const base = side / Math.min(picture.width, picture.height) || 0;
  const scale = base * zoom;
  const shown = { width: picture.width * scale, height: picture.height * scale };
  const clamp = (point: Point, at = scale): Point => {
    const maxX = Math.max(0, (picture.width * at - side) / 2);
    const maxY = Math.max(0, (picture.height * at - side) / 2);
    return { x: Math.min(maxX, Math.max(-maxX, point.x)), y: Math.min(maxY, Math.max(-maxY, point.y)) };
  };
  function zoomTo(next: number) {
    const value = Math.min(MAX_ZOOM, Math.max(1, next));
    // Around the middle of the circle: the offset grows with the picture.
    setOffset(current => clamp({ x: current.x * value / zoom, y: current.y * value / zoom }, base * value));
    setZoom(value);
  }
  const spread = () => {
    const [a, b] = [...pointers.current.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  function down(event: ReactPointerEvent) {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    gesture.current = pointers.current.size === 2 ? { distance: spread(), zoom } : null;
  }
  function move(event: ReactPointerEvent) {
    const last = pointers.current.get(event.pointerId);
    if (!last) return;
    const now = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, now);
    if (pointers.current.size === 1) {
      setOffset(current => clamp({ x: current.x + now.x - last.x, y: current.y + now.y - last.y }));
    } else if (gesture.current && gesture.current.distance > 0) {
      zoomTo(gesture.current.zoom * spread() / gesture.current.distance);
    }
  }
  function up(event: ReactPointerEvent) {
    pointers.current.delete(event.pointerId);
    gesture.current = pointers.current.size === 2 ? { distance: spread(), zoom } : null;
  }
  async function use() {
    if (!scale) return;
    setBusy(true);
    setError("");
    const cut = side / scale;
    const crop = {
      x: picture.width / 2 - offset.x / scale - cut / 2,
      y: picture.height / 2 - offset.y / scale - cut / 2,
      side: cut,
    };
    try { onDone(await cutPicture(picture, crop)); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  }

  return <div className="profiles-crop">
    <header className="profiles-bar">
      <button className="profiles-icon-button" aria-label={t("Cancelar")} disabled={busy} onClick={onCancel}><Icon name="close"/></button>
      <h1>{t("Ajustar {0}", picture.animated ? "GIF" : "foto")}</h1>
    </header>
    <p className="profiles-hint">{t("Arraste para posicionar. Afaste dois dedos para aproximar.")}</p>
    <div ref={stage} className="crop-stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onWheel={event => zoomTo(zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1))}>
      {side > 0 && <img src={picture.url} alt="" draggable={false} style={{
        width: shown.width, height: shown.height,
        transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
      }}/>}
      <span className="crop-ring" aria-hidden="true"/>
    </div>
    <label className="crop-zoom">
      <span className="sr-only">{t("Aproximar")}</span>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="5"/></svg>
      <input type="range" min={1} max={MAX_ZOOM} step={0.01} value={zoom} disabled={busy}
        onChange={event => zoomTo(Number(event.target.value))}/>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/></svg>
    </label>
    {error && <p className="profiles-error" role="alert">{tm(error)}</p>}
    <div className="profiles-actions">
      <button className="profiles-primary" disabled={busy || !side} onClick={() => void use()}>
        {busy ? (picture.animated ? t("Preparando o GIF…") : t("Preparando…")) : t("Usar {0}", (picture.animated ? t("este GIF") : t("esta foto")))}
      </button>
      <button className="profiles-secondary" disabled={busy} onClick={onCancel}>{t("Cancelar")}</button>
    </div>
  </div>;
}
