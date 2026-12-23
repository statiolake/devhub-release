# DevHub

DevHub is a workspace- and agent-centred development environment for macOS:
one window that holds your folders, the coding Agents working in them, and
the terminals, Editor and browser they and you use. The Editor is DevHub's
own, Monaco with Vim's keys; the Agents are the vendors' CLIs, whose
conversations DevHub draws itself.

```text
DevHub
  ├─ Workspaces       folders and git worktrees, on this Mac or over SSH
  ├─ Agents           Claude Code, Codex, OpenCode, Cursor, any ACP agent
  ├─ Orchestrator     one Agent that plans the work and drives the others
  ├─ Terminal, Editor, Browser   panes of a Workspace, for you and its Agents
  ├─ Extensions       language servers, Review, pages of their own
  └─ A page for a phone          the same Agents, over Tailscale
```

macOS first, Apple Silicon. This is a personal tool built for one workflow,
so it optimises for that workflow rather than for configurability.

**The documentation starts at [docs/README.md](docs/README.md)**: what to
read first, and every document in one line. To change DevHub, read
[CONTRIBUTING.md](CONTRIBUTING.md) too.

## Shape

One window. A Sidebar of Workspaces, each with its Agents nested under it,
and the selected Workspace's panes on the right.

```text
┌───────────────┬──────────────────────────────────────┐
│ Orchestrator  │ tab │ tab │                          │
│ Scratch       ├───────────────────┬──────────────────┤
│ ▼ foo         │                   │                  │
│    Claude 1 ● │  Terminal         │  Agent           │
│    Codex  2 ○ │                   │                  │
│ ▼ bar         ├───────────────────┤                  │
│    Claude 1 ● │  Editor           │                  │
│               ├───────────────────┴──────────────────┤
│               │ status bar                           │
└───────────────┴──────────────────────────────────────┘
```

- Selecting a Workspace shows its layout: tabs, and in each tab panes you
  split, move and resize. A terminal, an Agent, an Editor window, a browser
  tab, the file tree and an extension's page are all panes of the one layout.
- Selecting an Agent brings its pane forward, with the keys in it.
- The Sidebar collapses to a rail of icons.
- The layout, the terminals and the Agents survive quitting the app.

[docs/window-and-pages.md](docs/window-and-pages.md) is the whole of it.

## Domain

Workspace is the top concept, and it is deliberately none of the things it
resembles:

```text
DevHub Workspace != Git repository
```

A Workspace is a folder root. A
normal clone and each linked worktree are separate Workspaces. Workspaces are
transient: they are what you have open now, discovered by fuzzy-finding
configured source directories rather than kept in a registry.

