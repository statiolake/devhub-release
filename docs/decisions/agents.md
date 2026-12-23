# GUI Agents: decision records

Why `docs/agent-gui.md` is as it is. Append-only, the oldest first: a record
is never edited to match a later change; a later decision is a new record
that names the one it changes. The specification says only what is, and names
no record.

## Antigravity's sessions start in Auto, asked for over ACP

2026-12-22. Claude and Codex started in their Auto mode; Antigravity did
not, because nothing named its mode: `[agents.<cli>]` fills in a command
line, and an `acp` profile's command line is its own, with nothing added.

**Settled:** `[agents.antigravity] mode`, `auto` built in, is asked for with
ACP's `session/set_mode` as each session opens.

- **Not on the command line.** `agy --mode accept-edits acp` and a saved
  `agentMode` both leave an ACP session in `default` (run with 1.5.32), so
  the protocol is the only place the mode can be named.
- **On every opening, a resumed one too.** `agy acp` does not keep a mode with
  a session across processes (run: set, stopped, resumed in `default`), and a
  Claude or Codex started again is on its starting mode as well.
- **By the agent's own name, not for every `acp` agent.** Mode ids are each
  agent's own (`auto` is not Gemini CLI's, say), so a mode for all of
  `kind = "acp"` would be a guess for most. Antigravity says what it is in
  `initialize`, and DevHub already knows it by that for its quota.
- **Only a mode the session offers is asked for.** Auto depends on the
  machine's sandbox and the account. Where it is missing the session stays as
  it opened and a warning says so; `accept-edits` is not taken in its place,
  as nobody chose it.
- **No "make default" in the composer's picker** for it: the picker goes by
  profile kind, and Antigravity is none. The Settings window has it.

## Remote-shell commands ask, through each CLI's own rule or not at all

2026-12-22. In Auto a CLI judges `ssh` by itself; the person wants to be
asked before an Agent acts on another machine, without the command being
blocked.

**Settled:** one list, `[agents] ask_before_commands`, given to a CLI as its
own published "ask" rule when the Agent is launched. Today only Claude Code
takes one (`--settings`, `permissions.ask`).

- **No interception by DevHub.** An Auto mode does not tell its client before
  it runs a command, so anything DevHub built (a wrapper on `PATH`, a hook
  script) would be a second permission mechanism, with its own dialog and its
  own gaps. The CLI's rule arrives as the permission request DevHub already
  shows and escalates.
- **Codex is not covered.** Its `prompt` rules are answered by its automatic
  reviewer in Auto. Its `prompt-user` rules do reach a person, but come only
  from the machine's managed `requirements.toml`, and only to an app-server
  client on the experimental interface; DevHub stays on the stable one and
  does not write a machine's managed policy. A reviewer of `user` for every
  request would end Auto; a hook can only refuse. To be looked at again when
  `prompt-user` is stable for app-server and can be given at launch.
- **Antigravity is not covered.** Its rules work over ACP but are read only
  from the person's own settings file, which DevHub does not write.
- **What is not covered is said where the list is set**, by profile
  (`commandAskGap`), not left to be found out.
- **A list that cannot be read asks before more.** Left out as any other
  entry, the list read as the built-in one, and a command the person had
  added (`git push`) ran unasked for a slip in another entry. More
  commands asked before is the strict side and has no end, so the reading
  is the built-in list whole and every entry of the file's that reads:
  nothing either list asks before is run unasked (`PERMISSIONS`,
  `model/config.ts`; `decisions/layout.md`, record 2).
- **The list is values.** Entries are the first words of a command; the rule
  syntax is made from them by the launch, so no CLI's rule language is in the
  settings.
- **`git push` is not in the built-in list.** It opens no shell, it is routine
  work in Auto, and a rule on how a command starts misses `git -C <dir> push`
  (run). It can be added.
- **Independent of the SSH agent.** A command is asked about by its words,
  before it runs; whether a key may be used is a question for whatever holds
  the key.

## Git that writes a clone takes turns, and one fetch answers all who asked before it

