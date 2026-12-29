# The files DevHub keeps for itself

What DevHub remembers between two runs is in files of its own, in its user
data folder: a file per thing remembered, each read whole at the start and
replaced whole when it changes. They are read, set aside and written one way,
`apps/desktop/src/main/storage/`. The person's settings are not among them:
they are the person's files, saved by comparing with what is on disk.

## Reading

- A file that is not there is the ordinary first run.
- A file that is there and does not read (not JSON, or not its reader's
  shape) is moved aside to `<file>.corrupt`, or to the first free of
  `<file>.corrupt.1`, `.2`, …: never over one set aside earlier, which is the
  only copy of what was in it. It is made private there. DevHub goes on
  without it, and the person is told what was wrong, where the file went and
  what DevHub goes on without, in words made in one place for every such file
  (`storage/fileSaid.ts`): the cause is in the notice's title, and advice only
  where the person has something to do. What another file has beside it (the logs of
  `groups.json`) is set aside with it, and nothing kept beside `state.json`
  goes in a run that began without it ([process-model.md](process-model.md)).
- A file of a newer DevHub (an update taken back) is not damaged. Which it is
  is told in one place, by the version in it (`refuseNewer`), before anything
  else of it is read. It stays where it is under its own name, no write goes
  over it and nothing kept beside it is removed for as long as this DevHub runs
  (`leaveAsItIs`), so the newer one goes on from it. DevHub starts without it,
  nothing changed meanwhile is kept, and the person is told so and what to do:
  update, or move the file away. With the tasks file, the board is off: what
  would make a task, an escalation, a trouble, a gate or a lesson is refused.
  `state.json` ends the start, and a file nothing goes on without (below)
  refuses what needs it.
- A file that is there and cannot be opened (no right to read it, a folder in
  its place) is left where it is. What is in it is not known, and an empty one
  written over it would lose it, so what reads it stops: at the start that is
  DevHub itself, whose box says which file, why, and what to do about it. The window's place and the phones' sign-ins
  are not worth that: DevHub starts without them, leaves the file as it is, saves
  nothing over it, and says so.
- `state.json` is worth more than one wrong value in it: it is read without
  that, and only what is no JSON or has a broken frame goes the way above
  ([process-model.md](process-model.md)).
- One entry of `session-meta.json` that does not read is left out the same way:
  the file as it was is kept beside it, and the same notice says what.
  It is of version 2, and reads version 1; what an older `state.json` has of the
  names of sessions (`session_names`) is taken in at the start, before that file
  is first written without it.
- One record of any other file that does not read costs that record only
  (`LeaveOut`, `eachRead` in `storage/jsonFile.ts`): a terminal's place, a
  pane's owner, an Agent's held message, a draft, a group and a line of its
  log, the browser's tabs of one Workspace, a phone's sign-in, a session of
  the token database, and so on. The others are gone on with, the file as it
  was is kept beside it (`.corrupt`), and one notice says which file, which
  record and, under its details, why. The file is written again at once
  without it, so it is said once.
