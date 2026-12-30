# One layout, DevHub's: decision records

Why a Workspace's terminals, and later everything else in its window, are
laid out by DevHub and reached through one command surface (`pane`, `term`),
and where the process server under them stops. How a record is kept: [README](../README.md#decision-records).

## 1. DevHub owns the layout; the backend only holds processes (2026-12)

### The requirements

As given:

- 「muxを自作する方向ってどれくらい辛いんだろう…」
  (How hard would it be to make our own multiplexer?) — asked when making
  tmux the window manager was on the table.
- 「それなら今後はtmuxを見せずdevhub cliから使うようスキルも修整して、キー入力とかcaptureとかスプリットとか全部devhub cliを経由するように再設計したら。バックエンドは当面tmuxで。プロセスとかシグナルの扱いとか上手でしょさすがに」
  (Then from now on do not show tmux: fix the skills to use the devhub CLI,
  and redesign so that key input, capture, splits — everything — goes
  through the devhub CLI. The backend stays tmux for now: it surely handles
  processes and signals well.)
- Standing: any popup or prompt DevHub puts up must be answerable through
  the CLI too.

### What was decided

1. **DevHub owns one layout tree per Workspace; the process server only holds
   processes**, and has no say in where anything is drawn. It stays tmux, which
   does that part well, behind a port that lets it be replaced. The tree:
   [panes.md](../panes.md). The server: [terminal-mode.md](../terminal-mode.md),
   "The terminal: a PTY DevHub draws".
2. **One command surface**, `pane` and `term`, for the `:` line, the keys and
   `devhub --tell` ([panes.md](../panes.md), "For an Agent"). No answer carries
   the backend's handle, so the backend can change under the Agents.
3. **Who may do what** in whose pane is DevHub's to say, and running something is
   asked of the person ([terminal-permission.md](../terminal-permission.md)). The
   caller's own pane is no exception: an Agent's `term run` ran a command nobody
   had allowed. It guards against a mistake, not an adversary.
4. **Everything in a Workspace's window is a page of that tree** ("rule B"): the
   Editor's windows and tab pages, the browser, an Agent's conversation, the
   group chat, extensions' pages. The right area beside an Agent, the Workspace
   view, the split presentation, the Editor's own layout and its own tab strip,
   and an extension's choice of placement went.

### How it was reached

It landed in steps, each whole and with no shims: the command surface on tmux's
own layout, the PTY server's port, DevHub's tree with the person's tmux keys and
the `tmux` shim gone, then every other kind as a page. What the steps found:

- **Whose sessions a sweep may close needs an owner.** A host reached by two Macs
  under one profile name had one tmux server, and each Mac's sweep closed the
  other's Agents as sessions "nothing accounts for". So every session carries the
  id of the DevHub that made it.
- **`respawn` is a command of its own**: a `kill` then a `spawn` would drop an
  Agent's row between the two.
- **A reconcile round is one look**, screens included: over SSH one round trip,
  not one per Agent.
- **The view writes mouse reports, not the server**: its engine has the modes the
  program set, and the server would have to ask tmux before every event, a round
  trip in which a key typed after a click overtakes it.
- **`pane-died` is a window's hook in tmux** (`set-hook` on a session sets it on
  one window only), so each PTY's window carries its own.
- **An output nobody watches is paused, never `off`**: with `off` tmux stops
  reading the pane and its program stands still.
- **A program's last write to its pane gone from the page**: 42 ms, one frame of
  the page's polling included.
- **A fresh engine given what tmux says of a pane is exact**: 0 of 3000 cells
  differ from an engine fed the whole stream, for a shell with colours and wide
  characters, vim in the alternate screen, and less.
- **`break-pane` moves a running program between sessions** with its pid, screen
  and scrollback, so an older build's terminals and Agents are taken in and never
  stopped (`test/pty/tmux/tmuxPtyServer.real.test.ts`).

### What was weighed

- **Keeping the sizes the person dragged when a pane comes to stay**: dropped. A
  seam dragged to widen a page takes from the pane beside it, and with the page
  closed that pane would stay small. Before panes were evened, a new one took half
  of the one beside it and its room went to the whole row when it closed: a page
  opened and closed beside the first of three left that one a fifth of the row,
  then a tenth, then a twentieth. A size to keep is `pane fix`.
- **The preview bound to the Editor window, over one tied to a buffer**: it draws
  whatever Markdown buffer that window shows.

### A pane's page is never replaced (addendum)

The requirement: 「直近エクスプローラにドロップしてもファイルにそのページを変えない、
というのがあったと思うんですが、これは他のページも同様に、ペーンの中に
マウントされたページは不変であって、そのページが変わることはないというふうに
想定してください。」
(A page mounted in a pane is immutable, whatever its kind: assume it never
changes, as a file dropped on the file tree does not turn it into that file.)

The rule, for every route and every kind: [panes.md](../panes.md), "Opening a
page". Where the Editor's opens go instead: [editor.md](../editor.md), "Where a
file opened from outside goes".

## 2. A terminal's grants: what Agents may do with a terminal is that terminal's (2026-12)

