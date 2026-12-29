# The `devhub` command

`devhub` is one static Go binary, in `cli/` at the top of the repository,
built from source by the app build and carried inside the app. It talks to the
running DevHub over a unix socket in its user-data directory
(`apps/desktop/src/main/cli/`), on this Mac and, over the connection DevHub
already holds, on an SSH host. No machine needs a Node to run it, and nothing
has to be published for a host to get it. `devhub --help` lists its forms.

This page says what `--tell` does and what it never does, then how the
command and the app speak and how the command is built and delivered.

## What `--tell` keeps to

`devhub --tell <verb>` asks the running app to do what its window does, through
the code the window uses. `devhub --tell help` lists every verb with what it
takes; it is written from the verbs' declarations ("Verbs", below), so it, and
no document, is the list.

**No defaults.** A verb that starts or creates something takes every choice as
a required argument (`agent new`: `--workspace`, `--profile`,
`--managed|--unmanaged`; `issue assign`: `--branch|--root`, `--profile`,
`--action`, `--managed|--unmanaged`), because Agents call it, and what an Agent
gets must not move with the person's settings or with which item is listed
first. A call missing one does nothing and names each missing flag with its
values, from the data `profile list` and `issue actions` print. The defaults
left are fixed numbers (`--last` of `agent read`, `--timeout` of `agent wait`,
`--limit` of `session list`: `devhub --tell help` says them) and the caller's
own Workspace for `session list`, `agent resume`, `pane` and `term`. A caller
DevHub knows no Workspace for (a `devhub` outside DevHub, an Agent it does not
have) is refused and told what `--workspace` takes; none is taken for it,
Scratch neither. The window keeps its settings' defaults.

**Nothing takes the window.** Only `focus` (and an explicit `--focus`, as on
`pane show`) changes the selected Workspace or Agent, what is shown, where the
keyboard is, or which app is in front: what a verb opens or starts appears in
the Sidebar unselected. A person is doing something else. `run` runs only the
commands of the command line that move nothing (`RUN_FROM_TELL`).

**Nothing asks in the window.** Where the window would put up a picker or a
sheet, the verb takes the answer as an argument, required only when it
applies: `workspace close` refuses with every open question and its values
(`--worktree`, `--agents`, `--terminals`, `--discard-unsaved`) and closes
nothing until they are given. A command that would open one (`run add_agent`)
is refused, naming the verb to use. What asks the person all the same is an
act in a pane of theirs (`docs/decisions/layout.md`), and the CLI can answer
that too (`pane answer`).

**What only the person may do** is refused to an Agent, saying so and whom to
ask (`model/personGives.ts`): `docs/decisions/secrets.md` has how DevHub tells
who asks. A CLI's permission prompt (may this tool call run?) is the person's
to answer: the leader may pass the answer they gave its escalation on, and
nothing else (`agent requests` lists it, `agent answer` takes it from nobody
else). A question of an Agent's (Claude's AskUserQuestion, Codex's
requestUserInput) is the person's to answer, from a terminal of theirs, or
another Agent's, never the Agent's own nor a caller's DevHub does not know:
one request in one call (`--q` by index, id or header, each with its own
`--option`s and `--text`); a question no `--q` names is left unanswered, and the
Agent is told so; the transcript keeps who did.

**From outside DevHub.** A caller DevHub did not start (Claude Desktop, a
script) has no Workspace, Agent or terminal of its own: it passes
`--workspace` where one is taken, and `agent wait --any` with no ids waits on
every GUI Agent. `--as NAME`, right after `--tell`, names it: what it has read
is kept by that name, and the person is asked by it; without it every such
caller is one reader, `external`. It answers no question for the person:
nothing shows that it is them. Inside DevHub `--as` is refused: the caller is
its Agent.

### Watching Agents

