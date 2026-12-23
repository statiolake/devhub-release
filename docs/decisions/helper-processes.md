# The helper processes: decision records

Why `docs/process-model.md`, "When a helper process dies", says what it says.
Append-only, the oldest first: a record is never edited to match a later
change; a later decision is a new record that names the one it changes.

## 1. One supervisor, and a process given up on is said (2026-12)

### What was wrong

The pty host, the conversation engine and the process host each counted
their own deaths, in three copies of one rule that `RestartBudget` already
was for the extension hosts. And two of them gave up in silence: when the
process host or the engine was not started again, DevHub went on in main,
slower for every key, and only the log knew. The engine even told each
conversation that it was being started again, on the very exit that gave it
up.

### What was decided

1. **One supervisor** (`SupervisedProcess`) owns a helper process from its
   start to its end. What differs between the three is a parameter, not a
   copy.
2. **Two named rules, not one.** `HELPER_RESTARTS` (two restarts within a
   minute) for DevHub's own helpers, `EXTENSION_RESTARTS` (five in three
   minutes, VS Code's) for what runs an extension's code. An extension's
   process may die of its author's bug more often than DevHub's own should,
   and its feature is worth coming back for; a helper of DevHub's that died
   again after two restarts will go on dying, and there is another way to
   do its work.
3. **Giving up is told with the death.** The supervisor counts first and
   tells its client which death it is, so that nothing is said to be
   starting again that is not.
4. **The person is told**, on the notice board: what stopped, what still
   works, and what to do. The pty host has no notice: its surfaces are in
   front of the person, are what does not work, and say it themselves.
5. **The process host is started again from its notice.** It holds nothing
   between two commands: what main started meanwhile ends in main, and the
   next command is the new host's. If it dies again it is given up on again,
   and said again.
6. **The engine is not: its notice says to restart DevHub.** Given up on, its
   conversations are open in main, in the same engine (`inMain.ts`, 2026-12:
   not in a second wiring of its own, which only that rare case ran).
   Starting the process again would leave them there, slow as they are, and
   only a new one would be the process's; moving an open one is stopping it in main with whatever it is sending,
   which is a risk to a message for the sake of speed. Restarting DevHub is
   safe today: the Agents run on in tmux, and every conversation is replayed
   from its journal.
