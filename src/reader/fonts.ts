import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import { t } from "../i18n/index.ts";

/** Families that come with the app. Imported fonts are "font:<family>". */
export const builtinFonts = [
  { value: 'Georgia, serif', label: 'Georgia' }, { value: 'sans-serif', label: t("Sem serifa") },
  { value: 'serif', label: t("Serifada do sistema") },
]
export const userPrefix = 'font:'
export type UserFont = { family: string; files: number }

const changed = 'codice-fonts-changed'
const notify = () => window.dispatchEvent(new Event(changed))

export const listFonts = () => isTauri() ? invoke<UserFont[]>('font_list') : Promise.resolve([])

/** Imported fonts, kept current when one is imported or removed anywhere. */
export function useUserFonts() {
  const [fonts, setFonts] = useState<UserFont[]>([])
  useEffect(() => {
    let active = true
    const load = () => void listFonts().then(list => { if (active) setFonts(list) }).catch(() => undefined)
    load()
    window.addEventListener(changed, load)
    return () => { active = false; window.removeEventListener(changed, load) }
  }, [])
  return fonts
}

/** Sends a .ttf/.otf file in chunks (the Android bridge takes JSON) and
 *  returns the family the app installed it as. */
export async function importFont(file: File): Promise<string> {
  if (!/\.(ttf|otf)$/i.test(file.name)) throw new Error(t("Selecione um arquivo de fonte .ttf ou .otf."))
  if (file.size > 40 * 1024 * 1024) throw new Error(t("A fonte passa do limite de 40 MiB."))
  const buffer = await file.arrayBuffer()
  const transfer = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  const size = 256 * 1024
  let family: string | null = null
  for (let offset = 0; offset < buffer.byteLength; offset += size) {
    const end = Math.min(offset + size, buffer.byteLength)
    family = await invoke<string | null>('font_import', {
      transfer, name: file.name, offset, total: buffer.byteLength,
      bytes: new Uint8Array(buffer, offset, end - offset),
    })
  }
  if (!family) throw new Error(t("A fonte está vazia."))
  notify()
  return family
}

export async function deleteFont(family: string) {
  await invoke<void>('font_delete', { family })
  notify()
}

/** Opens the system file picker for a font file. */
export function pickFontFile(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    // Android's picker greys out files whose type it does not know, so the
    // generic binary type is listed too.
    input.accept = '.ttf,.otf,font/ttf,font/otf,font/sfnt,application/x-font-ttf,application/x-font-otf,application/vnd.ms-opentype,application/octet-stream'
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.oncancel = () => resolve(null)
    input.click()
  })
}
