# The Token Manager

Token Manager in the menu bar's ウインドウ menu, or in the command line
(`Cmd+Q :`, `open_token_manager`), opens a window that says who used how many
tokens, from the Agents' own transcripts, on this Mac or an SSH host: the same
numbers whether the CLI ran in DevHub or not.
`devhub --tell usage --by …` prints the same report for the Orchestrator and
scripts ([CLI](#from-the-command-line)).

## The window

A window of its own, made the way the Task Manager is
(`main/shell/pageWindow.ts`; its own part is `tokenManagerWindow.ts`; see
[window-and-pages.md](window-and-pages.md)):
its own entry `token-manager.html`, its own preload (`preload/tokenManager.ts`)
exposing `window.devhubTokenManager` (`ipc/tokenManager.ts`) and the failure
contract every page has, a singleton, `hiddenInset`. The same command closes
it while it is the window in front, and Escape in the table does. It has no
key (`LINE_ONLY_COMMANDS`).

It is separate from the [Task Manager](task-manager.md) because the two
questions have nothing to share at run time: nothing here is read while that
window is the one in front, and nothing there while this one is. Each window
keeps its own state, so there is no tab to switch and no page to rebuild:
the range, the grouping, the view and the report stay as they were while the
window is open. The page asks for a report while it is visible (every
`TOKENS_REFRESH_MS`, one at a time) and not at all while it is hidden.

## What it shows

- **The range** (期間, a radio group): Claude's current 5-hour window — the
  default, since that is what limits the person (5 時間枠) — today (今日,
  since local midnight), Claude's weekly window (週間枠), the last 7 days
  (過去 7 日), or a range of the person's own (カスタム, two date-and-time
  fields). A plan window's start is its reset, as
  the usage readout last had it (`usageLimits.ts`), less its length; with no
  reading yet it is the last 5 hours or 7 days, and the summary says so.
- **The rows** (グループ化, a radio group): per **Agent** (its name, profile,
  Workspace, machine, role and models; its subagents' usage counted in it and
  broken out under it — the main conversation and each subagent by what it
  was asked to do), per **task** (what its bound Agents used while bound), per
  **Workspace**, per **role** — the Orchestrator, managed Agents (Agents it
  manages), unmanaged Agents, and outside DevHub — or per **model**. A
  task's, Workspace's or role's row opens to the Agents in it.
- **The view** (表示), in the toolbar: **生の値** — every token as
  processed: uncached input, cache read, cache write (5-minute and 1-hour
  together), output, and the total — or **キャッシュ考慮** — the input weighted
  by list price (cache reads at the model's read price, writes at 1.25× and
  2× base input) as tokens at base input price, output, the cache hit rate
  (cache reads of all input), and the **estimated cost**. The cost is labelled
  for what it is: an estimate at Anthropic's API list price, which a Claude
  plan is not billed. A model with no pinned price (Codex's, a Claude newer
  than the table) shows its tokens and 価格なし for its cost and weighted
  input; a sum some of whose requests have no price ends in `+` ($1.20+), and
  the summary and the cell's tooltip name the models and say how many tokens
  that leaves out.

Above the table: the range and where its start came from, a few figures
(total, input, output, requests; or cost, weighted input, output, hit rate),
and one bar of where the input went — uncached, cache read, cache write 5m and
1h — with its legend giving each part's amount: raw tokens in 生の値; in
キャッシュ考慮, each part's contribution to the weighted input (reads at each request's own
read price, writes at 1.25× and 2×), so the bar adds up to the weighted
figure. Each row has a sparkline of its tokens (its cost in キャッシュ考慮)
over the range, in 24 buckets, its last
bucket marked; its tooltip says when it peaked. Every column heading sorts
(again for the other way); ↑ ↓ walk the rows, → opens one, ← closes it or goes
to its parent, Return and Space do either, Home and End are the ends, and
Escape closes the window: the Task Manager's table, drawn by the same component
(`shell/components/TreeTable.tsx`). **表をコピー**
puts the CLI's table, in the view shown, on the clipboard.

## Where the numbers come from

`main/tokenUsage/` reads; `model/token*.ts` is pure and does the rest.

