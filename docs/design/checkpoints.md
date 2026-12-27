# Design: Checkpoints (roll back one agent step)

Every agent step leaves a checkpoint. Rolling a step back restores exactly the files that step
changed, keeps anything the user edited since, and never touches the project's own HEAD, index or
branches. Redo puts the step's version back.

## Storage

A private shadow repository per workspace at `~/.regatta/checkpoints/<sha1(workspace path) first 12>/`, or in `checkpoints/` of
the app data folder when `REGATTA_USER_DATA` names one.
The path is the one the folder has on disk (`realpathSync.native`), so a project opened with other capitals has the same
store. Up to 0.1.6 it got one for each spelling. Those stay where they are, and their steps can still be rolled back.
All commands run with `GIT_DIR=<shadow>/git`, `GIT_WORK_TREE=<session cwd>` and
`GIT_INDEX_FILE=<shadow>/index`, so the project's `.git` is never read or written. The project's
`.gitignore` rules still apply. `snapshot(label)` is `git add -A` then
`git commit --allow-empty --no-verify -m <label>` and returns the commit sha.

**The lists** (`steps.json`) are what a roll back needs after a restart, so a save never replaces one this run has not read.
Regatta remembers which version of each it read or wrote last. When another one is there, it reads that first and adds its
steps: the disk was connected later or came back, the storage leads somewhere else now, or another Regatta wrote it. Every
save begins with what is in the list then, and takes a step out only when this run dropped exactly that one (the limit, an old
failed record, a turn that changed nothing). This does not depend on where Regatta thinks a step belongs: a store can be known
by its link while its disk is away and by its real folder later. A record that Regatta cannot read stays in the list too.

A list that cannot be read at the moment stays as it is. When a save fails for that or another reason, such as a full disk, the
steps that are not in the list say so in the panel until a later save takes them in. A roll back whose result could not be saved
blocks the other steps of the folder until it is. Regatta tries that again first, and asks for a restart only when nothing
unsaved would be lost with it.

A damaged list is moved aside and its backup is used. When the storage was there and is gone, or a link leads to a disk that is not
connected, Regatta makes no new one in its place. The turn is shown as not protected, with that reason.

**Many files at once.** From 100 new or changed files on, `git add` runs with `core.bigFileThreshold=0`, so git writes
their content into one pack and flushes it to the disk once. Without that it writes and flushes one file per object, about
6 ms each on a Mac: 20 seconds for the first snapshot of 3,000 files, and a project of 20,000 files never got one.
`pack.compression=1` is the level git uses for single objects; the usual 6 for packs takes three times as long for large
files. A small step stays as it was, so there is no pack per step.

The folder objects of such a snapshot (`git write-tree`) are written with `core.fsyncMethod=writeout-only` on macOS. That
is safe because git ends the commit object that follows with `F_FULLFSYNC`, which empties the whole cache of the drive and
not only that file; git's own `batch` mode rests on the same step. The index keeps its own full flush: that `write-tree`
works on a copy of it.

**A `git add` that fails or is stopped** leaves its unfinished pack (`objects/pack/tmp_*`), as big as what it had written.
Regatta removes it at once. One that a crash left goes before a later snapshot, once it is a minute old, no program has it
open and no index lock is there.

**Two copies of Regatta.** One app data folder belongs to one open copy: a second start brings the window that is open to the
front and ends. A copy with app data of its own (`REGATTA_USER_DATA`) runs beside it and has its own checkpoints. But the
agents of both see the same project folder. If they work in it at the same time, a step of one copy can take in what the
agent of the other did, and its roll back undoes that too. So give them different folders or lanes.

Where the lock cannot be made (a full disk, a read-only app data folder), Regatta opens without it and cannot tell whether
another copy is open. An older version does not know the rule at all. Both can still write the same store, so no file of the
store that a call needs for itself has a fixed name: the copy of the index, the ignore rules of one
snapshot and the files of a roll back are called `<what>.<pid>-<random>.tmp`, and a snapshot removes those whose process no
longer runs. Files that two copies read (`info/attributes`, `info/exclude`, the history) are replaced as a whole and only when
they change. `git gc` keeps what is younger than an hour, since a snapshot has no ref until it is finished. The index has
git's own lock: when two copies add at the same moment, one of the turns is recorded as not protected.

**A tree that lost its files.** git takes a missing index for an empty one and writes an empty tree without an error, and
rolling back to that would delete the project. So every tree is counted (from the header of the index it was written from,
read before and after; the empty tree counts as none) and compared with what the folder holds at the least: the files git
listed as new or changed, or those in the index that it found unchanged. Less than half of that is an error, and the turn is
not protected. A roll back that would leave less than a tenth of the files in the folder asks a second time, whatever the
record says.

**What git cannot record.** One file that cannot be read, or a git repository without a commit in a subfolder, makes
`git add -A` give up on everything. Both are left out of the snapshot like files over the size limit (50 MB). Ignored files
and these are never deleted or replaced by a roll back; the other files of the step are rolled back as usual.

