# Where the work runs: decision records

Why `docs/process-model.md` says what runs in which process, and why the
window's document draws a long conversation the way it does. Append-only, the
oldest first: a record is never edited to match a later change; a later decision
is a new record that names the one it changes.

The figures are from Linux under Xvfb on 4 cores, two runs each, with the app
built from the same tree with and without the change. They compare; they are not
for quoting. "Key→paint" is from the key's dispatch to the animation frame that
drew its echo.

## 1. The work leaves main's thread (2026-11)

### What was wrong

Every key of every surface passes main's thread, because that is where Chromium
routes input. Main also read and sent every terminal's bytes, parsed and folded
every GUI Agent's transcript, and started every child. With two GUI Agents
streaming, a key in a terminal took 1.1 s at p50. Profiled, largest first:

1. **`spawn` was the largest single item on main in every scenario.** One held
   the thread 8.3 ms at p50 (a fork of a process with ~400 MB mapped; 2.1 ms from
   a small Node process), and tmux, git and the Agents' host scripts were started
   several times a second.
2. **A transcript's fold cost its length.** Each event copied the entries and
   searched them; with a few hundred thousand lines main was at 87%.
3. **One IPC message per conversation event** was 4–8% of main in a replay.
4. **The renderer that drew the conversations also drew the terminals.** A
   conversation off screen was drawn every frame all the same.

### What was decided

1. **The process host starts every child.** The bounded commands first, then the
   long-lived streams: a remote Agent's journal goes from the child's pipe to the
   conversation engine on a port, and main sees none of it. One host for both,
   because what is moved is the same thing (a child, its pipes, its process
   group), and a second host would be another restart rule for the same children.
2. **The conversation engine folds every GUI Agent's transcript**, and the page
   attaches to it over a `MessagePort`. Main is pushed the facts its rounds read,
   and everything else is a request.
3. **The fold changes its entries in place** with an index by id, and copies once
   per snapshot instead of once per event: 1.6 ms → 0.1 µs an event at 200,000
   entries.
4. **The pty host has the terminals**, apart from the engine and the process host:
   its thread is the terminals' coalescing and their keys, which a 40,000-line
   burst of somebody's journal must not share.

### What it gave

| Scenario                         | main's JavaScript, busy | terminal key→paint p50 |
| -------------------------------- | ----------------------- | ---------------------- |
| two GUI Agents streaming         | 20% → 3%                | 1.1 s → 9 ms           |
| a transcript of 100,000s of rows | 88% → 2.6%              | 2.6 s → 0.3 s          |
| four terminals streaming         | 9–10% → 1.5%            | 25 ms → 30 ms          |
| two remote Agents streaming      | 8–11% → 6–7%            | —                      |

With terminals streaming the bound is the tmux server (80–87% of a core) and the
cores the streams saturate, not DevHub; a key now wakes one more process.

## 2. A child starts with nothing of its parent's open (2026-11)

On Linux libuv forks and execs without closing what the parent has open, so every
descriptor Electron opens without close-on-exec went to every child and to
theirs. The tmux server, which lives for days, held main's
`--remote-debugging-port` listener, and the next DevHub could not bind it.
`devhub-exec-clean` (`main/native/execClean.c`) marks everything above 2
close-on-exec and execs the program in place, so its pid, group, pipes and exit
status are its own. node-pty does the same for its PTYs, and macOS's
`posix_spawn` inherits nothing.

**A control client ends with the pty host.** tmux reads a control client's stdin
only once its attach is done, and never tells one to exit that has output queued
for a reader that is gone, so a client could stay attached after its host had
ended (4 in about 60 restarts). The clients are started with `--die-with <pid>`:
the kernel ends them with their owner, however it ends.

**A program run for its answer ends with who asked, from its first moment.**
One watcher per asking process ends them (`main/terminal/endsWithOwner.ts`). A
program can run before the `spawn` that started it returns (40 of 60 on a busy
machine), so an owner killed then had not named it yet. The program names itself
to the watcher before it runs (`--held <fd>`), and holds the watcher's pipe open
until it has.

## 3. The whole transcript is in the document, and a frame costs what changed (2026-11)

### What was wrong

With a GUI Agent streaming on screen (3,400–4,100 entries, 65,000–80,000
elements) its renderer was at 116–125% and a key in its composer took 150–190 ms.
The plan was to virtualize the transcript, as VS Code's and Zed's chats do.
Measured first, the cost was not the number of entries but what each frame did
with all of them:

1. **Inserting one child restyled all of its siblings**: 25–45 ms for each entry
   added, from the transcript's own sibling rules, and from `.picker > * + *`,
   whose right-hand `*` made every parent on the page pay.
2. **Every tool call was drawn again in every frame**, since each read a context
   whose value was a new object each time, and React looked through the whole
   transcript for readers.
3. **Blink worked out where every `content-visibility: auto` element was**, each
   frame, with one per entry.
4. **Following the end and marking what arrived** read the whole transcript.
5. **Every file link woke for every answer**, and every tool call was told of
   every commit.

### What was decided