- **Claude**: every session under `<config>/projects/` (the profile's
  `CLAUDE_CONFIG_DIR`, else the machine's, else `~/.claude`): one
  `<session>.jsonl` per session, and one `<session>/subagents/agent-<id>.jsonl`
  per subagent, with `agent-<id>.meta.json` saying what it was asked. Each
  `assistant` line's `message.usage`: `input_tokens`, `output_tokens`,
  `cache_read_input_tokens`, `cache_creation_input_tokens` with its
  `cache_creation` split into `ephemeral_5m_input_tokens` and
  `ephemeral_1h_input_tokens` (no split: five minutes), `speed`, and
  `message.model`.
- **Codex**: every rollout under `<CODEX_HOME>/sessions/` (`~/.codex`):
  `event_msg` lines of type `token_count`, each with the thread's running
  total and the last request's usage, and the model of the latest
  `turn_context`. Codex's input includes its cached input; here input is the
  uncached part, cached input is a cache read, and there are no cache writes.

**Each request once** (`tokenTranscripts.ts`, `tokenIndex.ts`):

- Claude writes one line per content block of a streamed response, each with
  the whole response's usage. A request is its `message.id` (else its
  `requestId`, else the line's `uuid`); its counts are the largest each line
  said, so an early block with a smaller `output_tokens` neither doubles nor
  shortens it.
- A resumed or forked session's file copies the earlier lines, ids and all.
  The id is kept per machine and CLI across files: the first file to say it
  owns it.
- Subagents: an inline `isSidechain` line (older versions) and a subagent's
  own file are both the subagent's, counted in the session that started it.
- `<synthetic>` lines are no request.
- Codex writes a `token_count` again when only the rate limits changed: a
  request is the thread and the running total it brought it to, so a repeat
  is the same key.

**Who a session is.** Each reading writes down the session every Claude and
Codex Agent runs now (asked of its conversation, at most every 30 s per
Agent), with its name, profile, Workspace,
machine and role, so its tokens stay its after it is closed and across
restarts. A session no Agent was seen running is named by a task's binding
that recorded it, or by the metadata DevHub kept for it
(`session-meta.json`); none of those is outside DevHub (DevHub の外), shown by its
folder (and, grouped by Workspace, in the open Workspace that folder is in).
A task counts what its bound Agents used from `boundAt` to `stoppedAt`: a
request of a session the binding recorded, or of the bound Agent. An Agent
bound to two tasks at once counts toward both, and the window says the rows then
add up to more than the total. The total is every request once, never the rows
added up.

## Extra usage this month

When Claude's usage endpoint says the plan has extra usage ("usage credits",
[claude-billing.md](claude-billing.md)), the Token Manager adds a band,
**今月の Extra usage**: what is used, the monthly limit (or that none is set)
and what remains (the limit less what is used), with whether it is on and
when it was read. The figures are Anthropic's, from `get_usage`'s
`rate_limits.extra_usage` (`GET /api/oauth/usage`), in the account's
currency: every use of the plan, in DevHub or not. The band says it is not
the Console's API credits. In DevHub's order it comes after the API key
while DevHub's tracked API spend is below the monthly limit
(`api_before_extra_usage`), and before it once the credit is used up.

## API this month (DevHub)

With the API backend on or a monthly limit above 0 (`[claude]`,
[claude-billing.md](claude-billing.md)) the Token Manager adds a band,
**今月の API（DevHub）**, from the first of the month (UTC):

- **今月の API 支出**: DevHub's own tracking (`main/agent/apiSpend.ts`)
  — the requests its Agents ran on their Agent SDK backend (the periods
  `claudeBilling.ts` keeps in `api-periods.json`), from the token accounting
  above, and the side questions they answered on it (`api-asides.json`), at
  list price. It counts only DevHub's use of the key; use elsewhere
  is not counted, and **it is not a balance**. When the API refused a request
  for want of credit, the band says so. When one of those requests ran on a
  model with no pinned price, the spend ends in `+`: it is without them.
