import { useRef, type CSSProperties } from 'react'
import { t } from "../i18n/index.ts";

export function PageSlider({ page, total, disabled, unit, chapterOnly, onSeek, onCancel }: {
  page: number
  total: number
  disabled: boolean
  unit: 'Página' | 'Seção'
  chapterOnly: boolean
  onSeek: (page: number, commit: boolean) => void
  onCancel: () => void
}) {
  const pointer = useRef<number | null>(null)
  return <input className="reader-page-slider" type="range" min={1} max={total} value={page}
    disabled={disabled || total <= 1} aria-label={chapterOnly ? t("Progresso no capítulo") : t("Progresso no livro")}
    aria-valuetext={t("{0} {1} de {2}", t(unit), page, total)}
    style={{ '--position': `${100 * (page - 1) / Math.max(1, total - 1)}%` } as CSSProperties}
    onPointerDown={event => {
      if (event.isPrimary && event.button === 0) {
        pointer.current = event.pointerId
        event.currentTarget.setPointerCapture(event.pointerId)
      }
    }}
    onInput={event => onSeek(event.currentTarget.valueAsNumber, pointer.current === null)}
    onPointerUp={event => {
      if (pointer.current !== event.pointerId) return
      pointer.current = null
      onSeek(event.currentTarget.valueAsNumber, true)
    }}
    onLostPointerCapture={event => {
      if (pointer.current !== event.pointerId) return
      pointer.current = null
      onCancel()
    }}/>
}
