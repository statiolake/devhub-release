# Claude billing: the subscription first, then the API key

A Claude Agent in DevHub is one Agent with two backends:

| backend       | what runs                                                                                                                                   | billed to                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **CLI**       | the Claude CLI in stream-json `-p` mode, signed in to the plan                                                                              | the plan's subscription: its 5-hour and weekly windows, then its extra usage if on |
| **Agent SDK** | the public [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk)'s `query()`, with the API key its settings name | the linked Claude Console organization, as **Agent SDK usage**                     |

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
  `claude-backend.json`, kept across a restart; it is written by the start
  that gives the Agent's CLI the key, and goes once one without the key has
  started ("Switching"). The notice reads
  「Claude のサブスクリプションがリセットされるまで API キーで実行中」.
- **The profile** (`billingVia: "profile"`): a Claude profile hands its CLI
  a key, `secret_env = { ANTHROPIC_API_KEY = "<reference>" }` (or
  `ANTHROPIC_AUTH_TOKEN`, a gateway's token) in `[[agent_profiles]]`. Claude
  Code in `-p` mode bills that key on every turn. It is read off the profile
  the Agent was launched with (its copy, kept from the launch), by the
  variable's **name** only: the value, and which secret holds it, never
  reach the snapshot. The notice reads
  「プロファイルが渡す API キーで実行中」.

Both say so on the Sidebar row's tag too.

Not seen, because DevHub's launch does not say it: a key Claude Code finds by
itself (an `apiKeyHelper` in its settings, a key in the environment DevHub
was started with) and a Codex signed in with an API key.

## Three settings

- **`api_switch`** (off unless it is set): whether DevHub moves Claude Agents to
  the SDK backend at all. Off, once the subscription is exhausted the
  CLI spends extra usage if the plan has it, or stops at the limit
  (and `[agents] resume_after_limit` goes on after the reset). It is opt-in
  because it spends the Console organization's credits.
- **`api_switch_weekly_percent`** (1–100): the weekly window's
  usage at which an Agent moves to the API key. The 5-hour window moves it
  only when exhausted (100). Lower it — say 80 — to keep the rest of the
  week for your own interactive work in Claude's apps and terminal: from 80%
  on, DevHub's Agents run on the API key. They move back, while no turn runs, once
  the weekly reading falls below it again (and the 5-hour below 100). Unset, it
  is the whole of it, because the subscription goes first: below it, DevHub uses
  no credit unless the person asks it to by lowering the point.
- **`api_switch_five_hour`** (`"ask"`, as it is unset, | `"auto"` | `"never"`):
  what a stop at the **5-hour** limit does. The window is short and DevHub
  already resumes a stopped Agent when it resets (`[agents]
resume_after_limit`), so by default it asks rather than spends:
  - `ask`: each Agent stopped at that limit carries a page notice on its
    conversation (`apiAskNotice`), 「Claude の 5 時間枠を使い切りました: HH:MMまで止まっています。」, with
    **「API で続ける」** (switch every Agent stopped at this limit to the API
    key now, and tell each to go on) and **「待つ」** (leave them for the
    reset). Both are plain buttons: Tab reaches them, Return or Space
    presses them. One notice says it once for all of them. One answer covers
    every session the same limit stopped — the person's Agents and the
    Orchestrator's main leader, leader turns and members alike; nothing is asked per
    session. Unanswered, the question goes away at the reset and the
    subscription's own resume goes on. 「待つ」 is not asked again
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
in the Token Manager. The session enters the period from what each GUI Agent's
conversation says of it (`AgentRounds`): each start on the API opens a period,
with the session its Agent was last seen running; a new session's period gets
it as soon as its CLI names it (from the period's start), and a different session seen
while a period is open (a `/clear`, say) closes it and opens one on the
new session, from the same start, so nothing it asked before it was seen goes
uncounted. A closed Agent's open period ends when it goes. A period without a
session bills nothing.

**Each message asks first.** Before a message is written to a CLI that is up —
the person's, or DevHub's own — the engine asks main whether what it runs on
may be asked for more (`MayWrite`, `ClaudeBilling.mayWrite`). An Agent on the
key past the limit, or with a spend that cannot be read whole, is given nothing:
the message stays held, neither lost nor written twice, the Agent is started
again on the subscription if nothing of it runs, and the message goes there.
While something of it runs, after a restart that failed, while the spend is
still being read or where nobody can say, the message waits, asked again every
5 seconds (`MAY_WRITE_AGAIN_MS`). A turn that is running is not
stopped: the limit can be passed by what it still uses.

**A question on the side counts as a turn does.** `/btw` is answered by a fork
that keeps no session ([agent-gui.md](agent-gui.md), "A question on the side"),
so it is in no transcript: what it used is read off the fork's own output and
kept in `api-asides.json` (`apiAsides.ts`), and the spend is the sum of both
(`ApiUse`). A fork stopped before its result counts what its answer said when
it began, so its output is short; one that said nothing counts nothing. An
answer the subscription gave, because the bridge could not read the key, is
not counted.

A fork runs on what its Agent is on now and moves nothing of the Agent's,
whose own turn may be at work (`AgentBilling.claudeBeside`). So past the limit,
or with a key that cannot be read, a question to an Agent on the API is refused
with why, where a start of the Agent itself would go back to the subscription.
It can be asked again once the Agent has.

The transcripts are read for the sum itself: each time the spend is summed
(at most every 30 seconds, `ApiSpend`), the figure comes from what is read so
far and a new reading starts, so new requests show within about a minute
without the Token Manager open. The Token Manager's **API** total is the same
sum over the same periods. A request that several sessions' files hold (a
session forked or gone on with) is counted once, for whichever of them was on
the API when it was made (`IndexedRecord.copies`).

**A sum that is not whole allows nothing** (`BilledCost`'s `unread`). Until
this Mac's Claude transcripts are read to their end — after DevHub starts, or
after the index is made anew — or while one of them cannot be read, the month
may be past the limit already. No Agent is given the key then; a start that
wants it waits for the reading (`SPEND_READ_MS`, 20 seconds) and is on the
subscription after that, until the sum is whole and the next round moves it.
An Agent on the API is not taken off it while it
is being read; it is once a record cannot be read. The Usage popup says
「集計中 — 終わるまで API は使わない」, or which record cannot be read, which is a
notice too.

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

- **Limit 0**: never. The Usage popup says
  「上限に到達 · 月間上限 $0」.
- **Tracked spend at the limit**: nothing switches to the API,
  Agents on it go back to the subscription (the CLI, same session) at their
  next idle point, a restart of an Agent recorded on API starts on the CLI,
  and one notice says why, once, until the limit allows the API again.
- **A request with no price** — on a model DevHub's price table does not have,
  or in a transcript line that names no model (`unknown`) — counts against the
  limit at the dearest rate of the table for each kind of its tokens, fast mode
  included (`limitRatesFor`, `model/tokenPrices.ts`). At $0 it would pass under
  the limit; stopping the API for it would do so on the day a new model
  appears. A limit of dollars therefore holds unless a new model is dearer than
  every one in the table. The Token Manager's spend stays without such
  requests, marked `+`. Where the limit's sum is shown or refuses (the Usage
  popup, what is left of the limit in the Token Manager, the notice), it says
  「価格のない <model> は最も高い価格で計算」 (`countedAtDearest`).

The Admin API (the organization's cost report) is not used: many
organizations cannot use it (it answers 403 or 404), and it lands hours late.

### No credit left

When a request on the API is refused because the organization has no credit
left — a 400 `invalid_request_error` saying _Your credit balance is too low to
access the Anthropic API…_ (Claude Code: _Credit balance too low · Add
funds: …_) — the adapter writes one fixed notice (`creditRefusal`,
`NOTICE_WORDS.creditExhausted`), the conversation says it (`stoppedAt`), and the API is
**unusable**: the allowance says no, Agents on it go back to the subscription
once no turn of theirs runs, no new session starts on it, the Orchestrator's `apiUsable` is
false, and one notice says why. The Usage popup's API bar is full, solid red:
「クレジット切れ · API が拒否」.

Such a turn end stands until the Agent's next turn, and is acted on once
(`ApiBillingRecord.refused`), against the key that turn ran on
(`ApiBillingRecord.key`). So a key tried again later, or one the Agent was
given since, is not put out by an old refusal, and a restart that failed puts
no key out.

**A rate limit of the key's own** (429) is not a usage limit of the plan's.
Claude Code says at each turn what it bills (`apiKeySource`), and on a key its
turn ends as any failed turn does, with the API's words: nothing waits for the
subscription's reset, and no key or account is put out. Claude Code has tried
again by itself by then; the person goes on with 「続ける」.

A side question refused so says the same of its key, by the same function
(`ApiKeyPool.refused`, then `AgentBilling.#creditExhausted`), but moves
nothing of its Agent's: the Agent's own turn has not been refused.

It clears (`ApiSpend.current`) when the month rolls over, when a request on
the API succeeds again (the tracked spend rises), after `CREDIT_RECHECK_MS` (the
API is tried once more, and a refusal sets it again), or at once when a key is
registered or removed. A restart of DevHub also starts without it.

### After a key is registered

Registering or removing a key (Settings ▸ シークレット, `devhub --tell secrets
set` and `secrets delete`) tells the app at once: the key probe
forgets its answer, "no credit left" is re-checked, and the Usage popup and
the settings page redraw, and a value kept by
`[secrets] remember_until_quit` is dropped. A key added or removed by hand (the Keychain,
the file), or a Keychain unlocked, is seen within the probe's 30 seconds: the
probe is asked every 30 seconds while `api_switch` is on, and a changed answer
redraws.

### What is detectable

- **A window at its switch point**, from the usage reader (`get_usage`: the
  5-hour window at 100%, the weekly at `api_switch_weekly_percent`, with its
  reset; `main/shell/usageReaders.ts`, `windowsAtSwitch`). Only the
  account's own windows count, each when the plan has it — a plan without
  a 5-hour limit (Ultra) goes by its week alone; a per-model week (_7-day
  Opus_) full stops only that model, and is shown, not switched on. An idle
  Claude Agent on this Mac is moved to the SDK before its next turn, and new
  Claude sessions start on it.
- **Windows are an account's, not the CLI's** (`ClaudeBillingOptions.subscriptionOf`):
  an Agent goes by those of the config dir it runs on, and the accounts of
  `[claude] accounts` count together, out once each of them is, and back once
  the reader has read one with room. What an Agent
  reports is taken as its account's (`AgentBilling.reported`), and into the
  usage readout only from one on the account the readout is of, the first
  Claude profile's. An account nobody reads (a profile of another config dir,
  not in the list) puts no idle Agent on the API; its stop at a limit does,
  until that stop's reset.
- **A limit stop**, the CLI's word that a turn was cut short at the limit
  (`limitStop`: extra usage off, used up, or not covering the turn). That
  Agent is moved to the SDK, and its conversation goes on from the stop
  ("Going on after a usage limit" in [agent-gui.md](agent-gui.md)) — at once when the week is out, and as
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

- **What it is on is written by the start, never by the wish.** The start that
  gives the CLI the key records the Agent as on the API
  (`claude-backend.json`, across DevHub's restarts) and opens its period
  before the CLI has the key (`keyGiven`). Only a start without the key that
  has run, the bridge's own word that it runs the CLI, or the Agent's end
  takes that back (`cliStarted`, `keyRefused`, `follow`). So a restart that
  fails, at whichever step, never leaves a CLI on the key uncounted; it may
  leave one on the subscription counted, until the switch is tried again
  (`SWITCH_AGAIN_MS`, 5 minutes) or the person restarts the session. A switch
  back that failed is said in a notice.
- **To the API.** Its host starts the SDK backend in its
  CLI's place with the CLI's whole argv, `--resume <the session>` included.
  A usage limit it stood
  stopped at is not the API's, which is all billing says; the conversation
  goes on by itself, and one whose words could not be written says so and
  stays on the API, where what it uses is counted.
- **Back to the subscription.** Once the subscription is back — the reset the
  window or the stop named has passed (plus 30 s), or, for a switch a window
  made (or a stop that named no reset), the usage reader reads every Claude
  window below its switch point after the switch (`windowsBelowSwitch`) —
  each Agent on the API is restarted on the CLI on its session, **only while
  no turn of it runs**, nor anything one set going (`agentAtWork`). A turn that
  failed is over as one that ended well is: the Agent is taken back, and the
  failed turn is gone on with there, as after any restart. Turning `api_switch` off, or naming no key, brings them back
  the same way.
- **A stop's switch lasts until that stop's reset.** The record says a stop
  put it there (`stop`), and the reader's account windows are not read
  against it: they do not show every window that stops a turn (a per-model
  week, _7-day Opus_). Read so, an Agent a per-model week stopped would be
  taken back while idle, stopped again at its next turn and switched again: on
  the API only while a turn runs, its tag and notice coming and going with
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
[orchestrator.md](orchestrator.md)). The person's own Claude Agents, which have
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

- **The CLI in a terminal** (「CLI をターミナルで開く」) runs on the
  subscription, which is out: the notice that comes with it says so.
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
elsewhere the 0600 file); the answer is kept 30 s for each key and never holds
one. It is one of three: registered, not registered, or not told, with why (a
locked Keychain, a file others can read: [secrets.md](secrets.md)). A locked
Keychain says that the item is there and refuses its value, so a read that
failed counts over the probe for those 30 s.
With none to be had, every choice — the weekly switch point, a 5-hour stop on
`auto`, new sessions, a restart of an Agent recorded on API — stays on the
subscription (its resume at the reset, or extra usage), and **one** notice
says so, with the button that registers it (**シークレットを登録…**,
[secrets.md](secrets.md#the-settings-page)), not
again until a key can be read. On `ask`, that button is in place of 「API で
続ける」: once the key is saved, the Agents that stopped go on with it. A key
that could not be read is never offered to be registered, since it may be
there: the notice, the question, the Usage popup, Settings and `devhub --tell
usage` say why it could not be read instead, and all but the last have
**再試行**, which reads it once more. That is the person's act and only a read:
a key that can be read again is used as the settings say, so on `ask` the
question then offers 「API で続ける」, and one that still cannot be says why
(`main/shell/agentBilling.ts`, `readKeyAgain`). Before the first answer nothing
is said, and nothing is switched. An Agent already on the API has its key, and
stays until its CLI starts again; only a key that is registered no more takes
it off. An `op://` reference is not asked of 1Password ahead (that would
prompt): it counts as registered until reading it fails in this run, and is
then one that could not be read, with 1Password's reason and what to do, until
the person presses **再試行** or a secret or the settings change: DevHub does
not ask 1Password again by itself (`docs/secrets.md`, "1Password").

If main cannot read the key at the backend's start (a race, a Keychain
prompt denied), the Agent starts on the CLI instead and the same one notice
is raised, with the store's own reason. If the bridge still cannot read its
file at its launch, it does not exit: it runs the Claude CLI in its place, on the same argv and so the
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

Register the key once: Settings ▸ 一般, the API キー row, or the シークレット
page ([secrets.md](secrets.md#the-settings-page)). The first one registered is
named in `api_keys` for you. From a terminal, pipe it in (never on the command
line, never printed):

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

| State                 | Under the bar                                                        |
| --------------------- | -------------------------------------------------------------------- |
| No API key registered | 「使用不可 · API キーが必要」, and **シークレットを登録…**           |
| Key not readable      | 「使用不可 · API キーを読めない」, and **再試行**                    |
| Limit $0              | 「上限に到達 · 月間上限 $0」 (bar full, solid red)                   |
| No credit left        | 「クレジット切れ · API が拒否」 (bar full, solid red)                |
| Tracked spend         | 「今月 ~$4.10 / $100（DevHub）」, and 「 · 上限に到達」 at the limit |
| …with no price in it  | the same, and 「 · 価格のない <model> は最も高い価格で計算」         |

**シークレットを登録…** opens the page the key is typed on, at the first of
`api_keys` (or `devhub://local/anthropic-api-key` when there is none); a button
there opens the Console page where the key is made
(platform.claude.com/settings/keys). For a key that could not be read, in
1Password or in DevHub's store, the button is **再試行** instead, and the bar's
own words say why it could not be. Tab, Enter and Space reach it. Nothing in
the popup is ever a key.

The Token Manager shows the same figure
([token-manager.md](token-manager.md#api-this-month-devhub)).

## Getting the keys

There is no OAuth or CLI path that hands a third-party app such as DevHub an
API key. Claude Code's own Console login creates one, but that flow is
internal to Claude Code and DevHub does not reuse it. The person makes the
key in the Claude Console:

1. On claude.ai, **Settings > Billing > API credits**: link a Console
   organization to the plan, so the monthly credits land there.
2. **API key** (`api_keys`): Console > Settings > **API keys**
   (platform.claude.com/settings/keys), in that linked organization.
3. Register it: Settings ▸ シークレット, **Claude の API キー**. It is named in
   `api_keys` for you when that is empty.