1. **Entries are drawn in chunks of 50** in a container of their own
   (`entryChunks.tsx`), so an entry is added at the end of a parent, and a chunk
   is what `content-visibility` skips. An entry never moves between chunks.
2. **No sibling rule has `*` on its right** (`siblingRules.test.ts`).
3. **What many read and few need is a store in a context that does not change**
   (`shell/model/publishedValue.tsx`): only readers whose part changed are drawn.
4. **Readers subscribe to their own part**: a word that may be a path to that
   word, a tool call to its children and requests.

The composer's key went from 150–190 ms to 10–16 ms at p50, and the renderer's
main thread to 52–62% while drawing 31–33 frames a second.

### What was turned down

- **Virtualizing.** Find, a drag selection across messages, Cmd+A and copy, scroll
  anchoring and `content-visibility`'s remembered sizes hold by construction with
  the transcript whole, and each would need its own replacement over a window of
  entries. With the costs above gone it is not what a key waits for. It would
  still bound the memory of a pathological transcript.
- **Drawing inside the animation frame** (`flushSync`): text appeared no sooner,
  and the composer's keys were later (17–34 ms against 7–18).
- **Pacing the draws by their cost**: half the commits, the same thread time, and
  the text's p99 twice as late.

## 4. What the document draws of a snapshot is what moved (2026-11)

Every projection sent every page a snapshot, two rectangles and the window's name,
2.5–3.2 times a second each while an Agent streamed, and every Sidebar row was
drawn for each. Now:

- what stands is said when it moves, and as it stands to a page that starts
  listening (a `state` of `ipc/calls.ts`); a snapshot that says what the last one
  said is not sent;
- the document shares a new snapshot with the last one where equal
  (`shell/model/sharedStructure.ts`), so an unchanged part is the same object and
  a memoised row can see it. With 20 Workspaces and an Agent each, a snapshot in
  which one Agent's status moved drew 41 rows, and draws 2.

Sending the snapshot as a diff was turned down: it is 6 KB, and a patch protocol
would be a second way for a page's model to be wrong, to save main well under
0.5% of its thread.

## 5. What stays in main (2026-11)

- **The rounds, repository status, usage readers and the Orchestrator's polling.**
  Measured with everything else moved out, main's JavaScript is busy 0.8% idle and
  2.6% under load, and what a background host could take is about 1.5% of a thread
  nothing waits for. It would cost keeping the Orchestrator's delivery, its
  invariants and the `--tell` answers identical across a process boundary. Instead
  the polls slow down while nobody is looking (`main/shell/pollCadence.ts`).
- **The chords.** A key reaches the renderer through main's UI thread whatever
  handles it, so chords in the document would save one JavaScript call per key. They
  would also have to keep one queue across the document and the browser's pages, a
  prefix swallowed before an Editor sees it, and the input-source switch, which a
  page cannot do.

## 6. A quit of the start is the one shutdown, of what is there (2026-12)

A quit is answered by one handler from before Electron is ready
([process-model.md](../process-model.md), "A quit while DevHub starts"). It used to
be registered once most of the start was over, and a quit before that was
Electron's own: refused by the window, whose close is a hide, so that the quit was
lost and DevHub went on starting.

- **The start says what it has made; the shutdown does not ask.** A second handler
  for "while starting" would be a second order of stopping to keep the same as the
  first, and a handler that asked each thing whether it is there yet would pass
  around parts that may not be.
- **The start's steps are run by something that looks**, not followed by a look
  each: a wait added later with no look after it would go on making DevHub under
  the shutdown.
- **A start that was quit does not come back from its step**, rather than failing
  with a word for it: the failure would pass through every `catch` of the start, and
  each would have to know it from a real one before it told the person, or a waiting
  `devhub`, that DevHub could not be started.
- **The step under way is waited for, not cut**: it is what keeps a file from being
  written half read, and it is milliseconds. What is not (the login shell, which has
  10 s) is ended by the quit.

## 7. Code DevHub does not answer for runs in a sandboxed page (2026-12)

An Agent's `browser run` script ran in a `vm` context in a worker thread of main's
process. Node says of `vm` that it is no security boundary: the thread around the
context has all that main has, and that none of it reached the script was a rule
each line of the API had to keep, and the language itself did not. An extension's
`ui` part, which is trusted more, already ran where a slip gives nothing.

- **One mechanism**: the `ui` parts' kind of page (`main/sandboxedPage.ts`: a
  sandboxed renderer with no Node, no network and no permission) is where both run.
  Each has its own files, policy and session; the page, its bridge and its guards are
  one.
- **The boundary is the process, so the API needs none.** The script and its API are
  one realm, and the script may say to DevHub whatever the API may: each call is
  answered by the Agent's own rights, as the CLI's are, and read as the script's word.
- **A page for each run**, not one for all: an origin of its own, so two Agents'
  scripts share nothing; a process of its own, so one that eats all its memory ends
  its own run; and a stop that cannot fail, whatever the script is doing. It costs
  a run the start of a renderer.
- **Main reads the script's text for a mistake in it** before the page is made,
  because the page cannot say at which line one is. Nothing of it runs there.
