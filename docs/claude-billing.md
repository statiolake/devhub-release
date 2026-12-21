# Claude billing: the subscription first, then the API key

A Claude Agent in DevHub is one Agent with two backends:

| backend             | what runs                                                                                                                                   | billed to                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **CLI** (as always) | the Claude CLI in stream-json `-p` mode, signed in to the plan                                                                              | the plan's subscription: its 5-hour and weekly windows, then its extra usage if on |
| **Agent SDK**       | the public [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk)'s `query()`, with the API key its settings name | the linked Claude Console organization, as **Agent SDK usage**                     |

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
and its conversation's page notice while it runs on the SDK (said as
DevHub's notice naming the Agent, a toast once and then in the notification
history while it holds, `page-notices.md`; `apiBillingNotice` in
`shell/agents/conversationNotices.ts`).

## The API tag and notice

The tag and the notice say one fact: **this Agent's session is billed to an
API key**. One place decides it (`apiBillingOf`,
`main/agent/claudeBilling.ts`), from main's snapshot projection, and the page
draws it as long as the snapshot says it — level-triggered, not a turn's or
a stream's flag, so it stays between turns, while idle, and across a restart
of DevHub. Two ways put a session there:

- **`api_switch`** (`billingVia: "api_switch"`): DevHub put the Agent on the
  Agent SDK backend while the subscription is out. The record is
  `claude-backend.json`, kept across a restart; it goes when the Agent is
  switched back (or starts on the CLI after all: no key readable, the
  monthly limit, the bridge's fallback). The notice reads _On the API key until
  Claude's subscription resets_.
- **The profile** (`billingVia: "profile"`): a Claude profile hands its CLI
  a key, `secret_env = { ANTHROPIC_API_KEY = "<reference>" }` (or
  `ANTHROPIC_AUTH_TOKEN`, a gateway's token) in `[[agent_profiles]]`. Claude
  Code in `-p` mode bills that key on every turn. It is read off the profile
  the Agent was launched with (its copy, kept from the launch), by the
  variable's **name** only: the value, and which secret holds it, never
  reach the snapshot. The notice reads _On the API key its profile gives it_.

Both say so on the Sidebar row's tag too. Only the switch disables _Continue
in terminal_ (the subscription is out); a profile's key goes with the
profile to the terminal.

Not seen, because DevHub's launch does not say it: a key Claude Code finds by
itself (an `apiKeyHelper` in its settings, a key in the environment DevHub
was started with) and a Codex signed in with an API key.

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
  - `ask`: each Agent stopped at that limit carries a page notice on its
    conversation (`apiAskNotice`), _Claude's 5-hour limit until HH:MM_, with
    **「API で続ける」** (switch every Agent stopped at this limit to the API
    key now, and tell each to go on) and **「待つ」** (leave them for the
    reset). Both are plain buttons: Tab reaches them, Return or Space
    presses them. One notice says it once for all of them. One answer covers
    every session the same limit stopped — the person's Agents and the
    Orchestrator's main leader, leader turns and members alike; nothing is asked per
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

1. **The API key**, while DevHub's tracked API spend is below the hard limit
   and `api_before_extra_usage` is on (the default). The monthly credits
   expire unused at the end of each cycle; extra usage costs money.
2. **Extra usage**, while the plan has some left: the CLI spends it by
   itself, with no key.
3. **The API key again**, as the last resort, once extra usage is off or used
   up, still only below the limit.

### The hard monthly limit

`api_monthly_limit_usd` is a **hard limit** on **DevHub's tracked API spend**
this month (`apiSpend.ts`, `apiAllowance`): the requests DevHub's own Claude
Agents ran on the API (Agent SDK) backend, priced at list price
(`model/tokenPrices.ts`). It counts **only DevHub's own use of the key**:
anything else using the same key or organization is not counted, so leave
room for it in the limit.

Which requests those are is kept in `api-periods.json` (`claudeBilling.ts`):
each stretch of time an Agent ran on API, with the **Claude session** it ran
then (its machine and session id). A Claude request in the transcripts counts
when its session has a period covering its time (`billedAt`,
`apiBilledTotals`) — whether its Agent is still open, closed, or ever shown
in the Task Manager. The session enters the period from the Agents' round,
which reads each GUI Agent's session from its conversation: a period opens
with the session its Agent was last seen running, a new session's period gets
it at the next round (from the period's start), and a different session seen
while a period is open (a `/clear`, say) closes it and opens the next on the
new one. A closed Agent's open period ends when it goes. A period without a
session — one written before periods carried it — bills nothing.

The transcripts are read for the sum itself: each time the spend is summed
(at most every 30 seconds, `ApiSpend`), the figure comes from what is read so
far and a new reading starts, so new requests show within about a minute
without the Task Manager open. The Task Manager's **API** total is the same
sum over the same periods. A folder a reading fails on says so with its
source in the Task Manager, as before.

The month is the **calendar month in UTC** (`startOfMonthUtc`): the Console
bills API usage by calendar month, and the plan's billing cycle is not
something DevHub can read.

Its default is **0**: DevHub never runs Claude on the API, even with
`api_switch` on and a key registered. Nothing is assumed: set it to what your
plan's monthly API credits (a Max plan's $100, say) or your budget allow.

The API backend is chosen (the weekly switch, a 5-hour stop on `auto`,
「API で続ける」 on `ask`, new sessions, and the Orchestrator's purpose choice and a member's `profile list` reading by
`apiUsable`) only while `api_switch` is on, the API key can be read, the limit
is above 0 and the tracked spend is **below** it (`billingChoice`,
`main/agent/claudeBilling.ts`):

- **Limit 0**: never. Settings and the Usage popup say _limit reached ·
  monthly limit $0_.
- **Tracked spend at the limit**: nothing switches to the API any more,
  Agents on it go back to the subscription (the CLI, same session) at their
  next idle point, a restart of an Agent recorded on API starts on the CLI,
  and one notice says why, once, until the limit allows the API again.

The Admin API (the organization's cost report) is not used: many
organizations cannot use it (it answers 403 or 404), and it lands hours late.

### No credit left

When a request on the API is refused because the organization has no credit
left — a 400 `invalid_request_error` saying _Your credit balance is too low to
access the Anthropic API…_ (Claude Code: _Credit balance too low · Add
funds: …_) — the adapter writes one fixed notice (`creditRefusal`,
`CREDIT_EXHAUSTED_NOTICE`), the round reads it (`creditStop`), and the API is
**unusable**: the allowance says no, Agents on it go back to the subscription
when idle, no new session starts on it, the Orchestrator's `apiUsable` is
false, and one notice says why. The Usage popup's API bar is full, solid red:
_credit exhausted · API refused_.

It clears (`ApiSpend.current`) when the month rolls over, when a request on
the API succeeds again (the tracked spend rises), after **6 hours**
(`CREDIT_RECHECK_MS`: the API is tried once more, and a refusal sets it
again), or at once on `devhub --tell secrets set|delete`. A restart of
DevHub also starts without it.

### After `secrets set`

`devhub --tell secrets set|delete` tells the app at once: the key probe
forgets its answer, "no credit left" is re-checked, and the Usage popup and
Settings' _Registered_ redraw, and a value kept by
`[secrets] remember_until_quit` is dropped. A key added or removed by hand (the Keychain,
the file) is seen within the probe's 30 seconds: the probe is asked every 30
seconds while `api_switch` is on, and a changed answer redraws.

### What is detectable

- **A window at its switch point**, from the usage reader (`get_usage`: the
  5-hour window at 100%, the weekly at `api_switch_weekly_percent`, with its
  reset; `main/shell/usageReaders.ts`, `windowsAtSwitch`). Only the
  account's own windows count, each when the plan has it — a plan without
  a 5-hour limit (Ultra) goes by its week alone; a per-model week (_7-day
  Opus_) full stops only that model, and is shown, not switched on. An idle
  Claude Agent on this Mac is moved to the SDK before its next turn, and new
  Claude sessions start on it.
- **A limit stop**, the CLI's word that a turn was cut short at the limit
  (`limitStop`: extra usage off, used up, or not covering the turn). That
  Agent is moved to the SDK and sent `[agents] resume_after_limit_message`
  so it goes on — at once when the week is out, and as
  `api_switch_five_hour` says for the 5-hour limit (asked, by default). A
  stop moves it whatever the tracked spend says: there is nothing else to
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
  window or the stop named has passed (plus 30 s), or, for a switch a window
  made (or a stop that named no reset), the usage reader reads every Claude
  window below its switch point after the switch (`windowsBelowSwitch`) —
  each Agent on the API is restarted on the CLI on its session, **only while
  it is idle**. Turning `api_switch` off, or naming no key, brings them back
  the same way.
- **A stop's switch lasts until that stop's reset.** The record says a stop
  put it there (`stop`), and the reader's account windows are not read
  against it: they do not show every window that stops a turn (a per-model
  week, _7-day Opus_). Read so, an Agent a per-model week stopped was taken
  back while idle, stopped again at its next turn and switched again — on
  the API only while a turn ran, its tag and notice coming and going with
  each turn.
- One notice and one log line (`[claude-billing] …`) per switch.

Both backends are Claude Code on the same session file in
`~/.claude/projects`, so the conversation goes on where it was. This is
tested offline, for real (`sdkResume.realCli.test.ts`): the SDK's bundled
Claude Code resumes a session file through `query({ resume })`, and Claude
Code in `-p` stream-json mode then resumes the same file with what the SDK
appended, each running a local command that needs no model. A model turn
across the two needs a real key and has not been run in DevHub's tests.

**Purposes.** For `[orchestrator.purposes]` (DevHub's own launches) the
order above runs across the purpose's profiles, subscriptions first: every
profile of the chain (the screener's fallback included) is tried on its own
plan before any paid route, so a Claude purpose session whose plan is out
starts on, say, Codex's subscription rather than on the API key. A member's
profile is the leader's choice: `profile list` shows each plan's share left,
and a Claude profile usable through a paid route reads `member: yes`. Only when every plan is out does a Claude profile count
as usable through the API key (`api_switch` on, a key readable, below the
hard limit) or extra usage, in this order — the API first unless
`api_before_extra_usage` is off (`purposeUsability.ts`, Purposes in
[orchestrator.md](orchestrator.md)). The Orchestrator row's tooltip then
says `via API` or `extra usage`. The person's own Claude Agents, which have
no alternative profile, keep the order above unchanged. No extra profile is
needed.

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
snapshot, an argv or the journal. `[claude] api_keys` names each key by a
secret reference ([secrets.md](secrets.md)); main resolves the key at the SDK
backend's start, writes it to a delivery file of its own (0600, in
`~/.devhub/secrets/`, `placeSecret`), and the backend's argv says only that
file's path (`--devhub-api-key file <path>`). The bridge reads the file once,
deletes it, and puts the key in the SDK's `env` option only. DevHub does not
read an API key from its own environment.

**No key, no switch.** Main checks that the key can be read before it ever
chooses the SDK backend (`KeyProbe` in `main/agent/apiKeySource.ts`): whether
the store holds the reference (on macOS the Keychain item's attributes,
`security find-generic-password` without `-w`, so no prompt and no key;
elsewhere the 0600 file); the answer is kept 30 s and never holds the key.
With none readable, every choice — the weekly switch point, a 5-hour stop on
`auto`, new sessions, a restart of an Agent recorded on API — stays on the
subscription (its resume at the reset, or extra usage), and **one** notice
says so with how to add the key
(`pbpaste | devhub --tell secrets set devhub://local/anthropic-api-key`), not
again until a key can be read. On `ask`, 「API で続ける」 is not offered; the
question says no key is registered and how to add one. Settings and
`devhub --tell usage` say whether the key is registered: yes or no. An
`op://` reference is not asked of 1Password ahead (that would prompt): it
counts as readable until reading it fails in this run, and is then not
readable until the settings change; the notice says what to check in
1Password, and DevHub's log line of that start has 1Password's reason
(`docs/secrets.md`, "1Password").

If main cannot read the key at the backend's start (a race, a Keychain
prompt denied), the Agent starts on the CLI instead and the same one notice
is raised. If the bridge still cannot read its file at its launch, it does
not exit: it runs the Claude CLI in its place, on the same argv and so the
same session (`--devhub-cli`), and writes an empty file
(`--devhub-fallback`, `claude-backend-fallback/<agent>` in the user data)
that main reads next round: the Agent's record goes, and the same one notice
is raised. An Agent is never left exited by billing.

```toml
[claude]
api_switch = true                        # off by default
api_switch_weekly_percent = 80           # default 100: only an exhausted week
api_switch_five_hour = "ask"             # the default; "auto" | "never"
api_keys = ["devhub://local/anthropic-api-key"]
api_before_extra_usage = true            # the default
api_monthly_limit_usd = 50               # hard limit; default 0 = never use the API
```

Several keys, used one after another when one has no credit left: list
several references in `api_keys` ([multi-account.md](multi-account.md)).
Several Claude subscriptions before the API key: `[claude] accounts`
(same page).

Put the key in DevHub's store once, piped in (never on the command line,
never printed):

```sh
devhub --tell secrets set devhub://local/anthropic-api-key < api-key.txt
devhub --tell secrets set devhub://local/anthropic-api-key   # elsewhere: paste, Enter, Ctrl-D
pbpaste | devhub --tell secrets set devhub://local/anthropic-api-key     # macOS
devhub --tell secrets list                                # references only
devhub --tell secrets delete devhub://local/anthropic-api-key
```

The store is described in [secrets.md](secrets.md): the login Keychain on
macOS, elsewhere one 0600 file per secret under DevHub's user data. Only the
person runs `secrets`: an Agent's `devhub` is refused.

**Moved to references:** `[claude] api_key_secret` and `api_key_env` are
gone, and a label in `api_keys` is refused; each refusal names
`devhub --tell secrets migrate`, which rewrites them
([secrets.md](secrets.md#moving-to-references)).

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
The Token Manager shows **Extra usage this month**
([token-manager.md](token-manager.md#extra-usage-this-month)), and `devhub
--tell usage` adds it to Claude's line.

## API spend in the Usage popup

While `api_switch` is on, the Usage popup (hover the Sidebar's Usage widget,
bottom left) ends its Claude section with an **API** part, directly below the
7-day bar (`main/agent/apiUsageLine.ts`,
`shell/components/sidebar/apiUsage.ts`). With `api_switch` off there is no
API part at all. Like the windows it is a heading, a bar with a percentage
and a line under it; the bar is coloured as theirs are (75% and 90%).

The percentage is `tracked spend / api_monthly_limit_usd`. DevHub's tracking
is an estimate — the key may be used elsewhere too — so the fill is
**hatched** (diagonal stripes, in the level's colour) and the value reads
`~41%`. Its title and aria label say it counts only DevHub's own use of the
key.

| State                 | Under the bar                                                       |
| --------------------- | ------------------------------------------------------------------- |
| No API key registered | `unavailable · requires API key (how…)`                             |
| Limit $0              | `limit reached · monthly limit $0` (bar full, solid red)            |
| No credit left        | `credit exhausted · API refused` (bar full, solid red)              |
| Tracked spend         | `~$4.10 / $100 this month (DevHub)`, `· limit reached` at the limit |

_(how…)_ opens a small popover: a link to the Console page where the key is
made (platform.claude.com/settings/keys), and the command that registers it —
on macOS `pbpaste | devhub --tell secrets set <reference>` (the first of
`api_keys`, or `devhub://local/anthropic-api-key` when there is none, with
the `api_keys` line to add), elsewhere
the same without `pbpaste`, read from stdin (paste, Enter, Ctrl-D) — with a
Copy button. Tab, Enter and Space reach them; Escape closes it. Nothing in it
is ever a key.

The Task Manager's Tokens tab shows the same figure: **API this month
(DevHub)** ([task-manager.md](task-manager.md#api-this-month-devhub)).

## Getting the keys

There is no OAuth or CLI path that hands a third-party app such as DevHub an
API key. Claude Code's own Console login creates one, but that flow is
internal to Claude Code and DevHub does not reuse it. The person makes the
key in the Claude Console:

1. On claude.ai, **Settings > Billing > API credits**: link a Console
   organization to the plan, so the monthly credits land there.
2. **API key** (`api_keys`): Console > Settings > **API keys**
   (platform.claude.com/settings/keys), in that linked organization.
3. Store it: `pbpaste | devhub --tell secrets set devhub://local/anthropic-api-key`,
   and name it: `api_keys = ["devhub://local/anthropic-api-key"]`. The
   value is read from stdin and never echoed.