`agent wait --any` returns as soon as one of the Agents has something the
caller has not read: its turn over with output after the caller's last `agent
read`, a request not yet shown by `read` or `requests`, or a new failure —
with which, why, the cursor and the `--since` to read from. The app keeps, per
caller, what `agent read` last showed it. That reading is the one
acknowledgement, so what happens between `wait`, `read` and `send` is reported
by the next wait rather than missed. `agent wait --all` waits until every one
is in the state. Every form of `agent wait` answers as it happens: it looks when
one of its Agents moves (`main/agent/agentMoves.ts`), never by the clock.

`agent read` clips an entry (`READ_ITEM_CHARS`, `model/verbCards.ts`) and shows a tool call's title
without its output; such a line ends with its length and the `--entry` that
reads it whole, and `--json` has `truncated: true` and `length`. `--full`
reads every entry whole, `--entry ID` one, which leaves what the caller has
read as it was.

### An Agent's metadata

`agent meta`, and `--meta KEY=VALUE` on `agent new` and `issue assign`, keep
an Agent's own pairs — `role=reviewer` — with it across restarts; `parent`,
the Agent that started it, is DevHub's to write. What a key and
a value may be, and how many pairs an Agent carries, is `model/agentMeta.ts`'s. They
filter `agent list --meta`, and show in the Agent row's tooltip. They outlive
the Agent: DevHub writes them, with the Agent's name, under its CLI session in
`session-meta.json` (`model/sessionMeta.ts`: the
`SESSION_META_LIMIT` most recently changed sessions, each forgotten once
untouched for `SESSION_META_MAX_AGE_MS`; a name a person gave outlasts them,
up to `SESSION_NAMES_LIMIT`), so `session list --meta`
finds a past session by them, `session meta` tags a stopped one, and
`agent resume`, or the window's own ways of resuming, gives the new Agent the
session's pairs and given name back.

### Which clone an Issue is worked on in

`issue assign` does what the Assign Issue sheet does, with every answer given.
The code's repository is `--repo`'s, else that of the task's Workspace, else
the Issue's own. Its clone is the one already open as a Workspace, on this
machine or an SSH host alike; else the one on this machine; else the one on a
host. Several or none is refused with each clone and its Workspace, and
`--workspace W` names the one to use. For an Issue of another repository than
the code's (a tracker's) the branch names it as GitHub writes it,
`feature/OWNER/TRACKER#123-…`, since DevHub reads a worktree's Issue from its
branch and a bare number is the code repository's own. `origin` is fetched
once, before the branch is looked for or begun, and every later step reads
what that fetch left. A fetch that fails stops the assignment with git's
reason; the sheet then offers this machine's copy, and the command takes it
only with `--offline`.

### The skills that teach it

Every Agent DevHub starts is given `/devhub`, a skill that teaches it this
command, and beside it the ones read when needed: `/devhub-member`,
`/devhub-terminal`, `/devhub-browser`, and on this Mac `/devhub-config`.
DevHub writes them on every start into its own directory (`devhub/agent-skill/`
in its user data, `~/.devhub/terminal/skill-<tag>/` on a host), beside a
`devhub` launcher for this instance; nothing in `~/.claude` or `~/.codex` is
touched. Claude is started with `--add-dir=<that directory>`; a Codex thread's
`developerInstructions` point at the same files
(`main/agent/devhubSkill.ts`). `devhub --tell skill` prints them for an Agent
DevHub did not start.

## What the command does

It does what has to be done where it runs, and nothing the app does:

- parse the command line except `--tell`'s words. Exit statuses: `0`, `1` for
  a failure DevHub reported, `2` for a command line it refused;
- build the request, with `DEVHUB_ORIGIN` carried as it arrived and relative
  paths made absolute where they were typed. It is what the caller says, and
  what a session is for is never sent: DevHub knows it (`docs/orchestrator.md`,
  "Roles"). Where who asks decides what is allowed,
  the app reads the process that connected as well
  (`docs/decisions/secrets.md`, records 17 and 19). Which machine the
  request is from is not in it: the app knows it by the socket the request
  came to, this machine's or a host's own (record 23), and refuses a
  `DEVHUB_ORIGIN` of another machine. What a host asks past itself is asked
  of the person (`main/cli/tell/beyondHost.ts`). Whether a command runs for
  who asks is judged in one place, from its verb's card
  (`main/cli/tell/mayRun.ts`, `docs/orchestrator.md`, "Roles");
  Nothing fills an argument left out: every `--tell` verb is given what it
  needs (`--task`, an id), and a missing one is refused, naming the form;
