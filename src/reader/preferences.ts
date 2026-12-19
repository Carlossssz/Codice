import { invoke, isTauri } from '@tauri-apps/api/core'
import { defaults, type Preferences } from './engine'
import { rememberPaper } from './portalSetting'
import { t } from "../i18n/index.ts";

let pendingWrite: Promise<void> = Promise.resolve()

export async function loadPreferences(): Promise<Preferences> {
  if (!isTauri()) return defaults
  await pendingWrite
  const json = await invoke<string | null>('get_preferences')
  if (json == null) return defaults
  const raw = JSON.parse(json)
  if (raw == null || typeof raw !== 'object') throw new Error(t("Formato de preferências inválido."))
  const prefs = { ...defaults }
  const validMargin = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 64
  prefs.horizontalMargin = Math.round(validMargin(raw.horizontalMargin) ? raw.horizontalMargin :
    ((validMargin(raw.left) ? raw.left : defaults.horizontalMargin) +
      (validMargin(raw.right) ? raw.right : defaults.horizontalMargin)) / 2)
  const ranges = { size: [12, 40], leading: [1, 2.5] } as const
  for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
    const value = raw[key]
    const [min, max] = ranges[key]
    if (Number.isFinite(value) && value >= min && value <= max) prefs[key] = value
  }
  for (const key of ['ink', 'paper'] as const) if (/^#[0-9a-f]{6}$/i.test(raw[key])) prefs[key] = raw[key]
  if (['Georgia, serif', 'sans-serif', 'serif'].includes(raw.family) ||
    (typeof raw.family === 'string' && /^font:[^\u0000-\u001f]{1,100}$/.test(raw.family))) prefs.family = raw.family
  if (['original', 'left', 'center', 'right', 'justify'].includes(raw.alignment)) prefs.alignment = raw.alignment
  if (['none', 'always'].includes(raw.spread)) prefs.spread = raw.spread
  if (typeof raw.margins === 'boolean') prefs.margins = raw.margins
  if (typeof raw.scroll === 'boolean') prefs.scroll = raw.scroll
  if (typeof raw.hyphenation === 'boolean') prefs.hyphenation = raw.hyphenation
  if (Array.isArray(raw.colorPresets)) {
    prefs.colorPresets = raw.colorPresets.flatMap((value: unknown) => {
      if (!value || typeof value !== 'object') return []
      const { name, ink, paper } = value as Partial<Preferences['colorPresets'][number]>
      return typeof name === 'string' && name.trim() && name.length <= 80 &&
        typeof ink === 'string' && /^#[\da-f]{6}$/i.test(ink) &&
        typeof paper === 'string' && /^#[\da-f]{6}$/i.test(paper) ? [{ name, ink, paper }] : []
    })
  }
  return prefs
}

export function savePreferences(prefs: Preferences) {
  // The opening animation shows the new colors from the next book on.
  rememberPaper(prefs.paper, prefs.ink)
  if (!isTauri()) return Promise.resolve()
  const operation = pendingWrite.then(() => invoke<void>('set_preferences', { json: JSON.stringify(prefs) }))
  // Keep the queue usable after an error. The caller reports the original rejection.
  pendingWrite = operation.catch(() => undefined)
  return operation
}

export async function searchWeb(query: string) {
  if (isTauri()) await invoke('web_search', { query })
  else window.open('https://www.google.com/search?q=' + encodeURIComponent(query), '_blank', 'noopener,noreferrer')
}
