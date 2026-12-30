# DevHub's documents

A document here says what is. Why it is so, and what it replaced, is in the
decision records. Where a page and the code disagree the page is wrong:
correct it with the change that made it so.

The app's screen is in Japanese. A page may name a word of it in English,
for what it means; the word itself is in [ui-glossary.md](ui-glossary.md).

## Read first

1. The [README](../README.md): what DevHub is, its parts, the settings file.
2. [window-and-pages.md](window-and-pages.md): the one window, its regions,
   and how main and a page talk. Most changes meet its rules.
3. [process-model.md](process-model.md): what runs in which process, and what
   must never keep a key waiting.
4. [domain.md](domain.md): the rules every type in `model/` follows (ids,
   labels, unions, names), before adding one.
5. [design-language.md](design-language.md) and
   [design/primitives.md](design/primitives.md), before drawing anything;
   [ui-glossary.md](ui-glossary.md) (用語集), before writing a word the person
   reads.
6. The page of the part you are changing, below, and the record of its
   decisions.

## How the product behaves

### Agents

| Document                               | What it says                                                                                         |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [agent-gui.md](agent-gui.md)           | GUI Agents: the host, the conversation, the composer, permissions, each CLI's adapter, Agent actions |
| [orchestrator.md](orchestrator.md)     | The Orchestrator: tasks, the plan, escalations, and the loop that drives them                        |
| [drafts.md](drafts.md)                 | What was typed and not sent: what it is kept for, and what ends it                                   |
| [group-chat.md](group-chat.md)         | A Workspace's Agents and the person in one conversation, answering in turn                           |
| [claude-billing.md](claude-billing.md) | A Claude Agent's two ways to pay, the plan and the API, and when it moves from one to another        |
| [multi-account.md](multi-account.md)   | Several Claude accounts and API keys, one after another                                              |
| [token-manager.md](token-manager.md)   | The window and the command that say who used how many tokens                                         |

### The Editor, the terminal and the browser

| Document                                         | What it says                                                                                   |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| [editor.md](editor.md)                           | The Editor: Monaco with DevHub's own Vim, its windows, files and command line                  |
| [language-servers.md](language-servers.md)       | Language servers in the Editor: which run and where, their settings, how each feature is drawn |
| [extensions.md](extensions.md)                   | Extensions: their parts and hosts, the API, the page, permissions                              |
| [copilot.md](copilot.md)                         | Copilot, an extension: its server, its sign-in, its settings                                   |
| [review.md](review.md)                           | レビュー, the Review extension, as DevHub sees it                                              |
| [terminal-mode.md](terminal-mode.md)             | Terminals: the PTYs DevHub draws, the engine, the painter, selection, links, the Option key    |
| [terminal-permission.md](terminal-permission.md) | What an Agent may do with a terminal, and how the person is asked                              |
| [clipboard.md](clipboard.md)                     | How a copy or a paste anywhere, on a host too, is this Mac's clipboard                         |
| [browser.md](browser.md)                         | The built-in browser: its profiles, its tabs, sign-ins, and what Agents may do in it           |

### Workspaces on other machines, and the phone

| Document                                           | What it says                                                               |
| -------------------------------------------------- | -------------------------------------------------------------------------- |
| [remote-ssh.md](remote-ssh.md)                     | Workspaces on an SSH host: the connection, what is delivered, reconnecting |
| [container-workspaces.md](container-workspaces.md) | A container attached to a Workspace as its toolchain                       |
| [web-ui.md](web-ui.md)                             | DevHub from a phone: what the page shows, signing in, what it may ask      |

### The window, the keys and the settings

| Document                             | What it says                                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| [panes.md](panes.md)                 | A Workspace's one layout: tabs, panes, what goes where, how a split is shared                                      |
| [keybindings.md](keybindings.md)     | The one table of keys, the `Cmd+Q` chords and the command line                                                     |
| [devhub-cli.md](devhub-cli.md)       | The `devhub` command: what `--tell` keeps to, its protocol, how it is delivered                                    |
| [native-picker.md](native-picker.md) | The one picker every "which one?" is asked with                                                                    |
| [page-notices.md](page-notices.md)   | Where DevHub says what is wrong, and who declares it                                                               |
| [page-drops.md](page-drops.md)       | What each page does with what is dragged onto it                                                                   |
| [themes.md](themes.md)               | Colour themes: choosing one, writing one, what is derived from it                                                  |
| [secrets.md](secrets.md)             | Keys and sign-ins: where they are kept, how a setting names one, who is asked, and what a settings file may permit |
| [task-manager.md](task-manager.md)   | The window that says what each Workspace and Agent costs this Mac                                                  |
| [mac-privacy.md](mac-privacy.md)     | What DevHub says when macOS's privacy settings refuse it a file                                                    |

## How it is built