**What a step says about them.** `skipped` names what was left out, `changed` marks what the step made, changed or
removed, and `skippedChanged` counts those, also past the hundred names that are kept. Changed means that device, inode,
mode, size or time of the last change differ between the two snapshots; for a repository without a commit the same over its
files. The panel names only those: a large video that is there at every turn says nothing. A turn that changed nothing else
is recorded as not protected, since otherwise it would leave no step at all. If git says it could not open a folder at
either end of the step, its contents stay out of the file list. A change in access is reported under the folder's name.
Changes inside a nested repository that has a commit go unnoticed (git records the commit only). Top-level dependency
and build folders (`node_modules`, `dist`, ...) are never recorded and never marked as changed.

**Before the first step.** When a pane with an agent opens in a folder that has no record yet, `prepare` stores its files
in the background, one folder at a time. It makes no step and no ref: the first step still takes its own snapshot of what
is there when the user presses Enter, and only has to store what changed since. Closing the last pane of the folder or
quitting stops it. Until the first step the store holds `unused.txt`; when no pane was opened there for a week and no step
came, the store is removed the next time a pane opens anywhere.

**A snapshot that takes too long.** The first prompt waits 30 seconds at most, then the agent starts without a
checkpoint, and so do the next prompts in that folder, at once, until the snapshot is through. When git reaches its time
limit (120 seconds), the next prompt tries again if the folder was recorded in time before: then the computer was
probably busy. The second time in a row, or in a folder that was never recorded, the panel says that Regatta could not
record it in time, prompts no longer wait, and one more try runs in the background at a prompt 10 minutes or more later.
Git is asked to stop (SIGTERM) and killed 5 seconds later, so it removes its own `index.lock`. A lock that is a minute
old and that no program has open is removed before the next snapshot. If `lsof` cannot say, it stays.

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
| there, but left out of a snapshot of this step | leave it: "kept: not touched: checkpoints left it out (larger than 50 MB)" |

A file that was on disk when the step began but not in `start` (ignored, so not recorded) is never
deleted: at the start the step lists those names (`git ls-files -o -i --exclude-standard --directory`,
a wholly ignored folder as one `dir/` entry, nothing read) and keeps, as `existedPaths`, the step's
files among them.

When a file or link takes the place of a folder, or the other way round, the name and everything recorded under it is one
group. Roll back removes a blocking file or link before restoring the children. In the other direction it removes only
empty folders, after checking and removing each recorded file. Redo and Spot fix Undo use the same checks.

- What had to go and is gone already is no conflict: the group is restored. What the user has put back by hand counts as
  kept, not as rewound. A folder counts as put back when the recorded files in it are the same by content. If some are
  missing, they are added, but only when nothing else is in the folder. Any other folder at that name, also an empty one,
  is in the way. This is asked as long as Regatta has not put the folder back itself. Once it has, Retry looks at each file
  alone and adds the missing ones, also when the user has put another folder there meanwhile.
- An edit, a link or an extra file, even an ignored one, keeps the whole group and only that. The other files of the step
  roll back. The result names the path in the way, `heldBack` is set, and the step stays `partial`: when the user has
  moved it away, Retry finishes the group. The same goes for a folder of the user where a deleted file belongs.
- A nested git repository in the folder is not in a checkpoint. It is named as kept, and nothing waits for it. Only a
  folder that has to go is kept as long as the repository is in it.

Retry of a roll back, and each further Spot fix Undo, looks at each file the first try rewound and compares it with what
the roll backs left there: the `start` of this step, or that of an older step which was rolled back after it.

- The same, or as the `start` of this step has it: it counts as rewound. A file that an older step took further back is not
  touched again.
- The version of this step is back: it is rewound again.
- Anything else: the file is kept and named as changed after the roll back. It holds nothing up, since its part was done,
  and it stays in `rewoundPaths`, so that Redo still has it when the change is taken back. Only something else at the name
  of a folder whose files are not all back yet still counts as in the way.

A restore writes a copy beside the file (`.regatta-<12 hex>.tmp`) and then puts it in place. After a crash the next start
removes such copies from the folders of the unfinished operation, before anything takes them for a file of the user.

Before writing, take `pre = snapshot("before roll back")` so nothing is ever lost. After writing,
read every rewound file back and compare bytes; any mismatch is reported. The result lists each file
with its action and line counts. **Redo** applies the same rule in reverse (content at `start` goes
back to `end`) for the files that were rewound.

## IPC

`checkpoints:list (sessionId) -> Step[]`, `checkpoints:rollback (stepId) -> RollbackResult`,
`checkpoints:redo (stepId) -> RollbackResult`, event `checkpoints:changed { sessionId }`.

## UI

Pane menu item "Checkpoints…" opens a slide-over for that pane: steps newest first (label, time, files and +/- totals).
A step that changed files it did not record says which in one line: "Not recorded: a.mov (larger than 50 MB) and 2 more.
A roll back leaves them as they are.", in quiet text when it is only about the size limit and in the waiting colour
otherwise. The Spot fix card says the same about Undo. "Roll back" opens a confirmation listing what will be rewound and
what will be kept. When it would delete nearly every file, the panel says how many and has a "Delete 120 files" button
for it. The result card shows "Rewound 3 of 4 files +21 -25", each file with a "rewound" or "kept: you edited it since"
badge, a note that HEAD, the index and branches were not touched, and a Redo button.
