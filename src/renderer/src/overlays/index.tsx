// Mounts whichever overlay is open. Each overlay lives in its own file.

import { useEffect } from 'react'
import { useUi } from '../store/ui'
import { bridge } from '../lib/bridge'
import { BroadcastDialog } from './Broadcast'
import { CheckpointsPanel } from './Checkpoints'
import { SkipperView } from './Skipper'
import { InboxPanel } from './Inbox'
import { LaunchSetDialog } from './LaunchSet'
import { NightWatchView } from './NightWatch'
import { QuickActions } from './QuickActions'
import { SettingsScreen } from './Settings'
import { OnboardingSheet } from './Onboarding'
import { CloseConfirmDialog } from './CloseConfirm'

export function Overlays(): React.JSX.Element | null {
  const overlay = useUi((s) => s.overlay)
  const close = (): void => useUi.getState().openOverlay(null)

  // First run: show the welcome sheet once, unless something else is already open.
  useEffect(() => {
    let alive = true
    void bridge
      .invoke('prefs:get')
      .then((prefs) => {
        if (alive && !prefs.welcomeSeen && useUi.getState().overlay === null) {
          useUi.getState().openOverlay('welcome')
        }
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  let panel: React.JSX.Element | null = null
  switch (overlay) {
    case 'inbox':
      panel = <InboxPanel onClose={close} />
      break
    case 'broadcast':
      panel = <BroadcastDialog onClose={close} />
      break
    case 'quick':
      panel = <QuickActions onClose={close} />
      break
    case 'settings':
      panel = <SettingsScreen onClose={close} />
      break
    case 'launchset':
      panel = <LaunchSetDialog onClose={close} />
      break
    case 'skipper':
      panel = <SkipperView onClose={close} />
      break
    case 'checkpoints':
      panel = <CheckpointsPanel onClose={close} />
      break
    case 'night':
      panel = <NightWatchView onClose={close} />
      break
    case 'welcome':
      panel = <OnboardingSheet onClose={close} />
      break
    default:
      panel = null
  }
  return (
    <>
      {panel}
      <CloseConfirmDialog />
    </>
  )
}
