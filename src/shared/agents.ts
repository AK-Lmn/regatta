// Built-in agent definitions. Marks are our own two-letter monograms, not company logos.

import type { AgentDefinition, AgentKind } from './types'

export const AGENTS: Record<AgentKind, AgentDefinition> = {
  claude: {
    kind: 'claude',
    name: 'Claude Code',
    short: 'claude',
    command: 'claude',
    args: [],
    monogram: 'Cl',
    color: '#d9825b',
    lightColor: '#943a1c',
    signals: 'hooks',
    // https://code.claude.com/docs/en/setup
    install: 'curl -fsSL https://claude.ai/install.sh | bash'
  },
  codex: {
    kind: 'codex',
    name: 'Codex',
    short: 'codex',
    command: 'codex',
    args: [],
    monogram: 'Cx',
    color: '#e5e7eb',
    lightColor: '#4e5565',
    signals: 'notify',
    // https://github.com/openai/codex
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh'
  },
  gemini: {
    kind: 'gemini',
    name: 'Gemini CLI',
    short: 'gemini',
    command: 'gemini',
    args: [],
    monogram: 'Ge',
    color: '#8b9cf7',
    lightColor: '#3346c0',
    signals: 'output',
    // https://github.com/google-gemini/gemini-cli
    install: 'npm install -g @google/gemini-cli'
  },
  grok: {
    kind: 'grok',
    name: 'Grok',
    short: 'grok',
    command: 'grok',
    args: [],
    monogram: 'Gk',
    color: '#cbd5e1',
    lightColor: '#3c5a80',
    signals: 'output',
    // https://docs.grok.com/build/overview
    install: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash'
  },
  cursor: {
    kind: 'cursor',
    name: 'Cursor Agent',
    short: 'cursor',
    command: 'cursor-agent',
    args: [],
    monogram: 'Cu',
    color: '#a3a3a3',
    lightColor: '#565656',
    signals: 'output',
    // https://cursor.com/cli (the same installer as Grok, it adds both commands)
    install: 'curl -fsSL https://x.ai/cli/unified/install.sh | bash'
  },
  aider: {
    kind: 'aider',
    name: 'Aider',
    short: 'aider',
    command: 'aider',
    args: [],
    monogram: 'Ai',
    color: '#4ade80',
    lightColor: '#12612f',
    signals: 'output',
    // https://aider.chat/docs/install.html
    install: 'curl -LsSf https://aider.chat/install.sh | sh'
  },
  opencode: {
    kind: 'opencode',
    name: 'OpenCode',
    short: 'opencode',
    command: 'opencode',
    args: [],
    monogram: 'Oc',
    color: '#f0abfc',
    lightColor: '#8b12a0',
    signals: 'output',
    // https://opencode.ai/docs
    install: 'curl -fsSL https://opencode.ai/v2/install | bash'
  },
  qwen: {
    kind: 'qwen',
    name: 'Qwen Code',
    short: 'qwen',
    command: 'qwen',
    args: [],
    monogram: 'Qw',
    color: '#a78bfa',
    lightColor: '#5b34c4',
    signals: 'output',
    // https://github.com/QwenLM/qwen-code
    install: 'npm install -g @qwen-code/qwen-code@latest'
  },
  amp: {
    kind: 'amp',
    name: 'Amp',
    short: 'amp',
    command: 'amp',
    args: [],
    monogram: 'Am',
    color: '#fb923c',
    lightColor: '#7a4a06',
    signals: 'output',
    // https://ampcode.com/docs/cli
    install: 'curl -fsSL https://ampcode.com/install.sh | bash'
  },
  shell: {
    kind: 'shell',
    name: 'Terminal',
    short: 'shell',
    command: '',
    args: [],
    monogram: '>_',
    color: '#94a3b8',
    lightColor: '#47566c',
    signals: 'output'
  },
  fake: {
    kind: 'fake',
    name: 'Test Agent',
    short: 'test-agent',
    command: 'node',
    args: [],
    monogram: 'Ta',
    color: '#2dd4bf',
    lightColor: '#135f55',
    signals: 'output',
    internal: true
  }
}

export const AGENT_ORDER: AgentKind[] = [
  'claude',
  'codex',
  'gemini',
  'grok',
  'cursor',
  'opencode',
  'qwen',
  'amp',
  'aider',
  'shell'
]

export function agentOrder(kind: AgentKind): number {
  const index = AGENT_ORDER.indexOf(kind)
  return index === -1 ? AGENT_ORDER.length : index
}
