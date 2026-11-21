# Claude billing: the subscription first, then the API key

A Claude Agent in DevHub is one Agent with two backends:

| backend | what runs | billed to |
| --- | --- | --- |
| **CLI** (as always) | the Claude CLI in stream-json `-p` mode, signed in to the plan | the plan's subscription: its 5-hour and weekly windows, then its extra usage if on |
| **Agent SDK** | the public [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk)'s `query()`, with the API key from DevHub's secret store | the linked Claude Console organization, as **Agent SDK usage** |

Anthropic's help article on the plans' monthly API credits says they cover
`claude -p` and the Agent SDK "when you run them yourself with an API key
from your linked Claude Console organization, because that usage is billed
as Agent SDK usage"; runs started by Anthropic's own GitHub Action, IDE
extension or desktop app count as Claude Code. DevHub is a harness the
person runs themselves, with their own key, through the SDK's public API
only. It never sets Claude Code's internal variables or headers
(`CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_AGENT_SDK_VERSION`, `x-app`, …) on any
spawn; what the SDK sets for the Claude Code it starts is the SDK's own
business (`main/agent/internalClaudeEnv.test.ts` holds DevHub to it).

The page shows the same Claude Agent either way — the same row, the same
conversation, its history continuous — with a small **API** tag on its row
and at the top of its conversation while it runs on the SDK.

## Three settings

- **`api_switch`** (default `false`): whether DevHub moves Claude Agents to
  the SDK backend at all. Off, an exhausted subscription behaves as it always
  did: the CLI spends extra usage if the plan has it, or stops at the limit
  (and `[agents] resume_after_limit` goes on after the reset). It is opt-in
  because it spends the Console organization's credits.
- **`api_switch_weekly_percent`** (1–100, default `100`): the weekly window's
  usage at which an Agent moves to the API key. The 5-hour window moves it
  only when exhausted (100). Lower it — say 80 — to keep the rest of the
  week for your own interactive work in Claude's apps and terminal: from 80%
  on, DevHub's Agents run on the API key. They move back, while idle, once
  the weekly reading falls below it again (and the 5-hour below 100). The
  default is 100 because the subscription goes first: below it, DevHub uses
  no credit unless the person asks it to by lowering the point.
- **`api_switch_five_hour`** (`"ask"` | `"auto"` | `"never"`, default
  `"ask"`): what a stop at the **5-hour** limit does. The window is short and
  DevHub already resumes a stopped Agent when it resets
  (`[agents] resume_after_limit`), so by default it asks rather than spends:
  - `ask`: each Agent stopped at that limit carries a banner at the top of
    its conversation, *Claude's 5-hour limit until HH:MM*, with
    **「API で続ける」** (switch every Agent stopped at this limit to the API
    key now, and tell each to go on) and **「待つ」** (leave them for the
    reset). Both are plain buttons: Tab reaches them, Return or Space
    presses them. One notice says it once for all of them. One answer covers
    every session the same limit stopped — the person's Agents and the
    Orchestrator's router, handlers and workers alike; nothing is asked per
    session. Unanswered, the question goes away at the reset and the
    subscription's own resume goes on as before. 「待つ」 is not asked again
    for the same limit.
  - `auto`: switch at once, as the weekly window does.
  - `never`: always wait for the reset.

  A 5-hour window read full while nobody has stopped moves no idle Agent
  under `ask` or `never`. The weekly window at `api_switch_weekly_percent`
  switches by itself whatever this says, and a stop while the week is out
  is the week's.

## The order

The subscription's windows are the scarce resource, and they reset, so they
go first. Once Claude's 5-hour window is full, or the weekly one is at
`api_switch_weekly_percent`:

1. **The API key**, while this month's API spend is below the hard limit
   and `api_before_extra_usage` is on (the default). The monthly credits
   expire unused at the end of each cycle; extra usage costs money.
2. **Extra usage**, while the plan has some left: the CLI spends it by
   itself, with no key.
3. **The API key again**, as the last resort, once extra usage is off or used
   up, still only below the limit.

### The hard monthly limit

`api_monthly_limit_usd` is a **hard limit** on the Console organization's API
spend this month, read with the Admin key (`apiSpend.ts`, `apiAllowance`).
Its default is **0**: DevHub never runs Claude on the API, even with
`api_switch` on and a key registered. Nothing is assumed: set it to what your
plan's monthly API credits (a Max plan's $100, say) or your budget allow.

