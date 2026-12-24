// How a usage limit's reset time is written, in the pane's status and on its relay card.

const DAY_MS = 24 * 60 * 60 * 1000

/** "6:30 PM", or "Tue, Oct 20, 5:00 PM" when it is a day or more away, the way the user's computer writes times. */
export function formatResetTime(resetsAt: number, now = Date.now()): string {
  const time = { hour: 'numeric', minute: '2-digit' } as const
  if (resetsAt - now < DAY_MS) return new Date(resetsAt).toLocaleTimeString([], time)
  return new Date(resetsAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', ...time })
}
