import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { isDesktop } from "../platform";
import { WindowButtons } from "../reader/Ribbon";
import { onBackButtonPress } from "@tauri-apps/api/app";
import { Icon } from "./Icon";
import { AvatarCropper } from "./AvatarCropper";
import { openPicture, type Picture } from "./avatarImage";
import { sendAppToBackground } from "./android";
import { syncProfiles } from "./cloud";
import { GoogleCancelled } from "./google";
import {
  activateProfile, adoptOldSettings, createProfile, deleteProfile, forgetOtherProfiles, profileState, renameProfile,
  setProfileIcon, type Profile, type ProfileState,
} from "./profiles";
import { t, tm } from "../i18n/index.ts";

const initial = (name: string) => Array.from(name.trim())[0]?.toLocaleUpperCase("pt-BR") ?? "?";

/** Icons to pick from; a photo or a GIF from the device also works. */
const EMOJIS = ["📚", "🦊", "🐱", "🐶", "🐼", "🦉", "🐢", "🐝", "🌙", "⭐", "🌻", "🍀", "☕", "🎧", "🎨", "🚀", "👑"];

/** The profile's icon: its photo or GIF, its emoji or the initial of its name. */
export function ProfileAvatar({ name, icon, className = "" }: { name: string; icon?: string | null; className?: string }) {
  const photo = icon?.startsWith("data:image/");
  return <span className={`profile-avatar ${photo ? "profile-photo" : icon ? "profile-emoji" : ""} ${className}`} aria-hidden="true">
    {photo ? <img src={icon!} alt=""/> : icon || initial(name)}
  </span>;
}

type View =
  | { kind: "list" }
  | { kind: "edit"; profile: Profile | null }
  | { kind: "delete"; profile: Profile };

type Props = {
  /** The profile open behind this page; none on the first screen of the app. */
  current?: Profile | null;
  /** Back to the library (only over it). */
  onClose?: () => void;
  /** Before another profile opens: what the current one still has to send. */
  onBeforeSwitch?: () => Promise<void>;
  /** The current profile's name or icon changed. */
  onChanged?: () => void;
};

/** Who is reading. The books are shared; progress, covers, collections,
 * quotes, reading time and colors are each profile's own. The list kept on
 * this device shows at once; the account's, from Google Drive, follows. */
