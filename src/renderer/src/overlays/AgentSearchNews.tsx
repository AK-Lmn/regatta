// What the last search for agents has to say: a problem in one line, and the agents it found for screen readers.

import { useEffect } from 'react'
import { cx } from '../components/ui'
import { useAgentSearch } from '../store/agentSearch'

export function AgentSearchNews({ className }: { className: string }): React.JSX.Element {
  const { problem, found, clear } = useAgentSearch()
  // Old news does not wait for the next visit.
  useEffect(() => clear, [clear])
  return (
    <>
      {/* Always there, because screen readers only announce a change in what they know already. */}
      <span role="status" data-testid="agent-search-found" className="sr-only">
        {found}
      </span>
      {problem && (
        <p role="alert" data-testid="agent-search-problem" className={cx('text-[12px] text-st-failed', className)}>
          {problem}
        </p>
      )}
    </>
  )
}