Replaces the Workspace's terminal access (Off, Text only, Full access). What
record 1 says of owners, of a pane the person let a caller have, and of the
question stands.

**Why.** What anyone but the person may do with the person's terminals was
one level per Workspace, a ladder of three, with its own store, its own
status item of exclusive choices, its own commands, its own CLI verb and
its own Settings row. The browser's permissions had become grants: a list
of independent checks with one store, one card of checked rows, one
Settings group of defaults. Two mechanisms for the same kind of thing is
the defect; and a Workspace-wide level could not say "Agents may read this
log but not that shell", nor leave one terminal in an Agent's hands
without opening every other.

**The decision.** Each terminal carries what Agents may do with it, as three
grants of the one grant list ([terminal-permission.md](../terminal-permission.md)
says what each lets through, where they are changed and what a refusal says).
They are what the three levels distinguished and nothing more: Off was none, Text
only `read` and `type`, Full access all three. As independent checks, the sets
the ladder could not say exist and mean what their parts mean. As the browser's
file and login grants do nothing without a container grant, `run` does nothing
without `type`.

**How they meet the owners.** A pane's owner and a pane let to a caller stayed
per caller. A pane within the caller's reach stays readable without `read`, as
it was under Off: its output is what the caller ran or was handed. `type` holds
for the caller's own pane too, for a terminal with it off is one the person
wants nothing written to.

**Per terminal, not per Agent.** The browser's grants are held by an
Agent: the browser is DevHub's, and what is guarded is what each Agent
reaches in it. A terminal is the person's, and what is guarded is the
terminal, from every caller that is not the person: an Agent, and a
`devhub` run outside DevHub, which is no Agent and could hold no grant.
So the holder is the terminal, and the mechanism is the same with another
holder. Per pane rather than per tab or per Workspace: a pane is the
terminal the person looks at and the unit every `pane` and `term` line
names; a coarser unit is a default, and the default is a setting.

**What a terminal starts with** is what Text only was, so nothing an Agent did
stopped working and nothing runs without the person's word (changed in part by
record 6).

**The key is the same key, with another type.** `[terminal] agent_access`
was a string (`"off"`, `"text"`, `"full"`); it is an array now. Nothing is
migrated and nothing is read silently: a file that still holds the string
is refused at that key with the key's own sentence, which says how each of
the three old values is written. A new key name would have had the
unknown-key report say it instead, but with no sentence of its own, and
`<table> agent_access` is the one name for "what Agents start with" in
every table.

**A choice ends with its terminal, whichever way that ends**: it is read off the
trees, not told at each way a pane ends.

- Why: a pane ends in more ways than the one that used to drop its
  choice (`pane close`, a finished `term run`). Closed from the window,
  its program ended, its server lost, its Workspace closed: none of those
  went through the pane service, so the choice stayed in the store for
  the rest of the run. Each way told separately is a list to keep
  complete; every way leaves the trees, so the trees are asked.
- A terminal under an Editor window is in the tree and keeps its choice:
  dropped, a terminal the person had narrowed would show again with the
  default, which is more.
- The cost, accepted: a narrowed terminal whose Workspace is closed and
  opened again is at the default afterwards, as after a restart. What
  must hold for every terminal is the setting's, not a choice.
- Who opened a pane is kept while a Workspace's tree holds it, shown or covered.
  Kept to the panes listed, the record would go while an Editor window is up and
  the terminal would come back as the person's, which the Agent that opened it
  could no longer arrange or close. It is not brought in line where the choices
  are: read off the trees at start, it would lose the owner of a running
  terminal the tree does not have yet.

**A default that cannot be read gives nothing** ([secrets.md](../secrets.md),
"What the settings permit").

- Why not the default, as for every other entry left out: an entry left
  out reads as a file without it, and for a grant that is wrong in one
  direction. What the person wrote may have been less than the default (a
  file that said `"off"` got reading and typing in every terminal until
  it was rewritten), and DevHub must never give more than the file asked
  for. Nothing is the one value that cannot be more.
- Why one rule and not a check in each key's reader: with one, the
  default of the next list of grants is closed by being declared, and
  cannot be forgotten. `[browser]` and `[secrets]` were closed before
  only because their defaults happen to be empty.
- A list with one unknown name gives none of its names: a list half-read
  is not the one the person wrote.

**A permission that cannot be read is at its strictest.** The rule above is one
case of a wider one, for every key that opens something, at whichever depth the
reading fails.

- Why a table that does not read is not left out as any other entry is: it
  would read as a file without the table, and every terminal would get
  DevHub's default grants.
- Why the file too: a file that does not parse may have said
  `agent_access = []`, and one stray character in it would otherwise give
  every Agent reading and typing in every terminal for the whole run.
  What it asked for cannot be known, so nothing it could have withheld
  is given.
- Why only at launch: a file that stops reading later leaves DevHub on
  the settings it last accepted, which the person saw and may have
  answered for. Those are what the file asked for; there is nothing to close.
- Why one declaration (`permission`, `model/configTables/`): what follows from a
  key being a permission is read off it, so the next one is closed by being
  declared. A key is one when its value lets someone other than the person do
  more, and its default is more than the least it can mean (or, for a list of
  grants, may become so).
