import { useEffect, useMemo, useState } from "react";
import { Icon } from "./Icon";
import { duration, loadSessions, resetSessions, SESSIONS_RESET, type BookSession } from "./readingStats";
import { GoalPicker } from "./GoalPicker";
import { changeGoal, resetGoals, currentGoal, dayOf, daysText, goalSummary, weeksText, streakText, useGoalHistory, weekday,
  type GoalCount } from "./readingGoal";
import { refreshWidgets } from "./android";
import { isTauri } from "@tauri-apps/api/core";
import { profilesRanking, type RankedProfile } from "./profiles";
import { cloudAccount, fetchRanking } from "./cloud";
import { ProfileAvatar } from "./ProfilePicker";

/** "20 min", "1 h", "1 h 30 min": a goal in minutes. */
const goalText = (minutes: number) => duration(minutes * 60);
/** "0 min", "45 min", "12 h 30 min": time read in all. */
const totalText = (seconds: number) => seconds < 60 ? "0 min" : duration(seconds);

/** The ring of today's reading against the goal. */
export function GoalRing({ share, size, stroke, children }: { share: number; size: number; stroke: number; children?: React.ReactNode }) {
  const radius = (size - stroke) / 2;
  const length = 2 * Math.PI * radius;
  return <div className="goal-ring" data-done={share >= 1 || undefined} style={{ width: size, height: size }}>
    <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <defs>
        <linearGradient id="goal-ring-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#edbd74"/><stop offset="1" stopColor="#a96f37"/>
        </linearGradient>
        <linearGradient id="goal-ring-green" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9bdcaa"/><stop offset="1" stopColor="#3f9a57"/>
        </linearGradient>
      </defs>
      <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="#352e26" strokeWidth={stroke}/>
      {share > 0 && <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={share >= 1 ? "url(#goal-ring-green)" : "url(#goal-ring-gold)"} strokeWidth={stroke}
        strokeLinecap="round" strokeDasharray={`${share * length} ${length}`} transform={`rotate(-90 ${size / 2} ${size / 2})`}/>}
    </svg>
    <div className="goal-ring-label">{children}</div>
  </div>;
}

function Count({ count }: { count: GoalCount }) {
  return <div className="reading-count">
    <div><strong>{count.days}</strong><small>{count.days === 1 ? "dia vencido" : "dias vencidos"}</small></div>
    <div><strong>{count.weeks}</strong><small>{count.weeks === 1 ? "semana vencida" : "semanas vencidas"}</small></div>
  </div>;
}

/** Tempo de leitura (side menu): today's ring, the last seven days, the
 * days and weeks won with each goal and with all of them, and the goal. */
