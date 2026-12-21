# What Agents may do with a Workspace's terminals

One **terminal access** per Workspace says what anyone but the person — an
Agent, a `devhub` run outside DevHub — may write to its terminals, and the
one fact the pane gate reads (`PaneService.mayAct`,
`main/pane/paneService.ts`). `model/terminalModes.ts` holds the three, their
words and what each does; the status bar, the phone's sheet, Settings,
`devhub --tell terminal-access`, `pane list` and the Agents' refusal say
them from it.

| Access          | Agents may                                                                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Off**         | write nothing: no text, no key, no command, no new terminal given a command. Refused at once, nobody asked; no grant and no answer lets it                                                                         |
| **Text only**   | type text and press keys that only edit or move; anything that runs (Return, a control or Alt key, a function key, a paste with a newline, `term run`, `pane split\|tab new -- CMD`) asks the person first (below) |
| **Full access** | type and run without asking, Return included                                                                                                                                                                       |

Arranging, stopping and closing panes is apart from it: an Agent does those
in its own panes and in those the person let it have, and asks in the
others (`docs/decisions/layout.md`, "Who may do what").

**Text only is the default** (`[terminal] agent_access = "text"`): it is
what DevHub did before there was a choice (statiolake/project-items#272's
gate), so nothing an Agent did stops working, and nothing runs without the
person's word. Off would break every Agent that uses a terminal; Full access
gives up the guard #272 added after an Agent's `term run` ran a command
nobody had allowed. A Workspace starts with the setting's value — a new one,
and every one whenever DevHub starts — and the person changes its own for
this run.

## Text only: the question

Running something asks the person in the window: 許可 (今回だけ), 許可
(このペーンはこの相手に任せる) or 拒否. The CLI lists the question (`pane
asks`) and answers it (`pane answer <id> once|pane|deny`); only the person
answers. No answer within 90 seconds, the question closed, or the asking
command gone, is no. A pane the person handed over — `pane share`, or
「このペーン」 to the question — runs without asking for that caller. A
switch to Off while the question waits makes its answer too late: nothing
runs.

**Why per Workspace, not per Agent** (as the browser's grants are,
`docs/browser.md`, "What an Agent may do"): the gate guards writes from
anyone but the person, an Agent or a `devhub` run outside DevHub, which
has no Agent to hold a grant; and the three are one ladder (typing, then
running), not independent checks.

## Where it is changed

- **The status bar**: Full access · Text only · Off, with the terminal's
  glyph, while a terminal of the Workspace has the keys (not a browser's
  or a conversation's: each switch stands where its surface has the keys);
  in the browser's order, the most an Agent may do first; on the phone, in the status sheet (a swipe up
  from the foot, or its handle).
- **The command line** (no default key), for the current Workspace:
  `toggle_terminal_agents` (Off, or on again at `[terminal] agent_access`,
  Text only when that is Off too)
  and `terminal_access_full` / `_text` / `_off`, which the status bar's
  choices run as the line does (the phone's sheet sets its page's
  Workspace directly: a command names no Workspace).
- **`devhub --tell terminal-access [full|text|off] [--workspace W]`**: the
  person's only (an Agent is refused it); no word says it.
- **Settings** (ターミナル → エージェント) and `[terminal] agent_access`: what
  each Workspace starts with.

`pane list` says the access on its first line, for an Agent to read before
it tries. The person is never held to it: they type and run anything.