- `devhub -`: spool stdin to a 0600 file and open that;
- `--wait`: make the marker before the open, look at it (`WaitPoll`, `cli/wait.go`), ping
  DevHub less often and fail if it is gone (it takes no connection) or
  answers nothing for a minute (`WaitSilence`: a DevHub that is busy, asleep
  or off the network for a moment still has the file open; a ping on a host
  is a round trip; a look is a `stat`), send `wait-ended`, print nothing.
  DevHub removes the marker when the file is closed in the Editor — no
  window shows it any more, or its buffer was unloaded or wiped (`:wq`,
  `:q`, `ZZ`, `:bd`) — or when the Editor's page goes (`docs/editor.md`,
  "Opening a file from outside"). Who waits is the marker and the machine
  the request came from, together: the marker is removed on that machine,
  whatever Workspace the file opened in, and another machine that names the
  same path ends nothing. A request naming anything but a marker as
  `cli/wait.go` makes one is refused;
- for an open from a terminal without `--wait`, send the command's controlling tty
  and a marker with the open (`tty`, `terminalMarkerPath`): when the
  answer says `waiting` (the file opened over that terminal, a pane of
  DevHub's: `docs/decisions/layout.md`, "A pane holds a stack"), it waits
  on the marker as `--wait` does; otherwise it prints the answer and the
  marker is removed. A bare `devhub` from a terminal sends the same with
  its `activate` (and its machine): in one of DevHub's terminals the app
  opens an empty Editor over it by the open's own path, and the command
  waits the same way; anywhere else DevHub only comes to the front;
- start DevHub when nothing answers on this Mac (`DEVHUB_LAUNCH_COMMAND`), or
  say why it cannot be started from a host;
- print the answer: the sentence, or for `--tell --json`
  `{"ok": true, …data}` indented by two.

**Starting an Agent has one rule, whichever command asks.** An Agent that
runs `devhub --agent <profile>` starts one as `agent new --unmanaged` does, by
that verb: who asks is read from its process, the new Agent is recorded as
its own, and what `agent new` refuses it is refused. Run by anyone else it is
the window's New Agent. The words after `--` go to the vendor's CLI and may
widen what it does by itself, so they are the person's to give: taken from a
terminal of DevHub's on this machine that only they have used, and refused
from an Agent and from a caller that is not known to be the person
(`CliRequests.addAgent`, `docs/decisions/secrets.md`, record 19). An Agent
that starts one in a pane (`pane split --kind agent`) is recorded as its
starter the same way; the Orchestrator's side starts none there, since a
pane has no `--managed` (`paneStartRecord`).

**`--tell` is parsed by the app.** The command sends the words after
`--tell`, its cwd and home, and the app runs the parser that sits
beside the service that executes the verbs. One parser, in one language,
next to the code it feeds; the Go command carries no copy of a
vocabulary that changes with every new verb. The
verbs themselves are documented where their feature is: `group ask` and
`group show`, for instance, in `docs/group-chat.md`.

### Words

One rule reads every word, the command's own and `--tell`'s alike
(`AsksForHelp` in `cli/args.go`; `apps/desktop/src/model/argumentWords.ts`,
which `--tell`'s parser and the browser's words under it share):

- `--` ends the options: every word after it is text (the agent's
  arguments, the toolchain command, a message), whatever it looks like.
- Before it, **`--help` or `-h` is help wherever it stands**, never an
  argument: `devhub --tell trouble new --help` says how `trouble new` is
  typed, it files nothing. After a noun (`task --help`) it says the noun's
  verbs, and with neither, as `devhub --tell help` does, everything: over a
  thousand lines, more than an Agent is shown of one answer (`tellHelp`).
- Before it, a word shaped as an option (`--name`, `--name=value`, `-x`) is
  one: a verb takes the options it knows and **refuses any other, in a
  positional place too** — never as a title, a name or text. `-3` and a
  phrase, one whose blank comes before any `=` ("- one item",
  "-v is a flag", "-- a comment"), are positional words as they are.
- **Text is always a flag's value, never positional words**
  (`TEXT_RULE` in `model/tellArguments.ts`, said in
  `--help` and in every refusal of text given another way): the words an
  agent is told are `--text` wherever they go (`agent send`, `agent answer`,
  `escalation screen … answer`, `notify`, `orchestrator emit`); a title is
  `--title`, a body `--body`, a starting message `--prompt`, a reason
  `--reason`, a record `--note`. A flag's value is taken whatever it looks
  like (`agent send a1 --text "-v を付けて"`), and `-` reads it from stdin
  (below). Only the verbs that type or press into something else take
  words as they are: `term type|paste`, `pane`.
- **A word is what its declared type says, never what it looks like.**
  Nothing but the options above, and `-` for stdin, is read from a word's
  shape: text is taken character for character
  (`term type self "[ -f x ] && make"`, `term wait self --text='\d+ passed'`,
  `{…}`, a quote, `true`, `007`, an empty word), and only an argument
  declared a list or an object is JSON (`browser fill-form --fields`),
  refused with what it wants and why it could not be read. `pane` and
  `term` are read by the command line's declarations (`docs/keybindings.md`
  "The command line"), the same as a key's `args` and the `:` line. Several
  words of a text are joined by one blank each, so text whose blanks matter
  is one word, quoted for the shell.

