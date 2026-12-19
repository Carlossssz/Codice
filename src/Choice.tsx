import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "./i18n/index.ts";

export type Option<T extends string> = { value: T; label: string; compactLabel?: string; icon?: ReactNode; ariaLabel?: string };

export function Picker({ label, trigger, children, className, dialogClassName, disabled, onOpen, onClose }: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  className?: string;
  dialogClassName?: string;
  disabled?: boolean;
  onOpen?: () => void;
  onClose?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = () => dialog.current?.close();
  return <>
    <button type="button" className={`picker-trigger ${className ?? ""}`} aria-label={label}
      aria-haspopup="dialog" disabled={disabled} onClick={() => { onOpen?.(); dialog.current?.showModal(); }}>
      {trigger}
    </button>
    {createPortal(<dialog className={`book-sheet app-picker ${dialogClassName ?? ""}`} aria-label={label} ref={dialog} onClose={onClose}
      onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="sheet-content">
        <header className="sheet-header"><h2>{label}</h2>
          <button type="button" className="picker-close" aria-label={t("Fechar")} onClick={close}>×</button>
        </header>
        {children(close)}
      </div>
    </dialog>, document.body)}
  </>;
}

export function Choice<T extends string>({ label, value, options, onChange, icon, compact, disabled, placeholder, action, header, dialogClassName }: {
  label: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  icon?: ReactNode;
  compact?: boolean;
  disabled?: boolean;
  placeholder?: string;
  action?: { label: string; run: () => void };
  /** Shown above the options. */
  header?: ReactNode;
  dialogClassName?: string;
}) {
  const selected = options.find(option => option.value === value);
  return <Picker label={label} className={compact ? "filter" : undefined} dialogClassName={dialogClassName} disabled={disabled} trigger={<>
    {icon}<span className="choice-option-label">
      {(compact ? selected?.compactLabel : undefined) ?? selected?.label ?? placeholder ?? options[0]?.label}{selected?.icon}
    </span>
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="m6 9 6 6 6-6"/>
    </svg>
  </>}>
    {close => <>
      {header}
      {options.length > 0 && <div className="picker-options">
        {options.map(option => <button type="button" key={option.value} aria-pressed={option.value === value}
          aria-label={option.ariaLabel}
          onClick={() => { close(); onChange(option.value); }}>
          <span className="choice-option-label">{option.label}{option.icon}</span>
          {option.value === value && <span aria-hidden="true">✓</span>}
        </button>)}
      </div>}
      {action && <button type="button" className="primary picker-create" onClick={() => { close(); action.run(); }}>
        {action.label}
      </button>}
    </>}
  </Picker>;
}
