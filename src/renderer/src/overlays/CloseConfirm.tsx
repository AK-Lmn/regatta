// A modal question before a pane closes. Replaces window.confirm, which blocks the whole
// renderer and is dismissed by a test driver without an answer. Enter confirms, Escape cancels.

import { useEffect } from 'react'
import { useUi } from '../store/ui'
import { Modal } from '../components/overlay'
import { Button } from '../components/ui'

export function CloseConfirmDialog(): React.JSX.Element | null {
  const closeConfirm = useUi((s) => s.closeConfirm)

  useEffect(() => {
    if (!closeConfirm) return
    const onKey = (e: KeyboardEvent): void => {
      // On a button, Enter presses that button: Cancel must not close the pane.
      if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault()
        e.stopPropagation()
        const { resolve } = useUi.getState().closeConfirm ?? {}
        useUi.getState().setCloseConfirm(null)
        resolve?.(true)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [closeConfirm])

  if (!closeConfirm) return null
  const { message, confirmLabel, resolve } = closeConfirm

  const done = (confirmed: boolean): void => {
    useUi.getState().setCloseConfirm(null)
    resolve(confirmed)
  }

  return (
    <Modal
      title="Close pane"
      onClose={() => done(false)}
      testId="close-confirm-dialog"
      width={400}
      footer={
        <>
          <Button variant="ghost" size="sm" data-testid="close-confirm-cancel" onClick={() => done(false)}>
            Cancel
          </Button>
          <Button variant="accent" size="sm" data-testid="close-confirm-ok" autoFocus onClick={() => done(true)}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-[12.5px] leading-relaxed text-muted" data-testid="close-confirm-message">
        {message}
      </p>
    </Modal>
  )
}
