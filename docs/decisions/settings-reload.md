# Settings files changed outside DevHub: decision records

Why a change to one of the person's settings files that DevHub did not
write itself is asked about before it is applied. How a record is kept: [README](../README.md#decision-records).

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

1. **The rule** ([secrets.md](../secrets.md), "What the settings permit"): it is
   not applied, and the person is asked, with the diff. It is for every setting,
   not a list of sensitive keys: a list would be a second place that says which
   settings matter, and the next grant added would be missing from it.

2. **Which files.** One rule decides: _the person's own file, read again while
   DevHub runs_ (`settings.toml`, `editor-settings.toml`, `commands.ts`, which
   is code that runs in DevHub). Not in it are a Workspace's own files, which
   are a repository's content and wait for its folder's trust
   ([settings.md](settings.md), 17), and DevHub's own files (`state.json`, the
   extensions' lock).

3. **Held where the file is read, not at the watcher.** Whatever reads the file
   must read the text DevHub runs on, or the next read for another reason
   applies the change behind the question.

4. **The diff is from what DevHub runs on to the file as it is now.** Never from
   the previous question: several edits in a row are one question, about the
   sum. `settings.toml` is compared through the document DevHub would write for
   each configuration, so a comment, the order and a key written at its default
   are no change; two documents that differ are never an empty diff, so nothing
   is taken unasked for want of words. A value the Settings window is never sent
   is not shown here either, for a notice's words go to the journal.

5. **An answer is for the bytes whose diff was shown.** Otherwise a file swapped
   between the question and the answer would be applied by an answer to
   something else.

6. **What is not asked.**
   - A change that changes no setting: there is nothing to show, and the
     Settings window must write over the file as it is now.
   - **At launch the file is read as it is.** There is nothing in use to compare
     with: DevHub keeps no copy of the settings it last ran on, and a second
     copy would be a second place the settings live. So a change not accepted in
     one run is what the next run starts on. A run that started on a file that
     was not TOML takes the first one that reads ([layout.md](layout.md), record
     2, "A permission that cannot be read is at its strictest").

7. **DevHub's own writes apply at once**: they are the person's acts in DevHub.
   Each is made only over the file DevHub runs on, so a write never carries
   along a change the person has not been shown.

   No road an Agent reaches writes these files through DevHub
   ([secrets.md](secrets.md), record 8). If one is added, it writes the file and
   does not adopt it, and the watcher asks: a write for an Agent is not a write
   of DevHub's own.

8. **How it is asked.** On main's notice board, and in the Settings window for
   `settings.toml`.
   - **「再読み込み」 is offered only beside the whole diff**
     (`PENDING_LINES_SHOWN` lines are shown at first). A cut diff with the
     answer beside it would apply lines the person was not shown, and what is to
     be hidden could be put after enough harmless lines.
   - Not a modal sheet or quick pick: the question arrives while the
     person is doing something else, and a Return meant for that must not
     answer it.
   - 「今の設定のまま」 leaves the question in the notification history, also in
     one the person clears, so declining is never the end of it.
   - The phone's page is not asked and cannot answer: a grant default is not the
     phone's to change ([secrets.md](secrets.md), record 2).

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

**What was found.** It does not. DevHub reads the lock once a run, at startup,
keeps it in memory, and every write is its own, of what it holds. Nothing
watches the file.

**The decision.** Nothing changes. An approval written into the file by anything
but DevHub is not an approval for this run, and DevHub's next write puts the
file back to what DevHub holds. The next run reads the file as it is: the same
limit record 1 accepts for a settings file at launch ("What this does not do"),
for the same reason (DevHub keeps no second copy to compare with).

Had it been read again while running, the rule would have been record 1's, not a
second mechanism. `extensions.test.ts` ("the lock … is read once") keeps the
fact this rests on. The language servers' lock is read the same way, and holds
versions and hashes, not approvals.

## 3. DevHub's own write is whole, and made where a link leads (2026-12)

**What was found.** Record 1's point 7 says when DevHub writes these files,
not how. There were three ways. The Settings window's save went through a
temporary file renamed over `settings.toml`, which put a plain file in the
place of a link (one to a dotfiles repository, which the watch follows to
its target): the repository's file no longer changed, and nothing said so.
`secrets migrate` and the persisted settings of `editor-settings.toml`
wrote the file in place, so a crash in the middle left part of it.

**The decision.** One way (`model/personFile.ts`): a temporary file beside the
file's target, renamed over it. A link stays a link; one that leads nowhere is
refused, as it is at launch.

A place where the file can be written and its folder cannot is refused, with
the file as it was: a write that can be cut in half is not offered instead.
