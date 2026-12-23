// Lets any feature ask the Files panel to open a file at a line (Find uses this), and holds the file being
// edited: the panel goes away when another side panel opens, and unsaved text must not go with it.

import { create } from 'zustand'
import type { FileContent } from '@shared/types'
import { useUi } from './ui'

interface OpenRequest {
  path: string
  line: number
  /** Changes on every request so the same file can be asked for twice. */
  nonce: number
}

interface FilesState {
  /** The open file as it was last read or saved, or null while the tree shows. */
  file: FileContent | null
  /** The line ending detected when opening the file, kept across saves. */
  lineEnding: string
  /** What the editor holds, with line endings normalized to LF as in a textarea. */
  draft: string
  setFile: (file: FileContent | null) => void
  setDraft: (draft: string) => void
  openRequest: OpenRequest | null
  /** Shows the Files panel and asks it to open `path` at `line` (1-based). */
  requestOpen: (path: string, line?: number) => void
  /** Marks the request as dealt with, so opening the panel again does not repeat it. */
  requestDone: () => void
}

function editorText(content: string): string {
  return content.replace(/\r\n?/g, '\n')
}

/** True when the open file has edits that are not on disk. */
export function hasUnsavedEdits({ file, draft }: Pick<FilesState, 'file' | 'draft'>): boolean {
  return file !== null && draft !== editorText(file.content)
}

export const useFiles = create<FilesState>((set) => ({
  file: null,
  lineEnding: '\n',
  draft: '',
  setFile: (file) => {
    const content = file?.content ?? ''
    set({ file, draft: editorText(content), lineEnding: content.match(/\r\n|\r|\n/)?.[0] ?? '\n' })
  },
  setDraft: (draft) => set({ draft }),
  openRequest: null,
  requestOpen: (path, line = 1) => {
    const ui = useUi.getState()
    if (ui.sidePanel !== 'files') ui.toggleSidePanel('files')
    set({ openRequest: { path, line, nonce: Date.now() + Math.random() } })
  },
  requestDone: () => set({ openRequest: null })
}))
