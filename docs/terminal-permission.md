# What Agents may do with a terminal

Each **terminal** carries what anyone but the person — an Agent, a `devhub`
run outside DevHub — may do with it, as **grants** of the one grant list
(`model/grants.ts`, the group ターミナル): the list, words, store,
status item and Settings group an Agent's browser grants use
(`docs/browser.md`, "What an Agent may do"), with the terminal as the
holder. What each grant lets
through is one rule, `terminalVerdict` in `model/terminalAccess.ts`, which
the pane gate reads (`PaneRights`, `main/pane/paneRights.ts`); the
status bar, Settings, `pane access`, `pane list` and the refusals say the
grants from the list.

| Grant                          | Anyone but the person may                                                                                                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **画面を読む** (`read`)        | read what the terminal shows: `term capture`, `term wait` (which returns what it matched and watches the screen)                                                                                                   |
| **文字を打つ** (`type`)        | type text and press keys that only edit or move; anything that runs (Return, a control or Alt key, a function key, a paste with a newline, `term run`, `pane split\|tab new -- CMD`) asks the person first (below) |
| **確かめずに実行する** (`run`) | type and run without the question, Return included                                                                                                                                                                 |

They are independent checks, not a ladder:

- **Without 文字を打つ nothing is written**: no text, no key, no command.
  Refused at once, nobody asked; no answer and no pane let to the caller
  lets it, its own pane included. 確かめずに実行する only takes the
  question away, so alone it lets nothing through.
- **Without 画面を読む the screen is not read**, so what the terminal
  prints (a token, an `env`) does not reach an Agent's model. A caller
  still reads its own panes and those the person let it have (`pane
share`, 「このペーン」): their output is what it ran or was handed. A
  `term wait` looks again each time, so the grant taken away ends it.
- 文字を打つ without 画面を読む is a terminal an Agent writes to and
  cannot look at; 画面を読む alone, one it looks at and writes nothing to.

An answer is for what the question named. With another program in front of
the terminal by the time it comes (Return for a shell, a signal, a forced
close), or another tab or pane where a tab as one was asked about (`pane
broadcast`, `equalize`, `tab join`, a move to a tab by its number), nothing
is done and the caller is told what changed.