export function ProfilesPage({ current = null, onClose, onBeforeSwitch, onChanged }: Props) {
  const [state, setState] = useState<ProfileState | null>(null);
  const [view, setView] = useState<View>({ kind: "list" });
  const [editing, setEditing] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [notice, setNotice] = useState("");
  const [switching, setSwitching] = useState<Profile | null>(null);
  // The edit page.
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  const [picture, setPicture] = useState<Picture | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const photoInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const next = await profileState();
    forgetOtherProfiles(next.known);
    setState(next);
    return next;
  }, []);
  /** The account's list, joined with this device's; offline, this device's. */
  const fetchFromDrive = useCallback(async (account: string) => {
    setFetching(true);
    try {
      await syncProfiles(account);
      setNotice("");
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!(e instanceof GoogleCancelled)) {
        setNotice(/Sem conexão/.test(message) || !navigator.onLine ? t("Sem internet: aparecem os perfis já vistos neste aparelho.") : message);
      }
    } finally {
      setFetching(false);
    }
    await load();
  }, [load]);
  useEffect(() => {
    load().then(next => { if (next.account) void fetchFromDrive(next.account); })
      .catch(e => setNotice(e instanceof Error ? e.message : String(e)));
  }, [load, fetchFromDrive]);

  const profiles = state?.profiles ?? [];
  const firstProfile = !!state && !profiles.length && !fetching;
  const shown: View = firstProfile && view.kind === "list" ? { kind: "edit", profile: null } : view;

  function openEditor(profile: Profile | null) {
    setError("");
    setName(profile?.name ?? "");
    setIcon(profile?.icon ?? null);
    setView({ kind: "edit", profile });
  }
  function backToList() {
    setError("");
    setPicture(null);
    setView({ kind: "list" });
  }

  // Android's back: one step at a time, and out of the page last.
  const back = useRef(() => {});
  back.current = () => {
    if (switching || busy) return;
    if (picture) setPicture(null);
    else if (shown.kind === "delete") setView({ kind: "edit", profile: shown.profile });
    else if (shown.kind === "edit" && !firstProfile) backToList();
    else if (editing) setEditing(false);
    else if (onClose) onClose();
    else sendAppToBackground();
  };
  useEffect(() => {
    if (!isTauri() || !/Android/i.test(navigator.userAgent)) return;
    const registration = onBackButtonPress(() => back.current());
    return () => { void registration.then(listener => listener.unregister()).catch(() => undefined); };
  }, []);

  /** Saved here at once; sent to the account's other devices meanwhile. */
  async function shareChange() {
    const next = await load();
    if (next.account) void syncProfiles(next.account).then(load, () => undefined);
  }
  async function open(profile: Profile) {
    if (profile.id === current?.id) { onClose?.(); return; }
    setSwitching(profile);
    try {
      await onBeforeSwitch?.();
      // The profile that takes the library from before profiles takes the page's settings too.
      if (await activateProfile(profile.id)) adoptOldSettings(profile.id);
      location.reload();
    } catch (e) {
      setSwitching(null);
      setNotice(e instanceof Error ? e.message : String(e));
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (shown.kind !== "edit" || busy || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const editingProfile = shown.profile;
      if (editingProfile) {
        await renameProfile(editingProfile.id, name);
        if ((editingProfile.icon ?? null) !== icon) await setProfileIcon(editingProfile.id, icon);
        await shareChange();
        if (editingProfile.id === current?.id) onChanged?.();
        backToList();
      } else {
        const created = await createProfile(name);
        if (icon) await setProfileIcon(created.id, icon);
        await shareChange();
        backToList();
        await open(created);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function remove(profile: Profile) {
    setBusy(true);
    setError("");
    try {
      // Gone from the device at once; its files on Drive go meanwhile.
      await deleteProfile(profile.id);
      await shareChange();
      backToList();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function choosePhoto(file: File | undefined) {
    if (!file) return;
    try { setPicture(await openPicture(file)); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  if (picture) {
    return <div className="profiles" data-tauri-drag-region={isDesktop || undefined} role="dialog" aria-modal="true" aria-label={t("Ajustar imagem do perfil")}>
      <AvatarCropper picture={picture} onCancel={() => setPicture(null)} onDone={chosen => { setIcon(chosen); setPicture(null); }}/>
    </div>;
  }

  if (shown.kind === "delete") {
    const profile = shown.profile;
    return <div className="profiles" data-tauri-drag-region={isDesktop || undefined} role="dialog" aria-modal="true" aria-labelledby="profiles-title">
      <header className="profiles-bar">
        <button className="profiles-icon-button" aria-label={t("Voltar")} disabled={busy} onClick={() => back.current()}><Icon name="back"/></button>
      </header>
      <div className="profiles-body profiles-center">
        <ProfileAvatar name={profile.name} icon={profile.icon} className="profile-avatar-hero"/>
        <h1 id="profiles-title" className="profiles-title">{t("Excluir “{0}”?", profile.name)}</h1>
        <p className="profiles-text">{t("O progresso, as capas e os detalhes editados, as coleções, as citações, os marcadores, o tempo de leitura e as cores deste perfil serão apagados deste aparelho{0}. Os livros continuam para os outros perfis.", state?.account ? t(" e do Google Drive") : "")}</p>
        {error && <p className="profiles-error" role="alert">{tm(error)}</p>}
        <div className="profiles-actions">
          <button className="profiles-primary profiles-danger" disabled={busy} onClick={() => void remove(profile)}>
            {busy ? t("Excluindo…") : t("Excluir perfil")}
          </button>
          <button className="profiles-secondary" disabled={busy} onClick={() => back.current()}>{t("Cancelar")}</button>
        </div>
      </div>
    </div>;
  }

  if (shown.kind === "edit") {
    const profile = shown.profile;
    const isCurrent = !!profile && profile.id === current?.id;
    return <div className="profiles" data-tauri-drag-region={isDesktop || undefined} role="dialog" aria-modal="true" aria-labelledby="profiles-title">
      <header className="profiles-bar">
        {!firstProfile && <button className="profiles-icon-button" aria-label={t("Voltar")} disabled={busy} onClick={() => back.current()}><Icon name="back"/></button>}
        <h1 id="profiles-title">{profile ? t("Editar perfil") : firstProfile ? t("Crie seu perfil") : t("Novo perfil")}</h1>
      </header>
      <form className="profiles-body" onSubmit={save}>
        {firstProfile && <p className="profiles-text">{t("Cada perfil tem seu próprio progresso, capas, coleções, citações, tempo de leitura e cores. Os livros são de todos.")}</p>}
        <button type="button" className="profiles-hero-button" aria-label={t("Escolher foto ou GIF")} onClick={() => photoInput.current?.click()}>
          <ProfileAvatar name={name || "?"} icon={icon} className="profile-avatar-hero"/>
          <span className="profiles-camera" aria-hidden="true"><Icon name="image"/></span>
        </button>
        <input ref={photoInput} type="file" accept="image/*" hidden
          onChange={e => { void choosePhoto(e.target.files?.[0]); e.target.value = ""; }}/>
        <label className="profiles-field">
          <span>{t("Nome")}</span>
          <input value={name} maxLength={40} autoComplete="off" enterKeyHint="done" placeholder={t("Como você quer ser chamado")}
            onChange={e => setName(e.target.value)} aria-invalid={!!error || undefined}/>
        </label>
        <section className="profiles-section" aria-labelledby="profiles-icons">
          <h2 id="profiles-icons">{t("Ícone")}</h2>
          <div className="profiles-icons" role="radiogroup" aria-labelledby="profiles-icons">
            <button type="button" role="radio" aria-checked={!icon} aria-label={t("Inicial do nome")} className="profiles-initial"
              onClick={() => setIcon(null)}>{initial(name || "?")}</button>
            {EMOJIS.map(emoji => <button key={emoji} type="button" role="radio" aria-checked={icon === emoji}
              onClick={() => setIcon(emoji)}>{emoji}</button>)}
          </div>
          <button type="button" className="profiles-secondary profiles-photo" onClick={() => photoInput.current?.click()}>
            <Icon name="image"/>{icon?.startsWith("data:image/") ? t("Trocar foto ou GIF") : t("Foto ou GIF do aparelho")}
          </button>
        </section>
        {error && <p className="profiles-error" role="alert">{tm(error)}</p>}
        <div className="profiles-actions">
          <button type="submit" className="profiles-primary" disabled={busy || !name.trim()}>
            {busy ? t("Salvando…") : profile ? t("Salvar") : t("Criar perfil")}
          </button>
          {profile && !isCurrent && <button type="button" className="profiles-link profiles-danger-text" disabled={busy}
            onClick={() => { setError(""); setView({ kind: "delete", profile }); }}><Icon name="trash"/>{t("Excluir perfil")}</button>}
          {isCurrent && <p className="profiles-note">{t("Para excluir este perfil, entre em outro primeiro.")}</p>}
        </div>
      </form>
    </div>;
  }

    {/* Windows, before a profile is open: the frameless window's buttons. */}
    {isDesktop && !current && <div className="top-window"><WindowButtons/></div>}
  return <div className="profiles" data-tauri-drag-region={isDesktop || undefined} role="dialog" aria-modal="true" aria-labelledby="profiles-title">
    <header className="profiles-bar">
      {onClose && <button className="profiles-icon-button" aria-label={t("Voltar")} disabled={!!switching} onClick={() => back.current()}><Icon name="back"/></button>}
    </header>
    <div className="profiles-body">
      <h1 id="profiles-title" className="profiles-title">{editing ? t("Editar perfis") : t("Quem está lendo?")}</h1>
      <p className="profiles-account">
        {switching ? t("Abrindo {0}…", switching.name) : fetching ? t("Buscando os perfis da conta…")
          : state?.account ? state.account : t("Perfis deste aparelho")}
      </p>
      <ul className="profiles-grid" aria-busy={fetching || !!switching || undefined}>
        {profiles.map(profile => {
          const here = profile.id === current?.id;
          return <li key={profile.id}>
            <button className="profiles-tile" aria-current={here || undefined} disabled={!!switching}
              aria-label={(editing ? t("Editar ") : here ? t("Continuar como ") : t("Entrar como ")) + profile.name}
              onClick={() => editing ? openEditor(profile) : void open(profile)}>
              <span className="profiles-tile-avatar">
                <ProfileAvatar name={profile.name} icon={profile.icon} className="profile-avatar-tile"/>
                {editing && <span className="profiles-tile-edit" aria-hidden="true"><Icon name="pencil"/></span>}
                {switching?.id === profile.id && <span className="profiles-tile-wait" aria-hidden="true"/>}
              </span>
              <span className="profiles-tile-name">{profile.name}</span>
              {here && !editing && <span className="profiles-tile-tag">{t("Em uso")}</span>}
            </button>
          </li>;
        })}
        {!editing && <li>
          <button className="profiles-tile profiles-add" disabled={!!switching} onClick={() => openEditor(null)}>
            <span className="profiles-tile-avatar"><span className="profile-avatar profile-avatar-tile"><Icon name="plus"/></span></span>
            <span className="profiles-tile-name">{t("Novo perfil")}</span>
          </button>
        </li>}
      </ul>
      {notice && <p className="profiles-notice" role="status">{tm(notice)}</p>}
      {profiles.length > 0 && <button className="profiles-link" disabled={!!switching} onClick={() => setEditing(!editing)}>
        {editing ? <><Icon name="check"/>{t("Concluído")}</> : <><Icon name="pencil"/>{t("Editar perfis")}</>}
      </button>}
    </div>
  </div>;
}
