import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { isDesktop } from '../platform'
import { t } from "../i18n/index.ts";

/** Updates without the Play Store (Android only): the native side looks for a
 * newer release of the project on GitHub (codice.apk and notes.md), downloads it and hands it to
 * Android's installer (AppUpdater.kt). */
export type UpdateState =
  | { state: 'idle' | 'checking' | 'current' | 'offline' | 'permission' | 'installing'; current?: string }
  | { state: 'available'; current?: string; version: string; notes: string; size: number }
  | { state: 'downloading'; current?: string; progress: number; version?: string; notes?: string }
  | { state: 'error'; current?: string; message: string; version?: string; notes?: string }

type Listener = (state: UpdateState) => void
let state: UpdateState = { state: 'idle' }
/** The release last offered, kept while it downloads or installs. */
let offered: { version: string; notes: string; size: number } | null = null
/** "Depois" hides the window until the app is opened again. */
let dismissed = false
const listeners = new Set<Listener>()

function publish(next: UpdateState) {
  state = next
  listeners.forEach(listener => listener(state))
}

/** Android (AppUpdater.kt) and Windows (desktop.rs, the release's installer). */
export const updatesAvailable = () => !!window.FolioWidget || isDesktop

/** Replies from Android, passed on by android.ts. */
export function receiveUpdate(reply: Record<string, unknown>) {
  const current = typeof reply.current === 'string' ? reply.current : undefined
  switch (reply.state) {
    case 'available':
      if (typeof reply.version !== 'string') return
      offered = { version: reply.version, notes: String(reply.notes ?? ''), size: Number(reply.size) || 0 }
      publish({ state: 'available', current, ...offered })
      return
    case 'downloading':
      publish({ state: 'downloading', current, progress: Number(reply.progress) || 0, ...offered })
      return
    case 'error':
      publish({ state: 'error', current, message: String(reply.message ?? t("Falha ao atualizar.")), ...offered })
      return
    case 'current': case 'offline': case 'permission': case 'installing':
      if (reply.state === 'current') offered = null
      publish({ state: reply.state, current })
      return
  }
}

export function checkForUpdate() {
  if (!updatesAvailable() || state.state === 'downloading' || state.state === 'installing') return
  if (state.state !== 'available') publish({ state: 'checking', current: state.current })
  if (window.FolioWidget) window.FolioWidget.postMessage(JSON.stringify({ kind: 'update', action: 'check' }))
  else invoke<Record<string, unknown>>('update_check').then(receiveUpdate,
    cause => receiveUpdate({ state: 'error', message: String(cause), current: state.current }))
}

let desktopEvents = false
export function installUpdate() {
  if (window.FolioWidget) { window.FolioWidget.postMessage(JSON.stringify({ kind: 'update', action: 'install' })); return }
  if (!isDesktop) return
  // Windows: progress comes as events while the installer downloads.
  if (!desktopEvents) {
    desktopEvents = true
    void listen<Record<string, unknown>>('codice-update', event => receiveUpdate(event.payload))
  }
  receiveUpdate({ state: 'downloading', progress: 0, current: state.current })
  invoke('update_install').catch(cause => receiveUpdate({ state: 'error', message: String(cause), current: state.current }))
}

export function dismissUpdate() {
  dismissed = true
  listeners.forEach(listener => listener(state))
}

/** The release offered, whether the window shows and the version installed. */
export function useAppUpdate() {
  const [, redraw] = useState(0)
  useEffect(() => {
    const listener = () => redraw(n => n + 1)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [])
  const busy = state.state === 'downloading' || state.state === 'installing' || state.state === 'permission'
  const showing = !!offered && (busy || state.state === 'error' || (state.state === 'available' && !dismissed))
  return { update: state, offered, showing }
}

let started = false
/** Looks for an update when the app opens, and again when it comes back after
 * a while in the background; each time, a release put off with "Depois" is
 * offered again. Offline, nothing shows. */
export function watchForUpdates() {
  if (started || !updatesAvailable()) return
  started = true
  let hiddenAt = 0
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return }
    if (hiddenAt && Date.now() - hiddenAt > 10 * 60 * 1000) {
      dismissed = false
      checkForUpdate()
    }
  })
  checkForUpdate()
}

/** The release notes as lines: "- " starts an item of a list. */
export function noteLines(notes: string) {
  return notes.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    .map(line => line.replace(/\*\*|__|`/g, ''))
    .filter(line => !/^#+\s*$/.test(line))
    .map(line => /^[-*•]\s+/.test(line) ? { item: true, text: line.replace(/^[-*•]\s+/, '') }
      : { item: false, text: line.replace(/^#+\s*/, '') })
}

const versionHeading = /^#+\s*Versão\s+(\d+\.\d+\.\d+)\s*$/
const versionNumber = (version: string) => version.split('.').reduce((total, part) => total * 1000 + (Number(part) || 0), 0)

/** notes.md carries what each recent version brought, newest first, under
 * "## Versão X.Y.Z" headings: of those, the versions newer than the one
 * installed. With a single version left its heading is dropped, as the
 * window's title already names it. */
export function notesSince(notes: string, current?: string) {
  const sections: { version: string; lines: string[] }[] = []
  const loose: string[] = []
  for (const line of notes.split(/\r?\n/)) {
    const heading = line.trim().match(versionHeading)
    if (heading) sections.push({ version: heading[1], lines: [] })
    else (sections.length ? sections[sections.length - 1].lines : loose).push(line)
  }
  if (!sections.length) return { notes, versions: [] as string[] }
  const installed = current ? versionNumber(current) : 0
  const kept = sections.filter(section => versionNumber(section.version) > installed)
  const shown = kept.length ? kept : sections.slice(0, 1)
  if (shown.length === 1) return { notes: shown[0].lines.join('\n'), versions: [] as string[] }
  return {
    notes: shown.map(section => `## Versão ${section.version}\n${section.lines.join('\n')}`).join('\n'),
    versions: shown.map(section => t("Versão {0}", section.version)),
  }
}