`pane list` and `pane access` (with no flag) are never refused: they show
the tree (each pane's command, title and folder, not its screen) and each
terminal's grants, for an Agent to read before it tries. Like the rest of
the gate, this guards against a mistake, not an adversary: the processes
an Agent runs can still reach the terminals by other means.

**The person is never held to them**: they type and run anything.

## Whose a pane is

Arranging, stopping and closing panes is apart from the grants
(`PaneRights`). DevHub keeps who opened each pane, an Agent or a program
DevHub did not start, over a restart (`main/pane/owners.ts`); one with no
record is the person's. Anyone but the person does those in a pane of its own
and in one the person let it have (`pane share`, or 「このペーン」 to a
question), and in any other is asked about: a signal, closing, moving, sizing
or zooming it, equalizing a tab that holds one.

An Agent's pane is also the Agent's that started it (`parent`), and, while it
is under the orchestrator's management, the orchestrator's and its forks'
(`AppModel.agentIsOf`). What a command does to an Agent in the person's place
goes by the same: its own at once, any other's when the person says so
(`cli/tell/othersAgents.ts`). Those are the commands that end it (`agent stop`,
`agent restart`, `agent resume` over a broken row, `workspace close`), take it
over (`agent manage`, `task bind`), steer it (`agent interrupt`, `agent goal`,
`agent loop`) or speak for the person (`agent answer`). What an Agent says to
another under its own name (`agent send`, `agent ask`) is not asked about here.

The question names an Agent as the Sidebar does. A request whose `DEVHUB_ORIGIN`
names an Agent DevHub does not have stays guarded as an Agent, and is said once,
as a notice naming the id.

## What a terminal starts with, and how long a change lasts

Every terminal starts at `[terminal] agent_access`, a list of the grants
like `[browser] agent_access`:

```toml
[terminal]
agent_access = ["read", "type"]  # the default
```

With the default an Agent reads and types, and nothing runs without the
person's word. `[]` keeps
Agents out of every terminal the person has not opened to them;
`["read", "type", "run"]` gives up the question. Every terminal follows
the setting as it is now, so a change reaches the open ones at once. A
grant the person checks or unchecks on a terminal is that pane's alone,
over the setting, for this run: it is kept nowhere, and the pane's other
grants still follow the setting. The card says of each grant whose word it
is (設定から, ここで許可, ここで外した), `pane access` says which were set
on the terminal, and 「すべて設定に戻す」 under the card's checks, or `pane
access <pane> --settings`, puts them all back to the setting. That can give
what was taken there, so it is the person's as giving is.

The choice ends with the terminal, whichever way it ends: its pane closed
(from the window or by a command), its program ended, its server lost,
its Workspace closed. A terminal that comes later, or one that comes back
(a session left running on a host whose Workspace is opened again),
starts from the setting. A terminal under an Editor window has not ended
and keeps its choice.

A terminal that is not made yet (`term run`, `pane split|tab new -- CMD`)
is judged by what it would start with: refused without 文字を打つ, run
unasked with 確かめずに実行する, asked otherwise. A terminal with no
command is made whatever the default.

A key that is there and cannot be read, a `[terminal]` that is not a table and
a settings file that does not read when DevHub starts give **no grants**, not
the default (`docs/secrets.md`, "What the settings permit").

## The question

Without 確かめずに実行する, running something asks the person in the
window: 今回だけ許可, この相手にはこのペーンをいつも許可 or 拒否. The
CLI lists the question (`pane asks`) and answers it (`pane answer <id>
once|pane|deny`): only the person allows, from the window or a terminal that
only they have used (`docs/secrets.md`, "What only you give"), and any
caller but an Agent may refuse. Closing the question is their
no. With no answer within 90 seconds, or the asking command gone, nothing
runs either, and the Agent is told that nobody answered, not that the
person refused. A pane the person
handed over — `pane share`, or 「このペーン」 to the question — runs
without asking for that caller. 文字を打つ taken away while the question
waits makes its answer too late: nothing runs.

## Where it is seen and changed

- **The terminal's page**: one item on the right of the status bar, the
  terminal's glyph with 許可 and how many grants are on (`許可 2`), or
  `許可なし`; which are on is its tooltip. Its card is the checked rows of
  an Agent's grants (`CheckMenu`): one press checks or unchecks one grant
  of that terminal, and the menu stays open. The item and the card are
  the Agent's (`docs/browser.md`, "Where they are changed"): as short and
  as bounded.
- **`pane access [<pane>] [--read on|off] [--type on|off] [--run
on|off]`**, a line of the `pane` command: with no flag it says the
  pane's grants, to anyone; with one it sets them, the person's only (an
  Agent is refused, with the words to ask the person in). The status
  item runs it for its pane; the command line, for the pane with the
  keys; `devhub --tell pane access …`, from a terminal of DevHub's that
  only the person has used, or from any shell to turn one off.
- **Settings**, General, 「エージェントの許可の既定」: the three grants
  beside the Agents', marked （ターミナル）, and `[terminal] agent_access`:
  what each terminal starts with.
- **`pane list`** says each terminal's grants on its row (`許可: 読む・入力`)
  and the default on its first line; its data has `agentAccess` per pane
  and `defaultAgentAccess`.

The phone has no page of a terminal, so it shows and sets none.

## What an Agent is told

A refusal for want of a grant names the terminal, the grant, what was not
done, that the grants are that terminal's and the person's to set, the
words to pass on with where the person checks it (the terminal's status
item, the command line's `pane access`), that it asks once and neither
retries nor reaches the terminal another way, and what to do when nobody
can be asked (`terminalGrantRefusal`). A new terminal's names the setting
(`newTerminalRefusal`). Every refusal for want of a grant, an Agent's
(the browser, logins, secrets, SSH) or a terminal's, says these in this
order: one function builds them (`grantRefusal`, `model/grants.ts`).
