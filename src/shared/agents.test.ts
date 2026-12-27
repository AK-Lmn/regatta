import { expect, it } from 'vitest'
import { AGENTS } from './agents'

it('has a one-line install command for every agent a person can install, and only for those', () => {
  for (const agent of Object.values(AGENTS)) {
    if (agent.kind === 'shell' || agent.kind === 'fake') expect(agent.install, agent.name).toBeUndefined()
    else expect(agent.install, agent.name).toMatch(/^(?:curl -\w+ https:\/\/\S+ \| (?:ba)?sh|npm install -g \S+)$/)
  }
})