The parsers' tests check it for every command line the usage shows, not
verb by verb (`args_test.go`, `command.test.ts`).

### Verbs

A verb of `--tell` is declared once, by its card (`model/verbCards.ts`): the
words it is typed as, what `--help` says of it, whose texts tell of it, its
class (what a member's or a screening turn's session may do), and what it
takes, as a signature. The signature is the command line's
(`model/commandLine.ts`), read by the same walk as the `:` line's, `pane`'s
and `term`'s; each of its arguments also says what its text is (`model/tellArguments.ts`: one of a few words, a
count, a task), whether a `-` stands for what is piped in, and, by its name,
which field of the verb's command it fills.

`--help` is written from the cards, in their order, under the headings of
`TELL_USAGE` (`main/cli/tell/command.ts`), each naming the first words of its
verbs. How a verb is typed is made from what it takes (`model/verbForms.ts`):
each argument's name, the words it may be or what its value is called
(`shown`, `brief`), whether it may be left out, given again or piped in. What
a signature does not say — which arguments stand for one another, which only
go with another, which one of several forms has — the entry says as its
`form`, naming the arguments. A refusal that says how a verb is typed is
given the same. A flag that is taken and not shown is declared `unsaid`,
with why: it is gone and is refused with where it went, it is a wrong turn
answered with what to do instead, or only the ssh DevHub starts gives it.

What is wrong with a line the walk gives as data, and `--tell` says it in its
own words (`main/cli/tell/line.ts`), in one order for every verb: an option
the verb does not take, one without its value or one given twice; then a
positional missing or left over; then, argument by argument, a text that is
not what it should be. A flag that may be given again (`--after`, `--link`,
`--meta`) is declared by what its texts are together (`TellFlag.gathers`).

A verb whose arguments, by name, are its command needs nothing more. Rules
between arguments ("--worktree-name wants --worktree") are the verb's
function in `LINES` (`main/cli/tell/lines.ts`); a verb whose arguments do
not make its command by name does not compile without one.

Nothing typed is passed over. A word past the last there is a place for, a
flag that does not go with the rest, a text that names nothing where a node of
the plan is asked: each is refused, whatever else the line says. What only the
running DevHub can tell it has no use for (`agent resume --prompt` of an agent
that is open) its answer says. The exception is `help`, which prints the whole
help whatever follows it.

A line that stops at a noun, or goes on from it to no verb, is refused with
the noun's verbs and how each is typed, written from the cards
(`main/cli/tell/command.ts`). A verb that is gone is refused with where it
went (`GONE`, there), and a flag no verb takes any more likewise
(`RETIRED_FLAGS`, `line.ts`); a test holds every command a refusal names to be
one there is.

A line DevHub writes for someone to run (in the charter, in what the leader and
a member are sent, in the skills, in `--help`'s sentences, in a refusal's way
on) is one the command line takes as it stands once its placeholders (`<…>`,
capitals, `"…"`) are filled in: every option its verb asks for is in it. A part
of a line has a `…` where the rest goes (`task new … --after A,B`), and a verb
that is only named stands alone (`agent new`). A test reads every such line out
of the source and gives it to the parser, and to the verbs that start or open
something up to where they would begin, as the leader
(`main/cli/tell/writtenLines.test.ts`): an option newly required fails there
for each text that leaves it out.

What a verb does is in `main/cli/tell/`. `TellService` (`service.ts`) is made
once and holds nothing of a command: each is carried out over one `TellCall`
(`call.ts`), who asks and what its words name for them. The table from verb to
function is whole or does not compile; a noun is a file of `verbs/` (`agent` is
five, by what is asked of one), which names the ports it reaches and no others
(`ports.ts`). `service.ts` is the way in: who may run a command and when, what
the leader is told of it (`leader.ts`), and the masking of what comes back. What
the starts of an Agent share is in `starts.ts`, and the rules for the profile
they name in `startProfile.ts`. What an answer says of a thing is in `words/`,
one file per noun.

