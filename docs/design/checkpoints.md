# Design: Checkpoints (roll back one agent step)

Every agent step leaves a checkpoint. Rolling a step back restores exactly the files that step
changed, keeps anything the user edited since, and never touches the project's own HEAD, index or
branches. Redo puts the step's version back.

## Storage

A private shadow repository per workspace at `~/.regatta/checkpoints/<sha1(workspace path) first 12>/`.
All commands run with `GIT_DIR=<shadow>/git`, `GIT_WORK_TREE=<session cwd>` and
`GIT_INDEX_FILE=<shadow>/index`, so the project's `.git` is never read or written. The project's
`.gitignore` rules still apply. `snapshot(label)` is `git add -A` then
`git commit --allow-empty --no-verify -m <label>` and returns the commit sha.

**Many files at once.** From 100 new or changed files on, `git add` runs with `core.bigFileThreshold=0`, so git writes
their content into one pack and flushes it to the disk once. Without that it writes and flushes one file per object, about
6 ms each on a Mac: 20 seconds for the first snapshot of 3,000 files, and a project of 20,000 files never got one. The
folder objects of such a snapshot (`git write-tree`) are written with `core.fsyncMethod=writeout-only` on macOS; the commit
and the ref that follow flush the disk's cache for all of them, as git's own `batch` mode does. A small step stays as it
was, so there is no pack per step.

**Before the first step.** When a pane with an agent opens in a folder that has no record yet, `prepare` stores its files
in the background, one folder at a time. It makes no step and no ref: the first step still takes its own snapshot of what
is there when the user presses Enter, and only has to store what changed since.

**A snapshot that takes too long.** Git is asked to stop (SIGTERM) and killed 5 seconds later, so it removes its own
`index.lock`. A lock that is older than any running git can be and that no program has open is removed before the next
snapshot. If `lsof` cannot say, it stays.

## Steps

A step is one turn of one session.

- Agents with hooks (Claude Code): start on `UserPromptSubmit` (the payload's prompt becomes the step
  label), end on `Stop`.
- Other agents: start when the user presses Enter in the pane, end when the status leaves `working`.
- On start: `start = snapshot("step start")`. On end: `end = snapshot("step end")`, then
  `files = git diff --numstat start end` (renames count as delete plus add). Steps with no files are
  dropped.
- `Step { id, sessionId, agent, label, startedAt, endedAt, start, end, files: { path, added, removed }[] }`,
  kept in memory and in `<shadow>/steps.json` (last 200 per workspace).

## Roll back

For each file in the step:

| Current content | Action |
|---|---|
| equals the content at `end` (or both absent) | write the content at `start` (delete if it did not exist): "rewound" |
| differs from `end` | leave it: "kept: you edited it since" |

A file that was on disk when the step began but not in `start` (ignored, so not recorded) is never
deleted: at the start the step lists those names (`git ls-files -o -i --exclude-standard --directory`,
a wholly ignored folder as one `dir/` entry, nothing read) and keeps, as `existedPaths`, the step's
files among them.

Before writing, take `pre = snapshot("before roll back")` so nothing is ever lost. After writing,
read every rewound file back and compare bytes; any mismatch is reported. The result lists each file
with its action and line counts. **Redo** applies the same rule in reverse (content at `start` goes
back to `end`) for the files that were rewound.

## IPC

`checkpoints:list (sessionId) -> Step[]`, `checkpoints:rollback (stepId) -> RollbackResult`,
`checkpoints:redo (stepId) -> RollbackResult`, event `checkpoints:changed { sessionId }`.

## UI

Pane menu item "Checkpoints…" opens a slide-over for that pane: steps newest first (label, time,
files and +/- totals). "Roll back" opens a confirmation listing what will be rewound and what will
be kept; the result card shows "Rewound 3 of 4 files +21 -25", each file with a "rewound" or
"kept: you edited it since" badge, a note that HEAD, the index and branches were not touched, and a
Redo button.