- What is swept is only what DevHub knows as its own: a file in one of its
  folders is removed when its name is one DevHub gives (a group log's a
  Workspace's id, a draft picture's a hash, a comment picture's an id) and
  nothing names it any more. Any other file there is left alone. After a file
  that names them read only in part, what it does not name is moved aside, not
  removed.
- A file an empty one must never stand in for is not moved: it stays, and
  what needs it fails, saying what does not work and what to do about the
  file. These are the two locks (`storage/pinnedFile.ts`: an empty one would
  forget every pin), an
  extension's own storage, and what DevHub keeps of the person's secrets:
  each value, and the records of what values are for (`logins.json`,
  `ssh-passphrases.json`). Nothing is written over one meanwhile
  ([secrets.md](secrets.md), "A file that cannot be read").
- Anything else, a folder without permission say, is an error as it is.

## The form of a record file

A file that is one record is `{ version, <name>: … }`, written and read by one
form (`recordForm`), indented, with a newline at its end. The version is each
file's own, and another version does not read: a later one is a newer DevHub's
(above), an earlier one is damaged (`web-sessions.json`'s first has
no page secret in it: it reads as no phone signed in, and nothing is wrong with
it). A file with several things in it
(an extension's storage) or that reads its earlier versions
(`folder-trust.json`) says its own shape.

## Writing

A write goes to a temporary file beside the file and is renamed over it: a
DevHub that dies in the middle leaves the old file or the new one. The file is
0600, and a folder DevHub makes for it 0700. A file an older DevHub left more
open is made private by its next write.

There are two moments a write can be done:

- **At once** (`writeFileAtomic`): on disk before the code after it runs.
  Main's thread waits for the disk.
- **Following** (`CoalescedFile`; `KeptFile` for a small record): memory changes, and the file follows on
  another thread. One write of a file runs at a time, each of what memory
  holds when it starts, so a burst of changes is one write or two. DevHub
  killed outright (SIGKILL, a crash of the process, power) loses the changes
  of the last moment. An ordinary quit loses none: what is still waiting is
  written after the last step of the shutdown, a shutdown past its deadline
  included ([process-model.md](process-model.md), "Quitting"), and so it is
  when DevHub ends on an error nothing caught.

A file follows only where the last moment may be lost: the thing is there to
be found again, or is a convenience. One is written at once where something
relies on it: a message must not be sent twice, a permission taken back must
not come back. Neither waits for the disk's own cache (`fsync`); only
`state.json` and the unsaved buffers do.

Every write is staged beside its file and renamed over it. What a DevHub that
was killed in one left there is removed when a later one first uses that file:
only that file's, and only of a process that is gone (`sweepStaged`).

A write at once that fails is the failure of what asked for it.

Some have no one to fail: a file that follows, one whose asker goes on without
it (`secret-uses.json`, `pane-owners.json`, `api-periods.json`), and a log of what an Agent did, which is of something
that has happened already (`AppendedFile`). A line that could not be written
waits in memory, every later one behind it. One notice stands while any such file is not on disk (`unwrittenFiles.ts`): it
names each and why, and says of a log what is missing from it and since when.
They are tried again every `REWRITE_MS` and at the quit, and the notice goes
once they are written; `browser log` and `secrets log` show the waiting lines
with the others meanwhile.

## Which file is written when

In `devhub/` of the user data folder; the ones marked † are in that folder itself.
The names are the code's (`main/storage/recordFiles.ts`), and
`model/docs.test.ts` holds this table to them. When each is written, and why,
is said here alone: in the code it is only which of the two ways its owner calls.

| File                                                    | Written   | Why                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `editor-sessions.json`                                  | following | `SESSION_SAVE_DEBOUNCE_MS` after a change: the page sends at every move of a cursor. Lost: where a cursor stood                                                                                                                                                                                         |
| `browser.json`                                          | following | every page a tab goes to is a change, and Agents drive tabs. Lost: a tab's last page, a zoom, an answer to a site just given (it asks again). The sites an Agent touched are written at once, a site's end by a clearing too: one forgotten, a secret would be filled there unasked                     |
| `window.json`                                           | following | once a move or a resize has settled (`SETTLED_MS`). Lost: where the window went last                                                                                                                                                                                                                    |
| `terminal-places.json`                                  | following | `FOLLOWS_MS` after a change: every `cd` is one. Lost: the folder a terminal was last in, for the shell a restart of the machine puts in its place                                                                                                                                                       |
| `token-usage.db` †                                      | at once   | the one record of every request to a model: a SQLite database in WAL mode, a row written as each is answered. The disk is waited for at a checkpoint only, so a power cut can lose the last ones, which a transcript still there gives back. What cannot be written waits in memory as a log's lines do |
| `command-line-history.json` †                           | following | written after each `:` line. Lost: the last line, from the history only                                                                                                                                                                                                                                 |
| `said-notices.json` †                                   | following | written as a standing note is said. Lost: that it was, so it is said once more                                                                                                                                                                                                                          |
| `extensions/storage/<repository>.json`                  | following | a `set` settles once it is on disk, so an extension that waits for it has what "at once" gives                                                                                                                                                                                                          |
| `held-messages.json`                                    | at once   | a message is marked as being sent before it is sent, so a crash between the two does not send it again                                                                                                                                                                                                  |
| `unsent.json`                                           | at once   | a message's words stay in the draft until its conversation, or its group's log, has it on disk: the two are ordered                                                                                                                                                                                     |
| `unsent-pictures/<digest>`                              | at once   | the bytes of the pictures attached to those, on disk before the draft names them                                                                                                                                                                                                                        |
| `groups.json`, `groups/<workspace>.jsonl`               | at once   | the first holds places in the second                                                                                                                                                                                                                                                                    |
| `session-meta.json`                                     | at once   | once an Agent is closed it is the only copy; rare                                                                                                                                                                                                                                                       |
| `folder-trust.json`                                     | at once   | a trust taken back must not come back                                                                                                                                                                                                                                                                   |
| `secrets/<namespace>/<name>`                            | at once   | a secret's value, where there is no Keychain: what the person typed is nowhere else                                                                                                                                                                                                                     |
| `logins.json`                                           | at once   | whose password each login's is, in step with the store that has the password                                                                                                                                                                                                                            |
| `ssh-passphrases.json`                                  | at once   | which key file each remembered passphrase opens, in step with the store that has the passphrase                                                                                                                                                                                                         |
| `secret-uses.json`                                      | at once   | when each secret was last used, by reference: a use is not to be missing from it. At most one write a minute for each                                                                                                                                                                                   |
| `web-sessions.json` †                                   | at once   | a phone signed out must not come back                                                                                                                                                                                                                                                                   |
| `pane-owners.json`                                      | at once   | which terminals an Agent may act in; the terminals outlive a crash                                                                                                                                                                                                                                      |
| `claude-backend.json`, `claude-accounts.json`           | at once   | which account pays; rare                                                                                                                                                                                                                                                                                |
| `api-periods.json`                                      | at once   | what was paid for by the API; rare                                                                                                                                                                                                                                                                      |
| `extensions/lock.json` †                                | at once   | an approval taken back must not come back                                                                                                                                                                                                                                                               |
| `language-servers/lock.json`                            | at once   | says what is installed, and is written in step with it                                                                                                                                                                                                                                                  |
| `language-servers/registry/current.json`                | at once   | which copy of mason-registry is kept, after the copy itself is there                                                                                                                                                                                                                                    |
| `whisper/<model>.verified.json`                         | at once   | that the model beside it is the checked one; set aside, the model is downloaded again                                                                                                                                                                                                                   |
| `devhub-owner` †                                        | at once   | whose the tmux server is; written once                                                                                                                                                                                                                                                                  |
| `devhub-owner-machine` †                                | at once   | which machine `devhub-owner` is of (a digest, no machine's id): on another one, where the state names a host, the person is asked at the start whether it took over; written once                                                                                                                       |
| `orchestrator-tasks.json`, `orchestrator-archive.jsonl` | at once   | `TASKS_WRITE_DELAY_MS` after the first change of a burst, sooner for the person's own (below); the archive has a closed task before the tasks file lets it go                                                                                                                                           |
| `browser-audit.jsonl`, `credentials-audit.jsonl`        | at once   | a record of what an Agent did and used, a line at a time                                                                                                                                                                                                                                                |

`orchestrator-tasks.json` waits that long for what the Agents and DevHub
do, which come in bursts and are lost if DevHub is killed in them. What the
person decides on a page is said once, so it is written before the page is
answered; once DevHub quits, every change is written as it is made. A write
that fails is told and tried again as that of a file that follows.

Four are not written by these two, each for a reason of its own:

- `state.json` (`main/storage/stateStore.ts`): the window's arrangement, with an
  `fsync`, a `.bak`, and a start that is refused rather than begun empty.
  Where neither it nor its `.bak` is there though a DevHub has run on the
  folder (`devhub-owner`), the start says so, and nothing is swept that only
  the state would have named.
- `editor-hot-exit/`: the Editor's unsaved text, a file a buffer, each with an
  `fsync`: it is the only copy of what the person wrote. One that does not
  read is set aside as the others are.
- `devhub-main.log` and the one before it, in the log folder
  (`main/diagnostics/mainLog.ts`): what main says on its console, a line at a
  time. 0600 like the others, one an earlier DevHub left more open included:
  it names the person's folders, machines and accounts. While it cannot be
  written it is tried again every minute, and then says how much it has not.
- `theme.json` (`main/shell/themePublication.ts`): DevHub's colours, for other
  programs to read, so 0644.
