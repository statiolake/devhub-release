# The files DevHub keeps for itself: decision records

Why `docs/state-files.md` is as it is. Append-only, the oldest first: a record
is never edited to match a later change; a later decision is a new record that
names the one it changes. The specification says only what is, and names no
record.

## 1. One store, and two moments a write can be done (2026-12)

### What was wrong

About a dozen files were each written by hand beside a shared way of doing it.
They differed where nothing asked them to: some were 0644, as the process's
umask left them; some staged a write under a fixed name, so one left by a
DevHub that died was written into again; a file that did not read was a
`.corrupt` here, a `.unreadable-<ms>` or `.unread-<ms>` there, and in one
place the second one replaced the first, the only copy of what had been in it.
And every one of them held main's thread for the disk, which every key the
person presses goes through.

### What was decided

1. **One store** reads, sets aside and writes them all. A file has no mode of
   its own: private is what they are. `theme.json`, which other programs read,
   is not state and is not written by it.
2. **Set aside is one name with a number**, linked rather than renamed: a
   rename replaces what is at the name.
3. **A write is either done when the call returns or follows memory.** There
   is no third kind: a delay is a number of the second.
4. **Which one a file is, is decided by what its last moment is worth**, not by
   how large it is or how often it changes. A mark that a message is being
   sent, a permission taken back, or two files where one points into the other
   stay at once: made to follow, each would do after a crash what it is there
   to prevent.
5. **One that follows is written at the quit on main's thread**, after the last
   step and outside the shutdown's deadline. As a step of the shutdown it
   would be let go of with the others when the deadline passes, and what it
   writes is small.
6. **A write that fails in the background is a notice**, one for all of them.
   Before, it was a line on the log, or an error thrown at whoever happened to
   have changed something.

### What was not chosen

- **An `fsync` for each.** It would hold every write for the disk's cache, for
  power going at that moment. The two whose loss is the person's own work
  (`state.json`, the unsaved buffers) keep the one they have.
- **The unsaved buffers off main's thread.** They are the largest writes there
  are, and each has an `fsync`. But the page is told its text is kept when the
  write returns, and a buffer closed right after must find no backup: moving
  them needs an order between a write and the discard of the same buffer,
  which is the Editor's to design, not the store's.

## 2. A log's line that cannot be written is kept, said, and written later (2026-12)

Changes record 1, decision 6, for the two audit logs.

### What was wrong

`browser-audit.jsonl` and `credentials-audit.jsonl` let a line that could not
be written go, so that a full disk would not stop the browser or a fill. The
log then had a gap that nothing showed: not the notice, not the log itself, and
a log is read to learn what is in it and what is not.

### What was decided

1. **The act goes on, the line waits.** Refusing an Agent's act for the log's
   sake would stop the person's work over the disk; the line is kept in memory
   and every later one behind it, so the file has them in order.
2. **It is the same notice as for every file with no one to fail**, and it says
   what is missing and since when, not how many lines: a count would change
   the notice at every act.
3. **It is tried again by time**, every such file with it. A log's next line can
   be hours away, and the notice would stand all that while over a disk that
   has space again.
4. **A write that failed half-way is taken back** before it is tried again, so
   that no line is in the file twice or in part.

### What was not chosen

- **A limit to the lines kept.** Dropping some is the silent gap again. They
  are small, and the notice stands for as long as they grow.

## 3. What DevHub keeps of the person's secrets is in the store, and stays when it does not read (2026-12)

Changes record 1, decision 2, for these files, and takes `secret-uses.json`
from the files that follow.

### What was wrong

The files of the secret store had a writer of their own, `logins.json` and
`ssh-passphrases.json` a reader each. The two records were set aside when they
did not read, and only the Settings page said so: an Agent asking for a login
was told that there was none, and ssh asked for a passphrase as if none had
been remembered. A value's file that DevHub refuses to read (one that others
can read) counted as none wherever DevHub asked only whether there was one: for
Claude's API key, an extension's slot, the page's form for a new secret. What
was typed then went over it. `secrets migrate` wrote over it the same way.

### What was decided

1. **One of these that does not read stays where it is, and nothing is written
   over it.** Set aside, a record begun empty leaves passwords in the store
   that nothing says the use of, and the page would call a passphrase nobody's
   and offer to remove it. The person can still have the empty start, by
   moving the file: that is theirs to choose.
2. **It holds by how a record is changed**, not by each caller looking first:
   the one way to write a record (`SecretRecords.change`) makes it from what
   the file holds, and there is none to make it from.
3. **What must have a record is refused; what goes on without it says why.**
   The Settings page lists the rest, an Agent is told which source could not
   be read, and ssh's question says why it is asked. An ssh key the settings
   name does not wait for a file it has nothing to do with.
4. **A new value is refused over one that cannot be read**, though the person
   asked for it. They cannot know that something is there which is not what
   DevHub wrote. Removing it is one press on the same page, and says what it
   does.
5. **`secret-uses.json` is written at once.** It is how the person finds
   whether a secret is still used, as the audit log is what an Agent did, and
   the use that ends in a crash is one to have. It is a small file, written at
   most once a minute for each secret. It is still set aside when it does not
   read: it has only times, and refusing it would stop nothing but the record.
6. **A reader words its own refusal** (`WhenUnread`): these are read by a
   person in the window and by an Agent, the locks by whoever repairs DevHub.

### What was not chosen

- **A mode for each file.** `writeFileAtomic` had one, which every caller gave
  as 0600 or not at all.
- **One file for a login's record and its password.** The password would leave
  the Keychain on macOS, and an Agent may read the record.
