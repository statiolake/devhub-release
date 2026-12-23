# Settings files changed outside DevHub: decision records

Why a change to one of the person's settings files that DevHub did not
write itself is asked about before it is applied. Append-only, the oldest
first: a record is never edited to match a later change; a later decision
is a new record that names the one it changes. Paths without a prefix are
under `apps/desktop/src/`.

## 1. A change made outside DevHub is asked about, with its diff (2026-12)

### The requirement

As given:

- 「全体として、設定が変わったときにリロードするかどうかを聞けばよいのでは。差分付きで」
  (On the whole: when the settings change, ask whether to reload. With the
  diff.)

Before this, DevHub read an edit to `settings.toml` the moment its folder
said the file changed, and ran on it. That was convenient for the person's
own editor, and it was also the open end of `decisions/secrets.md`, record
8: an Agent runs as the person, `/devhub-config` teaches Agents to edit the
file, and an Agent that added `secrets_for_programs` to `[secrets]
agent_access`, a grant to `[browser] agent_access` or a reference to
`[secrets] for_agents` had it at once, unseen.

### What was decided

1. **The rule.** A settings file of the person's that DevHub follows while
   it runs, changed by anything but DevHub's own write, is not applied.
   DevHub keeps running on what it has and asks the person whether to
   reload, showing the diff. Accepted, the file is what DevHub runs on;
   not accepted, nothing changes and the question stays where the person
   looks until it is answered or the file is put back. The rule is for
   every setting, not a list of sensitive keys: a list would be a second
   place that says which settings matter, and the next grant added would
   be missing from it.

2. **Which files.** The files `watchSettingsFile` follows, all three in
   the person's config directory: `settings.toml`, `editor-settings.toml`
   (the person's layer of the settings tree) and `commands.ts` (the
   person's commands, code that runs in DevHub). One rule decides for
   all: _the person's own file, read again while DevHub runs_. Not in it:
   - a Workspace's own files (`.vscode/settings.json`,
     `.devhub/editor-settings.toml`). They are a repository's content, not
     the person's settings; they have no watch of their own (they are read
     when a Workspace's tree is read, and when the Editor saves one or sees
     it changed), and they are read at all only when the folder is trusted
     (`docs/decisions/settings.md`, 17);
   - `state.json` and the extensions' lock: DevHub's own files, not
     settings the person edits.

3. **Held where the file is read, not at the watcher.** Whatever reads the
   file must read the text DevHub runs on, or the next read for another
   reason applies the change behind the question.
   - `settings.toml`: `ConfigStore.peek` reads and decodes the file
     without adopting it; `ConfigStore.adopt` makes a candidate the file
     in use. `RunningSettings.check` holds a candidate that changes a
     setting as `pending`; `acceptPending` adopts it. `editing()`, the
     Settings window's snapshot and every `config` reader stay on the
     file in use.
   - `editor-settings.toml`, `commands.ts`: a `HeldFile`
     (`main/shell/heldFile.ts`) holds the text in use; `WorkspaceSettings`
     (its `user` port) and `UserCommands` (its `read`) read that text, not
     the disk.

4. **The diff is from what DevHub runs on to the file as it is now.**
   Never from the previous question: several edits in a row are one
   question, about the sum. An editor's burst of events is one read
   (`SETTINGS_SETTLE_MS`), a file read twice with the same bytes is asked
   once, and a file that moved on replaces the question with a new one.
   - A TOML file's diff is by key, in the file's own key names, the old
     value and the new as TOML spells them (`model/settingsDiff.ts`,
     `documentChanges`). `settings.toml` is compared through the document
     DevHub would write for each configuration (`configChanges`), so a key
     at its default and a key not written are the same, and a change of a
     comment or of the order is no change. An element of an array of
     tables is named by its `id` or `name`, so one inserted does not show
     every later one as changed; named elements that stand in another
     order are one line of their own. Two documents that differ are never
     an empty diff: a difference no key's line shows is still a line
     (`documentLines`), so nothing is taken unasked for want of words.
   - `commands.ts` is a program: its diff is the lines that differ
     (`programChanges`).
   - A value the Settings window is never sent (a key given in plain
     text, `maskConfig`) is not shown in the diff either: its key is
     named, and that it changes. A notice's words go to the journal.

5. **An answer is for the bytes whose diff was shown.** `acceptPending`
   and `HeldFile.accept` take the revision of the question, read the file
   again, and apply nothing when it is not those bytes: the new file is
   asked about with its own diff. Otherwise a file swapped between the
   question and the answer would be applied by an answer to something
   else.

6. **What is not asked.**
   - A change that changes no setting (a comment, the order, a key
     written at its default) is taken as it is: there is nothing to show,
     and the Settings window must write over the file as it is now.
   - A file DevHub cannot read (not TOML) is said as before, by the one
     notice, and what was waiting is withdrawn; an entry it cannot use is
     said when the file is accepted. `editor-settings.toml` that is not TOML is handed to its
     reader, which says so and stands on what it last could use, as
     before; so is either held file when it cannot be opened
     (`HeldFile.text` throws the failure to its reader).
   - The file put back to the bytes in use: the question is withdrawn.
   - **At launch the file is read as it is.** There is nothing in use to
     compare with: DevHub keeps no copy of the settings it last ran on,
     and a second copy would be a second place the settings live. So a
     change not accepted in one run is what the next run starts on. The
     same holds within a run that started without a file because the
     file was not TOML: the first file that reads is the one read. Such
     a run is on the defaults with every permission at its strictest
     value until then (`decisions/layout.md`, record 2, "A permission
     that cannot be read is at its strictest").

7. **DevHub's own writes apply at once**, as before: the Settings
   window's save and reset, voice setup, an Agent CLI's default model and
   effort, the Editor's persisted settings (`:set --persist`, to either
   TOML file), and `secrets migrate`. They are the person's acts in
   DevHub. Each is made only over the file DevHub runs on: while the file
   is something else (a change waits, or was made a moment ago), the
   write is refused, saying that the file was changed outside DevHub and
   to answer that first (`ChangedOutside`; `checkWritable` refuses the
   same way for what acts before it saves), so a write of DevHub's never
   carries along a change the person has not been shown. `secrets migrate` rewrote the
   text itself and then read the file; it now checks the text it read is
   the one in use (`RunningSettings.runsOn`) and has the text it wrote
   adopted (`wrote`).

   No road an Agent reaches writes these files through DevHub
   (`decisions/secrets.md`, record 8, lists them: `devhub --tell` reads
   settings only, and `run` runs two commands that write none). If one is
   added, it writes the file and does not adopt it: the watcher then asks,
   by this same path. A write for an Agent is not a write of DevHub's own.