- The first file that reads ends it, unasked: there is nothing in use that the
  person accepted for the question to compare with.
- The mode that asks, not `plan`: a plan mode holds a session to
  proposing, which is another way of working, not a narrower permission
  for the same work.
- `ask_before_commands` has no one strictest value, because asking before
  more is the strict side: its line computes it from what the file has
  (`decisions/agents.md`, "A list that cannot be read asks before
  more").
- Not a permission: a key whose default is the least it can mean today
  (`[web] enabled`, `[secrets] for_agents`); it becomes one the day its default
  is more.

**What is gone, with no alias.** The level and its words, `devhub --tell
terminal-access`, its commands, its status item and Settings row, and the
phone's terminal item: the phone has no page of a terminal, so it has nowhere
its grants would stand. One switch that turned a whole Workspace's terminals off
is not kept either: the default in Settings reaches every terminal the person
has not set, at once.

**Not in this.** A terminal Agent's pane has no status item of its own
for these (terminal Agents are on their way out); its pane follows the
default, and `pane access <pane>` sets it. The grants guard against a
mistake, not an adversary, as record 1 says of the gate.

## 3. What nobody answered is not a no (2026-12)

Changes record 1, where a question nobody answered, or whose asking command had
gone, was a no.

Nothing is done then either, but the caller is told that nobody answered, never
that the person refused ([terminal-permission.md](../terminal-permission.md),
"The question"): an Agent told "the person refused" gives the work up, or
reports a decision that nobody made, where asking again later is what is called
for. The outcomes come from the one register of questions, so no asker words
them for itself.

## 4. A pane's middle is its page's first; Agents are grouped by putting them together (2026-12)

Changes record 1 (a pane let go on another's middle swaps the two).

**The requirement.** A group chat is to be made of Agents that exist, by
laying one's pane over another's, and a page is to have a way to register
what it does with what is dropped on it. Dragging a pane already meant
moving it, so the two had to be told apart before the pane is let go.

**What was decided.**

1. **One table for every kind of thing dragged**, which each page fills in
   ([page-drops.md](../page-drops.md)). The layout's sides are the one thing
   that is not a page's.
2. **The sides mean beside, the middle means with.** An Agent on an Agent
   groups; what no page takes swaps as it did. The swap of two Agents went under
   the copy modifier, and the words beside the pointer name that key, so nobody
   who swaps today is lost.
3. **Said before, in words**, a refusal with its reason too: a mark over half a
   pane shows where, not what.
4. **Taking it back is exact**, because a middle is where people let go by
   habit.
5. **Who may join is decided once**, for the group page's own menu and for these
   ([group-chat.md](../group-chat.md), "Making a group of Agents").

**Not taken.** A modifier for the group and the plain middle for the swap:
the person who has not read about it would never find the group. A question
at the drop (group, or swap?): one more step for each swap, and what is
dragged already says which is likely. A row of the Sidebar let go on another
row: there it reorders, and the two meanings on one short row could not be
told apart by the pointer; the row's menu groups. Hiding the panes of the
members once grouped: they are the Agents' own conversations, and a group
that took them off the screen would be harder to go back from.

## 5. A terminal that went while DevHub was not running gets a new shell (2026-12)

Until this, a pane whose program was not seen to end was lost, said so, and
never replaced. That stands for a server that dies under a running DevHub; it
changes for the panes the first reading of a run finds gone.

**What it was like.** After a restart of the machine every terminal's PTY is
gone, so each Workspace lost its terminal panes as it was first shown, and one
that kept another pane said so as a failure of an operation on a pane. The
arrangement the person had made had to be made again, on every restart, and
what the notice named as wrong was a restart.

**What was decided.**

1. **The pane stays and gets a new shell where the old one was**
   ([terminal-mode.md](../terminal-mode.md), "When a server is lost, and after a
   restart"). A pane is the person's arrangement, which the program going did
   not undo; an Editor window and a web page come back in theirs. What ran is
   not run again: DevHub does not know whether that is wanted.
2. **As the Workspace is first shown, not at the launch**, so a Workspace nobody
   looks at starts nothing.
3. **Whatever the reason they went.** A program that ended by itself while
   DevHub was away cannot be told from one the machine took, once the server
   is gone; a shell where a finished command was costs one close.
4. **One quiet sentence a run**, not one for each Workspace, and no failure.
   A shell that could not be started is one, with its reason, and its pane
   leaves. A folder that is gone is no reason: the shell opens in the
   Workspace's.
5. **The folder is kept while the terminal runs**, because nobody can say it
   afterwards, and not in the tree: a `cd` is no change of the arrangement.

**Not taken.** The same for a server that dies under a running DevHub: that is
no restart but something wrong, which may happen again at once, and shells
started in answer would hide it.

## 6. A terminal's grants follow the setting, grant by grant (2026-12)

Changes record 2: the person's first check on a terminal does not hold its whole
list any more ([terminal-permission.md](../terminal-permission.md), "What a
terminal starts with"). Why is the Agents' ([secrets.md](secrets.md), record
24), whose store it is.