`Cmd+Q f` asks one question: **a Sidebar entry, or a new one** — Sidebar
first. Every Workspace the Sidebar lists is a row, whatever machine it is on
(an SSH host's says `SSH: host` before its path), marked `開いている`, and
choosing it selects it; it never opens anything. These rows lead the list for
any query, in the Sidebar's order while nothing is typed. Below them are the
new ones: the folders `workspace_sources` find on this Mac, less any that is
already a Sidebar entry (a folder is the same one when it is on the same
machine at the same path; a local folder named like one open on a NAS is a
different folder and stays a new row, below that entry), the repository's
branches and SSH hosts, with New Project…/Clone…/SSH/Other… where they
always were. A row shows its folder's name; a Sidebar entry is also
found by what the Sidebar calls it.

### Scratch

Scratch is **today's daily folder**, and it is an ordinary Workspace: git or
not, with a terminal and Agents like any other. The one thing that is special
about it is which Workspace it is. The sidebar draws it as its fixed entry 1,
called "Scratch", with the real folder in its tooltip and its accessible name; `Cmd+Q Cmd+Shift+J` and
`Cmd+Q 0` select it.

- **Which folder.** `[scratch] daily` in `settings.toml`, a path in the same
  date language a `workspace_sources` entry of type `date` takes: `YYYY`,
  `YY`, `MM`, `DD`, `MMDD` (and `HH` `mm` `ss`, which a daily folder cannot
  use), with `[text]` for text used as written. The default is
  `~/junk/YYYYMMDD`. A relative path, an unclosed bracket, a token hiding in a
  word (`summaries` has `mm` in it — write `[summaries]`), or a path that is
  not exactly one folder per day (no date at all, or a time in it) is refused
  as a settings failure (`invalid_scratch_daily` at `scratch.daily`), never
  passed through. `~` is this Mac's home. The folder is made when it is first needed.
- **Midnight.** At local midnight Scratch becomes the new day's folder,
  immediately. Yesterday's stays open as an ordinary row named by its folder
  (`20260922`), with its Agents and its terminal untouched, and closes like
  any row. Nothing running is affected. The timer aims at the next local
  midnight and is re-aimed on wake; a launch works Scratch out from the clock
  and the setting, so a state file from yesterday opens with yesterday's row
  and today's Scratch.
- **The setting it follows.** Scratch is always the folder today's date gives
  under the `[scratch] daily` DevHub is running on, like every other setting:
  a change to `settings.toml` from the Settings window moves Scratch to that
  folder at once, and an edit to the file does once you accept it (DevHub
  asks before it reloads a settings file changed outside it, showing the
  diff). A settings file refused at launch
  leaves DevHub on the defaults, `~/junk/YYYYMMDD` included; one refused later
  leaves the last accepted settings in effect.
- **Closing.** Today's Scratch cannot be closed; it stops being Scratch at
  midnight instead.
- **In `Cmd+Q f`'s picker.** Scratch is a Sidebar entry there like any other
  (see above), shown by its folder's name with its path beneath, and found by
  `scratch` as well; choosing it selects it. Yesterday's folder is not called
  Scratch on the Sidebar, so it is found only by its folder name and path.
- **Opens.** `devhub <file>` for a file no open Workspace contains,
  `devhub -`, `devhub --wait`, and any request for an empty window go to
  today's Scratch. A terminal or editor that belongs to a Workspace — yesterday's
  Scratch included — keeps sending its opens to that Workspace.
- **A folder that cannot be made** (a file in the way, no permission) leaves
  Scratch as an unavailable row with Retry and Locate…, and the reason is
  reported.

## Subsystems

**Agents.** An Agent is a vendor's CLI — Claude Code, Codex, OpenCode, Cursor,
or anything that speaks the Agent Client Protocol, such as Google
Antigravity's `agy acp` — run in its structured mode under a small host, and
its conversation is drawn by DevHub: messages, diffs, questions, permission
prompts, one queue for what you say to it. It goes on running when DevHub
quits. ([docs/agent-gui.md](docs/agent-gui.md))

**Orchestrator.** One Agent with a board of its own: it keeps the tasks and
the plan, starts and watches the other Agents through `devhub --tell`, and
brings you only the questions it may not decide.
([docs/orchestrator.md](docs/orchestrator.md))

**Editor.** DevHub's own, on Monaco, with Vim's keys. Every file DevHub is
asked to open goes there: `devhub <file>` (and `devhub --wait`, as `EDITOR`
for `git commit`), a link in a conversation, one in a terminal. `nvim` is an
ordinary program in a terminal. ([docs/editor.md](docs/editor.md); language
servers, [docs/language-servers.md](docs/language-servers.md); extensions,
[docs/extensions.md](docs/extensions.md))

**Terminal.** Each terminal is a PTY DevHub draws itself. tmux — DevHub's
own, inside the app, never the one on your PATH — only keeps the process
alive while DevHub restarts; the tabs, splits and keys are DevHub's, and a
`tmux` you type is your own. ([docs/terminal-mode.md](docs/terminal-mode.md))
DevHub is the clipboard of what runs in it, on an SSH host too
([docs/clipboard.md](docs/clipboard.md)).

**Browser.** A tab per pane, signed in once, that you and the Agents share.
What an Agent may do in it is a grant you give.
([docs/browser.md](docs/browser.md))

**Other machines.** A Workspace may be on an SSH host
([docs/remote-ssh.md](docs/remote-ssh.md)) or have a container attached
([docs/container-workspaces.md](docs/container-workspaces.md)).

**A phone.** DevHub can serve its Agents and the Orchestrator to a phone's
browser ([docs/web-ui.md](docs/web-ui.md)); off by default.

## Architecture

One Electron app (`apps/desktop`), on npm's Electron at the version
`apps/desktop/package.json` pins. Main is `src/main/main.ts`; the window is one
document, React, built by Vite; the work that would hold main up runs in
utility processes (the process host, the pty host, the conversation engine) —
see [docs/process-model.md](docs/process-model.md) and
[docs/window-and-pages.md](docs/window-and-pages.md). The `devhub` command is
a Go program of its own (`cli/`), and what an extension is written against is
`packages/extension-api`.

DevHub runs only the binaries it bundles or delivers — bash, tmux,
the `devhub` command, Electron's Node — never a `node`, `bash` or `tmux` that
happens to be installed; what it does run of the system's or the person's
(`/bin/sh`, ssh, git) is listed with the reason in
[docs/bundled-binaries.md](docs/bundled-binaries.md).

## Lifecycle

Closing the window leaves DevHub running. Quitting stops DevHub and leaves the
Agents and the terminals' programs alive: the next start finds them. Closing
an Agent ends its process.

`Command+Q` is DevHub's chord prefix: press it twice to quit. Every key is a
row of one table, yours over DevHub's
([docs/keybindings.md](docs/keybindings.md)).

Main's console — every `[devhub] …` line — is also appended to
`<userData>/logs/devhub-main.log` (timestamped; past 5 MB it becomes
`devhub-main.log.1`, one kept). `open_log` in the command line
(`Cmd+Q :`) opens it in the app macOS uses for `.log` files (Console).

## The `devhub` command

`install_cli` in DevHub's command line (`Cmd+Q :`) writes a launcher that
talks to the running app over a unix socket in its user-data directory:
`/usr/local/bin/devhub`, or `~/.local/bin/devhub` when `/usr/local/bin` is not
writable (a profile's own DevHub installs `devhub-<profile>`). Run it again
after moving or updating DevHub. DevHub's terminals on an SSH host have the
command already.

```sh
devhub <folder>       # open it as a Workspace and show it
devhub --wait <file>  # open it, and wait for its editor to close
devhub --tell help    # everything the window can do, by name
```

`devhub --help` lists every form.

Which Workspace a path lands in is decided by the path, never by which window
was focused last: the open Workspace whose root is its nearest ancestor, and
today's Scratch when no open Workspace contains it (see [Scratch](#scratch)). An option `devhub` does
not know is refused with a sentence — it is never quietly treated as a path.

`devhub --tell <subcommand>` asks the running app to do what its window does,
through the same code the window uses; `--tell --json` prints data for scripts
and Agents. Every Agent DevHub starts is given `/devhub`, a skill that
teaches it this command. The rules it keeps — no defaults, nothing it does
takes the window — are in [docs/devhub-cli.md](docs/devhub-cli.md).

```sh
devhub --tell workspace list                 # what is open: branch, Issue, PR, CI, Agents
devhub --tell agent new --workspace foo --profile claude --unmanaged --name fix --prompt "…"
devhub --tell agent wait --any               # until one of the Agents has something new
devhub --tell agent read fix                 # the last entries of its transcript
devhub --tell usage --by agent --since today # who used how many tokens
```

**Orchestrating.** One Agent can drive the others with these commands. The
Sidebar's **Orchestrator** row gives one such Agent a screen of its own: a
board of its tasks and the questions it asks you, with `devhub --tell task`,
`escalation`, `board` and `orchestrator` to drive it, and events DevHub sends
it. See [docs/orchestrator.md](docs/orchestrator.md).

## Configuration

**Agents edit it: the `/devhub-config` skill.** Beside `/devhub`, DevHub
writes `devhub/agent-skill/.claude/skills/devhub-config/SKILL.md` on every
start, so every Claude Agent it starts on this Mac has `/devhub-config` (by
`--add-dir`), and a Codex thread is pointed at it; `devhub --tell skill --config` prints it for any other agent. It lists
every key one line each (section, type and allowed values, default, meaning,
example, whether it is true of this machine only), the keys refused by name
with where they moved or why they went, where the file is, and how to check an edit. It is generated:
the keys are `src/model/configReference.ts`, whose entries are the settings'
declarations (`src/model/configTables/`, `docs/decisions/settings.md`),
which the parser reads the file by too; `configReference.test.ts` holds the
two together (every key the parser takes is there and nothing else, every
example loads, every default is the real one). The keys refused by name are
the parser's own `REFUSED_KEYS`.

After an edit, check it with the parser DevHub loads it with:

```sh
devhub --tell settings check                     # settings.toml and editor-settings.toml
devhub --tell settings check --workspace <w>     # …and that Workspace's own files
devhub --tell settings check --file ~/.config/devhub/editor-settings.toml   # one file, by its name, read on DevHub's machine
devhub --tell settings check --file draft.toml --as settings.toml          # a draft, as the file it will be
```

It prints OK or the refusal (code, key, line) for `settings.toml`, and for each file of the settings tree OK or what DevHub
would not take of it, and exits non-zero when DevHub would refuse or not
take something.

Two files, in `~/.config/devhub/` (or `$XDG_CONFIG_HOME/devhub/`), split by
whose words their keys are:

- `settings.toml`: DevHub's own keys, the ones this section lists. DevHub
  reads it and DevHub writes it — Settings edits it in place, keeping the
  comments, grouping and order that are in it. A key that is not in it is at
  its default, and stays out of it: a save writes the keys that were changed,
  and one set back to its default stays, with that value. The first start
  makes the file with no setting in it; `/devhub-config` lists every key with
  its default. `[[agent_profiles]]` is a list with defaults of its own (Codex,
  Claude, Cursor, OpenCode): one written in the file takes their place, so
  write the ones to keep as well (Settings does).
- `editor-settings.toml`: the language servers' settings, by VS Code's
  setting ids as TOML keys (`rust-analyzer.check.command = "clippy"` or
  `[rust-analyzer.check]`; a quoted `"a.b"` is one key and names no
  setting), for every
  Workspace. It is the person's layer of the settings tree, under each
  Workspace's `.vscode/settings.json` and `.devhub/editor-settings.toml`
  (`docs/language-servers.md`, "The settings tree"). DevHub reads it and
  never writes it.

One key in `settings.toml` is in other words than DevHub's, for now: an
extension's `settings`. A language server's `initializationOptions` are a
section of `editor-settings.toml` that its `init_options_section` names.

An example, of what a file may hold (`/devhub-config` says of every key what it
takes and its default):

```toml
version = 4

[appearance]
theme = "light:DevHub Light,dark:DevHub Dark"   # one name for both appearances, or one for each

[themes."My Theme"]         # a theme of your own: see docs/themes.md
background = "#1e1e2e"
foreground = "#cdd6f4"
palette = ["#45475a", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7",
           "#94e2d5", "#bac2de", "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af",
           "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8"]

[terminal]
mac_option_is_meta = "left" # the left Option sends ESC+key (Alt mappings), the right
                            # one still composes. On a JIS keyboard, \ via Option+¥ is
                            # then the right Option's. See docs/terminal-mode.md.
remote_clipboard_read = false   # docs/clipboard.md
agent_access = ["read", "type"] # each terminal changes its own in the status bar,
                            # for this run. docs/terminal-permission.md.

[scratch]
daily = "~/junk/YYYYMMDD"   # today's Scratch folder, in the date-source tokens

[projects]
directory = "~/dev/new"     # where New Project starts and the first folder Clone offers;
                            # absolute or ~/, no date tokens. Unset, it is the first
                            # folder source's path (or ~), and Clone offers the parents
                            # of what the sources find

[[agent_profiles]]
id = "claude"
display_name = "Claude"
kind = "claude"             # codex | claude | cursor | opencode | acp | custom
                            # Every kind but custom starts as a GUI Agent; custom
                            # is a terminal. Nothing chooses it.
                            # New Agent and Assign Issue list "New Claude Session" first, then
                            # the earlier Claude and Codex sessions that ran in the
                            # folder, to go on with (--resume / thread resume).
                            # Assign Issue creates the Issue's worktree (or takes the
                            # existing folder) first, asks with New Agent's list for
                            # that folder, and opens it as a Workspace only with the
                            # agent; cancelling there leaves the worktree on disk. Its list also has
                            # "Just open the editor": the Workspace and editor, no agent.
                            # A GUI Agent runs its CLI in structured mode (`claude -p`
                            # stream-json, `codex app-server`) under a small host in its
                            # PTY of its own, so it outlives a DevHub restart.
                            # See docs/agent-gui.md.

[[agent_profiles]]
id = "cursor"
display_name = "Cursor"
kind = "cursor"
# A key never goes in env or args: env is plain text here and on every
# launch's command line. DevHub takes for a key a variable with a value whose
# name, in any letter case, ends in _KEY, _APIKEY, _TOKEN, _SECRET, _PASSWORD,
# _PASSWD, _CREDENTIAL or _CREDENTIALS (but not CACHE_KEY, FOREIGN_KEY,
# HOT_KEY, IDEMPOTENCY_KEY, PARTITION_KEY, PUBLIC_KEY, SORT_KEY, BOS_TOKEN,
# CLS_TOKEN, CONTINUATION_TOKEN, END_TOKEN, EOS_TOKEN, MASK_TOKEN, MAX_TOKEN,
# NEXT_TOKEN, PAD_TOKEN, PAGE_TOKEN, SEP_TOKEN, SKIP_TOKEN, START_TOKEN,
# UNK_TOKEN, NO_SECRET or APPLICATION_CREDENTIALS), is one of those words
# alone (such as KEY), or is AWS_BEARER_TOKEN_BEDROCK or GITHUB_PAT, and the
# argument --api-key or --token. A name in camelCase or run together
# (openaiApiKey, MYAPIKEY) is not seen as a key's, so keep every key in
# secret_env. One in env with a value, or such an argument, is not saved; a
# profile the file already gives one is not started (a notice says which; the
# rest of the settings work). [orchestrator] env is held to the same rule.
# Settings shows such a value as "（settings.toml に書いたまま）", never
# sends it to its window, keeps it as written when left alone and refuses
# anything typed in its place. An empty value is fine: it takes away a key the
# CLI would inherit. An Agent an earlier DevHub started with such a key keeps
# running: at the next start DevHub moves the key into its secret store as
# devhub://local/agent-<id>.<variable>, takes it out of the state file and its
# backup, and says so once. A key given as an argument is taken out of the
# arguments: where the CLI documents a variable for it (Cursor's --api-key is
# CURSOR_API_KEY) and the Agent does not set that variable already, the
# Agent's restarts read it from there; any other is kept as
# devhub://local/agent-<id>.arg-<flag>, which nothing reads, so a restart
# starts without it, and a standing notice says so until you name it in a
# profile's secret_env or delete it (devhub --tell secrets delete <reference>).
# DevHub removes an agent-<id> key no Agent or profile names any more. If the
# store will not take a key, the Agent is not brought back and the key stays
# in the file; DevHub says why, standing, and tries again at each start. Its
# session is not closed by DevHub's sweep, but a socket change ends it, and
# closing its Workspace discards the Agent and the record of its key.
# Keep the key in DevHub's secret store
# (Settings > シークレット, where it is listed once this line is here) and name
# it by that reference (see docs/secrets.md):
secret_env = { CURSOR_API_KEY = "devhub://local/cursor-api-key" }
# DevHub reads it at each start of the CLI (the Keychain on macOS, elsewhere a
# 0600 file of the login's own) and hands it over in a file of its own on the
# machine the CLI runs on, ~/.devhub/secrets/ (0600, in a 0700 directory,
# written over the connection's stdin on a host), which the launch reads and
# deletes just before the CLI starts: the value is in no argv or log. A file a
# start never read is removed by the next start on that machine after ten
# minutes.

[[agent_profiles]]
id = "antigravity"
display_name = "Antigravity"
kind = "acp"                # any agent speaking the Agent Client Protocol on
command = "agy"             # stdio, started by command and args exactly as
args = ["acp"]              # written (required); always a GUI Agent. Sign in
                            # first as the agent documents (`agy`, or
                            # `agy acp --login`). See docs/agent-gui.md,
                            # "Any ACP agent (Antigravity)".
```

### Agent actions and Smart Buttons

`[agent_actions.<trigger>.<id>]` is what DevHub says to an Agent on your
behalf: the wording is yours, what fires it is DevHub's. `issue` fires when an
Agent is started on an Issue. Every other trigger is a **Smart Button**: a
small button on a GUI Agent's composer, shown only while the Agent is at its
prompt and the trigger's condition holds for the Workspace's repository, and
gone on its own when it stops holding. Pressing one queues the filled-in
wording for the Agent, exactly as the Agent actions sheet (`Cmd+Q a`)
does; the sheet lists every action whatever its `button` says. The row can be
dragged anywhere in the pane ([docs/agent-gui.md](docs/agent-gui.md), "Smart
Buttons").

| Trigger                      | Shown when                                                                  | Variables                                 | Ships as                         |
| ---------------------------- | --------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------- |
| `issue`                      | (assigning an Issue; not a button)                                          | `ISSUE_URL`, `ISSUE_NO`                   | Issue に取り組む                 |
| `commit`                     | there are uncommitted changes                                               | `BRANCH`, `PR_URL`, `PR_NO`               | 変更をコミット                   |
| `push`                       | the branch has commits its upstream does not                                | `BRANCH`, `PR_URL`, `PR_NO`               | コミットをプッシュ               |
| `pull_request`               | a branch that is not the default one has no pull request (pushed or not)    | `BRANCH`                                  | プルリクエストを作成             |
| `draft_pull_request`         | the branch's pull request is a draft                                        | `PR_URL`, `PR_NO`, `BRANCH`               | ドラフト PR をレビュー可能にする |
| `unresolved_review_comments` | its pull request is open or a draft and has unresolved review conversations | `PR_URL`, `PR_NO`, `UNRESOLVED`, `BRANCH` | レビューコメントに対応           |
| `ci_failing`                 | its pull request is open or a draft and CI is failing                       | `PR_URL`, `PR_NO`, `BRANCH`, `FAILING`    | CI を直す                        |
| `always`                     | no other condition; shown even if the repository is unknown                 | `BRANCH`, `PR_URL`, `PR_NO`               | OK                               |

`always` buttons are hidden while a turn is running like the rest, and are never automatic (an always-true condition would fire on every idle). Hide the built-in OK button with `button = false` under `[agent_actions.always.send_ok]`, or write your own `[agent_actions.always.<id>]`.

`UNRESOLVED` reads `100+` when there were more threads than one page. A
trigger fills its own variables and no others; one of DevHub's that is left
with no value (another trigger's, or `PR_URL` with no pull request) stays as
written, and the message is then shown for review before it is sent, whatever
`confirm_before_send` says. Settings names those a trigger never fills, and
`devhub issue assign`, which shows no review, refuses such an action before it
starts anything. Any other `{{…}}` is your own text. A trigger DevHub does not
know is refused.

**Automatic actions.** The row's bolt lists every action that can be
automatic, with when it fires. Switched on, for that one Agent, an action is
sent on its own at the moment its button would appear, as though pressed:
review comments arriving on the pull request are answered without anybody
pressing レビューコメントに対応. Only `commit`, `push`,
`unresolved_review_comments` and `ci_failing` actions can be automatic
(opening a pull request or readying a draft is a decision about when the work
is done). Every switch starts off, the choice is the Agent's and lasts for
this run of DevHub. Each event is sent once: a condition starting to hold (CI
going red again after a run that passed, a pull request of its own), or for
review comments more unresolved threads than before — not every turn while the
threads stay unresolved. A condition that already holds when the action is
switched on is such an event; one you answered with the button is not sent
again. Nothing is sent while the Agent is busy or has something waiting; the
event waits until it is idle.

```toml
[agent_actions.ci_failing.fix_ci]   # a built-in: only what you change
button = false                      # not drawn as a Smart Button (default true);
                                    # still in the Agent actions sheet
confirm_before_send = true          # review the wording first (default false for
                                    # Smart Buttons, true for issue and your own)

[agent_actions.issue.issue_assignment]  # the Issue flow's action: its wording
confirm_before_send = false         # is the new agent's first message; true
                                    # (default) shows it for review first

[agent_actions.unresolved_review_comments.answer_reviewers]
display_name = "Answer the reviewers"
template = "{{PR_URL}} のレビューコメント {{UNRESOLVED}} 件に対応して。"
enabled = true                      # false hides a built-in without deleting it
order = 0                           # its place among the trigger's actions
```

What DevHub remembers between two runs is in files of its own, in its user
data folder ([docs/state-files.md](docs/state-files.md)).

## Development

pnpm at the version `packageManager` in `package.json` pins (`corepack
enable` picks it up), and Node from `.nvmrc`.

```sh
CI=true pnpm install --frozen-lockfile
pnpm dev             # build apps/desktop and run it
pnpm run check       # format, lint, types, tests
pnpm test:local      # all of CI, locally (Linux too): see CONTRIBUTING.md
```

Go is needed too (`cli/go.mod`): the desktop's build compiles the `devhub`
command. [CONTRIBUTING.md](CONTRIBUTING.md) says what the tools' build needs. npm's Electron is
downloaded the first time anything asks `apps/desktop/scripts/electron-path.sh`
for it, and node-pty ships prebuilt binaries.

Types are checked, and the main process is compiled, by TypeScript 7, the
native compiler: `typescript-native` in `apps/desktop/package.json`, an alias
of the released `typescript` package. `typescript` itself stays at 5.9 for
what uses the JavaScript API that 7 no longer has: eslint, packaging's import
scanner and some tests. Both call their command `tsc`, so a script names the
compiler by its path, `node_modules/typescript-native/bin/tsc`.

`pnpm typecheck` runs the desktop's `typecheck:*` scripts side by side, one
for each program (`apps/desktop/tsconfig.*.json`), and reports the errors of
every one that fails. A new program is a new `typecheck:<name>` script. pnpm
starts them itself, one for each CPU and at most four at once, which bounds
the memory a check takes. The desktop's `build` clears `out` and `dist`, then
runs its `build:*` steps the same way: no step reads what another writes, and
what has an order is one step (`build:main` compiles, then bundles).

`pnpm dev` runs under the `dev` profile, so a source build and the packaged
DevHub can be open at the same time — which is what makes developing DevHub
inside DevHub possible. `DEVHUB_PROFILE` is the whole switch: unset (every
packaged run) is the default profile, on exactly the locations DevHub has
always used, and any other name derives a complete, disjoint set of them —
`~/Library/Application Support/DevHub Dev/` for the user data,
`~/.config/devhub-dev/` for the settings, the `devhub-dev` tmux socket, its
own control socket, and a `devhub-dev` command in the PATH.
`src/model/profile.ts` derives all of it from the one name.

A new profile's first launch copies the default profile's `settings.toml` in,
so it starts configured rather than empty, and says so in the log. It is a
copy: the two are meant to drift. One setting a profile does not take from that
copy is
`runtimes.tmux_socket_name`: a second DevHub on the first one's tmux server
would manage the first one's sessions, so the profile's socket wins and the
override is logged.

## Building the app

```sh
pnpm build
```

From a fresh clone that is the whole procedure: it installs the workspace
(npm's Electron among it), builds DevHub and assembles

```text
dist/DevHub.app
dist/DevHub-darwin-arm64.zip
```

signed ad hoc — enough for macOS to run a modified bundle, not enough to skip
`xattr -d com.apple.quarantine` on a bundle that has travelled; it is not
notarized. The build does not start what it just made: a running DevHub takes
over the machine's tmux socket and its Agents. The check that a bundle which
assembles can also run is `pnpm run smoke`
(`scripts/smoke_packaged_app.py dist/DevHub.app`), which starts the bundle
under a throwaway `smoke` profile, asks it something over its control socket
and opens a file in its editor. CI runs it on every bundle it packages.

What has to be on the machine first: macOS on Apple Silicon, the Xcode command
line tools (`xcode-select --install`), `python3`, Node, pnpm, Go (`cli/go.mod`)
and Docker Desktop, which builds the tools an SSH host is given
([docs/bundled-binaries.md](docs/bundled-binaries.md)). The speech
recogniser's programs (`dist/whisper`) are built by `scripts/build_whisper.py`
when missing — it needs cmake — or left out with `pnpm build -- --without-whisper`.
Its model is not bundled: voice input is off by default, and DevHub downloads
the model (pinned and verified) when the person turns it on and agrees.
The layout of the bundle is in `scripts/package-nightly.py`.

DevHub's product identity is stated once, in
[`apps/desktop/product.json`](apps/desktop/product.json); the packaged app's
copy adds the version and the commit
([`scripts/product_metadata.py`](scripts/product_metadata.py)).

DevHub is distributed under the [MIT License](LICENSE).