8. **How it is asked.** On main's notice board, as a fact under
   `settings_pending:<file>` (`AppController.settingsFilePending`): the summary names the file and asks, the detail is the diff and that
   DevHub runs on what it has until answered, and the buttons are
   「今の設定のまま」 and 「再読み込み」.
   - **「再読み込み」 is offered only beside the whole diff.** A diff of
     more than `PENDING_LINES_SHOWN` lines is cut short at first, with
     the count of the rest, and offers 「差分をすべて表示」 in its place:
     that says the question again with every line (the notices scroll)
     and the answer. A cut diff with the answer beside it would apply
     lines the person was not shown, and what is to be hidden could be
     put after enough harmless lines.
   - Not a modal sheet or quick pick: the question arrives while the
     person is doing something else, and a Return meant for that must not
     answer it.
   - 「今の設定のまま」 puts the notice away. The fact stays open: the
     entry is in the notification history with both buttons for as long as
     the change waits, so declining is never the end of it. A history the
     person clears keeps it (said again there, read, not on screen): it
     is still unanswered.
   - A new diff is a new notice, on screen again (resolved and reported,
     not updated in place: an update of a notice put away is not drawn).
   - For `settings.toml` the Settings window says it too (the snapshot's `pending`, a page notice with the diff and the same
     two steps), and its Reload reads the file the same way: it asks, it
     does not apply.
   - The phone's page is not asked and cannot answer: main's notices are
     not drawn there, and a grant default is not the phone's to change
     (`decisions/secrets.md`, record 2). A phone's own change through
     DevHub (an Agent CLI's default) is a write of DevHub's and follows 7.

9. **`/devhub-config` and `settings check`.** The skill tells an Agent
   that its edit is not applied until the person accepts it in DevHub, and
   to tell the person so. `settings check` still reads the file as DevHub
   would: it says whether the edit is usable, not whether it is in use.

### What this does not do

- It does not stop an Agent that can end DevHub and have it started
  again: the next run reads the file. An Agent has no DevHub verb for
  that, but it runs as the person (`decisions/secrets.md`, record 1's
  threat model).

## 2. The extensions' lock is read once a run, so it is not asked about (2026-12)

Adds to record 1 ("Which files"), which left
`<userData>/extensions/lock.json` out as DevHub's own file without saying
when it is read. It holds each extension's approved capabilities
(`main/extensions/approval.ts`), so an approval that appeared there and
took effect while DevHub runs would be record 1's gap in another file.

**What was found.** It does not. `ExtensionLock` (`main/extensions/lock.ts`)
reads the file in its constructor and keeps the entries in memory; `get`,
`list` and `check` answer from memory, and every write (`record`,
`recordApproval`, `forget`) is DevHub's own, of what it holds, renamed over
the file. One `ExtensionLock` is made per run (`bootstrapShell.ts`), at
its first use, which is during startup (what the extensions' hosts are
given, and `checkExtensionsAtStart`). Nothing watches the file.

**The decision.** Nothing changes. An approval written into the file by
anything but DevHub is not an approval for this run, and DevHub's next
write puts the file back to what DevHub holds. The next run reads the file
as it is: the same limit record 1 accepts for a settings file at launch
("What this does not do"), for the same reason (DevHub keeps no second
copy to compare with). A lock that cannot be read at start is not kept
(the constructor throws, and Settings ▸ Extensions says so), so the next
use reads it again: the first lock that reads in a run is the one read, as
record 1 has it for a settings file that was not TOML at launch.

Had it been read again while running, the rule would have been record 1's
with the same holder (`HeldFile`), not a second mechanism.
`extensions.test.ts` ("the lock … is read once") keeps the fact this rests
on.

The language servers' lock (`<userData>/language-servers/lock.json`,
`main/languageServers/lock.ts`) is read the same way, once a run at its
first need, and holds versions and hashes, not approvals.

## 3. DevHub's own write is whole, and made where a link leads (2026-12)

**What was found.** Record 1's point 7 says when DevHub writes these files,
not how. There were three ways. The Settings window's save went through a
temporary file renamed over `settings.toml`, which put a plain file in the
place of a link (one to a dotfiles repository, which the watch follows to
its target): the repository's file no longer changed, and nothing said so.
`secrets migrate` and the persisted settings of `editor-settings.toml`
wrote the file in place, so a crash in the middle left part of it.

**The decision.** One way, `writePersonFile` (`model/personFile.ts`): a
temporary file beside the file's target, on disk before it is renamed over
it, with the file's mode. A link stays a link; one that leads nowhere is
refused, as it is at launch. `secrets migrate` hands both texts to
`RunningSettings.rewrite(from, to)`, which writes over the revision of
`from` as a save does and then runs on the result (`wrote` is gone).

A place where the file can be written and its folder cannot is refused, with
the file as it was: a write that can be cut in half is not offered instead.