2026-12-22. Several `agent new` at once in one clone were refused, "could not
fetch the latest changes". Every caller ran its own `git fetch` and `git
worktree add`, and git does not queue them.

What collides was found by running it (git 2.43 and 2.51, local clones, four
to eight at once), before choosing:

| Together                                    | What happens                                                                                                                    |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `fetch` and `fetch`, `origin` having moved  | Nearly every time all but one refused: "cannot lock ref … is at X but expected Y" (2.43), "incorrect old value provided" (2.51) |
| `fetch` and `worktree add`                  | The fetch refused now and then (2.43): "bad object worktrees/<name>/HEAD"                                                       |
| `worktree add` of branches with an upstream | Some refused at `.git/config`, each leaving its branch behind without the upstream                                              |
| Two `worktree add` of one branch            | One refused                                                                                                                     |
| `worktree remove` or `prune` with either    | Nothing                                                                                                                         |
| `FETCH_HEAD`, `shallow.lock`                | Nothing: a plain fetch of a shallow clone collides on the ref like any other                                                    |

**Settled:** one turn at a time per clone for what collides, and a bounded wait
for a git that takes no turn.

- **Looking is part of the turn.** Queueing the git commands alone would leave
  two callers each finding a branch free. The worktree list and the branch are
  read again inside it.
- **A fetch answers those who came before it began, not those who came while it
  ran.** One that is under way may already have read `origin`'s branches; a
  caller told from it that a branch pushed a moment ago does not exist would
  start an empty one under its name. Launches together still fetch once.
- **After the fetch the branch is looked for again.** A branch somebody pushed
  since the last fetch is checked out, where a new one of the same name used to
  be cut from the default branch.
- **Removing a worktree takes no turn**, since it collides with nothing and a
  close must not wait for a fetch that hangs.
- **Not retried blindly.** A git refused by somebody outside is run again only
  when its lock is gone or the ref it lost was moved, never twice for the same
  words. Two branches of a remote that differ only in case, on a disk that
  cannot hold both, are refused in those very words for ever (git's known
  behaviour on macOS; not run here).
- **git's own lock timeouts** (`core.filesRefLockTimeout`) are not used: they
  cover refs and not `.git/config` or the index, and a ref moved is not a lock.
- **The order is kept in DevHub's process, not in a file in the clone.** DevHub
  runs all of these gits from one process; a second DevHub, a terminal and an
  Agent are all "outside", and would not honour such a file.
- **Whole checkouts wait for each other.** Making the worktree without its
  files and filling it in after the turn would be faster for large clones, but
  git then runs the `post-checkout` hook differently, which people set new
  worktrees up with.

## A sent message is DevHub's before anything else is done with it

2026-12-22. Nothing changed on the send key until the Agent's host had taken
the message: a moment for a host on this machine, up to the write's deadline
(10 s) for one that does not answer, longer for a sleeping CLI. The words
stayed in the field until then, on purpose, so that none could be lost. Under a
slow host that rule did harm of its own: a sent message looked unsent, one
typed after it was dropped without a word, and words typed on after the key
left the sent ones in the field to be sent again.

**Settled:** the message is held on disk first, whatever the Agent is doing,
and the page draws it and empties the field in the frame of the key.

- **One path.** A message to an idle Agent used to be written directly and one
  to a busy Agent held. Now every message is held (`Transcript.pending`), and
  being written, waiting and having failed are what a held message is. A
  message that could not be written needs no state of its own: it is a held
  message with a reason, to send again, change or remove.
- **Held before the CLI is woken or the host written to**, and in an order of
  changes of its own rather than the conversation's turnstile, which every
  write to the host passes through: behind a write that takes its whole
  deadline, the next message would not have been held either.
- **The page makes the message's name.** It draws the message under it at once,
  the conversation takes it over, and the same name asked for twice is one
  message, so an answer lost on the way (a phone's network, the engine's
  process ending) is asked for again without sending twice.
- **The words are in the draft until they are held.** Emptying the field
  empties the page's report of it, so main keeps the words of a message on its
  way ahead of what the page reports, and lets go when the conversation has
  them on disk. A quit at any moment finds them in one of the two.
- **Only a message that could not be held comes back to the field.** It is no
  message then, and a bubble that only the page knew of would be a second kind
  of held message, gone with the page. Everything that fails later stays in the
  conversation: putting words into a field somebody is typing in is for when
  there is nowhere else to keep them.
- **A write that was not answered says the Agent may have the message** and is
  never sent again by DevHub: the host may have taken the line and only its
  answer been late. A host that refused it says so instead.
- **A message that failed still stops the ones behind it.** They were written
  to be read in that order. Each says what it waits for, and any of them can be
  sent now.
- **A `/goal` line** is asked of the CLI at once and never held, since a goal is
  changed most while a turn runs. It leaves the field and is drawn in the same
  way, stays in the draft until the CLI has been asked, and comes back if it
  could not be.

Not kept: images attached to a message on its way to being held, which drafts
have never carried; a quit in that moment brings its words back without them.

## A CLI with a conversation view is never an Agent in a terminal

2026-12-22. An Agent of Claude, Codex, OpenCode, Cursor or an `acp` CLI
started as a conversation, but could still become a terminal: "Continue in
terminal", signing in, and Agents kept from before. Everything about an
Agent (its state, a message sent to it, its restart, its record) therefore
had a second form, read off a screen, for a case almost never on screen.

**Settled:** an Agent's kind says how it is shown, and nothing else does. A
`custom` profile, whose command DevHub has no protocol to read, is the only
terminal Agent.

- **What needs the CLI's own screen is a plain terminal, not an Agent.**
  Signing in runs the CLI's own sign-in in a shell in the Agent's folder.
  Nothing follows it, so nothing has to guess what it is doing.
- **One entry goes on with a conversation by hand**, for the day a CLI's new
  version breaks the view: the CLI's resume command, typed and not run. Not
  run, because the Agent's own CLI may still be on the session, and two
  writers damage it; whether to stop the Agent first is the person's to say.
  It replaces "Continue in terminal" and "Continue in GUI", which stopped the
  one Agent and started another.
- **An Agent left in a terminal is moved, not dropped.** Its CLI outlives
  the DevHub that started it. Reading `state.json` never fails over the old
  form (the kind says the form, so nothing is left to validate), and the
  running CLI is started again as a conversation in its own PTY, on its
  session. Where the session cannot be told the CLI is left running and the
  Agent says so: a new conversation in its place would look like the old one
  lost.
- **The profile's secrets stay out of these terminals.** An Agent's process
  has them for itself; a shell would hand them to every program run in it.
  The notice names those the CLI may ask for.

## A launch is a state of the Agent

2026-12-22. An Agent asked for was in the model once it had started: until
then nothing on screen said so but the pressed control, for as long as an SSH
connection or a trust question took. On a machine held for a Tailscale sign-in
it was added early instead, with a second record of its start beside the model.

**Settled:** the Agent is in the model from the ask, with its row and its pane,
and `Agent.launch` says how far it is: connecting, starting, or failed. An
Agent with none has started.

- **One state, read by everything.** The row, the pane, the composer, the round
  that reads Agents, the save and `devhub --tell agent list` go by it. Nothing
  keeps its own list of launches under way.
- **What is typed meanwhile is held as any message is**, and goes once the
  Agent has started; a launch tried again keeps it.
- **A failed launch stays, with its reason, 再試行 and エージェントを閉じる, when the person
  asked for it**: they are looking at it, and closing it is their word. One a
  program asked for without going there (`focus: none`) goes, and the refusal
  is the program's to act on: a row nobody asked to see, for each retry of a
  script, is no answer to anybody.
- **Whoever asks for a started Agent waits for it**: the CLI, the
  Orchestrator and a schedule get its id once it runs, or the refusal. Where
  the machine waits for the person to sign in they are answered at once, since
  that has no end to wait for; the Agent then stays whatever becomes of it.
- **Closing it cancels the launch and asks nothing**: nothing is cut off. The
  row goes at once. What the launch had made (its session, its state
  directory, its rows on the trust sheet) is taken away behind it, because the
  machine that would have to answer may be what the launch was waiting for.
- **There is no time limit on a launch that is on screen.** The person sees
  what it waits for and can close it; a limit would fail one that is waiting
  for their own answer. One nobody sees keeps the operation's limit.
- **A restart of DevHub leaves no launch.** An Agent that has not started is
  not in the state file, nor its pane, nor the selection on it, and what a
  launch had made is removed by the sweep at the next start. Going on with it
  would start a CLI the person may have stopped waiting for, and a row for it
  would show an Agent nothing runs for. A failed one goes the same way: its
  reason is about a moment that is over. What had been typed to it goes with
  it.

## An Agent shown in another's conversation has that one place

2026-12-22. DevHub's own sessions (a fork of the leader for a delivery, a gate
check, a text step, the screener) were listed in the leader's conversation, and
each was an Agent like any other besides: a tab opened for it as it started, a
row under the Orchestrator, an entry in the pickers and in Reopen Closed. A
subagent of a vendor's has none of these.

**Settled:** an Agent that is shown in another's conversation is shown there
only, as a subagent is.

- **One rule says which those are**: the mark an Agent is made with
  (`purpose=<role>`, `isOwnSession`), and whose they are is read from it
  (`AppModel.parentOf`). Everything that lists Agents lists those with no
  parent (`listedAgents`), so there is no list to forget.
- **`parent` alone is not it.** An Agent another Agent started for the person,
  or for a task, says who started it, and is drawn in nobody's conversation: it
  would be nowhere without its tab.
- **The mark is there from the first moment** (`create_agent`'s `meta`). Set
  after the Agent existed, the tab had opened already.
- **No pane of its own on request either.** A subagent has none to open, so
  neither has it; an earlier run's tab of one is closed at startup and the
  Agent left as it is.
- **What it needs is its parent's to show**: the parent's mark on every surface
  is a question while one of them asks, and work in the background while one
  works. The model keeps the parent's own state apart, since the Orchestrator
  goes by whether the leader itself is at work.
- **A session taken up again by the person is theirs**: started on the session
  of one, an Agent does not get the mark, and has its row and its tab.

## An Agent shown in another's conversation is drawn by what draws a subagent

2026-12-22. The leader's forks had a list and a pane of their own beside the
background tasks and the subagents' column: another line in the footer,
another row, another header with another way back, and none of it for a gate
check or a text step, which were in no conversation at all.

**Settled:** what draws a vendor's subagent draws these too. The second list,
row, header and way back are deleted, not made to look the same.

- **A subagent is one of two things to the column** (`Subagent`): a call of
  the transcript with its entries, or an Agent with a conversation of its own.
  Where it is, its header, its fold and the way back ask only for what both
  have; what is under the header is the one difference.
- **An Agent's own conversation is drawn, not a copy of it**: the pane that
  draws any Agent, told it is inside another (`inside`). It then has no
  composer, holds none of the pane's keys and hands over how its question is
  found.
- **One list of what works in the background** (`BackgroundRow`): a line says
  what it is, where it leads and what can be done; the list does not know
  whether the CLI, an Agent or a waiting delivery is behind it.
- **No card is made up for one.** A card is a call's, and no call started
  these. A made-up entry in the transcript would be a line of the conversation
  that its session file does not have.
- **Escape stays Stop** in one that fills the pane, as in a vendor's; the
  forks' own pane had gone back on it.

## An Agent's state is what its conversation says, never what its screen shows

2026-12-22. DevHub read the state of terminal Agents off their screens: rules
per CLI over the text of each pane, several times a second, with a debounce
and a schedule for which screens to read. With no CLI that has a conversation
view left in a terminal, only a `custom` profile's Agent would be read, and no
rule describes the person's own command.

**Settled:** the rules, the readings and what fed them are gone. An Agent's
state comes from its conversation. A `custom` Agent's is _Unknown_ for good,
which it was already; its row says the title its command gives its terminal.

- **Nothing is typed into a terminal by DevHub's queue.** It typed only at a
  prompt it had recognised on the screen, and it recognises none now. What a
  key would do in a program nobody reads is not known.
- **A round asks tmux only which windows run**, and asks nothing at all while
  the machine's stream has said nothing new.

## An Agent's state reaches the model when its conversation says it

2026-12-23. The status of a GUI Agent was read by its machine's round, as a
terminal's screen had to be: up to 0.3 s late on this machine in front, 3 s
with DevHub hidden (measured), and up to a minute for another machine on
battery. "The Agent finished" and "the Agent asks for permission" are news for
exactly when DevHub is not in front, and the pane, which follows the
conversation itself, already showed them.

**Settled:** what a conversation says (`ConversationFacts`), and what is held
for its Agent, is told to the model each time it changes
(`AgentRounds.changed`). The round asks the machine what no conversation can
say: which PTYs live, who ended, whether the machine answers. It reads each
conversation by the same function, and is the clock a lost link is followed
again by.

- **A gap between two turns is not an end.** A held message on its way, and
  words of DevHub's own that are due (a loop's, a goal's), read as the turn
  they start: every gap is seen now, where a round mostly missed them.
- **The state file is written when the status or the unread mark moved**, not
  for each call an Agent makes.

## An Agent whose state is never known is told nothing, and is restarted from the beginning

2026-12-22. Words queued for a `custom` Agent waited for a state that never
comes, and whoever waited for it did too; Restart Session refused it because
it has no session to go on with.

**Settled:**

- **Refused where words are queued, with where they go instead**: the person
  types them in its terminal. What starts an Agent with words of its own says
  so before anything is made, and a wait says so at once. There is one
  sentence for it (`unfollowedRefusal`), and an Agent is told in it whom to
  ask, since `term` does not reach an Agent's pane.
- **A restart is what closing it and starting it again would be**: the same
  command in the same terminal, from the beginning. That there is no session
  is a reason to say so in the question, not to refuse.

## What is sent from beside an Agent goes to one that takes words

2026-12-22. The browser's comments chose their Agent by a rule of their own
and could choose a `custom` one, which is told nothing: Send then failed. What
an earlier DevHub had queued for such an Agent stayed in its file for good.

**Settled:**

- **One rule for whom a page's words go to** (`AppModel.agentBeside`), the
  comments', the review's and an extension's: the Agent the person is with
  when it takes words, else the Workspace's only one that does. The drawer
  names it before anything is sent, and follows it.
- **What is about the Agent in view is not that rule**: the command line's
  task entries are of the Agent the person is with, whatever it runs.
- **The old words are the person's**: they are taken out once, at start, and
  one notice names the Agents and copies them.

## A subagent that ends while it is read stays as the page held it

2026-12-22. DevHub closes the Agent of a fork when its turn is over, and with
it goes the conversation in DevHub. Whoever was reading it was put back in the
leader's conversation in the middle of a sentence. A vendor's subagent stays
until it is left.

**Settled:** so does this one, read-only and said to have ended, until the
person leaves it.

- **On what the page holds, not read again from the session file.** Codex's
  sessions cannot be read without its CLI running, so a second reading would
  be a rule for some CLIs only; and it would replace what the person is
  looking at with another account of it.
- **What had not arrived says so in its place.** A beginning still being
  loaded, or a file not drawn yet, can no longer be asked for. It says that it
  cannot be read any more, rather than wait for an answer nobody will give.
- **It looks as every ended conversation does** (`conversation/ended.tsx`): one
  bar where the composer was, one refusal for what needs the Agent running,
  shared with the page that reads a finished task's conversation.
- **Only the one that fills the pane.** In the column nobody asked for it to be
  open, and it would have to be cleared away by hand.

## What a delivery waits for is a fact, and each reader has words for it

2026-12-22. Why a waiting delivery did not start was a sentence, in English,
made where the queue is pumped: right for the command that lists the forks,
wrong on the person's screen.

**Settled:** the queue says which wait it is, with its counts or its time
(`ForkWait`). The command says it in English, the window in Japanese, both from
that one fact. In the window it is a line of its own under the delivery's, as
why one failed is: beside the title it was cut off before it said until when.

## An Agent leaves only by a close, and without its program it is asleep

2026-12-22. An Agent was taken to be over when its tmux session was: the round
that read the machine's sessions dropped every Agent missing from the list,
with its files. After a restart of the machine none is on it, so all of them
left at once, their unsent words and waiting messages with them, and each was
said to have been ended outside DevHub. The CLIs' own sessions were all still
on disk. A mend of the same day brought one that ended by itself back from
the recently closed: the person had closed nothing, and would press once for
each Agent.

**Settled:** an Agent leaves DevHub by the person's close, or by the
Orchestrator's own clean-up. Its program going is neither. The Agent stays
where it is, asleep, and is woken as a sleeping one is.

- **The session is the Agent; the program is how it runs just now.** DevHub
  already stops an idle CLI and starts it again on its session without the
  person noticing. That the machine stopped it instead is no other thing to
  them, and what belongs to the Agent (its place, name, draft, messages,
  settings) was never the program's.
- **The state that exists, not a second one.** An Agent without its program
  reads, looks and wakes as one asleep. What differs is where the next CLI is
  started, which the host's replacement did already. There is no pass over the
  Agents at start: attaching to a conversation finds its host over, whenever
  that happened.
- **The journal says it.** What a conversation is comes from its journal, so
  how the program ended is a line there, once, where it happened. A memory of
  DevHub's beside it would have to be kept in step with it across restarts.
- **Every ending is one rule**: killed, crashed, exited with 0. They were told
  apart by what the person could do next, and that is now the same: write to
  it. Only what is said differs: nothing where nothing was lost, one line for
  a crash, and a cut turn is always said.
- **A CLI that ends before it is ready is the exception**, because waking it
  is what failed. Asleep, each message would start it and lose it again. It
  is stopped with its reason until the person has it tried again.
- **Nothing is started by the program's going, and nothing goes on unasked.**
  Fifty Agents may be asleep after a restart, and a turn begun yesterday may no
  longer be wanted. So a cut turn waits for a word, and what was queued behind
  it waits with it: sent by itself it would be the start of a turn nobody
  asked for now. A message to an idle Agent is such a word, from whomever. A
  resume set for a usage limit's reset is not: it was set for a CLI that waited.
- **Nothing is sent twice.** A message the CLI was written and never said it
  took may be in its session. It comes back to the person as one that failed,
  as after a crash of DevHub in the middle of a send.
- **The Orchestrator's members are woken by its own loop**, which says when a
  member that stopped goes on and how many may run. A fork is not woken: it is
  one delivery's, and its failure already has a way on.
- **An Agent of the person's own command (`custom`) goes with its program.**
  It has no session to wake it on.

This replaces what the reopening of recently closed Agents said of one that
ended by itself.

## An Agent whose CLI has no goal gets DevHub's

2026-12-22. Claude Code and Codex each work toward a goal across turns; an
Agent on ACP had none, and its `/goal` was not there.

**Settled:** DevHub keeps the goal for such an Agent (`docs/agent-gui.md`, "A
goal"), behind the same request, report, bar and `devhub --tell agent goal`.

- **Not for every Agent.** Codex's goal is part of its thread (its
  continuation, its accounting, a budget), and Claude's check knows its
  background work and its limits. Replacing both with one judge of DevHub's
  would give up two that are known to work for one mechanism. The price is that
  "is it met" is decided in three ways, so the session says whose goal it is.
- **`quick_text` judges, not the Agent.** The one that did the work would be
  grading it, at the price of a turn of the main model in the conversation
  itself. An Agent on ACP is given no tool of DevHub's to end it with, either.
- **No judge, no goal.** Without a usable `quick_text` profile it is refused
  before anything starts, naming the setting. A goal that only finds out after
  the first turn has already spent one.
- **Always an end.** What an unattended loop costs is what it does when nobody
  looks. So the statuses in which it goes on are the exception, each tied to
  something under way, and every other outcome stops it, with why.
- **A check that fails is asked for again, after 1, 5 and 15 minutes, and then
  stops it.** Never passed over: going on unjudged is the one thing the goal
  must not do, and the Agent is sent nothing while it waits. Stopping at the
  first failure would end a night's work at a short outage.
- **Rewinding and moving to another session pause it, not clear it.** The
  objective is still the person's; whether it holds for what the conversation
  is now is theirs to say.
- **The first message carries the goal, and resuming after a break gives it
  again.** The Agent's own context may have been compacted or cut since.
- **Tokens are what the turns' ends report.** The number ACP sends all along
  (`usage_update`) is how full the context is; a budget kept by it would end a
  goal that had spent little, and never one that compacts.
- **The goal is in the journal**, not in a file of its own: what it goes by is
  the conversation, and the two are read back together.

## An Agent that has not started is kept over a restart

2026-12-22. An Agent whose launch had failed, or was still under way, was left
out of the state file, so a restart of DevHub took it away with the words the
person had written to it. The message waits "until it has started" on screen,
and then it was gone.

**Settled:** it is in the state file, and comes back in its place as one that
did not start, with 再試行 and エージェントを閉じる. This changes the last point of "A launch
is a state of the Agent".

- **An Agent leaves only by a close**, and one that never ran is no exception:
  what the person gave it (its place, name, draft, first message) is all there
  is of it, and all of it is theirs.
- **It is not gone on with unasked**, as that record has it: the person may
  have stopped waiting for it. Under way and failed come back as the same one
  thing, since neither runs and the same press answers both.
- **Why it had failed is not kept.** It was about a moment that is over, trying
  again says what is so now, and a reason may hold a sign-in link.
- **What is kept is what was asked for, not the profile it would have run.** A
  try reads the profile again anyway. A profile refused for giving a key as
  plain text would put that key in the file, and so would such an argument of
  the Agent's own, which every launch refuses: that one Agent is left out.
- **What its launch had made is taken away by the next try, or the close.**
  Nobody knows how far it got. The sweep at start leaves it alone, since it is
  an Agent DevHub has: two that remove the same session, one of them while it is
  being made again, would be a race for nothing. The price is that where DevHub
  alone died in the middle of a launch, the CLI it had just started may stand
  idle until then.
- **One a program asked for without going there still goes** (`focus: none`):
  the program is told how it ended, or is gone with DevHub.
- **An Agent of a Workspace that never opened goes with it**, as before: what a
  Workspace not yet found is over a restart is a question of its own.

## A question on the side is DevHub's, and answered by a fork that leaves nothing

2026-12-22. The person wants to ask about a conversation while its Agent is at
work, without steering it. The CLIs differ: Claude Code has `/btw`, Codex a
side thread, ACP a fork.

**Settled:** `/btw` is one thing in every GUI Agent: a question and its answer
kept by DevHub beside the conversation (`Transcript.asides`), answered each
kind's own way (`SessionFacts.aside`).

- **Each question stands alone.** It is answered from the conversation as it
  is then, given the questions before it. A side thread kept open goes stale
  against the main one, and would have a history and rules of its own in each
  CLI.
- **DevHub's lines are in `in.log`**, which DevHub alone writes, never in the
  CLI's journal: a line put there from outside can land inside one the CLI is
  printing. They are read back in their place like what was written to the
  CLI, and are written with no CLI running.
- **Claude's is the public fork**, not its `side_question` request, which the
  public Agent SDK does not declare. The fork costs a process to each question
  and may not see the newest words of the turn at work.
- **The fork is one process that ends with its answer, not an Agent.** An
  Agent would have to be hidden wherever Agents are listed, counted and swept,
  and closed when it was done. A process has nothing to hide and nothing to
  leave behind.
- **Its tools are refused, not taken away.** Without them the request starts
  differently, and the whole conversation is paid for again.
- **Codex and ACP answer on the process they have**, on a fork that takes one
  turn. What sets the question apart is in its one message, as Claude's is:
  not `developerInstructions`, which would change the start of the request,
  nor an item injected before it, a second place for the same words.
- **What it costs on an API key counts in the monthly limit, and is refused
  past it**, exactly as a turn: a limit that does not hold for one road is no
  limit. The spend is read from transcripts and a fork leaves none, so what it
  used is written down from its output. To keep a session only to be counted
  would put one in `/resume` for every question.
- **It moves nothing of its Agent's**: not the account, not the record that it
  is on the API. The Agent's turn may be running on them, and a record closed
  under it would leave the rest of that turn uncounted.
- **An Agent that cannot is refused**, with where to ask instead. A new session
  handed a copy of the conversation as text would be a second, worse answerer
  behind the same door, at the full price.
- **The leader asks its own members with no grant** (`devhub --tell agent
ask`), since it reads and writes to them already. Any other Agent needs
  `ask_agents`, one of the Agent's grants and off by default: the answer reads
  another Agent's whole conversation again, on that Agent's plan or key.
  `[orchestrator] permissions` could not hold this, being words to a leader's
  CLI: nothing checks it, and another Agent has none.

## Each Agent that waits for the person's trust asks for itself (2026-12)

The sheet of trust kept its own queue beside the register of questions. So
`pane asks` did not list it, a sheet taken down under the person told every
Agent waiting that they had said no, and who waited had to be guessed: two
Agents starting in one folder shared one check, of which only the first was
known, and every launch under way counted as waiting while any question stood.

**Settled:** each Agent puts a question of its own in the register
(`main/questions/questions.ts`), and the sheet draws all of them that stand
(`main/shell/trustSheet.ts`).

- **One question for each Agent, not one for the sheet.** Who waits is then the
  list of questions, with nothing kept beside it: an Agent closed takes its
  question with it, as any asker does. What is shared is the row, which the
  sheet makes, and the look at the folder, which those that start there at the
  same time share.
- **Closing the sheet by hand is a no; its going any other way is nobody's
  answer.** An Agent told no gives up or reports a decision, and here nobody
  made one. Nothing starts and nothing is remembered in either case.
- **An answer settles only what it is about.** The page says which rows it was
  showing, and a question about any other goes on. A parent picked on a shared
  row that is not above an Agent's folder is no answer for that Agent. Both are
  asked again: taking them for a no would report a decision nobody made, and
  for a yes would trust what nobody read.
- **The word of the question trusts nothing.** What is trusted comes with the
  rows checked, through the sheet alone, each looked at against what was asked.
  A terminal cannot give it: a list of rows with their scopes has to be read
  where it is drawn, and a terminal of this user could be an Agent's.

## One keeper of what was typed and not sent

**Settled:** every draft is a row of one store in main, keyed by what the words
are for (`docs/drafts.md`).

- **One store, not one per field.** The composer and the group chat each had a
  store and a rule of its own, and every other field had none, so its words went
  with a tab switch. What differs is only what the words are for, which decides
  how long they live; how they are told, held and given back is the same.
- **A draft belongs to the conversation, not to the Agent.** Closing used to
  drop it as intended behaviour. The conversation can be gone on with after the
  Agent is closed, so the words are kept under its session and given to whoever
  goes on with it, by whichever way.
- **Nothing is asked at closing.** A question would be there for words that are
  not lost.
- **An elicitation's text is not kept.** Its server can ask for a token in a
  field that says nothing of it, and a file of drafts is no place for one.

## A loop is DevHub's, for every Agent

2026-12-22. "Check this again in 45 minutes" went to the CLI's own schedule
where it has one, and was lost: Claude's fires only while its process runs, and
DevHub stops an idle CLI. The other CLIs have none.

**Settled:** `/loop` and `devhub --tell agent loop` are DevHub's, the same for
every kind of GUI Agent; Claude's own schedules are turned off.

- **One owner of time.** DevHub decides when a CLI sleeps, so only DevHub can
  promise to come back. Keeping a CLI up for its own schedule would give up
  the memory sleeping is for, and would not outlive the process.
- **Turned off, not left beside it.** An Agent offered both uses its own. The
  environment variable is the documented switch; the tool it leaves on is
  refused by name. The Agent is told the command to use where it is told
  DevHub's others.
- **The loop is a line in the Agent's journal**, as the program's end is. It
  is where the Agent is, on another machine too, and goes with it; its order
  against the program's end says whether somebody resumed it since. A file
  beside the state would have to be kept in step with both.
- **A missed time is not made up for.** The instruction asks how things are
  now: three answers to that are one. So a long turn, a limit or a DevHub that
  was not running costs runs, never a pile of them.
- **Nothing is sent as DevHub starts**, and a program that was gone leaves the
  loop paused, as it leaves the messages that waited: many may stand so after
  a restart of the machine, and none was asked for now.
- **A run is recorded before it is written.** A DevHub that dies between the
  two leaves one out; the other order would send it twice.
- **It waits for the person's own messages and never touches the draft.** It is
  the one who can wait.
- **One to an Agent.** Two would interleave in one conversation, and the bar
  says one thing: when it comes and how to stop it.
- **Caps on runs and days, drawn.** A loop costs money while nobody looks. A
  loop with no end is the default because the person rarely knows the number,
  so the end DevHub gives it is always in sight.
- **An Agent does not replace what somebody else set, and may end it**: the
  instruction it carries out says when it is done, but its own plans are no
  reason to drop the person's.
- **The phone draws it and changes nothing**, as with a goal.

## Everything said to an Agent waits in one list and has one writer

2026-12-23. The person's messages waited in the conversation; DevHub's (a
template's, the Orchestrator's, an extension's) in a second queue with its own
clock, file and rule for when the Agent is free; and what goes on after a
limit or a stop, a goal, a loop and the compaction before the cache goes cold
each wrote on a path of its own. None could see the others, so each pair had
its own way to cross: a loop's words beside a delivery, a delivery sent twice
because its write was not answered.

**Settled:** the conversation holds all of it (`heldQueue.ts`), decides when
each goes, and writes each in one place.

- **The conversation is where it is known whether the Agent is free.** Anybody
  else reads it a moment late, and guards with a delay. So words go at the
  turn's end, with no second of waiting, and wait only for a turn that runs. An
  Agent may begin a turn by itself in that very moment; what then happens to
  the words is each CLI's account, and its adapter's to read (`turnRace.test.ts`).
- **The person's first, then DevHub's as they came, then what DevHub says by
  itself**, one in each turn.
- **A write that was not answered waits for the person**, whoever's words they
  are. Telling an Agent twice is no better from DevHub. One that was refused did
  not arrive, and DevHub's is tried again.
- **What the CLI itself refuses is held again, whoever's words they are**, and
  goes when the Agent is free. Why it was refused is not read from the refusal:
  Codex 0.156.1 answers a `turn/start` in its own compaction with words alone,
  and before it says that the compaction began. So one refusal is taken for a
  turn in the way, and a second with no turn ended in between for a message
  that will not be taken, which waits for the person. What DevHub says by
  itself (a loop's run, going on after a limit or a stop) goes by the same
  rule, unless somebody has spoken or changed the loop meanwhile; refused for
  good, a loop says so and comes at its next time, and the refusal's notice is
  the last word of the others. It is not on disk while it
  waits, so a restart of DevHub in that time loses it.
- **The person may remove DevHub's words or send them now, and not change
  them.** Whoever had them said is told, and does not say them again: the person
  decided.
- **What no longer holds is taken back by whoever said it**, by its name. The
  conversation runs in another process, and asks nobody whether it still stands.
- **What DevHub says by itself is no message**, though it waits in the same
  order. A loop's text is made as it is written, and its keeper has its own
  record; held as a message, it would be in two places.
- **A loop's words go at the next turn's end, also while a goal goes on.** A
  loop is a promise about time. The goal is judged by the turn they lead to. So
  a loop that comes due in every turn keeps the goal's check waiting until the
  loop ends, which its caps see to.
- **A failure is shown in the very step it happens**, before the order of changes
  gives it its turn to be kept. A list kept in between would call the message
  unsent, and a DevHub started again would send it a second time.