The API backend is chosen (the weekly switch, a 5-hour stop on `auto`,
「API で続ける」 on `ask`, new sessions) only while the spend is **known and
below** the limit (`billingChoice`, `main/agent/claudeBilling.ts`):

- **Limit 0**: never. Settings and the Usage widget say *API: off (monthly
  limit $0)*.
- **Spend unknown** — no Admin key, or the cost report refused or failed —
  with a limit above 0: never, since a hard limit cannot be kept without the
  spend. DevHub does not fall back to an estimate of its own requests. The
  widget says *API: Unknown (Register Admin Key) — not used*, or the reason
  (*Admin key refused*, *cost report failed*, …).
- **Spend at the limit**: nothing switches to the API any more, Agents on it
  go back to the subscription (the CLI, same session) at their next idle
  point, a restart of an Agent recorded on API starts on the CLI, and one
  notice says why, once, until the limit allows the API again.

The spend is the cost report's, read at most every 15 minutes and hours
behind, so a month can end a little past the limit.

### What is detectable

- **A window at its switch point**, from the usage reader (`get_usage`: the
  5-hour window at 100%, the weekly at `api_switch_weekly_percent`, with its
  reset; `main/shell/usageReaders.ts`, `windowsAtSwitch`). An idle
  Claude Agent on this Mac is moved to the SDK before its next turn, and new
  Claude sessions start on it.
- **A limit stop**, the CLI's word that a turn was cut short at the limit
  (`limitStop`: extra usage off, used up, or not covering the turn). That
  Agent is moved to the SDK and sent `[agents] resume_after_limit_message`
  so it goes on — at once when the week is out, and as
  `api_switch_five_hour` says for the 5-hour limit (asked, by default). A
  stop moves it whatever the credit estimate says: there is nothing else to
  go on with.
- **Not detectable:** the moment extra usage starts. The CLI says nothing
  before it spends extra usage, so a turn already running when its window
  fills goes on on extra usage (if on) until it ends; DevHub moves the Agent
  at the end of that turn. A window the usage reader has not read yet is
  noticed at its next reading.

## Switching

Every switch happens **between turns**, and is a restart of the Agent's host
on its session — the same restart a rewind, Restart session or a wake from
sleep is:

