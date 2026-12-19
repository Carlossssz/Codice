import { ColorChoice } from "../reader/ColorChoice";
import { NudgeGlow, Sparkle } from "../reader/FocusNudge";
import { useEffect, useState } from "react";
import { NUDGE_MIN, nudgeColor, nudgeColors, nudgeTime, oppositeColor, useFocusNudge } from "../reader/nudgePrefs";
import { loadPreferences } from "../reader/preferences";
import { widgetsAvailable } from "./android";
import { Icon } from "./Icon";
import { Wheel } from "./GoalPicker";
import { t } from "../i18n/index.ts";

/** The reminder's time: minutes and seconds on two wheels, from 00:00, as
 * the daily goal's picker. */
function NudgePicker({ current, onClose, onPick }: { current: number; onClose: () => void; onPick: (seconds: number) => void }) {
  const [minutes, setMinutes] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const total = minutes * 60 + seconds;
  const changed = total >= NUDGE_MIN && total !== current;
  return <dialog className="book-sheet goal-picker" aria-label={t("Tempo sem virar a página")}
    ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="sheet-content">
      <header className="sheet-header"><h2>{t("Tempo sem virar a página")}</h2></header>
      <p className="goal-picker-current">{t("Agora: {0}", nudgeTime(current))}</p>
      <div className="goal-wheels">
        <div className="goal-wheels-band" aria-hidden="true"/>
        <Wheel count={60} label={t("Minutos")} onChange={setMinutes}/>
        <span className="goal-wheels-unit">min</span>
        <Wheel count={60} label={t("Segundos")} onChange={setSeconds}/>
        <span className="goal-wheels-unit">s</span>
      </div>
      <p className="goal-picker-note">{total === 0 ? t("Gire as rodas para escolher o tempo.")
        : total < NUDGE_MIN ? t("Escolha pelo menos 5 segundos.")
        : changed ? t("A página pisca depois de {0} sem virar.", nudgeTime(total)) : t("Esse já é o tempo atual.")}</p>
      <div className="collection-buttons">
        <button onClick={onClose}>{t("Cancelar")}</button>
        <button className="collection-primary" disabled={!changed} onClick={() => onPick(total)}>{t("Definir tempo")}</button>
      </div>
    </div>
  </dialog>;
}

/** Configurações › Lembrete de atenção: on or off, the time and the color. */
export function FocusNudgeSettings() {
  const [nudge, setNudge] = useFocusNudge();
  const [picking, setPicking] = useState(false);
  const custom = nudge.color !== "auto" && !nudgeColors.some(item => item.color === nudge.color);
  // The sample in the colors of the pages being read.
  const [look, setLook] = useState({ paper: "#f3ead8", ink: "#3b2f22" });
  useEffect(() => {
    let active = true;
    loadPreferences().then(prefs => { if (active) setLook({ paper: prefs.paper, ink: prefs.ink }); }, () => undefined);
    return () => { active = false; };
  }, []);
  return <div className="settings focus-settings">
    <section aria-label={t("Lembrete de atenção")}>
      <div className="focus-sample" aria-hidden="true" style={{ backgroundColor: look.paper }}>
        <span className="focus-sample-page">
          {Array.from({ length: 9 }, (_, i) => <i key={i} style={{ width: [92, 100, 96, 70, 100, 94, 98, 88, 60][i] + "%", backgroundColor: look.ink }}/>)}
        </span>
        {nudge.on && <NudgeGlow color={nudgeColor(nudge, look.paper)} sample/>}
      </div>
      <div className="settings-card">
        <button className="settings-link" role="switch" aria-checked={nudge.on} onClick={() => setNudge({ ...nudge, on: !nudge.on })}>
          <span className="settings-icon"><Sparkle className="sparkle-icon"/></span>
          <span className="settings-label">{t("Lembrete de atenção")}<small>{t("Se você passar do tempo sem virar a página, ela pisca com estrelinhas até você tocar na tela")}</small></span>
          <span className="settings-switch" aria-hidden="true"/>
        </button>
        {widgetsAvailable() && <button className="settings-link" role="switch" aria-checked={nudge.vibrate} disabled={!nudge.on}
          onClick={() => setNudge({ ...nudge, vibrate: !nudge.vibrate })}>
          <span className="settings-icon"><Icon name="screenOn"/></span>
          <span className="settings-label">{t("Vibrar")}<small>{t("Duas vibrações curtas quando a página começa a piscar")}</small></span>
          <span className="settings-switch" aria-hidden="true"/>
        </button>}
      </div>
    </section>
    <section aria-labelledby="focus-time" data-off={!nudge.on || undefined}>
      <h2 id="focus-time">{t("Tempo sem virar a página")}</h2>
      <div className="settings-card">
        <button type="button" className="settings-link reading-goal-button" disabled={!nudge.on} onClick={() => setPicking(true)}>
          <span className="settings-icon"><Icon name="clock"/></span>
          <span className="settings-label">{nudgeTime(nudge.seconds)}<small>{t("Toque para escolher outro tempo")}</small></span>
          <span className="reading-goal-time">{String(Math.floor(nudge.seconds / 60)).padStart(2, "0")}:{String(nudge.seconds % 60).padStart(2, "0")}</span>
        </button>
      </div>
      {picking && <NudgePicker current={nudge.seconds} onClose={() => setPicking(false)}
        onPick={seconds => { setNudge({ ...nudge, seconds }); setPicking(false); }}/>}
    </section>
    <section aria-labelledby="focus-color" data-off={!nudge.on || undefined}>
      <h2 id="focus-color">{t("Cor do efeito")}</h2>
      <div className="settings-card focus-colors" role="radiogroup" aria-labelledby="focus-color">
        <button type="button" role="radio" className="focus-auto" aria-checked={nudge.color === "auto"} disabled={!nudge.on}
          onClick={() => setNudge({ ...nudge, color: "auto" })}>
          <span style={{ backgroundColor: oppositeColor(look.paper) }}/>{t("Oposta à página")}
        </button>
        {nudgeColors.map(item => <button key={item.color} type="button" role="radio" aria-checked={nudge.color === item.color}
          aria-label={t(item.name)} disabled={!nudge.on} style={{ backgroundColor: item.color }}
          onClick={() => setNudge({ ...nudge, color: item.color })}/>)}
        <ColorChoice label={t("Cor do efeito")} value={nudgeColor(nudge, look.paper)} disabled={!nudge.on}
          onChange={color => setNudge({ ...nudge, color })}
          trigger={<span className="focus-custom" data-on={custom || undefined} style={custom ? { backgroundColor: nudge.color } : undefined}>+</span>}/>
      </div>
      <p className="settings-notice">{t("“Oposta à página” usa a cor do outro lado do círculo cromático em relação à cor da página que você está lendo. O toque que encerra o efeito não vira a página nem abre o menu. O tempo recomeça a cada página e a cada toque.")}</p>
    </section>
  </div>;
}