## Protocol

One JSON line each way over the socket, then close (but see `stdin` and
`files` below, and `toolchain`). Every request, answer and frame is declared in
`main/cli/protocol.ts`, and nowhere else; the command's half (`cli/socket.go`,
`cli/toolchain.go`) is held to it by `cli/testdata/` ("One build", below),
which shows each as it is sent. A request does not say which machine it is
from: that is the socket it came to.

`tell` carries the words as typed, and its answer says how the command is to
print it:

- an answer that is `ok`: its `message`, or with `json` its `data`; exit 0;
- one that is not: the `message`; exit 1;
- one that is a `usage` refusal: `devhub: --tell: <message>` and the hint;
  exit 2;
- one that asks for `stdin` (the words name `-` and none was sent): read the
  pipe (refuse a terminal, exit 2) and ask again with it;
- one that names `files` (`--attach`, a script of `browser run`, `settings check
--file`): read each, here, and ask again with
  them (one that is not there, is no regular file, or is over the limits of
  `cli/attach.go`: `devhub: …`, exit 1).

**While DevHub starts.** The socket is the first thing of a start and what
answers it the last (`shell/bootstrapShell.ts`). A request that comes in
between is held, not refused (`main/cli/devhubStart.ts`): the app says `held`
at once, and the answer on the next line once DevHub has
started. The command says so on stderr, once, whether it started DevHub
itself or found it starting, and waits: a person's `devhub .` and an Agent's
`devhub --tell` alike, on a host too when the connection it is asked over
outlived the last DevHub. It ends with the start, refused with the failure of
a start that failed or, when DevHub is quit meanwhile, with that, or after
`START_LIMIT_MS`; a command that goes
away meanwhile (Ctrl-C) takes its request back, and nothing is done for it.
What needs nothing of DevHub is answered at once: a command line that is
refused, `help`, the asking for `stdin` and `files`, and `ping`, whose answer
then says `starting`. A `--wait` reads that as DevHub gone: the run that
had its file open is over. A clipboard request waits without a word, because
what runs it may take either stream for the text.

**While the person is asked.** An Agent started in a pane has its
Workspace's panes until it has started, and that may wait for the person's
answer on the trust sheet. `devhub FILE` into that Workspace, and `devhub
--tell pane …` and `term …` in it, and an Agent started there (`devhub
--agent`, `agent new`), come after it (`main/shell/panesWait.ts`),
and say so by the same `held`, with a `message`: what is asked, for whom, and
where it is answered. A command waits for its own Workspace alone: a sheet in
another holds nothing. Ctrl-C takes back what was asked; DevHub quit meanwhile
refuses it, with nothing done. Answered no, a file opens as any file of an
untrusted folder does, and the answer says what that leaves out.

The Agent a command starts itself (`devhub --agent`, `agent new`, `agent
resume`, `issue assign`, `pane … --kind agent`) may have the same question,
and the command says that too, once (`sayStartWaits`). The Agent is there by
then, so Ctrl-C ends only the wait: the Agent and its question stay, and once
it is trusted it starts and is given what the command asked for it. Answered
no, it does not start, and the command is refused with that.

**Files are read where the command runs.** `--attach shot.png` on an SSH
host names a file on the host, which the app cannot read; the app makes the
path absolute against the words' `cwd` and `home` (strings, as for every
path) and asks for it, and the command (`cli/attach.go`) sends the bytes.
Asked for, as stdin is, so a command that attaches nothing sends nothing
extra, and the app's parser stays the one place that knows which words are
files. A file whose words an answer may say (`settings check --file`) goes the
same way, so that nobody has DevHub read for them what they may not read. A
request may be up to `MAX_REQUEST_BYTES`.
Both may be asked for in turn: the command answers each once.

**On the connection that asked.** An answer with `stdin` or `files` leaves
the connection open, and the command sends the request again on it rather
than on a new one; every other answer closes it. On a host a connection is a
new channel on the ssh connection, so the second asking costs one round trip
rather than two. The command never sends again on a new connection after one
failed mid-request: the app may have acted on what it read.

`--tell help` is answered with the usage text. Asking for stdin rather than
reading it whenever a `-` appears means the command never blocks on a pipe
nobody writes to when `-` was a value and not the text.

