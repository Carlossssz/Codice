import { invoke } from '@tauri-apps/api/core'

export type ReadingItem = { id: number; cfi: string; label: string; excerpt: string; color: string | null }

export const listReadingItems = (bookId: string) => invoke<ReadingItem[]>('list_reading_items', { bookId })
export const addReadingItem = (bookId: string, cfi: string, label: string, excerpt: string, color: string | null = null) =>
  invoke<void>('add_reading_item', { bookId, cfi, label, excerpt, color })
export const removeReadingItem = (bookId: string, id: number) => invoke<void>('remove_reading_item', { bookId, id })
