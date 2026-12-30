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

A Workspace is a folder root. A normal clone and each linked worktree are
separate Workspaces. Workspaces are
transient: they are what you have open now, discovered by fuzzy-finding
configured source directories rather than kept in a registry.

`Cmd+Q f` opens one: it lists what is open in the Sidebar first, then the
folders your sources find, the repository's branches, and SSH hosts
([docs/window-and-pages.md](docs/window-and-pages.md), "A Workspace being
opened").

### Scratch

Scratch is **today's daily folder** (`~/junk/YYYYMMDD` unless `[scratch] daily`
says another), and an ordinary Workspace with a terminal and Agents like any
other. The Sidebar draws it as a fixed row; `Cmd+Q 0` selects it. At midnight it
becomes the new day's folder, and yesterday's stays open as a row of its own. A
file opened from outside DevHub that no open Workspace contains opens there.
([docs/window-and-pages.md](docs/window-and-pages.md), "Scratch")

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

`open_log` in the command line (`Cmd+Q :`) opens DevHub's log
([docs/state-files.md](docs/state-files.md) says where it is).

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

From one of DevHub's terminals a file opens in the Workspace on screen. From
anywhere else it opens in the open Workspace whose root is its nearest ancestor,
and in [Scratch](#scratch) when none contains it.

`devhub --tell <subcommand>` asks the running app to do what its window does,
through the same code the window uses; `--tell --json` prints data for scripts
and Agents. Every Agent DevHub starts is given `/devhub`, a skill that
teaches it this command. The command's rules, no defaults and nothing it does
taking the window among them, are in [docs/devhub-cli.md](docs/devhub-cli.md).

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

DevHub is configured by files, and **Agents edit them**: every Agent DevHub
starts on this Mac has `/devhub-config`, a skill that lists every key with its
type, default, meaning and an example, and the keys refused by name with where
they moved; `devhub --tell skill --config` prints it for anybody else. It is made
from the settings' own declarations, so it is the whole list; the Settings
window (`Cmd+Q <`) edits the same file.

After an edit, check it with the parser DevHub loads it with:

```sh
devhub --tell settings check                     # settings.toml and editor-settings.toml
devhub --tell settings check --workspace <w>     # …and that Workspace's own files
devhub --tell settings check --file ~/.config/devhub/editor-settings.toml   # one file, by its name, read on DevHub's machine
devhub --tell settings check --file draft.toml --as settings.toml          # a draft, as the file it will be
```

It prints OK, or what DevHub would refuse or not take, and exits non-zero then.

Two files, in `~/.config/devhub/` (or `$XDG_CONFIG_HOME/devhub/`), split by
whose words their keys are:

- `settings.toml`: DevHub's own keys. DevHub reads it and DevHub writes it —
  Settings edits it in place, keeping the comments, grouping and order that are
  in it. A key that is not in it is at its default, and stays out of it: a save
  writes the keys that were changed, and one set back to its default stays, with
  that value. An entry DevHub cannot use (a key it does not know, a value it
  cannot read) is left out, stays in the file as written and stops nothing else
  from being saved; Settings ▸ 詳細 lists each with why, and deletes it.
  `[[agent_profiles]]` is a list with defaults of its own (Codex, Claude,
  Cursor, OpenCode): one written in the file takes their place, so write the
  ones to keep as well (Settings does).
- `editor-settings.toml`: the language servers' settings, by VS Code's
  setting ids as TOML keys (`rust-analyzer.check.command = "clippy"` or
  `[rust-analyzer.check]`; a quoted `"a.b"` is one key and names no
  setting), for every Workspace. It is the person's layer of the settings tree, under each
  Workspace's `.vscode/settings.json` and `.devhub/editor-settings.toml`
  (`docs/language-servers.md`, "The settings tree"). DevHub writes it only
  for a `:set` with `--persist`.

An example of what the first may hold:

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
                            # Every kind but custom has DevHub's
                            # conversation view; custom is a terminal.

[[agent_profiles]]
id = "cursor"
display_name = "Cursor"
kind = "cursor"
# A key never goes in env or args: they are plain text here and on every launch's
# command line, and DevHub starts no profile whose env or args give one. Keep it in
# DevHub's secret store (Settings > シークレット) and name it here by its reference
# (docs/secrets.md, "A key in plain text").
secret_env = { CURSOR_API_KEY = "devhub://local/cursor-api-key" }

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
Agent is started on an Issue; every other trigger is a **Smart Button** on a GUI
Agent's composer, shown while the Agent is at its prompt and the trigger's
condition holds (uncommitted changes, unresolved review comments, failing CI),
and some can be switched on to be sent on their own.

```toml
[agent_actions.ci_failing.fix_ci]   # a built-in: only what you change
button = false                      # not drawn as a Smart Button

[agent_actions.unresolved_review_comments.answer_reviewers]
display_name = "Answer the reviewers"
template = "{{PR_URL}} のレビューコメント {{UNRESOLVED}} 件に対応して。"
```

The triggers, the variables each fills and what ships for it are in
[docs/agent-gui.md](docs/agent-gui.md), "Agent actions and Smart Buttons".

What DevHub remembers between two runs is in files of its own, in its user
data folder ([docs/state-files.md](docs/state-files.md)).

## Development

pnpm at the version `packageManager` in `package.json` pins (`corepack
enable` picks it up), Node from `.nvmrc`, and Go (`cli/go.mod`).

```sh
CI=true pnpm install --frozen-lockfile
pnpm dev             # build apps/desktop and run it
pnpm run check       # format, lint, types, tests
pnpm test:local      # all of CI, locally (Linux too)
```

`pnpm dev` runs under the `dev` profile, so a source build and the packaged
DevHub can be open at the same time, which is what makes developing DevHub
inside DevHub possible. What the tools' build needs, how the checks run and what
a change keeps to is [CONTRIBUTING.md](CONTRIBUTING.md).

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

signed ad hoc, not notarized: a bundle that has travelled needs its quarantine
flag cleared first ([distribution/INSTALL.md](distribution/INSTALL.md)). The build
does not start what it just made: a running DevHub takes over the machine's tmux
socket and its Agents. The check that a bundle which
assembles can also run is `pnpm run smoke`
(`scripts/smoke_packaged_app.py dist/DevHub.app`), which starts the bundle
under a throwaway `smoke` profile, asks it something over its control socket
and opens a folder in it.

What has to be on the machine first: macOS on Apple Silicon, the Xcode command
line tools (`xcode-select --install`), `python3`, Node, pnpm, Go (`cli/go.mod`)
and Docker Desktop, which builds the tools an SSH host is given
([docs/bundled-binaries.md](docs/bundled-binaries.md)). The speech
recogniser's programs (`dist/whisper`) are built by `scripts/build_whisper.py`
when missing — it needs cmake — or left out with `pnpm build -- --without-whisper`.
Its model is not bundled: DevHub downloads it when you turn voice input on and
agree.

DevHub's product identity is stated once, in
[`apps/desktop/product.json`](apps/desktop/product.json); the packaged app's
copy adds the version and the commit
([`scripts/product_metadata.py`](scripts/product_metadata.py)).

DevHub is distributed under the [MIT License](LICENSE).