**`pane` and `term`** (`docs/decisions/layout.md`) are not parsed by the
command line's own reader either: their words are the `:` line's command's,
read against its declarations (`model/paneCommands.ts`), and the request
carries `tty`, the command's controlling terminal as its machine names it
(Linux: `/proc/self/stat`'s `tty_nr`, found under `/dev/pts`; macOS: `ps -o
tty=`). The words' `self` is the pane of the asking Workspace, on its
machine, whose PTY has that terminal. No variable says it, so a shell
started by any build, and every program under it, is known by the pane it
runs in, and a program in a terminal of its own inside the pane (a nested
tmux, an editor's terminal) is not mistaken for the pane:

    {"kind":"tell","argv":["term","capture","self"],"cwd":"/w","home":"/h",
     "origin":"…","tty":"/dev/pts/7"}

`term type <pane> -` and `term paste <pane> -` read the text from stdin: a
lone `-` before any `--`, where the declaration says the text may be piped in
(`Parameter.stdin`). After `--` it is text, as every word there is:
`term type <pane> -- -` types it, `term keys <pane> -- -` presses it (keys
are never piped in, so `term keys <pane> -` does too).

A line of `pane` or `term` is of the class that only reads (`pane list`,
`pane asks`, `term capture`, `term wait`) by what it asks once read
(`readPaneArgs`, `readsOnly`), wherever its flags stand:
`term --workspace w capture self` reads.

Which `-` is text is the card's to say: a flag declared `stdin` may stand
for what is piped in (`pipedFlags` in `tell/request.ts`, which
`stdinTaker` reads). `browser run -`,
`term` and `secrets set` read stdin on their own terms. The text is checked as
the flag's own once it is read, and its last newline is the pipe's.
So `devhub --tell trouble new --title "…" --body - --task 12 < report.md` and
`devhub --tell agent resume %12 --prompt - <<<'…'` need nothing new in the
Go command: a text that may be piped in says so on its card. Two `-` in one
command are refused (there is one stdin), and so is a pipe with nothing in
it (empty or only whitespace): a loud usage error, exit 2, never an empty
report. A terminal on stdin is refused by the command before it reads.

**One build.** The command and the app are one build: the launcher on
this Mac execs the binary inside the app it was installed from, and a host
is given the binary of the DevHub that connects to it, keyed by the
binary's digest. So there is no old command talking to a new app. What holds
the two halves together is `cli/testdata/`, which both suites read: the command
writes its requests and its input there, and the app must take each as it is;
the app writes its answers, its frames and what both know without saying it
(the limits, the clipboard's tools, the words and frames of the hub), and the
command must read each with no field left over. A field of either half that the
other lacks fails a suite.

## Streaming: `devhub toolchain`

`devhub toolchain -- <cmd> [args…]` runs the command in the toolchain of the
Workspace that contains the current directory (`docs/container-workspaces.md`,
"Both shells"): its container when one is attached, else the machine. It is
the one request that is not a line and a line.

After the request the connection carries frames until it closes
(`ToolchainFrame`, `ToolchainInput`): the program's output as it is written,
each stream in its own order, and last its exit status, or why nothing ran or
the transport failed (exit 1); the other way, the command's stdin, once the app
has asked for it, as the program is about to run.

The stdin stays with the command until it is asked for: one that waits for the
start (`held`), or is refused, sends none, so nothing of it is kept, and the
app reads the connection all along and notices a command that leaves. Input
sent unasked, or a line that is not input, ends the connection with the last
frame saying why: a host's command is replaced when DevHub first reaches the
host after its start ("On a host", below), and for as long as ssh keeps a connection
(`CONTROL_PERSIST`, `main/runtime/sshOptions.ts`) before that the old one can still reach the new DevHub over the ssh
connection that outlived the one before.

The command's exit status is `code` (a signal is 128+n). The words are argv,
never a shell string and never joined; `devhub toolchain -- sh -c 'a && b'` is
the user's own shell. The caller's environment is not sent. `cwd` is the
command's, canonicalised on the machine it asked from, and the app maps it with the
Workspace's `PathMap`; outside every Workspace, or in a directory the
container does not see, is refused. The command closing the connection
(interrupted, or its pane gone) kills the program; stdout and stderr reach the
command as two streams and it writes them to its own two.

## Delivery: one mechanism for tmux, bash and the command

`runtime/toolDelivery.ts` carries every tool to hosts. The host receives
the bytes on a `tar` stdin and installs them under
`~/.devhub-server/<tool>/<version>/`, and the binary is asked its version
before and after. That mechanism is the only one, and every tool's bytes
come from inside the app. Nothing is downloaded at runtime.

- **A bundled tarball** (`BundledArchiveDelivery`): tmux, bash, ripgrep and
  Node, from `out/host-tools/<os>-<arch>/`, checked against
  `out/host-tools/manifest.json`. Where each comes from is in
  `docs/bundled-binaries.md`.
- **The app itself** (`BundledToolDelivery`): the `devhub` command, from
  `Resources/app/out/cli/<os>-<arch>/devhub`, checked against
  `out/cli/SHA256SUMS`, which the build writes beside the binaries. Its
  version directory is the first 12 hex digits of the digest, so two builds
  never share a directory and a rebuild of the same source installs nothing.
  A bare binary rather than a tarball: the install writes it to
  `bin/devhub` through the same staging directory and rename.

Go builds the command with cgo off, so it runs on glibc and musl alike.

Nothing about the command needs a published asset: the app carries it.

## Build

`apps/desktop/scripts/build-devhub-cli.mjs` (`build:devhub-cli`, part of
`pnpm --filter @devhub/desktop build`) runs `go build -trimpath
-ldflags='-s -w'` with `CGO_ENABLED=0` for `darwin-arm64`, `linux-x64` and
`linux-arm64` into `out/cli/<platform>/devhub`, and writes `SHA256SUMS`.
`package-nightly.py` copies `out/` whole, so the bundle carries all three.
Go is a build dependency; `cli/go.mod` states its version and CI's
`setup-node-pnpm` action installs it from there.

## Install on this Mac

**'devhub' コマンドを PATH にインストール** (`install_cli`: the menu bar's DevHub
menu, or the command line) writes a small script with the socket, the
profile and the launch command recorded in it, which `exec`s
`out/cli/<this platform>/devhub` from the running app
(`main/cli/install.ts`); DevHub writes another on every start beside the
skills, for its own Agents. Where it went (or why the PATH does not reach it yet) is said as a
notice, never a native box.

## On a host

`SshRuntime.terminalLauncher` installs the `devhub` tool, writes the
`devhub` shim in `~/.devhub/terminal/bin-<tag>/` (socket and machine set,
then `exec` the installed binary), writes the `/devhub` skill, and publishes
the control socket.

## As the clipboard

`devhub clipboard copy|paste` (`cli/clipboard.go`) is this Mac's clipboard
from wherever the command runs, and `devhub clipboard --as <tool>` the same
with the options of `pbcopy`, `pbpaste`, `xclip`, `xsel`, `wl-copy` and
`wl-paste`, which DevHub puts on a pane's PATH as scripts that run it. A
copy and a paste are a request each (`clipboard-copy`, `clipboard-paste`), of
at most `MAX_CLIPBOARD_BYTES`; it never starts DevHub.
`docs/clipboard.md`.

## Timing it

`DEVHUB_TRACE=1` makes the command write, as it exits, one line on stderr
with the end of each stage in milliseconds since `main`
(`devhub-trace: connected=… written=… answered=… exit=…`; a second request on
the same command adds `written#2`, `answered#2`). `scripts/bench-cli.sh`
runs a set of commands against a running DevHub that many times and prints
the wall time and the median of each stage — process start, connect, the
app's answer (its work and the transport, the network on a host), a second
request, printing — so a regression shows as the stage it is in. It starts
nothing: point `DEVHUB_CONTROL_SOCKET` at a DevHub on a throwaway profile
(to ask as a host's pane does, at that host's socket in its `hosts` folder).

## Tests

- `cli/*_test.go` (`pnpm run test:cli`, the `cli` stage of
  `scripts/test-local.sh`, CI's `checks` job): the argument table and every
  refusal, `--goto`, path expansion, the request per command, `--tell`'s
  printing and its `stdin` and `files` round trips (and the files it refuses
  to send), `--wait` against a fake DevHub that
  removes the marker or goes away, start-when-not-running with a fake
  launcher, a request held while DevHub starts, and the request fixture.
- vitest: the app's half of `tell` (`tell/request.ts`: argv to command,
  paths, `-`, `help`, refusals), the fixture accepted by
  `parseControlRequest`, `BundledToolDelivery`, the host install over a real
  local ssh, the launcher text.
- The smoke test (`scripts/smoke_packaged_app.py`) requires the three
  binaries and `SHA256SUMS` in the packaged layout, and drives the started
  app through the packed binary itself: `--version` and an open.