- **上限までの残り**: the hard limit `api_monthly_limit_usd` less that
  spend, when the limit is above 0. A request with no price counts here at the
  table's dearest rates, and the band says so with the model's name. At or
  below 0 the API key is not used at all
  ([claude-billing.md](claude-billing.md#the-hard-monthly-limit)).
- **Not read whole**: while this Mac's transcripts are still being read, or one
  cannot be, the band says that the spend is of what was read so far. The API is
  not used until it is whole ([claude-billing.md](claude-billing.md)).
- **API での DevHub**: the tokens of those requests.

## Incremental, and cheap to restart

Main keeps no timer. A reading lists each folder's transcripts written to in
the retention (one `find`) and reads each file only from the byte it was read
up to, whole lines only, at most 4 MB of a file and 96 MB of a folder (16 MB on
an SSH host) per reading, the most recently written first — so months of
transcripts are caught up over a few readings, and the summary says so while
they are. A file shorter than its offset was rewritten and is read again from
the start. A line longer than a whole read is passed over. Parsing yields to
the event loop between files.

The index — every file's offset and the requests read out of it — and the
session owners are kept in `token-usage.json` in the user data folder, saved
at most every 30 seconds and at quit, so a restart reads only what was written
since. Requests older than 35 days are let go, and that is as far back as a
カスタム range reaches. Until then a request stays though its transcript is
gone: Claude Code deletes its own after `cleanupPeriodDays`, and a session can
be deleted by hand. So an index of an earlier version is read too, its
transcripts that are still there from their start again.

**SSH hosts** are read through the host's `Runtime`, the connection DevHub
already has: two small `sh` scripts, one listing (`find` and `stat`, GNU's
spelling or BSD's) and one reading each file from its offset (`tail -c +N |
head -c M`, each after a 0x1E separator, which JSON never contains raw). Only
when a report is asked for, and no more often than once a minute; a host
that cannot be read is said under the summary, and the next reading tries
again.

## Prices

`model/tokenPrices.ts`, pinned in that one place (as of 2026-12-22, Anthropic's
first-party API list prices, US dollars per million tokens, from
platform.claude.com/docs/en/about-claude/pricing):

| Model              | Input | Output | Cache read | Write 5m | Write 1h |
| ------------------ | ----: | -----: | ---------: | -------: | -------: |
| Fable 5.2          |  8.00 |  40.00 |       0.20 |    10.00 |    16.00 |
| Mythos 5.2         |  8.00 |  40.00 |       0.20 |    10.00 |    16.00 |
| Fable / Mythos 5.1 | 10.00 |  50.00 |       0.25 |    12.50 |    20.00 |
| Fable / Mythos 5   | 10.00 |  50.00 |       1.00 |    12.50 |    20.00 |
| Opus 5.6, 5.5      |  4.00 |  20.00 |       0.20 |     5.00 |     8.00 |
| Opus 5, 4.8 to 4.5 |  5.00 |  25.00 |       0.50 |     6.25 |    10.00 |
| Opus 4.1, 4        | 15.00 |  75.00 |       1.50 |    18.75 |    30.00 |
| Sonnet 5.6, 5.5    |  2.00 |  10.00 |       0.10 |     2.50 |     4.00 |
| Sonnet 5           |  2.00 |  10.00 |       0.20 |     2.50 |     4.00 |
| Sonnet 4.6, 4.5, 4 |  3.00 |  15.00 |       0.30 |     3.75 |     6.00 |
| Haiku 5.5          |  0.10 |   0.50 |       0.01 |    0.125 |     0.20 |
| Haiku 4.5          |  1.00 |   5.00 |       0.10 |     1.25 |     2.00 |

Cache reads are not one multiple of input across models — 0.1× on most,
0.05× on Opus and Sonnet 5.5 and 5.6, 0.025× on Fable 5.1 and 5.2 — so each
model has its own. Fast mode (`usage.speed: "fast"`) is priced at $8 / $40 on
Opus 5.6 and 5.5, $10 / $50 on Opus 5, and $16 / $80 on Fable and Mythos 5.2,
the cache's multiples on top; a fast request on any other model has no price.
Haiku 5.5's prompts over 100K tokens are priced at $0.50 / $2.50.

A row is one model. An id is matched whole, once what only says where or how
that model is served is taken off it: the snapshot's date, the `[1m]` suffix, a
provider's prefix (`global.anthropic.`) and revision (`-v1:0`, `@20251001`). A
version is never taken for another: a model the table does not have is shown
under its own id with no price until a row is added for it.

## From the command line

```text
devhub --tell usage --by agent|task|workspace|role|model
                    [--since window|today|week|7d|90m|12h|3d|2026-11-12[T09:00]]
                    [--until DATE] [--cache raw|weighted] [--json]
```

Any of those flags (or `--tokens`) asks for tokens; `usage` alone is still
the plan limits. The default is `--by agent --since window --cache raw`. Text
is the window's table — subagents (or Agents) indented under their row, the
total last, and in the weighted view the note that the cost is an estimate.
`--json` is the whole report (`TokensJson`: `schema: 1`, the range with ISO
times, the totals, every row with its children and series, the price table,
and each folder read with its problem if it had one). The CLI reads SSH hosts
at once rather than waiting for their minute, and answers within 20 seconds
with what it has read by then.