- **To the API.** The Agent is recorded as on the API (`claude-backend.json`,
  across DevHub's restarts), and its host starts the SDK backend in its
  CLI's place with the CLI's whole argv, `--resume <the session>` included.
  After a limit stop it is told to go on.
- **Back to the subscription.** Once the subscription is back — the reset the
  window or the stop named has passed (plus 30 s), or the usage reader reads
  every Claude window below its switch point after the switch
  (`windowsBelowSwitch`) — each Agent on the API is
  restarted on the CLI on its session, **only while it is idle**. Turning
  `api_switch` off, or naming no key, brings them back the same way.
- One notice and one log line (`[claude-billing] …`) per switch.

Both backends are Claude Code on the same session file in
`~/.claude/projects`, so the conversation goes on where it was. This is
tested offline, for real (`sdkResume.realCli.test.ts`): the SDK's bundled
Claude Code resumes a session file through `query({ resume })`, and Claude
Code in `-p` stream-json mode then resumes the same file with what the SDK
appended, each running a local command that needs no model. A model turn
across the two needs a real key and has not been run in DevHub's tests.

**Tiers.** With `api_switch` on and a key named, Claude's windows and limit
stops do not make a Claude profile unusable to `[orchestrator.tiers]`
(`viaApi`, `tierUsability.ts`): its sessions switch like any other. No extra
profile is needed.

## The SDK backend

`main/agent/conversation/claude/sdkBridge.ts`, started by the host as
`<DevHub's Electron, as Node> sdkBridgeMain.js --devhub-api-key <where> --devhub-cli <claude> --devhub-fallback <file> --
<the CLI's argv>` (`sdkBackend.ts`). It drives one session through `query()`
and speaks the very stream-json the Claude adapter reads, so the
conversation, its journal, its replay after a restart of DevHub and its view
are the CLI's:

- **Out**: every `SDKMessage` is printed as a line — they are the CLI's
  stream-json messages, so turns, tool calls, `result` (the end of a turn),
  usage and `rate_limit_event` are read as from the CLI.
- **In**: DevHub's `user` lines are the streaming input; its control
  requests are the query's methods — `initialize` →
  `initializationResult()`, `interrupt` → `interrupt()`, `set_model` →
  `setModel()`, `set_permission_mode` → `setPermissionMode()`, `stop_task` →
  `stopTask()`, `background_tasks` → `backgroundTasks()`, the MCP panel's →
  `mcpServerStatus()`, `reconnectMcpServer()`, `toggleMcpServer()`. Effort is
  `/effort`, sent as a message, as on the CLI.
- **Permissions**: `canUseTool` is asked as the CLI's `can_use_tool`, in
  DevHub's permission UI, and the answer goes back as the SDK's
  `PermissionResult`; MCP elicitations the same way (`onElicitation`).
- **The argv** becomes the SDK's options (`sdkOptions.ts`): `resume`,
  `resumeSessionAt` (rewind), `forkSession`, `model`, `effort`,
  `permissionMode`, `additionalDirectories` (the `/devhub` skill's folder
  among them), `settings`, `plugins`, Claude Code's own system prompt with
  DevHub's instructions appended; the rest as `extraArgs`.
- **The environment**: the Agent's own — `PATH` with the `devhub` command,
  `DEVHUB_ORIGIN`, `DEVHUB_CONTEXT`, its shell — as the SDK's `env` option,
  with the key as `ANTHROPIC_API_KEY`, and without any inherited Claude Code
  identity or other credential (`NOT_PASSED_ON`).

The executable is the SDK's own bundled Claude Code
([bundled-binaries.md](bundled-binaries.md)).

### What the SDK backend does not do

While an Agent is on the SDK:

- **Continue in terminal** is refused, and its button disabled with why:
  Claude Code's terminal runs on the subscription, which is out. It is
  offered again once the Agent is back on the CLI.
- **Agents on an SSH host** are never moved: the SDK backend runs DevHub's
  Electron and the SDK's executable, which only this Mac has. They stay on
  the subscription (extra usage, then a limit stop).
- **A control request with no SDK method** is refused with "… is not
  available while this Agent runs on the API key"; every one DevHub sends
  today has one.
- **The Claude Code version** is the SDK's, not the person's `claude`: a
  feature newer than the SDK's bundled Claude Code waits for an SDK update.

## Where the key is

Never in `settings.toml`, the dotfiles, DevHub's state, a log, the IPC
snapshot, an argv or the journal. The settings name the secret; the SDK
backend's argv says only where it is (`keychain devhub.<name>`, `file
<path>` or `env <NAME>`), and the bridge reads it once — `/usr/bin/security
find-generic-password`, the 0600 file, or the variable — into the SDK's
`env` option only.

**No key, no switch.** Main checks that the key can be read before it ever
chooses the SDK backend (`KeyProbe` in `main/agent/apiKeySource.ts`): the
Keychain item's attributes (`security find-generic-password` without `-w`,
so no prompt and no key), the 0600 file, or the variable; the answer is kept
30 s and never holds the key. With none readable, every choice — the weekly
switch point, a 5-hour stop on `auto`, new sessions, a restart of an Agent
recorded on API — stays on the subscription (its resume at the reset, or
extra usage), and **one** notice says so with how to add the key
(`pbpaste | devhub --tell secrets set anthropic-api-key`), not again until a
key can be read. On `ask`, 「API で続ける」 is not offered; the question says no
key is registered and how to add one. Settings and `devhub --tell usage` say
whether the key is registered: yes or no.

If the bridge still cannot read the key at its launch (a race, a Keychain
prompt denied or cancelled), it does not exit: it runs the Claude CLI in its
place, on the same argv and so the same session (`--devhub-cli`), and writes
an empty file (`--devhub-fallback`, `claude-backend-fallback/<agent>` in the
user data) that main reads next round: the Agent's record goes, and the same
one notice is raised. An Agent is never left exited by billing.

```toml
[claude]
api_switch = true                        # off by default
api_switch_weekly_percent = 80           # default 100: only an exhausted week
api_switch_five_hour = "ask"             # the default; "auto" | "never"
api_key_secret = "anthropic-api-key"     # or api_key_env = "DEVHUB_ANTHROPIC_API_KEY"
api_before_extra_usage = true            # the default
admin_key_secret = "anthropic-admin-key" # needed: the Console spend the limit is kept on
api_monthly_limit_usd = 50               # hard limit; default 0 = never use the API
```

Put the keys in DevHub's secret store once, piped in (never on the command
line, never printed):

```sh
devhub --tell secrets set anthropic-api-key < api-key.txt
devhub --tell secrets set anthropic-api-key   # elsewhere: paste, Enter, Ctrl-D
pbpaste | devhub --tell secrets set anthropic-admin-key   # macOS
devhub --tell secrets list                                # names only
devhub --tell secrets delete anthropic-admin-key
```

The store (`main/secrets/secretStore.ts`) is the login Keychain on macOS
(service `devhub.<name>`, account `devhub`, written through `security -i` with
the value hex-encoded on its stdin), and elsewhere one file per secret in
`secrets/` in the directory of DevHub's state file, the directory 0700 and
each file 0600; a file others can read is refused. Only the person runs
`secrets`: an Agent's `devhub` is refused. `api_key_env` must be in the
environment DevHub is started with, and may not be `ANTHROPIC_API_KEY`
itself.

**Renamed:** `[claude] api_fallback` is gone (with the launch shell that put
the key in the CLI's environment, and its `billing` file): it is
`api_switch` now, and a settings file that still says `api_fallback` is
refused as an unknown key. `api-billing.json` is `claude-backend.json`.

## Extra usage

DevHub's usage reader asks the CLI for `get_usage`, which also carries the
plan's extra usage: `is_enabled`, `monthly_limit`, `used_credits`,
`utilization`, `currency`, amounts in cents (`decodeUsage`), Anthropic's
figures for every use of the plan. Extra usage **remains** while it is
enabled and under its monthly limit, if one is set (`extraUsageRemains`).
The Task Manager shows **Extra usage this month**
([task-manager.md](task-manager.md#extra-usage-this-month)), and `devhub
--tell usage` adds it to Claude's line.

## Console API spend

Anthropic offers no API for the Console's credit balance. It offers the
organization's cost: the Usage and Cost Analytics API (`GET
/v1/organizations/analytics/cost`) and the legacy cost report (`GET
/v1/organizations/cost_report`), with an Admin API key. With
`admin_key_secret` (or `admin_key_env`) the Task Manager shows **Console API
spend this month** — every key of the organization — and the limit less it
([task-manager.md](task-manager.md#console-api-this-month)): the figure the
hard limit above is kept on.

### In the Usage widget

The Sidebar's Usage widget (bottom left, `UsageLimits.tsx`) has an API line
in the Claude section, from the same reading (`main/agent/apiUsageLine.ts`;
no polling of its own):

| State | Line |
| --- | --- |
| No API key registered | `API: Unavailable` |
| Limit $0 | `API: off (monthly limit $0)` |
| Spend known | `API $23.40 / $100 (今月)`, `— limit reached` at the limit |
| No Admin key | `API: Unknown (Register Admin Key) — not used` |
| Refused or failed | `API: Unknown (Admin key refused) — not used`, … |

*Unavailable* and *Register Admin Key* are buttons (click, Enter or Space):
a small popover shows the command that registers the key — on macOS
`pbpaste | devhub --tell secrets set <api_key_secret>` (or
`anthropic-admin-key`), elsewhere the same without `pbpaste`, read from
stdin (paste, Enter, Ctrl-D) — with a Copy button, where in the Console the
key is made, and a link here. The line never carries a key.

## Getting the keys

There is no OAuth or CLI path that hands a third-party app such as DevHub an
API key. Claude Code's own Console login creates one, but that flow is
internal to Claude Code and DevHub does not reuse it. The person makes the
keys in the Claude Console:

1. On claude.ai, **Settings > Billing > API credits**: link a Console
   organization to the plan, so the monthly credits land there.
2. **API key** (`api_key_secret`): Console > Settings > **API keys**
   (platform.claude.com/settings/keys), in that linked organization.
3. **Admin key** (`admin_key_secret`, only for the Console spend figure):
   Console > Settings > **Admin keys**; it needs the Admin role.
4. Store them: `pbpaste | devhub --tell secrets set anthropic-api-key`
   (and `anthropic-admin-key`). The value is read from stdin and never
   echoed.
