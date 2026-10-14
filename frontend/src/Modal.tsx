import { useT } from './i18n'
import { useEffect, useId, useRef, type ReactNode } from 'react'

type Props = {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
}

export function Modal({ open, title, onClose, children }: Props) {
  const { t } = useT()
  const dialog = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
      }
      if (event.key === 'Tab' && dialog.current) {
        const items = [...dialog.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
        )].filter(item => item.getClientRects().length > 0)
        const first = items[0], last = items.at(-1)
        if (!first) { event.preventDefault(); dialog.current.focus(); return }
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
          event.preventDefault(); last?.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first.focus()
        }
      }
    }
    const keepFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.current?.contains(event.target)) dialog.current?.focus()
    }
    document.addEventListener('focusin', keepFocus)
    window.addEventListener('keydown', onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('focusin', keepFocus)
      document.body.style.overflow = previous
      if (trigger?.isConnected) trigger.focus()
    }
  }, [open])

  if (!open) return null

  return <div className="modal-root">
    <button type="button" className="modal-backdrop" tabIndex={-1} aria-label={t('aria_dismiss')} onClick={() => closeRef.current()} />
    <div
      ref={dialog}
      className="modal-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <div className="modal-face">
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="secondary" onClick={() => closeRef.current()}>{t('close')}</button>
        </div>
        <div className="modal-well modal-body">{children}</div>
      </div>
    </div>
  </div>
}