| Document                                   | What it says                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| [window-and-pages.md](window-and-pages.md) | The window as one document: regions, bridges, notices, focus, the title bar; how a Workspace is opened, and Scratch |
| [process-model.md](process-model.md)       | The processes, what crosses between them, and what happens when one dies                                            |
| [rendering-layers.md](rendering-layers.md) | How the terminal's painter puts pixels on the screen, and the rule it is held to                                    |
| [state-files.md](state-files.md)           | The files DevHub keeps for itself: how each is read, set aside and written; the log                                 |
| [bundled-binaries.md](bundled-binaries.md) | Every program DevHub runs: which it carries, how it is built, and the exceptions                                    |
| [ci.md](ci.md)                             | What is checked where: the local stages, the mirror's CI, the nightly build                                         |
| [release-mirror.md](release-mirror.md)     | The public mirror: the daily snapshot and what stops it                                                             |
| [simulated-use.md](simulated-use.md)       | Using an isolated DevHub as a person would, after a big change: method and checklists                               |
| [without-vscode.md](without-vscode.md)     | What stands where VS Code did, and what it left on a machine                                                        |

### How it looks and moves

| Document                                     | What it says                                                                  |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| [design-language.md](design-language.md)     | The design language: tokens, lines, alignment, sizes, states                  |
| [design/primitives.md](design/primitives.md) | Where each primitive is: what to import, or which class to write              |
| [design/book/](design/book/index.html)       | The same in pictures, light and dark: open `index.html` from disk             |
| [motion.md](motion.md)                       | What may move on screen, how, and what must hold still                        |
| [pane-motion.md](pane-motion.md)             | How panes move when their layout changes                                      |
| [ui-glossary.md](ui-glossary.md)             | 画面の用語と文体: the words the UI uses, and which stay English               |
| [design/checklist.md](design/checklist.md)   | Where the app differs from the design language, and what to look at on screen |

## Decision records

Why a page says what it says. A record holds what was decided, in a line or two,
why, what was measured then, what was weighed and rejected, and what it
overturned; how the thing works now is the page's, and the record points at its
section. They are append-only, the oldest first: a record is not rewritten to
match a later change; a later decision is a new record that names the one it
changes, and what it overturned says so in a line. The page itself says what is,
and names a record only for the why. In a record a path without a prefix is
under `apps/desktop/src/`.

| Records                                                            | About                                                               |
| ------------------------------------------------------------------ | ------------------------------------------------------------------- |
| [decisions/agents.md](decisions/agents.md)                         | GUI Agents ([agent-gui.md](agent-gui.md))                           |
| [decisions/orchestrator.md](decisions/orchestrator.md)             | The Orchestrator ([orchestrator.md](orchestrator.md))               |
| [decisions/long-conversations.md](decisions/long-conversations.md) | Why a conversation of any length opens on its end at once           |
| [decisions/layout.md](decisions/layout.md)                         | One layout of panes, DevHub's, and what Agents may do in a terminal |
| [decisions/terminal.md](decisions/terminal.md)                     | The terminals' engine, and control mode as the one way to draw them |
| [decisions/containers.md](decisions/containers.md)                 | Why a container is a toolchain and not a machine                    |
| [decisions/window.md](decisions/window.md)                         | One document per window, and one wait for every surface             |
| [decisions/processes.md](decisions/processes.md)                   | What runs outside main's thread, and what a frame may cost          |
| [decisions/helper-processes.md](decisions/helper-processes.md)     | What happens when a helper process dies                             |
| [decisions/editor.md](decisions/editor.md)                         | What the Editor takes from Vim, and what from a modern editor       |
| [decisions/editor-extensions.md](decisions/editor-extensions.md)   | Extensions, language servers, Copilot                               |
| [decisions/command-line.md](decisions/command-line.md)             | The command line's words, and `--tell`'s                            |
| [decisions/settings.md](decisions/settings.md)                     | A setting is declared once                                          |
| [decisions/settings-reload.md](decisions/settings-reload.md)       | A settings file changed outside DevHub is asked about               |
| [decisions/state-files.md](decisions/state-files.md)               | One store for the files DevHub keeps                                |
| [decisions/secrets.md](decisions/secrets.md)                       | Secrets, sign-ins, and how DevHub tells the person from an Agent    |
| [decisions/remote-ssh.md](decisions/remote-ssh.md)                 | Connections to SSH hosts                                            |
| [decisions/web-ui.md](decisions/web-ui.md)                         | The page for a phone                                                |

## Notes of an investigation

What was looked at before something was built. They say how things were when
they were written.

| Note                                                                   | About                                                       |
| ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| [design/references.md](design/references.md)                           | What the design language takes from published guidelines    |
| [research/issue-workflow-models.md](research/issue-workflow-models.md) | Models of a workflow that fit an Issue's way through DevHub |