export function ReadingTime() {
  const history = useGoalHistory();
  const goal = currentGoal(history);
  const [sessions, setSessions] = useState<BookSession[]>([]);
  const [now, setNow] = useState(Date.now);
  const [picking, setPicking] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const load = () => loadSessions().then(found => { if (active) { setSessions(found); setNow(Date.now()); } }, () => undefined);
    load();
    window.addEventListener(SESSIONS_RESET, load);
    return () => { active = false; window.removeEventListener(SESSIONS_RESET, load); };
  }, []);
  // The ranking: what was last seen here at once, then, online, the other
  // profiles' totals from Drive (only now, only the ones that changed).
  const [ranking, setRanking] = useState<RankedProfile[]>([]);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const show = (found: RankedProfile[]) => { if (active) setRanking(found); };
    const load = () => profilesRanking().then(show, () => undefined);
    load();
    if (navigator.onLine) {
      void cloudAccount().then(account => account ? fetchRanking(account).then(show) : undefined).catch(() => undefined);
    }
    window.addEventListener(SESSIONS_RESET, load);
    return () => { active = false; window.removeEventListener(SESSIONS_RESET, load); };
  }, []);
  async function reset() {
    setBusy(true);
    setError("");
    try {
      await resetSessions();
      resetGoals();
      refreshWidgets();
      setResetting(false);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  const summary = useMemo(() => goalSummary(sessions, history, now), [sessions, history, now]);
  const left = Math.max(0, goal * 60 - summary.today);
  const weekMet = summary.weekDone;
  const [current, ...others] = summary.periods;
  const note = (draft: number) => summary.periods.some(period => period.minutes === draft)
    ? `Volta à contagem da meta de ${goalText(draft)}. O total continua somando tudo.`
    : `A meta de ${goalText(draft)} começa uma contagem nova. O total continua somando tudo.`;

  function save(draft: number) {
    changeGoal(draft);
    setPicking(false);
    setNow(Date.now());
    refreshWidgets();
  }

  return <div className="settings reading-time">
    <section className="reading-time-today" aria-label="Hoje">
      {summary.met ? <div className="reading-time-hero">
        <span>Tempo total de leitura</span>
        <strong>{totalText(summary.allSeconds)}</strong>
      </div> : <GoalRing share={summary.share} size={196} stroke={14}>
        <strong>{Math.floor(summary.today / 60)}</strong>
        <span>de {goalText(goal)}</span>
      </GoalRing>}
      <p className="reading-time-status">{summary.met
        ? <><Icon name="check"/>Meta de hoje cumprida</>
        : summary.today > 0 ? `Faltam ${duration(left)} para a meta de hoje` : "Ainda sem leitura hoje"}</p>
    </section>

    <section aria-labelledby="reading-time-week">
      <h2 id="reading-time-week">Semana em andamento</h2>
      <div className="settings-card reading-week">
        <ol>
          {summary.week.map(day => <li key={day.day} data-met={day.met || undefined} data-today={day.today || undefined} data-future={day.future || undefined}
            aria-label={`${new Date(day.day).toLocaleDateString("pt-BR", { weekday: "long", day: "numeric" })}: ${duration(day.seconds)} de ${goalText(day.goal)}${day.met ? ", meta cumprida" : ""}`}>
            <span className="reading-week-day">{weekday(day.day)}</span>
            <span className="reading-week-mark" style={{ "--share": Math.min(1, day.seconds / (day.goal * 60)) } as React.CSSProperties}>
              {day.met && <Icon name="tick"/>}
            </span>
            <span className="reading-week-minutes">{day.future ? "" : Math.floor(day.seconds / 60)}</span>
          </li>)}
        </ol>
        <p className="reading-week-streak">
          <strong>{weekMet === 7 ? "Semana vencida!" : `${weekMet} de 7 dias`}</strong>
          <span>{weekMet === 7 ? "7 dias consecutivos com a meta cumprida. Amanhã começa outra semana."
            : `${streakText(summary.streak)}. Perder um dia recomeça a semana do zero.`}</span>
        </p>
      </div>
    </section>

    <section aria-labelledby="reading-time-count">
      <h2 id="reading-time-count">Contagem</h2>
      <div className="settings-card reading-counts">
        <div className="reading-count-group">
          <p className="reading-count-title">Tempo total de leitura<small>Todos os livros, desde a primeira leitura</small></p>
          <p className="reading-total-time">{totalText(summary.allSeconds)}</p>
        </div>
        <div className="reading-count-group">
          <p className="reading-count-title">Meta de {goalText(current.minutes)}
            <small>Meta atual</small></p>
          <Count count={current}/>
        </div>
        {others.length > 0 && <div className="reading-count-group reading-count-others">
          <p className="reading-count-title">Outras metas</p>
          <ul>
            {[...others].sort((a, b) => a.minutes - b.minutes).map(period => <li key={period.minutes}>
              <span>{goalText(period.minutes)}</span>
              <span>{daysText(period.days)} · {weeksText(period.weeks)}</span>
            </li>)}
          </ul>
        </div>}
        {others.length > 0 && <div className="reading-count-group reading-count-total">
          <p className="reading-count-title">Total<small>Todas as metas juntas, cada dia com a meta da época</small></p>
          <Count count={summary.total}/>
        </div>}
      </div>
      <p className="settings-notice">Uma semana vencida são 7 dias seguidos com a meta cumprida.</p>
    </section>

    {ranking.length > 1 && <section aria-labelledby="reading-time-ranking">
      <h2 id="reading-time-ranking">Ranking de leitura</h2>
      <ol className="settings-card reading-ranking">
        {ranking.map((profile, index) => <li key={profile.id} data-current={profile.current || undefined}>
          <span className="reading-ranking-place">{index + 1}º</span>
          <ProfileAvatar name={profile.name} icon={profile.icon}/>
          <span className="reading-ranking-name"><span>{profile.name}</span>{profile.current && <small>Você</small>}</span>
          <strong>{totalText(profile.seconds)}</strong>
        </li>)}
      </ol>
      <p className="settings-notice">Tempo total de leitura de cada perfil da conta, desde a primeira leitura.</p>
    </section>}

    <section aria-labelledby="reading-time-goal">

      <h2 id="reading-time-goal">Meta diária</h2>
      <div className="settings-card">
        <button type="button" className="settings-link reading-goal-button" onClick={() => setPicking(true)}>
          <span className="settings-icon"><Icon name="clock"/></span>
          <span className="settings-label">{goalText(goal)} por dia<small>Toque para escolher outra meta</small></span>
          <span className="reading-goal-time">{String(Math.floor(goal / 60)).padStart(2, "0")}:{String(goal % 60).padStart(2, "0")}</span>
        </button>
      </div>
      <p className="settings-notice">Conta o tempo com um livro aberto, virando páginas. Pausas de mais de 10 minutos não contam.</p>
      {picking && <GoalPicker current={goal} note={note} onClose={() => setPicking(false)} onPick={save}/>}
    </section>

    <section aria-label="Zerar tempo de leitura">
      <div className="settings-card">
        <button type="button" className="settings-link settings-danger" onClick={() => { setError(""); setResetting(true); }}>
          <span className="settings-icon"><Icon name="trash"/></span>
          <span className="settings-label">Zerar tempo de leitura<small>Apaga o tempo lido, as metas e as contagens</small></span>
        </button>
      </div>
    </section>
    {resetting && <dialog className="book-sheet book-actions" aria-label="Zerar tempo de leitura"
      ref={el => { if (el && !el.open) el.showModal(); }}
      onCancel={e => { e.preventDefault(); if (!busy) setResetting(false); }}
      onClick={e => { if (!busy && e.target === e.currentTarget) setResetting(false); }}>
      <div className="sheet-content">
        <header className="sheet-header"><h2>Zerar tempo de leitura?</h2></header>
        <p className="sheet-text">Todo o tempo de leitura de todos os livros, inclusive os excluídos, será apagado deste aparelho e do Google Drive. A sequência, os dias e as semanas vencidos e o total voltam a zero, e a meta volta para 20 min por dia. Não dá para desfazer.</p>
        {error && <p role="alert">{error}</p>}
        <div className="collection-buttons">
          <button disabled={busy} onClick={() => setResetting(false)}>Cancelar</button>
          <button className="collection-danger" disabled={busy} onClick={() => void reset()}>Zerar</button>
        </div>
      </div>
    </dialog>}
  </div>;
}

/** The reading goal on top of the Biblioteca, like the home screen widget:
 * today's ring and the week under way. A tap opens Tempo de leitura. The
 * sessions are read again whenever the app comes back to the screen. */
export function GoalCard({ onOpen }: { onOpen: () => void }) {
  const history = useGoalHistory();
  const [sessions, setSessions] = useState<BookSession[] | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let active = true;
    const load = () => loadSessions().then(found => { if (active) { setSessions(found); setNow(Date.now()); } }, () => undefined);
    const shown = () => { if (document.visibilityState === "visible") load(); };
    load();
    document.addEventListener("visibilitychange", shown);
    window.addEventListener(SESSIONS_RESET, load);
    return () => { active = false; document.removeEventListener("visibilitychange", shown); window.removeEventListener(SESSIONS_RESET, load); };
  }, []);
  const summary = useMemo(() => goalSummary(sessions ?? [], history, now), [sessions, history, now]);
  if (!sessions) return null;
  return <button type="button" className="goal-card" onClick={onOpen}
    aria-label={`Meta de leitura: ${Math.floor(summary.today / 60)} de ${goalText(summary.goal)} hoje, ${summary.weekDone} de 7 dias na semana`}>
    <GoalRing share={summary.share} size={64} stroke={6}>
      <strong>{Math.floor(summary.today / 60)}</strong>
      <span>de {summary.goal}</span>
    </GoalRing>
    <span className="goal-card-week">
      <span className="goal-card-title">{summary.weekDone === 7 ? "Semana vencida!" : `${summary.weekDone} de 7 dias`}
        <small>{summary.met ? "Meta de hoje cumprida" : `Meta de ${goalText(summary.goal)} por dia`}</small></span>
      <ol aria-hidden="true">
        {summary.week.map(day => <li key={day.day} data-met={day.met || undefined} data-today={day.today || undefined} data-future={day.future || undefined}>
          <span className="reading-week-day">{weekday(day.day)}</span>
          <span className="reading-week-mark" style={{ "--share": Math.min(1, day.seconds / (day.goal * 60)) } as React.CSSProperties}>
            {day.met && <Icon name="tick"/>}
          </span>
        </li>)}
      </ol>
    </span>
  </button>;
}
