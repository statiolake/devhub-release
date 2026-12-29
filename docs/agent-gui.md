# GUI Agents

A GUI Agent is an Agent whose conversation DevHub draws itself, instead of
showing the CLI's own terminal screen. Its CLI runs under a host in a PTY of
its own, so it lives through a DevHub restart; the sidebar shows its
status and unread mark, and what DevHub says to it goes through one queue.

Only Claude Code, Codex, OpenCode, Cursor and any agent that speaks the
Agent Client Protocol (a profile of `kind = "acp"`, [Any ACP
agent](#any-acp-agent-antigravity)) can be GUI Agents, because only they have
a structured mode to talk to. Custom profiles are always terminals, and `acp`
profiles always GUIs. Cursor's and an `acp` agent's GUI have no past sessions
to resume or rewind to: a restart goes on with the session only where the
agent advertises `session/resume`, and otherwise begins a new one, saying so.

## A GUI wherever the kind has one

Nothing chooses between a terminal and a GUI.
A new Agent is a GUI wherever its profile's kind has one — Claude, Codex,
OpenCode, Cursor and `acp` — and a `custom` profile, whose command DevHub
has no protocol to read, is a terminal (`presentationOf`,
`model/agentProfile.ts`). It is the same in New Agent, Assign Issue, the
workspace picker, `devhub --tell agent new` / `issue assign` / `pane split
--kind agent`, and the orchestrator's starts.

- **No setting.** `[agents] default_presentation` and a profile's
  `presentation` are retired keys: a file with either is refused, saying to
  delete them (`REFUSED_KEYS`, `model/retiredKeys.ts`).
- **No flag.** `--gui` and `--tui` are refused, saying DevHub decides it from
  the profile's kind (`RETIRED_FLAGS`, `main/cli/tell/line.ts`).
- **No gesture.** The agent picker's rows launch the one way; ⌥Return
  (⌥-click), as in VS Code, opens it beside the editor.

A CLI with a GUI is never an Agent in a terminal. What needs its own screen
is done by hand in a plain terminal, which is no Agent: signing in, and
going on with a conversation DevHub cannot follow ([The CLI itself, in a
terminal](#the-cli-itself-in-a-terminal)).

### Agents an earlier DevHub ran in a terminal

DevHub once ran these kinds in a terminal too, and such an Agent's CLI
outlives the DevHub that started it. `state.json` and Recently Closed do not
say how an Agent is shown (`state.json` version 16; the kind says it), so
reading them never fails over it, and a notice names the Agents that come
back as conversations.

DevHub marks each Agent's PTY with what it runs, a host or a CLI's own
screen. The first time it lists a machine's PTYs after it starts, a GUI
Agent whose PTY runs a CLI's own screen is started again as a conversation
in that PTY (`takeOver`, `main/shell/terminalMoves.ts`), on the session the CLI
is in: the one its process says (`terminalSession`,
`main/agent/conversation/terminalSession.ts`, which says how for each CLI), or, once the
CLI has exited, the one DevHub has on record. A turn the CLI was in is cut off there, as a restart cuts it.

One that cannot be moved — its CLI has begun no session yet, its session
cannot be told, or its kind has none to hand over (Cursor) — is left as it
is: the CLI runs on, and the Agent's page says 「会話の表示に移せない」 with the
reason and 再試行. Closing the Agent ends the CLI. DevHub never starts a new
conversation in the old one's place.

## What runs

A GUI Agent runs your own CLI, from the profile's `command`, in the structured
mode that CLI publishes for programs to drive it. DevHub starts it with the
profile's own arguments first and its own flags after them, so a
`--permission-mode` or `--model` you put in the profile still applies.

- **Claude Code**:

      <command> <profile args> -p --input-format stream-json
        --output-format stream-json --verbose --include-partial-messages
        --forward-subagent-text --replay-user-messages
        --permission-prompt-tool stdio

  with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` in its environment, so that
  it says when it has nothing left to do ("Background tasks").
  `--bare` is never added: it makes the CLI read an API key only, and an
  Agent runs on the sign-in the CLI has in a terminal. DevHub then sends an
  `initialize` control request, and every message, answer, interrupt and
  setting change goes over stdin as stream-json.

- **Codex**:

      <command> <profile args> app-server

  and a JSON-RPC handshake over stdio: `initialize`, `initialized`,
  `account/read`, `thread/start` (or `thread/resume`), `model/list`.

- **OpenCode**:

      <command> acp <profile args>

  the [Agent Client Protocol](https://agentclientprotocol.com) (version 1),
  JSON-RPC 2.0 over stdio: `initialize`, then `session/new` (or
  `session/resume` after a restart or a rewind, `session/load` for a
  `/resume` and for a launch that resumes). `acp` takes no session on its
  command line: a resumed launch's `--session <id>` (the TUI's own flag) is
  taken out of `acp`'s argv and named in the handshake instead. A message
  is a `session/prompt`, an interrupt `session/cancel`, the model
  `session/set_config_option` and the agent (Build, Plan) `session/set_mode`.
  DevHub offers the CLI no files and no terminals: OpenCode reads, writes and
  runs commands itself, and asks DevHub only for permission. The profile's
  arguments follow `acp`, so they are `acp`'s options (`--pure`,
  `--log-level`), not the TUI's.

- **Cursor**:

      <command> <profile args> acp

  (`cursor-agent acp`) speaks the same Agent Client Protocol as OpenCode, and
  the same adapter (`acp/adapter.ts`, kind `cursor`) reads it. The
  profile's arguments come before `acp`, since they are the root command's
  (`-e`). A key is not one of them: an argument is on the command line, for
  `ps` to show. Keep it in DevHub's secret store and name it in the profile
  by reference, `secret_env = { CURSOR_API_KEY = "devhub://local/cursor-api-key" }`
  (`docs/secrets.md`), and the launch reads it into `CURSOR_API_KEY` just
  before the CLI starts. After `initialize` DevHub
  sends `authenticate` with `methodId: "cursor_login"`, then `session/new`. Permissions are
  `session/request_permission` (`allow-once`, `allow-always`, `reject-once`).
  Cursor's blocking extensions are answered in the conversation:
  `cursor/ask_question` is a question card (answered with option ids, or
  `skipped` when nothing is picked) and `cursor/create_plan` is a plan to
  accept, reject (with a reason) or cancel. Its notification extensions
  (`cursor/update_todos`, `cursor/task`, `cursor/generate_image`) are read
  past, not drawn yet. Sign in with `cursor-agent login` (or `CURSOR_API_KEY`
  from the profile's `secret_env`, as above).
  The model comes from Cursor's `model` config
  option (`session/set_config_option`); Agent, Plan and Ask are the modes.
  Checked against `cursor-agent` for initialize, permission, cancel and
  prompt.

  **Auto-approval** is Cursor's own, and DevHub adds none on top. Out of the
  box every shell command off the allowlist asks. To have fewer cards:
  - `args = ["--force"]` on the profile: commands run without asking, unless
    a `permissions.deny` rule forbids them. It is the root command's option,
    which is why it works before `acp`.
  - `permissions.allow` / `permissions.deny` in `~/.cursor/cli-config.json`
    or the project's `.cursor/cli.json`
    ([permissions](https://cursor.com/docs/cli/reference/permissions)): an
    allowed command runs without a card, a denied one is refused without one.

  Seen against `cursor-agent` 2026.11.22 over ACP, on a Free account: `--yolo`
  (documented as `--force`'s alias) and `--auto-review` still asked, so do not
  count on either here.

- **Any ACP agent** (`kind = "acp"`): the profile's `command` and `args`
  exactly as written, nothing added — `agy acp` for Antigravity. The same
  adapter (`acp/adapter.ts`) reads it; [Any ACP
  agent](#any-acp-agent-antigravity) says what it maps to what.

`main/agent/conversation/claude/argv.ts` and `codex/argv.ts` hold these
(OpenCode's is in `opencode/launch.ts`, Cursor's in `acp/cursor.ts`). The
[sources](#sources) are where each flag and message comes from.

### While it starts

An Agent is on screen from the moment it is asked for: its row in the Sidebar
with the spinner and its step, its pane selected, its composer open.

- The row's note and the pane's wait say the step (`model/agentLaunchWords.ts`):
  「接続中」 while its machine has not answered, then 「起動中」. In a Workspace
  that is still being opened it waits for that first, and says so. The question
  whether its folder is trusted is its own sheet. The machine's Tailscale
  sign-in is the machine's notice, and the pane says it too.
- What is typed waits as any message does ("Messages that wait") and is sent
  once the Agent has started.
- A launch that fails stays: the row is marked failed, and the page and its
  notice say why, with 再試行 and エージェントを閉じる ("How a failure is shown"). An Agent asked
  for from the command line without going to it is not kept: the refusal is the
  command's answer.
- Closing the Agent meanwhile asks nothing and cancels the launch: the row goes
  at once, and what the launch had made (its session, its state directory, its
  rows on the trust sheet) is removed behind it.
- One that had not started when DevHub ended, whether its launch was under way
  or had failed, is there at the next start, in its place, with its draft and
  the messages that wait. It is marked failed and says 「起動していない」; 再試行
  launches it with what it was asked for with, on its profile as the settings
  have it then. Nothing of it is started before that (`docs/decisions/agents.md`,
  "An Agent that has not started is kept over a restart").

`devhub --tell agent new` answers once the Agent has started, or with why it
did not; `agent list` has it meanwhile, with `launching` as its control.

## Bare profiles

A profile with `bare = true` (`[[agent_profiles]]`, Claude or Codex) starts
its sessions bare: **no tools and the least of a system prompt**, for
questions that need only words — the fastest and cheapest the profile's
model answers. DevHub's `quick_text` steps run on such a profile
(`docs/orchestrator.md`, "quick_text steps"), but it is a profile option like
any other: any GUI Agent can be started from one. "Bare" only takes away:
the model and effort are the profile's own (its `args`, else
`[agents.<cli>]`), so put the lowest effort the question needs there
(`--effort low`, `-c model_reasoning_effort=low`).
(`main/agent/conversation/bare.ts`, and each CLI's own in `claude/bare.ts` and
`codex/bare.ts`, hold what follows.)

**A bare profile never runs an agent that works.** With no tools it has no
`devhub` CLI, so a member could never report, a gate checker never read a
gate. A member's profile is the one the leader names at every start
(`docs/orchestrator.md`, "Choosing a member's profile"): `--profile` naming
a bare profile for a task or from the orchestrator's side is refused, and
`devhub --tell profile list` marks it `bare` and `member: no`. The gate
checker picks from `[orchestrator.purposes] gate_checker` with every bare
profile left out (`workingPurposes`, `model/orchestratorPurposes.ts`; a
list of bare ones is as unset). Only DevHub's own quick questions and the
screener read their lists as written (the first usable profile, bare or
not). The person's own GUI Agent may start on a bare profile. So to have
both — bare quick questions, and text-only members on a profile with
tools:

```toml
[orchestrator.purposes]
quick_text = ["quick-bare"]  # quick questions

[[agent_profiles]]
id = "claude-haiku"                          # the leader may choose it for text-only members
display_name = "Claude Haiku"
kind = "claude"
args = ["--model", "haiku"]
description = "short text work with tools: summaries, classification, lookups"

[[agent_profiles]]
id = "quick-bare"
display_name = "Quick (bare)"
kind = "claude"                              # or codex: ["-m", "<small model>", "-c", "model_reasoning_effort=low"]
args = ["--model", "haiku", "--effort", "low"]
bare = true
hidden = true
```

The model and effort are honoured on a bare launch on both CLIs: Claude's
bare flags come after the profile's own arguments (`claudeStructuredCommand`,
so `--model` / `--effort` stand, on the API key too, where the argv is the
same); Codex's profile arguments go before
`app-server` (`appServerArgs`), and a bare `thread/start` names no model and
no `model_reasoning_effort` override, so the server's `-m` / `-c` apply.
With `--setting-sources ""` a Claude effort set only in the person's
`settings.json` is not read: put it in the profile's `args`.

Every launch of a bare profile leaves out **DevHub's own additions**: the
`/devhub` skill (`--add-dir`, Codex's developer instructions), the
orchestrator's charter, the link instructions (`guiAgentInstructions`),
and the folder-trust check (nothing of the project is loaded, so there is
nothing to trust). Then each CLI, through its public surface only:

- **Claude**: after the profile's arguments, before the structured flags,

      --tools "" --setting-sources "" --strict-mcp-config
      --disable-slash-commands --system-prompt "<the bare prompt>"

  — the CLI's documented flags, the same on the API key
  (`docs/claude-billing.md`): no built-in tool, no user, project or local
  settings (no CLAUDE.md, and no hooks, plugins or permissions from them),
  no MCP server, the bare prompt in place of Claude Code's own system
  prompt, and no skills or slash commands. `--bare` is still
  never used: it reads an API key only. The session is kept on disk as any
  other (it is what the Token Manager and `/resume` read).

- **Codex**: `thread/start` (and `thread/resume`, `thread/fork`) with its own
  parameters: `baseInstructions: "<the bare prompt>"` in place of Codex's
  base instructions, no `developerInstructions`, `sandbox: "read-only"`,
  `approvalPolicy: "never"`, and `config` overrides (dotted keys, as `-c`):
  `features.<f> = false` for every feature that brings a tool
  (`shell_tool`, `unified_exec`, `view_image`, `sleep_tool`, `multi_agent`,
  `apps`, `plugins`, `hooks`, `image_generation`, `goals`, `browser_use`,
  `computer_use`, `tool_suggest`), `web_search = "disabled"`,
  `tools.experimental_request_user_input.enabled` and
  `tools.update_plan.enabled = false`, the instruction blocks off
  (`include_permissions_instructions`, `include_environment_context`,
  `include_apps_instructions`, `include_collaboration_mode_instructions`,
  `skills.include_instructions`, `skills.bundled.enabled`), and
  `project_doc_max_bytes = 0` (no AGENTS.md). The project is not marked
  trusted for it, so its `.codex/config.toml` is not loaded.

The bare prompt is one line: answer the message directly, in exactly the
form it asks for, and nothing else; there are no tools.

**DevHub's own short steps on a bare profile run no session.** A
`quick_text` step or the screener on a bare profile is its CLI's one-shot
mode, one process per question (`docs/orchestrator.md`, "quick_text steps"),
with the same taking-away as above
(`oneShotArgs`, `bareOneShot.ts`): Claude's `-p --output-format json` after the
profile's arguments and the bare flags; Codex's `exec --json -` after the
profile's arguments, with `--ignore-user-config` (the person's
`config.toml` is not read, so its MCP servers, hooks and instructions are
not either; the sign-in is still `CODEX_HOME`'s), `--sandbox read-only`,
`approval_policy = "never"`,
the same `config` overrides as `-c`, and the bare prompt as
`model_instructions_file` (Codex's `exec` takes base instructions only from
a file; DevHub writes the line to `<userData>/one-shot/bare-instructions.md`).
The question is on stdin, never in argv. Only Claude and Codex have such a
mode DevHub runs, which is why only they can be bare. The `exec` flags are
codex-cli 0.175.0's (`codex exec --help`), and the whole argv was run with
it offline (accepted, its events as expected); `model_instructions_file` is
a key of that build. The Claude argv was run with Claude Code 2.1.354,
with its verbose output off and on.

**What bare cannot take away**, and why:

- The organisation's managed settings and policy (Claude's managed
  settings, its managed hooks; Codex's `requirements.toml`): they are
  meant to apply to every session.
- Codex: the MCP servers named in the person's own `~/.codex/config.toml`
  (a config override can turn off a server only by its name, and an empty
  `mcp_servers` does not remove the ones there), and its `apply_patch` tool,
  which no feature turns off — a read-only sandbox that never asks refuses
  every write it would make. The person's own `developer_instructions`
  there also still apply.
- The Codex keys are those of Codex 0.175.0's published config schema;
  DevHub has not run them against a real Codex, and what an older Codex
  does with a feature name it does not know has not been seen.

## What DevHub runs, and on whose sign-in

What DevHub starts, what it ships and which turns it starts itself, as
facts; what the vendors say follows.

- **The CLIs are yours.** DevHub starts whatever the
  profile's `command` names on your machine, unmodified, on the
  subscription and on an API key alike (`docs/claude-billing.md`). It ships
  neither Claude Code nor Codex. It speaks the CLI's stream-json with
  DevHub's own types, written from the published shapes. Codex's protocol types are vendored
  from openai/codex, which is Apache-2.0, with its licence and notice.
- **No sign-in token is touched.** DevHub has no sign-in screen and never
  reads, stores or forwards a subscription's token. Claude signs in through
  `/login` in its own terminal UI. Codex signs in through `codex login`, and
  DevHub never uses the app-server's token-passing sign-in
  (`chatgptAuthTokens`). When a CLI is not signed in, DevHub opens a plain
  terminal to sign in there, which is no Agent (see below). An API key is different: one
  the person stores in DevHub's secrets is handed to the person's own Claude
  CLI as `ANTHROPIC_API_KEY` while the subscription is out, or to a
  profile's CLI by `secret_env` (`docs/claude-billing.md`).
- **Most turns are typed by a person; some are started by DevHub.** A turn
  is what the person typed, or a template injection they set up, except
  these, which DevHub starts without anyone typing them, each from a
  setting or a request the person or an Agent made:
  - the Orchestrator: the leader is an Agent that starts members and sends
    them messages through `devhub --tell` on its own (`docs/orchestrator.md`),
    and DevHub's loop sends the leader its notices;
  - `[agents] resume_after_limit` (on by default): after a usage limit
    resets, DevHub sends `resume_after_limit_message` as the person's
    message ("Going on after a usage limit");
  - a goal (`/goal`, `devhub --tell agent goal`): the CLI keeps working
    toward it across turns by itself ("A goal"), and the orchestrator may set
    one unasked;
  - a loop (`/loop`, `devhub --tell agent loop`): DevHub sends the Agent the
    same instruction again at an interval, until it is stopped or a cap is
    reached ("A loop"); an Agent may set its own;
  - `[agents] auto_compact_before_cache_expiry` (on by default): DevHub
    sends `/compact` to an idle Agent with a large context before its prompt
    cache expires ("Asleep when idle");
  - `[claude] accounts` and `api_switch`: DevHub moves an Agent to another
    subscription or to the API key when one runs out and the conversation
    goes on (`docs/multi-account.md`, `docs/claude-billing.md`).

  Besides turns, DevHub's usage readers start each CLI in the background
  (`main/shell/usageReaders.ts`): `claude -p` sent `get_usage`, `codex
app-server` sent `account/rateLimits/read`, `agy usage --json`
  (when: "Usage limits in the Sidebar"). To find which ACP profile is Antigravity,
  DevHub also starts each ACP profile once per start of DevHub, sends it
  `initialize` alone and stops it. None of these calls a model or opens a
  conversation.

What the vendors say about this:

- Anthropic's legal and compliance page says that OAuth sign-in "is intended
  exclusively for purchasers of Claude Free, Pro, Max, Team, and Enterprise
  subscription plans and is designed to support ordinary use of Claude Code".
  It forbids third parties to "offer Claude.ai login into their own
  applications", to "route requests through Free, Pro, or Max plan
  credentials on behalf of their users", or to "collect, store, or
  intermediate Claude.ai credentials". It also states that this does not
  prevent "an end user from signing in to the unmodified Claude Code binary
  with their own Claude subscription". DevHub is that last case: your
  unmodified binary, your own sign-in, and nothing of the first three.
- Anthropic's Consumer Terms forbid access "through automated or non-human
  means, whether through a bot, script, or otherwise" unless explicitly
  permitted. The turns DevHub starts itself are listed above; no clause
  names them, and this document does not say whether they are permitted.
- Codex is Apache-2.0. `app-server` is the interface OpenAI describes as what
  "Codex uses to power rich clients (for example, the Codex VS Code
  extension)". Its sign-in docs cover ChatGPT sign-in for the CLI. No
  statement was found that either allows or forbids another client driving
  `app-server` on a ChatGPT plan; the help-centre article on it could not be
  read. The risk is judged low, but that is a judgement, not a quote.

Keep it that way: don't bundle or patch the CLIs DevHub runs, don't add a sign-in or a token path to DevHub, and don't call
DevHub's features by the vendors' product names. When what DevHub ships or
starts changes, change the list above with it.

## The host, the journal, and restarts

The session's command is not the CLI itself but a small POSIX `sh` script, the
_host_ (`main/agent/conversation/hostScript.ts`), which runs the CLI with:

- its **stdin** on a FIFO, `in`, that the host itself also holds open, so the
  CLI never sees end-of-file while DevHub is away;
- its **stdout** appended to a file, `out`, the _journal_. A write never
  blocks, whether or not DevHub is reading;
- its **stderr** in `err`, emptied before each start of it, and its exit status written to `exit` when
  it ends.

The CLI runs beside the host rather than in its place, and its pid is in
`cli`. To rewind a Claude conversation, DevHub writes `again` (the CLI's
whole argv for the new start, which replaces the one the host was started
with) and `again.mark` (the line for the journal), then stops the CLI. The
host finds `again`, appends the mark to `out` and starts the CLI again.

A host outlives the DevHub that started it, so after an update a running
host can be an earlier DevHub's script, one that cannot do this: it has no
`cli` (from before restarts), no `cli.start` (from before the CLI's start
was recorded beside its pid, so nothing says the process at that pid is
still its CLI), or no `version` (from before the argv was given whole).
DevHub signals nothing of such a host by pid, and you do nothing either: it
starts a host of its own script in the same pane, on the same files and
journal, with the argv the restart asked for, so the CLI resumes the same
session. tmux closing the old pane hangs up the old host and its CLI. Only
what the system itself names as that host (the process at its recorded pid
whose command line is the host's for this directory, and its descendants,
each by pid and start time) is stopped by pid, by the new host, before it
starts its CLI; while any of it still runs it starts none, so two CLIs never
write one session. Where the recorded pid now belongs to another process,
nothing is signalled and only the stale records are dropped. What was found
and done is in the log. You see a notice only when no host could be started
in its place: close the Agent and resume its session in a new one.

Every start of an Agent's CLI is put together by one composition
(`AgentHosts`): its launch, a start again in its host (a restart, a rewind, a
`/resume`, a wake, a switch of profile, account or backend), a host in that
one's place, and the fork that answers a side question. A start is first
refused for a key given as plain text or a machine with no shell for Claude
Code, then the folder's trust is asked about, then DevHub's skills are added,
the secrets placed and the account and the backend decided. Its variables are
DevHub's shell under the profile's own (with what trust adds) under the
account's. What one start differs by is its argument: the session it is on,
whose secret files it reads, and, for the fork, that it moves nothing of the
Agent's and runs outside its session.

A Codex is told DevHub's own variables (`DEVHUB_*`, and the ssh ones where
DevHub answers for ssh) once more, as `-c shell_environment_policy.set.…`
(`codex/commandEnvironment.ts`): it hands its commands only what the person's
`shell_environment_policy` inherits, and with `inherit = "core"` a `devhub` run
there would not know its Agent. A person's `include_only` still has the last word.

A CLI started again in place has the host's environment, which is the one
the host was started in, so a start whose environment is another one is
made in a host started in its place the same way (`hostStart.ts`): after a
switch of profile or of Claude account, and the first start (a restart, a
`/resume`, a rewind, a wake) of a host this DevHub did not start. Such a
host is an earlier DevHub's, and its environment (PATH and the rest of the
login environment) is that DevHub's: a PATH fixed by starting DevHub again
reaches the Agent's CLI at its next start. The tmux server outlives DevHub
too, and every pane made on it is given the server's global environment
under its session's own variables, so DevHub tells a server an earlier
DevHub started its own environment, and takes the PTY session's own
variables off, before it makes a pane there
(`TmuxTerminalRuntime.stateServerEnvironment`). The session keeps nothing
of its own after that either: what `new-session -e` gave its first pane is
taken off again as it is made. A terminal already open keeps the environment
it started with.

Every argv that picks a session is composed by one function, `withSession`
(`sessionArgs.ts`, each CLI's words in its own folder): a launch that resumes, `/resume` and a rewind take
out every argument already picking one (`--resume`, `-r`,
`--continue`, `-c`, `--resume-session-at`, `--resume-drops-turn`,
`--fork-session`, `--session-id`, each with its value, Codex's
`resume <id>` or `resume --last`) and put their own at the end. The CLI is
never started on two sessions at once, and a rewind
to the first message really starts a new session.

Everything DevHub writes goes through the FIFO and is also appended to
`in.log`, prefixed with the journal offset it followed and the time it was
written (`<offset>@<ms> `). The files live in
`~/.devhub/agents-<profile tag>/<Agent id>/` on the machine the Agent runs on,
one directory per DevHub profile. Two Macs whose DevHub's data folder has one
path share it on a host, so each Agent's folder says whose it is (`owner`, the
owner id), and a sweep removes only its own.

DevHub follows the journal with `tail` from a byte offset, through the
runtime's streaming channel (a pipe locally, `ssh -T` on the mux, `docker exec
-i`). When DevHub restarts, the host has not noticed: the CLI is still running,
possibly mid-turn. DevHub reads the journal from the start and replays each
`in.log` line where it was written, which rebuilds the same transcript: the
opening lines are not sent again, an open request stays open, and an answered
one is not answered twice, and a turn under way goes on counting from when
its message was sent. Then it follows the journal live.

- **Closing the Agent** ends its PTY, and DevHub removes the directory. Its
  loop and DevHub's goal, which only its journal has, are kept with it among
  what was closed lately (`ClosedAgentRecord.carries`), and an Agent that goes
  on with its session, however it is opened, has them in its own journal from
  the start (`seedJournal`), paused. A close waits up to 3 seconds for a
  journal still being read back, as just after DevHub starts
  (`GuiConversations.readBack`); one not read by then is closed all the same,
  and a notice says that its loop or goal may not come back. A
  directory whose Agent this profile no longer has is removed by the startup
  sweep.
- **The program gone without a close** leaves the Agent where it is, asleep
  ("Its program gone", below), and the directory with it: the journal is the
  conversation, and the next CLI goes on in it.

The page gets one normalized conversation, not the CLI's lines. The adapters
in `main/agent/conversation/{claude,codex}/` turn each line into events, the
one fold in `model/transcriptFold.ts` builds the transcript, main keeps the true
copy, and the page folds the same events with the same function.

The sidebar reads an Agent's status from its conversation:

| Conversation                                                                             | Status     |
| ---------------------------------------------------------------------------------------- | ---------- |
| connecting                                                                               | unknown    |
| broken                                                                                   | error      |
| a request waiting for an answer                                                          | waiting    |
| a turn running (from the write of a message until the CLI ends the turn that answers it) | working    |
| a message DevHub holds at the prompt                                                     | waiting    |
| the last turn failed                                                                     | error      |
| something it started still working in the background                                     | background |
| otherwise                                                                                | idle       |

_Background_ is an Agent whose turn is over while a command it ran in the
background, a subagent it started in the background or a teammate at work is
still going. It is neither idle nor working, and it has its own quiet mark in
the Sidebar (the working ring broken into four still arcs, in a quieter
yellow). Each thing that reads a status treats it on purpose:

- **Stop and closing the workspace ask first**, as for a working
  Agent (`agentTurnDone` counts only idle): stopping the CLI stops what it left
  running. They ask as well of an idle Agent that goes on by itself with a loop
  or a goal, name it, and say how it comes back (`ongoingWork.ts`); a restart
  leaves both as they are, and does not ask for them.
- **An injection is sent into it**, as into an idle Agent (`agentAtPrompt`):
  the CLI reads a message then and starts a turn with it, as it would the
  person's own, and the tasks go on untouched. Holding it until they end would
  hold it for good behind a dev server or a watcher, which never end on their
  own.
- **Unread** is raised when a turn ends into it (leaving `working`), and the
  row wears the unread mark until somebody looks, as an idle one does. A
  turn that was not work — a `/compact`, the CLI started again on its
  session (`rewinding`), the journal replayed after a restart of DevHub
  (`restoring`) — raises nothing: the mark stays as `state.json` kept it.
  What the Agent is doing is not in `state.json`: from the start of DevHub to
  its first reading it is 「不明」, and the unread mark is drawn over that too.
- **The Sidebar's activity line** names the one task, or says how many there
  are.

An Agent of a `custom` profile has no conversation, and DevHub never reads
what its command draws: its status is always 「不明」, nothing DevHub queues
is sent to it (its page says so, with a cancel), and stopping it asks first.
Its row says the title the command gives its terminal, if it gives one.

**Find.** The one find bar (`docs/keybindings.md`, "Find in a page") over the
conversation: `find_in_page` (Cmd+F) anywhere in a GUI Agent's pane, the
composer included, opens it at the top right. A query starts at its last
match, the one nearest the end of the conversation, since a search usually
goes back up from the latest words: Shift+F3 goes up from there, F3 goes down
and round to the first. Esc closes it, and a running turn is not stopped by
that Esc. The matches on view are marked, the current one more strongly (the
CSS Custom Highlight API, so the document React draws is not touched), and the
current one is brought into view (`conversation/documentFind.ts`).

The count is exact however large — a one-letter query over a long session
finds millions — and never holds up the page: the search runs in slices of a
few milliseconds, one task each, so typing, scrolling and streaming go on
between them. It searches from the bottom up, so the last match is current as
soon as it is found and the count grows above it (`3 / 120,000…`, the total
still growing at the `…`), a new keystroke drops the running search, and ↑ ↓
step
through the matches found so far. A long conversation just opened is searched as
it is put in the document, from its end up
(`docs/decisions/long-conversations.md`), and the count keeps its _…_ until all
of it is there. A match is kept as its offset in its
entry's text, not as a live `Range` (the page keeps every live range up to
date on each change to its text); ranges are made only for the matches
within a screen of the view, again as it scrolls or changes size.

It searches what the pane shows — the conversation, or the subagent that
fills the pane — and says which; subagents in the column beside it are not
searched. What it searches is the drawn transcript's words: the person's
messages, the Agent's answers as their Markdown is drawn, tool titles, the
readable views (diffs, checklists) and the input and
output folded inside each tool call. Buttons and what is drawn for the eye
only (a diff's line numbers) are not, and a match does not run from one block
into the next. This works because nothing that folds leaves anything out of
the document: a closed tool call keeps its input and output in its
`<details>`, the `Clip` keeps a long readable view's end, and a long message
not from the person keeps its lines past the fold `hidden`. A match that
becomes current inside a fold opens it — each `<details>` around it, and the
`Clip` or the long message, which open on the find bar's reveal event. The
count follows the conversation as it streams — only the entries added or
drawn again are searched again — and the current match stays where it was.

**Background tasks.** Under the composer, beside the context readout, a quiet
line says how many tasks the Agent has working in the background and names them,
while anything is.
Opened, the list takes the composer's whole width under that row, and gives
each task the glyph a running tool call has, its title and its kind
(シェル, サブエージェント, チームメイト, ワークフロー, クラウドのエージェント, or
タスク for a kind DevHub has no word for: `RunningTaskKind`, `TASK_KINDS` in
`BackgroundTasks.tsx`). A
task whose call is known opens it, by one rule in a narrow pane and a wide
one: a subagent (or teammate) fills the pane, with ← back to the
conversation in its header; any other task's call is brought into view in
the conversation, opened, switching back from a maximized subagent first. A
task leaves the list when it ends. After the CLI's tasks come the Agents shown
in this conversation (below, "An Agent shown as a subagent") and, in the main
leader's, the deliveries that wait or failed; the count then says how many of
each, and why one failed, or what
one waits for, is under its line. The CLI's part of the list is
`Transcript.backgroundTasks`, the adapter's one account of it:

- Claude: the CLI's own list, `system/background_tasks_changed`, which it
  prints whole each time it changes (commands run in the background and
  subagents started in the background, a subagent's own included). A task is
  tied to its call by the `task_started` that names both, or the call's
  result that names the task; until then it has no call. Each running
  teammate the list does not name is added, and a subagent that sits idle is
  left out. The list ends with the CLI: a rewind or `/resume` empties it
  before anything is taken back.
  With no turn running, a task that completed or failed stays until the
  Agent has been told of its end: the CLI starts a turn for that, and
  between the task's end and that turn's first word its stream says nothing
  for half a second or more (measured with claude 2.1.354). An Agent idle in
  that gap would be put to sleep, or have its disposable task closed, with
  the result in hand. That everything has been told is the CLI's word,
  `system/session_state_changed` with `idle`, which DevHub asks for by
  starting it with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`
  (`claude/argv.ts`); a CLI that never says it is taken to have told them
  once a turn runs. A task that was stopped is told to nobody and leaves at
  once, as does one its own subagent is told of, or one the CLI marks
  `ambient`.
- Codex: each subagent whose thread is running. app-server reports no end for
  a command it keeps running after its call has returned (a background
  terminal), so those are not listed.

**Stopping a background task.** Each task in the opened list has a stop
button at its right end. Pressed, it asks once more under the task, as Rewind
does — that the running command ends, for a shell; that its work so far stays
and it does not resume on its own, for a subagent — and only then asks the CLI
(the `stop-task` command). Nothing is
taken off the list on DevHub's say-so: the task leaves when the CLI's own
account says it ended, and a CLI that refuses says so in an error notice. Whether
a task can be stopped is the adapter's to say (`RunningTask.stoppable`); one
that cannot has its button greyed, the tooltip saying why:

- Claude: every task the CLI lists is stopped with the documented control
  request `{subtype: "stop_task", task_id}` (the Agent SDK's `stopTask`), which
  the CLI answers with a `task_notification` of status `stopped` and a new
  `background_tasks_changed`. A teammate DevHub adds to the list is not one
  of the CLI's tasks, and `stop_task` is not documented for it: its button is
  greyed, and says that a teammate is not stopped from here. So is that of a task that
  has ended and is still to be told to the Agent.
- Codex: a subagent is stopped with the stable `turn/interrupt` on each of
  its threads that runs a turn; it leaves the list when that turn ends. Until
  app-server has said which turn a subagent runs, there is nothing to
  interrupt and its button is greyed. A background terminal could only be
  stopped with the experimental `thread/backgroundTerminals/terminate`, which
  DevHub does not use; those are not listed anyway.

**Run in Background.** While the turn waits on a call's work that the CLI
can move — a Bash command running in the foreground, a subagent run in the
foreground — the call's row offers 「バックグラウンドで実行」 at its right: a
button, so Tab reaches it and Return or Space presses it. There is no key for
it: Ctrl+B is the composer's own (back a character, on a Mac), as it was.
Moved, the call returns at once and the turn goes
on; the work is then what any work set going in the background is: the call
runs while it runs and says that it is in the background, the task is in the list
under the composer (opened from there, stopped from there), and its end is a
quiet line under the call. Nothing is moved on DevHub's say-so, and a CLI that refuses says so
in an error notice. Which work can move is
the adapter's to say (`Transcript.foregroundTasks`):

- Claude: the work the CLI has made a foreground task of its own —
  `task_started` with `is_backgrounded: false` and the call's `tool_use_id`,
  which it prints for a foreground Bash command once it has run 2 s, and for
  a subagent registered in the foreground — until the CLI says it moved
  (`task_updated` with `patch.is_backgrounded: true`) or ended (a
  notification), or the call returns. It is moved with the Agent SDK's
  `backgroundTasks(toolUseId?)`, the control request
  `{subtype: "background_tasks", tool_use_id}`, answered `{backgrounded}`.
  (Without `tool_use_id` it moves every foreground task, as Ctrl+B in the
  CLI's terminal does; DevHub always names the call.) The call's result then says _Command was moved to the
  background (ID: …)_ and names its `backgroundTaskId`. One named after it
  returned is `backgrounded: false`: _Nothing was moved to the background:
  the call had already returned._ A session with background tasks disabled
  (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`) refuses: _Background tasks are
  disabled in this session._ The command goes on where it was: it is not
  started again.
- Codex: nothing is offered. app-server has no request that detaches a
  running command, and needs none: with unified exec a command's call returns
  after its `yield_time_ms` (30 s at most) and the command goes on as a
  background terminal by itself.

Each task in the opened list says how long it has run, ticking, in the words
every length of time is said in (`timeLength`: _45 秒_, _3 分 12 秒_,
_1 時間 5 分_). The start is the time the CLI itself wrote on the call that started the task, so a replay after a DevHub restart
reads the same start from the journal: Claude's `timestamp` on the
assistant line that carried the call, Codex's `startedAtMs` on the call's
`item/started`. A task not yet tied to its call, or whose call carries no
time, says no time rather than one DevHub made up. The time is the clock of
the machine the CLI runs on, so an Agent on another machine whose clock is
off reads off by as much.

## What you can do in the GUI, and what you can't

The GUI draws the transcript and lets you:

- write messages at any time: while the Agent is busy they wait, and can be
  changed, removed or sent into the running turn (below);
- attach images to a message by pasting or dropping them (below);
- answer permission and question requests;
- interrupt a turn;
- rewind the conversation to before any of your messages (below);
- message a Codex subagent directly, where app-server allows it (below);
- change the model, effort and permission mode;
- set the Agent's goal, which it then works toward across turns by itself
  (below);
- have DevHub send it the same instruction again at an interval, or once later
  (_A loop_, below);
- use slash commands.

It covers what a turn does, not everything a CLI's own terminal UI has.

**Everything that is drawn**: Markdown with tables and code (coloured once
each block is complete), thinking folded, plans, a compaction as a divider
across the transcript (「会話を Compact しました · 自動 · 150k トークンから 12k トークンへ」; Codex's
too) and, while the CLI is compacting, a dashed
line at the end, 「会話を Compact 中…」, that the divider takes the
place of once it is done (Claude's `system/status` `compacting` until its
`compact_boundary`, a `status` that says otherwise, or the turn's end; a
`compact_result` of `failed` is an error notice with `compact_error`; Codex's
`contextCompaction` item from `item/started` to `item/completed`),
tool calls with their input and output, subagents nested under the
call that started them, images, notices, a turn that was interrupted or failed (with
the CLI's reason), how full the context is under the composer, and pending
requests as cards with the CLI's own choices, and the Agent's goal and its loop
over the composer while it has one (「目標」, 「繰り返し」, below). A turn that completed draws no
divider, and no durations, token counts or cost are drawn for a turn: the
rate limits are the Sidebar's (below). The one exception is a goal's own
spending, since it says how far the Agent has gone on by itself.

**Type follows the terminal.** The transcript's text is a step larger than
`[appearance] terminal_font_size` (15 px beside 13) and zooms with the
terminal: the zoom (`Cmd+Shift+-`, `Cmd+-`, `Cmd+Shift+0` or `Cmd+0`;
67–200 %, `model/terminalZoom.ts`) is the conversations page's own page zoom,
so the transcript, its gaps and measure, the composer and the cards are all
scaled together rather than the text growing inside them. A badge at the top
of the page says the new percentage for a moment (`zoomIndicator.ts`).
Everything fixed-width — code blocks and inline code, diffs, a
command and its output, a tool's input and output — is set in
`[appearance] terminal_font_family`, the same family an Agent's terminal draws
with (設定 → 一般 → エージェントペーン → フォント), followed by the system's
monospace faces for anything it lacks. There is no separate setting: it is
DevHub's one monospace face, so the ids in a failure and the fixed-width fields
in Settings follow it too, and a change to it reaches an open conversation
without a reload.

**A tool call's state** is the glyph at the left of its row: a spinner while
it runs, ✓ done, ✕ failed or denied, – interrupted, ◦ idle, ? unknown. The
glyph carries the word as its accessible name and tooltip, and the right of
the row says only what the glyph cannot: that it is in the background, a
command's exit code, or a state other than running and done (`WORK_STATE_WORDS`,
`model/conversation.ts`). A plain running or
done call has nothing there. A call that set work going apart from the turn
— a command in the background, a subagent in the background, a teammate —
stands for that work: it is running while the work runs and ends as the work
ends, not done the moment the launch returned (`workState`, there too; every
place a call's state is drawn reads it). A
call that itself failed, was denied or was interrupted is that, whatever it
started. A subagent's pane header in the column carries the same glyph.

**A call's readable view** is what it did drawn for reading, under its row
and outside its fold, whatever the call's status; the fold keeps its raw
input and output. Three things are one: the change a file edit makes (a
diff, each line its own row with its old and new line numbers, a long line
wrapping under itself, the file named relative to the Agent's directory when
inside it), the plan the latest TodoWrite set, and the images a call gave
back. A readable view taller than a snippet is cut, its end fading, with
「すべて表示」 to open it whole and 「折りたたむ」 to cut it again; closing keeps
the button where it was on screen, so the conversation does not jump to
what came after. Command output, text results, a question's answer and a
subagent's work have views of their own (the output in the fold, the
answer as your message, the subagent's card) and no readable view.

**A tool call's title** is the tool and what the call does: the argument
that says it for a tool DevHub knows (`Bash: npm test`, `SendMessage:
researcher — status`, `TaskUpdate: 3 → completed`, `ToolSearch: …`), an MCP
tool by its server and tool (`claude-in-chrome · computer: screenshot`), and
any other tool by its most telling argument (a description, command, path,
URL, query, action or name; else its first argument in words), so calls to
tools DevHub has never heard of still read as what they did.

**A path in a title** is said from the Agent's directory, as the diff's
header and the permission card say it (`toolCallWords`), and in a narrow
pane it is cut at its head, so the file's name stays, and a name longer than
the row in its middle; the whole path is in its tooltip. In a line of plain
text (the Sidebar's activity, the window's title) the file's name comes
first and its folder after it. A command is never shortened so.

**A plan** is a checklist, each step with a box that is empty, half filled
while the step is under way, or ticked once done: Codex's plan updates, and
the list a Claude TodoWrite call sets (whose title says how far it has come,
_TodoWrite: 5 件中 2 件完了_). The latest plan is drawn unfolded under its call;
an earlier TodoWrite keeps its checklist folded in its call. The step under
way is also what the Agent's row says it is doing when no call runs.

**What a tool call gave back** is drawn part by part, in the order the tool
gave it:

- An edit (Claude's Edit, MultiEdit and Write; Codex's file changes) is a
  diff in the call's readable view (below): the text the call's input says
  it replaces from the moment the call is made, and the CLI's own patch,
  with its line numbers, once its result gives one. A failed edit shows the
  change it meant to make, and the CLI's words in its output.
- A command shows its output, and apart from it what it printed on stderr
  (Claude keeps the two apart), that it was stopped when it was, and its exit
  code when the CLI says it (a failed Claude command's; a command that succeeded
  shows none, since Claude does not report 0).
- Output too large for the conversation, which Claude saved to a file and
  gave the model only the start of, says so with the file's path and shows
  the start it kept.
- A tool the result made available (a tool search's find) is named.
- An image a tool gave back (a screenshot, a picture it read, an MCP tool's
  image) is a thumbnail under the call, not folded into it, since the picture
  is often the result; clicking one shows it whole. An image the page cannot
  open (a file on the Agent's machine, as Codex's image view names it) is
  named where it would be.
- A Claude command run outside the sandbox (its Bash call's
  `dangerouslyDisableSandbox`) has a faint warm line at the left of its row
  and a small 「サンドボックス外」 beside its title. It is an everyday thing, so it is
  only a hint, in the
  waiting colour of either theme. Codex sandboxes a turn by its permission
  mode, not a call, so its calls carry no mark.
- A block of a tool result DevHub does not know is a warning notice, like any
  unknown part of the conversation, never dropped in silence.

An image in a message of yours is drawn under its words the same way.

**Commands the CLI ran itself** — a slash command such as `/model sonnet`,
or a shell-mode `! ls` — are one quiet line each, the command as typed with
what it printed under it (in red when it printed an error), not a message
bubble. Claude records them as tagged text (`<command-name>`,
`<command-args>`, `<local-command-stdout>` and `-stderr`, `<bash-input>`,
`<bash-stdout>` and `-stderr`); the caveat it writes before them
(`<local-command-caveat>`) is for the model and is not drawn. Output that no
recorded command names is drawn as 「コマンドの出力」.

A slash command sent from the composer (or by a template) is taken as sent
when the CLI says it ran a command, in whichever of its two forms: a
command that expands into a prompt (a skill, `/review 12`) is echoed in the
tagged form above; a local command (`/mcp`, `/cost`) is not echoed at all,
and is often answered by one assistant message of the model `<synthetic>` that
names the command it ran (`local_command_run`) and carries what it printed in
the same tags (`local_command_source`), then the command's `result`. That
message is drawn as the command, in the place the answer came. The command
is matched to the oldest message sending that invokes a command (`/name`, or
`!`), never by its text or its name, because the CLI reads the arguments its
own way and names the command it ran, not the alias sent (`/cost` runs
`usage`). This shape was observed on 2.1.273, 2.1.281, 2.1.283 and 2.1.284
alike; the two fields are not in the Agent SDK's types. Some local commands
print neither: `/clear` prints `conversation_reset` (drawn as a line of its own)
and then only its `result`, and a `/compact` that compacts prints
its `status` and `compact_boundary` and then its `result`.

None of that is what ends the turn, though. **A turn ends on the CLI's own
end-of-turn signal and nothing else**: Claude's `result`, Codex's
`turn/completed`. From the moment DevHub writes a message the Agent is
_working_ (the adapter says a turn is under way), and the end of the turn
that answers it makes it idle again, whatever the CLI printed or did not
print in between: an echo or none, a synthetic answer or none, a compaction
only, an unknown command, an error. Which messages a Claude `result` answers
follows from the CLI echoing every message it reads, in order: the ones its
turn took in (echoed), and no other. A message written before one the CLI
took, and not taken itself, never will be: it is dropped as passed over, a
DevHub bug, said in the conversation (a slash command written before is not,
since a local command is never echoed). The one message a `result` answers
without an echo is a local command: a `result` that took nothing answers the
command waiting that its `local_command` names, as it was written (`reset`
for `/reset`, `cost` for `/cost`, though the command's own account names the
`usage` it ran), never another by its place; a name nothing waiting invokes
is said in the conversation and answers none. A `result` with `num_turns` 0
that names no command answers the oldest command waiting. A `result` the
model ran answers no command it did not take, and one with no `num_turns` at
all is said and answers no command. A command the model runs (a prompt of
the person's own) is echoed by name (`<command-name>`) and taken as the
command waiting that it names. Measured on 2.1.336: a command written during
a turn waits for that turn's end, then runs with a result of its own; words
written during a turn join it or take the next. Words and commands still
untaken after a `result` wait for the CLI to read them, so the Agent stays
working; the one next in line that a turn's end leaves untaken (the oldest
untaken at the turn's end before, or one written with nothing ahead and no
turn open) is overdue, logged and said in the conversation once. The CLI may
have begun a turn by itself in the moment the message was written, and take it
after that turn's end: what was said is taken back then.
For Codex the turn a message went to is in the answer to its
`turn/start` (`turn.id`) or `turn/steer` (`turnId`), and that turn's
`turn/completed` answers it the same way. What is drawn as sending plays no
part in the status. If the CLI never answers because it ended, the Agent
ends as any Agent whose CLI exits does (_The host, the journal, and
restarts_). A turn the CLI starts by itself (a background task's
notification) answers nothing written: it took nothing in, and asked the
model.

**Questions the Agent asks** (Claude's AskUserQuestion, Codex's
requestUserInput) are a card of choices, with a field where the CLI
takes words of your own. When a single-select question's options carry a
`preview` (a mockup, a snippet), the card lays the question out side by side,
as the CLI does: the options on the left, and on the right the preview of the
option the pointer is on, else the one the keyboard is on, else the one
picked, else the first. A preview is Markdown in a monospace box; its lines
keep their spaces and are never wrapped, so an ASCII mockup's columns stay in
line, and a long one scrolls inside the box. A multi-select question shows no
previews, as in the CLI.
A question may be sent unanswered. What answers is made by one rule, the
card's and `agent answer`'s alike (`model/questionAnswer.ts`): an unanswered
question has no entry, and each adapter says so to its CLI, never an empty
text as if it were the answer. Claude's protocol has a text for every question,
so its text says that there is none (`UNANSWERED`, read back as 「回答なし」);
Codex is given an empty list; an ACP agent's question is left out.
`claude -p` does write previews: a model asking in a GUI Agent may give each
option a multi-line mockup (box-drawing characters, Japanese text), and the
card shows it as written. Box-drawing characters take one column of the
monospace font; a full-width character is drawn by whichever font has it, so
it is as wide as that font makes it, which with the default stack is not
exactly two columns — a box with Japanese in it lines up only as well as the
fonts allow.

The card is a panel of the transcript's own, not a tinted box: its border,
and 「回答が必要」 in the waiting colour. Its controls are the ones the
rest of DevHub uses. A question's header is a small caption over its words;
its options are rows of a list as DevHub's pickers draw them — the label, and
its description on one quiet line under it — the pointer washing a row and a
chosen one drawn as the picker's selection. A mark at each row's start says
what the question takes before anything is picked: a ring where it is one
answer, a box where it is several, with a check once picked (the radio or
checkbox itself lies over the row, for the keyboard). The rows run the card's
width, so their right edge is the one the answers under them end at, and each
row's mark is centred on the row. The submit, and a permission's 「今回だけ許可」 / 「…
をいつも許可」 / the denial, are buttons at the trailing end, and exactly one
of them is filled: the first, the answer that goes ahead as asked, which 1
and Return on the focused card press.

**Arriving at an Agent that waits, the keyboard is on its card**
(`ConversationSurface.tsx`, `arrive`): its conversation shown, or the keyboard
placed on its pane from another one. Not while anything is written in the
composer (words, pictures, a waiting message open to be changed), nor on a
card whose answers are not on view: the place you were reading at stays, and
the line over the composer leads to the card. A card that comes up later takes
nothing, and nor does a picker closing over the pane: `focus_question`
(`<D-q><CR>`) goes to it, whatever is in the composer, and the card says so at
the end of its first line while the composer has the keys. `Esc` on the card
goes back to the composer. A key pressed in the
first 500 ms after arriving was typed before what is asked could be read, so it
answers nothing: a digit goes to the composer, Return does nothing.

**The composer has the focus for it** (`cardHold.ts`). A page is given what an
input method composes only in a field, from the key that starts it, so the
card and its options never keep the focus: whatever puts it on one leaves it
in the composer, which gives the card its keys first. The focus mark is drawn
where the keys are, and the composer has neither it nor a caret. So the first
letter of a message typed on a card is composed like any other, and with it
the keyboard is the composer's. A key an input method takes is never the
card's: where it composes digits too (kana), 1–9 are the start of a message
and answer nothing, and the arrows and Return answer. A card's buttons and
fields, and the band that scrolls what it acts on, have the focus themselves.

The keys are drawn on what they press (`requestKeys.ts`, `requests.css`), and
only while they do: on the card with the keyboard, and on no other; their room
is there all along, so nothing moves. A digit past the last answer moves the
card once: it was heard, and is none. One digit is one thing in the whole card: a question's
digits are its options', and its answers go on after the last of them (words of
your own are one), the submit having the send key. They pick in the question the
keyboard is in, the first until it is
in another. A question's card has the keyboard on its first option: 1–9 pick,
the arrows go over the rows (one answer is picked as they go), Space ticks,
Return picks the one it is on, and on one already picked goes on to the next
question still open, then answers. On a card without options the arrows and
Space scroll the transcript. ⌘Return is the filled answer from anywhere
in the card. DevHub's own question about a secret has the same keys, and the
keyboard in its field when it has one.

Once a card is answered the keyboard
goes on to the next card waiting — at once when one is drawn, else to the
composer, and from there to the next one drawn, once no key has been
pressed for 500 ms, unless the composer was used meanwhile
(`window-and-pages.md`, "The keyboard") — so 1 and Return answer one request after another, and what is
typed after the last answer is a message. A card answered with the pointer
hands the keyboard to no card: the composer has it at once, and what is typed
next is a message. So is a character typed on a card that is no answer of
its own (not 1–9, Return, Space or Esc): it goes into the composer, the
keyboard with it. (On a touch screen it is left
alone: the composer's focus brings up the on-screen keyboard.) A reason written
for a denial is sent
with ⌘Return, as everywhere an Agent is written to (Keys, below); its button
shows ⌘↩ where an answer shows its digit, its field says who reads the reason,
and 「戻る」 gives the keyboard back to the card. Their room is in their padding, not
between them: 5px × 14px of padding (`calc` of the spacing tokens), 4px
between two buttons and 4px above the row, so that the target is as large as
the row allows; the rest of
the transcript's inline confirmations (Rewind's, a background task's Stop)
keep their quieter, smaller buttons, since they sit in a line of text rather
than in a card. A row wraps, and an answer too long for it takes a line of
its own no wider than the card, its words wrapping. The rest are outlined, a refusal too — refusing is the
safe answer, so it is not drawn in the danger colour. The digits 1–9 press
the answers in order.

**A permission** for a tool whose input DevHub knows the shape of (Bash,
Read, Edit, MultiEdit, Write, NotebookEdit, WebFetch, WebSearch, Glob, Grep,
Skill: `claude/toolRequests.ts`, the one place that reads its tools' names and
input; what it hands on is a `RequestSubject`, as every adapter's is) is two things: what the call is
for, as the heading — a Bash call's own `description`, else what the tool
does ("Read a file") — and exactly what it acts on, once, in a monospace
block: the command, the path, the URL, the pattern — and for a file tool
(Edit, MultiEdit, Write) the change it makes, as a diff under its path:
`old_string` against `new_string` (each of a MultiEdit's edits a hunk), a
Write's `content` added (`claude/toolInputDiff.ts`, the same function the
call's readable view is drawn from until the CLI's own patch replaces it;
while the card asks, the row above it leaves the diff to the card, so it is
drawn once). Anything else that
changes what allowing it means is a quiet line under it ("Lines 10–14", "In
src", and "Outside the sandbox" in the danger colour). The raw input as JSON
is drawn only for a tool DevHub does not know, or an input with a key it
does not know, so nothing a call carries is ever left off the card. The call's
row above the card stays as it is; an AskUserQuestion's row is called
_質問_, not by the tool's internal name.

**A plan to approve** (Claude's ExitPlanMode, a `document` in `toolRequests.ts`) is
a document, and the card shows it as one: 「この計画で進めますか？」 over its
Markdown, with 「この計画で進める」 and 「計画を直してもらう…」, whose words
reach the Agent as a reason does. Once answered, the plan stays readable under
its call (_計画_), cut to a height as every readable view is.

**A long command never pushes the answers away.** What a request acts on —
the monospace block, an unknown tool's JSON, a plan's words,
Codex's command or file diff — is in a band of its own that scrolls inside,
both ways, past a cap: 40% of the view, as the composer's field is, and in a
short window no more than what is left once the composer and the rest of the
card are drawn (the window's height less 320px), never under three lines. A 300-line script,
a 5,000-character line or a 2,000-character token has the answers right under
its band, so the whole card fits in the pane: the words give way, never the
answers. What the band holds wraps, as tool input does everywhere in the
transcript, and a token with nowhere to break breaks anywhere
(`overflow-wrap: anywhere`): a command is read, not scrolled along. The band
takes the keyboard (Tab), so the arrow and page keys scroll it, and 1–9 and
Return still answer from it. Claude's 「Bash(…) をいつも許可」 can carry the
whole command when no prefix of it would do; its button shows the rule's
first 48 and last 24 characters on one line with the middle left out — the
end says how far the rule reaches (`:*)` or not) — and the whole rule as its
tooltip. Measured in Electron at deviceScaleFactor 2 (900 ×
720, 900 × 340 and 380 × 720): every button inside the card and the pane's
view, the band at 288px (72px in the short window) scrolling 300 lines.

The answer is said **once**, as your message (below). The answered call has
no readable view; its fold keeps **what it asked** for reference
(`ToolEntry.asked`, read from the same record of the answer as the bubble),
over its input and output: each question as the card showed it, every
option, the chosen ones checked, the words written instead, and for a
single-select question the previews beside the options — the chosen one's,
or the one pointed at. Codex's questions are a request of their own rather
than a call, carry no previews, and have only the bubble.

Once answered, **your answer is your message**: the same bubble on the right
as a message you wrote, each question quietly over what you chose — every
option of a multi-select one — or what you wrote instead, as written, with
the note you added to a choice in the CLI's own dialog. It is read from the
record of the answer that is there in every way a conversation is drawn:

- **Claude**: the call's `tool_use_result` (`questions`, `answers`,
  `annotations`), which the CLI prints live, which a replay reads back from
  the journal, and which a resumed session's file keeps as `toolUseResult`. A
  multi-select answer the CLI recorded joined with `", "` is read back option
  by option, so a label that holds a comma is still one option; a declined
  question draws no answer. An answered call whose record has no answers
  breaks the conversation rather than drawing nothing.
- **Codex**: the reply DevHub wrote to the request, live and from `in.log`
  on a replay. A question Codex marked secret is drawn as 「非表示」.
  `thread/resume` hands back no record of the request, so a resumed Codex
  thread draws no answer bubble for questions asked before it.

**What an adapter says in the transcript** (a notice) is a sentence for the
person: what happened and what they can do, in Japanese, with no code, id,
method name or event in it. Every such sentence is in one table
(`model/noticeWords.ts`, `NOTICE_WORDS`), and the `notice` every adapter says
it with (`main/agent/conversation/transcriptWriter.ts`) takes nothing else.
What the provider wrote for the person — a usage limit and when it resets, the
reason an API or a tool call was refused, an error or warning addressed to
them — is content: the notice carries it as `quoted` and it is drawn under the
sentence as a quotation, unaltered. Whether a kind carries such words is
decided in the table (an entry made with `quote` does, one made with `say`
does not), never where the notice is raised. Program matter — DevHub's own
technical account, exception text, codes, ids, the event as it came, a
deprecation note — is the notice's `detail`: logged, never drawn, and offered
on the notice's row only as 「詳細をコピー」, the same words as on a notice of the
board (`main/shell/noticeBoard.ts`). Words an agent addresses to the person
with no sentence of DevHub's needed (its own announcements, a teammate's
message, an away summary) are content and are shown as they came.

**A message the Agent was given that you did not send** — another session's
message passed on, a subagent's or teammate's report, a plugin's prompt,
anything that reaches the CLI as a user message without DevHub writing it —
is not your bubble. It is a muted card on the left, 「エージェントへのメッセージ（あなたからではない）」,
with its words as they came, folded after 8 lines behind 「すべて表示」. The rule is
only who sent it, never what the words look like:
Claude's live messages are matched to what DevHub wrote (`in.log` on a
replay), so anything else is not from you (the CLI also marks as echoes
messages of its own, under its own ids: a model switch's output, a task's
notification queued beside a prompt, words it says nobody typed or names
another origin for; each is read as what it is, and only an echo that reads
as a person's own words DevHub never wrote is said as a warning, its line
in the log); Codex's carry DevHub's own
client id, and a message in a subagent's thread without one is its parent
Agent's. A Claude session read back from its file does not say who sent a
message, so there every message is drawn as yours; in a Codex thread read
back, the Agent's own messages without DevHub's id are yours (typed at
Codex's terminal). What the Agent sends to others is a tool call, and its
row names the recipient (_SendMessage: researcher — …_).

**Keys.** In every field where you write something to send — the composer,
a waiting message being edited, a message to a subagent, an answer typed into
a request — Return (with or without Shift) starts a new line and ⌘Return
sends, saves or answers, whatever the field's button does. While the `/`
command list is open, Return (or Tab) takes the highlighted command, as in any
list, and ⌘Return still sends what is typed. A key an input method is still
composing is the input method's, so Return confirms a conversion and sends
nothing. Esc and Ctrl+C stop a running turn from anywhere in the pane; held
down, they are the one press they began as, so the Esc that closes something
(an edit given up, a list) never goes on to the turn.

Page Up and Page Down in any of those fields turn the page of what is read
over it, and Ctrl+Home and Ctrl+End (⌘ on the Mac) go to its two ends
(`conversation/pageKeys.ts`). A caret that has somewhere to go keeps them: a
draft taller than its field scrolls under its caret until the caret is at
that end, and Ctrl+Home and Ctrl+End take the caret to the draft's end first.

**Stop with nothing running does nothing** (`canStop`): no error is shown, and
an Agent asleep is not woken by it.

**What is asked of the session is Busy until it is so.** Stop (the button and
its keys), a model, an effort, a mode and a profile show the spinner on their
own control in the frame of the press, whatever DevHub or the CLI is doing.
The value shown stays the session's until the session changes it. Two
accounts make up the look, one after the other: the page's own of what it
asked (`shell/conversation/outbox.ts`), until DevHub has written it to the
CLI, and then `Transcript.asked`, which the adapter says for as long as the
CLI has not done it — a stop until the turn has ended, a setting until its
request is answered, Claude's effort until its `/effort` has run, which waits
for the turn that is running. A setting that waits for that says so where it
is Busy, in its tooltip and its accessible name, with what it will be
(`SessionAsk.afterTurn`: 今のターンが終わると High に変わる), so that a wait of
minutes is not read as a hang. A Codex setting asks nothing of its CLI (the
next turn carries it), so it is chosen as it is asked for. A refusal of the
CLI's is a notice in the conversation. What DevHub could not ask at all is
said under the composer, until something is asked again or the session's
state is another (`ConversationSurface`, `askSession`).

**Reading and copying.** The transcript is text: you can drag-select any of
it — answers, code, tool output, a subagent's work — and copy it with Cmd+C.
A copy that runs across a part of a long conversation still being read, or an
answer not formatted yet, waits a moment for it (`--wait-after`); what is still
missing then is not copied, and a notice says so, and to copy again in a few
seconds (`docs/decisions/long-conversations.md`, record 3).
A right-click on a selection offers 「コピー」, the same copy.
Your message has a quiet Copy action under it, always shown, and so has a
turn's answer, under its last piece: it copies the whole answer
(`turnAnswers`). Every code block has one in its header (a preview's copies what it draws; see
"Previews").

**Settings in the composer.** Model, Effort and Permissions sit under the
message box at the same size as what you type. DevHub starts every Claude and
Codex session on a model, an effort and a permission mode it names itself, so
none is left to the CLI's own default: Claude gets `--model` / `--effort` /
`--permission-mode`, Codex `-c model=…` / `-c model_reasoning_effort=…` and
its mode's `-c approval_policy=…` / `-c sandbox_mode=…`. They come from
`[agents.claude]` and `[agents.codex]` in `settings.toml` (`model`, `effort`,
`mode`; built in: `BUILT_IN_CLI_DEFAULTS`, `model/cliDefaults.ts`), and one rule decides between them and a
profile: **what the Agent's command line already names wins, and
`[agents.<cli>]` fills in what it leaves out.** The command line is the
profile's `args` with a model given to the Agent (`agent new --model`) over
them; a Codex profile's `-m` names its model too, and is handed on as
`-c model=…`, which its app-server reads. A Claude profile's
`--dangerously-skip-permissions` names its mode, and so does anything a Codex
profile says of its approvals or sandbox (`-c approval_policy=…`,
`-c sandbox_mode=…`, `-a`, `-s`, `--full-auto`, the bypass flag); DevHub then
adds no mode of its own. A resumed session keeps the model it ran on and is
given the effort and the mode only (neither CLI keeps a permission mode with
the session). The orchestrator's `[orchestrator] model` / `effort` are its
command line in the same way; its mode is `[agents.claude] mode`.

**Auto by default.** Every CLI whose modes DevHub knows starts in its Auto
mode unless told otherwise: Claude's `auto` (its classifier approves what it
judges safe), Codex's Auto (a workspace-write sandbox, its approval requests
routed to its automatic reviewer) and Antigravity's `auto` (its terminal
sandbox, commands that would leave it reviewed by a separate agent).
Antigravity's is `[agents.antigravity] mode`, asked for over ACP as each
session opens ([Google Antigravity](#google-antigravity)). A `mode` that is
in the file and is not one of its CLI's modes starts sessions in the
strictest one until it is rewritten, never in Auto: Claude's `default`,
Codex's `read-only`, Antigravity's `default`; the notice names the key, the
mode in force and the modes it takes (`docs/decisions/layout.md`, record 2,
"A permission that cannot be read is at its strictest"). What any of them
still asks stops on a permission prompt in
the conversation; an Agent the orchestrator manages raises that prompt as an
escalation on the board, which only the person answers
([the orchestrator](orchestrator.md), "The kinds").

So the pickers show those values from the moment the CLI has answered its
handshake; only before that does a picker have no value, and says what it waits
for. Claude's
effort is the `--effort` it was started on until the session itself says
another (`system/init`'s `effort`, on CLIs that publish it) or an `/effort`
has run, and a CLI started again (a rewind, Restart Session) is on its
`--effort` again. Codex names its model and effort when the thread opens.

What follows from `settings.toml` here (the profiles, the defaults) is read
again when DevHub accepts another file (the snapshot's `settingsRevision`): a
conversation that is open follows a mended file at once.

**Defaults for new sessions.** Choosing a row changes this session only.
The row new sessions of this Agent's profile start on carries a 「既定」 mark, and
every other row a 「既定にする」 button (or Option-Return on the
highlighted row), which writes it to `[agents.claude]` / `[agents.codex]` in
DevHub's `settings.toml` and leaves this session where it is. DevHub does not
read or write Claude Code's `settings.json` or Codex's `config.toml` for this.
When the profile's own arguments name the setting, the mark and the button say
so: they win for that profile, and a default saved then is for the others. A
default that cannot be read or saved is reported like any failure.

A model reads by the full name the session reports for it, in the list and
as the current value alike: Claude's choices by the name each resolves to,
with the value `/model` takes beside it when that differs
(`claude-opus-5-5[1m] (opus[1m])`), Codex's by `model`. The CLI's own
display name for a choice is its tooltip.

The model the session reports is found in the CLI's own list the same way
however the session began (fresh, resumed, rewound, or a model picked here):
Claude's handshake choice by its value or the full name it resolves to
(`resolvedModel`), Codex's `model/list` entry by `model`, hidden models
included, every page read. A resumed Claude session keeps the model its
transcript was saved with, so it can be on a `[1m]` variant the list does
not offer (`claude-opus-5-5[1m]` beside a plain `opus`): that name is a
choice of its own, and its efforts are those of the choice the name
resolves to without `[1m]`, which picks the context window, not the model.
A model the list names in no form is still shown and offered by its own
name, and there is no effort to choose, its levels not being known here.
A setting whose value is not known is drawn by its own name (_モデル_) while
there is something to choose for it, and otherwise not until it is known.

**When the CLI switches models mid-turn**, the model shown follows at once,
not at the next prompt. Claude Code says so in a system event, which DevHub
draws as a warning naming both models and for how long:

- `model_refusal_fallback`: the model refused and the answer was retried on
  the fallback. With `scope: "session"` (or
  none, from older CLIs) the session stays on the fallback, and the next
  `system/init` names it; with `scope: "local"` only a subagent's or side
  question's answer came from it, and the model shown does not move.
  What the refused model had already written (`retracted_message_uuids`:
  its messages' uuids, matched as the CLI does on their first 24
  characters) leaves the conversation, calls and anything under them
  included, and is folded into the notice behind 「拒否された途中の回答（非表示）」, drawn as it
  stood. Nothing reads it: not the
  context readout (the size goes back to what it was before the refused
  message), not `agent read`, not a fork's summary or activity. A replayed
  journal reads the same, and so does a resumed session: its file keeps the
  switch as a system record (`retractedMessageUuids`, camelCase there,
  read as stream-json spells it) after the messages it takes back.
- `model_fallback`: the model failed (`trigger`: `overloaded`,
  `server_error`, `model_not_found`, `permission_denied`, `model_blocked`,
  `last_resort`) and the turn went on on the configured fallback. It lasts
  that turn: the next turn's `system/init` names the primary again, and the
  model shown follows it.
- `model_consent_fallback`: a consent gate moved the session off the model
  it asked for, for the rest of the session.

As a backstop, a live top-level message the API says another model wrote
(its `model`, not `<synthetic>`, and not the same model under another name:
an alias, `[1m]`, a dated id) moves the model shown to it, notice or none.
A model picked here mid-turn is not undone by the turn's later messages on
the old one; the next `system/init` settles it. Token usage and cost were
already per message (each transcript message's own `model`), so a switched
turn's tokens count against the model that wrote them.

**Context.** Under the message box, a quiet line says how full the context
window is, 「Context 45% · 90k / 200k」, with a thin meter that turns orange
from 75% and red from 90% (the rule every usage meter keeps). Claude's figure is the
latest top-level message's tokens (input, cache and output), known as soon as
that message arrives, against the context window the turn's `result` reports
for the model; before the first turn ends it reads only the tokens. Codex's is
`thread/tokenUsage/updated`'s last total against its model context window.

**Subagents.** A subagent is a card under the call that started it, with its
work inside. A Codex subagent is running while its thread has a turn running
and finished when that turn ends, whether or not app-server also sends a
`subAgentActivity` item about it. Codex names the call that started a
subagent one of two ways — a `collabAgentToolCall` `spawnAgent` naming the
subagent's thread, or, under multi-agent v2 (which codex 0.158 runs), a
`subAgentActivity` `started` item whose id is the spawn call's — and the
card is linked to the thread by whichever comes first. What the thread says
before its call is named waits, and is drawn under the card once it is; a
thread no call is named for by the end of the conversation's turn is one
warning, not one per item. A Codex subagent drawn as running is 「不明」
once the app-server that ran it is started again (Restart session, live or
read back from the journal), and one read from a thread's history is 「完了」
if the history says so and 「不明」 otherwise, until its thread's own turn
says more. A Claude subagent is running from its call
until its end is told: its call's result, for one run in the foreground; a
task notification, for one started in the background (whose call's result
only says it launched) — a `task_notification` event in stream-json, or a
`<task-notification>` message in the session file, matched by the call's id
or else the task's. A subagent runs only inside the CLI process that started
it: one read back from a session file, or left running when the CLI is
started again (rewind, `/resume`), is 「不明」 unless its end was recorded.
A Claude teammate (an agent team's member, whose Agent call's result says
`teammate_spawned`) runs beside the conversation rather than inside the call:
it is 「処理中」 from its spawn, 「待機」 when it says it is waiting between
tasks, 「失敗」 when its idle notice names a failure, and 「完了」 once its
shutdown is approved. Its protocol messages set that and are not drawn; what
it says in words is a quiet line, 「researcher から: …」. Read back from a
session file, or once the CLI is started again, a teammate nothing more was
recorded about is 「不明」.
A task belongs to the call it was first tied to, for good: a subagent
woken again by SendMessage keeps its task id, and though the CLI then
names the SendMessage call on its task events, the news is the subagent's —
its Agent call runs again, stays in the column and the background tasks,
and ends with it — while the SendMessage call is only the message, done
with its own result.
A subagent outlives what DevHub drew of its session: its transcript is kept
apart from the conversation, through a compaction and across a restart, and
SendMessage can wake one whose Agent call this transcript never drew (it came
before the history read back from the session file, or a rewind cut it). Its
messages still name that call as their `parent_tool_use_id`, so the call is
drawn where the subagent is first heard of, as one started earlier in this
session (`EARLIER_SUBAGENT`), 「不明」 (nothing ties its task to it), with the
subagent's
messages under it. Its task, tied first to the SendMessage call, stands on
that call.
A notification that names only its task is matched through the call that
task belongs to: the one `task_started` tied it to, or, read back from a
session file, the call whose result named that task (a background agent's
id, a background command's `backgroundTaskId`).
Any other background task a call started (a command run in the background,
asked to or moved there by the CLI when it outran its timeout, whose result
names its `backgroundTaskId`) follows the same news on that call; the CLI's
one line about how it ended is a quiet line under the call. Only a
notification no drawn call started is a notice. Its work is drawn in one place at a time:

- One rule lists subagents in the column, in transcript order: a subagent
  until it ends (running, or idle and able to run again), unless you took it
  out with the beside toggle on its card. A subagent that ends (done,
  failed or unknown) leaves, even one you put back; one filling the pane
  stays there until you leave it. Every subagent is reachable from its card
  whether it is listed or not, and 「最大化」 on the card of one that ended
  opens it again. One at work is also in the background tasks under the
  composer (above), which opens it filling the pane; an idle teammate is not
  a background task, and is reached from its card.
- When the pane is wide (1040 px or more), the listed subagents are in a
  column on the right, stacked one above another; one goes back to its card
  when it ends. The beside toggle on the card of one that has not ended
  takes it out of the column, or puts it back; one that ended has no toggle.
- The column is laid out the way VS Code lays out its views. Its left edge
  is a sash: drag it (or focus it and use the arrow keys) to widen or narrow
  the column, between 280 px and whatever leaves the conversation 400 px;
  double-click it to go back to the default share. The line between two
  panes is drawn over the lower one's header, where one ends and the next
  begins; between two open panes it is another sash that shares their
  height (neither under 96 px); double-click it to even them all out. The
  chevron on a pane's header, or the header
  itself, folds the pane to that one header row in its place, the open panes
  taking the room, and unfolds it again. The sizes and folds last as long as
  the Agent's pane does; a pane that leaves the column takes its own with it,
  the others sharing its room in the proportions they had, and comes back
  open at an ordinary size.
- A pane's header actions are icons (each named for the screen reader and
  with a tooltip): the fold on the left and 「最大化」 on the right in the
  column, and ← back to the conversation on the left when the subagent fills
  the pane. The column starts under the pane's handle's line, as the
  conversation beside it does, so the handle covers none of its buttons.
- 「最大化」 fills the pane with one subagent's transcript, and ← in its
  header goes back to the conversation; the composer still talks to the
  conversation. (The side questions have a field of their own, and set the
  composer aside: "A question on the side".)
- When the pane is narrow there is no column: a subagent is in its card or
  maximized.
- The waiting line over the composer finds a request card wherever it is,
  switching back to the conversation if the card is there. It stands only
  while no card of what waits is in view: half of one, or a good part of a
  tall one, takes the line away, and scrolling the card out brings it back.

**An Agent shown as a subagent.** A session DevHub starts for itself on an
Agent's behalf (a fork of the main leader for a delivery, a gate check, a text
step: `docs/orchestrator.md`, "DevHub's own sessions are the leader's
subagents") has a parent (`AgentWire.parent`) and is a subagent of its
conversation. It is placed by the rules above and drawn by the same parts:
listed in the column while it is there, filling the pane, folded, with the
same header, mark and ←. What is its own follows from what it is:

- No call of the conversation started it, so it has no card, and no beside
  toggle, which is the card's. In a narrow pane it is reached from the
  background tasks, idle or not.
- Under its header is its own conversation, its own subagents and background
  tasks included, with a subagent's message box in the composer's place: what
  you send goes to it, as to any Agent. The pane's keys (Stop, Find) stay the
  conversation's around it.
- DevHub closes the Agent when its turn is over. One you are reading then, in
  the whole pane, stays until you leave it with ←: its header says 終了, a line
  that says so is where the message box was, and nothing in it
  acts any more. It is what the page already held, read from nowhere again, so
  it is the same for every CLI; what was still being loaded says in its place
  that it can no longer be read. One in the column leaves it. Its session
  stays to resume.
- What it is doing moment by moment is on its line in the background tasks,
  not in its pane's header.
- Its line's stop button stops its turn, as Stop in a composer does; while it
  has no turn to stop the button is greyed, its tooltip saying why. Whether it
  has one is its conversation's own word (`mayStop`), not its status: one that
  waits for you over a message that did not go runs nothing.
- What it asks counts in the waiting line. Pressed, the line goes to a
  question of the conversation's own first; with none, it opens the Agent that
  asks, or finds the question in it when it is on view.
- What a page's notice would say of it (billed to an API key, stopped at a
  usage limit) is said on this conversation's page, with its name.

**Claude Code: what does not come across**

- Terminal-only commands. `/login` and `/logout` are not offered. `/model`,
  `/effort` and `/permissions` open the composer's pickers instead of being sent.
- The terminal UI's own screens: the interactive `/config` and the
  folder-trust dialog (DevHub asks its own, see
  [Folder trust](#folder-trust-devhub-asks-before-the-agent-starts)).
  `/resume` is DevHub's own picker instead (see
  [Resuming an earlier session](#resuming-an-earlier-session)).
- Hook events. `--include-hook-events` is not passed, and hook events that
  arrive anyway are known and not shown.
- `tool_progress` and `prompt_suggestion`.
- Of the CLI's other system events, each is drawn as what it says or left
  out by a rule, never as an event DevHub does not know: `away_summary` is an
  information notice (「離れていた間のまとめ: …」); `informational` a notice at
  its own level; `model_refusal_no_fallback` an error notice with the API's
  reason (`api_refusal_explanation`); `model_refusal_fallback`,
  `model_fallback` and `model_consent_fallback` a warning, and the model
  shown changes (see "When the CLI switches models mid-turn"); `local_command` the command it ran and what it printed, as a
  command line (above); `stop_hook_summary` a warning only when a hook
  failed; `vcs_state_changed` (a command of the CLI's committed, pushed,
  merged or rebased) an information notice saying what was done on which branch
  (「main をプッシュしました。」), and a kind DevHub has no phrase for says only that the
  repository was changed.
  `permission_denied` (the CLI's own permission check refused a call: a
  rule, or auto mode's classifier) is said on that call, wherever it is
  drawn, as one quiet line — 「自動モードが拒否: Modify Shared Resources」 — with the
  CLI's whole message folded under it, and the call reads 「拒否」; a call not drawn
  is told as a line in the subagent it was made in
  (its `agent_id`, matched as a task notification's task id is), and only
  one that names neither is a line in the conversation.
  `turn_duration` (the transcript draws no durations),
  `bridge_status` (a remote control of the session, not the conversation),
  `thinking_tokens` are not drawn; `background_tasks_changed` is the list of
  background tasks under the composer (above). A system
  event DevHub has never heard of is an information notice (below).
  Every information notice, whatever it reports, is drawn the one way: a
  quiet line in the faintest ink, smaller than a tool row, with no box, close
  to what comes before it, and the event it is about behind its fold.
  Warnings and errors keep their tinted box.
- Thinking the API withholds (it sends the block without its text), redacted
  thinking, and citation deltas.

**Codex: what does not come across**

- Of Codex's own commands only `/model`, `/effort` and `/approvals` are offered.
  They open the composer's pickers. Codex has no protocol-level slash commands,
  and review,
  compact and diff are not wired yet.
- Skills are offered after `$`, as in Codex's own terminal UI, anywhere in a
  message: the enabled ones `skills/list` names for the thread's directory,
  asked once when the thread opens. Each skill a message mentions (`$name`
  starting a word) goes with its words as a `skill` input (its name and the
  path of its `SKILL.md`), the protocol's way of handing Codex a skill. A
  skill added while the Agent runs is offered once the Agent is started again
  (`skills/changed` is not followed).
- Read only routes approval requests to the user. Auto allows workspace
  writes and routes approval requests to Codex's automatic reviewer. Full
  access disables the sandbox and approval requests. A turn's sandbox policy
  takes the place of the configured one whole, so a turn put on Auto is given
  all of the person's `[sandbox_workspace_write]`: more folders, network, no
  `/tmp`, no `$TMPDIR`. A thread that opened on workspace-write says it in its
  opening's `sandbox`. For a Codex started on another sandbox DevHub asks one
  of its own what the configuration comes to (`config/read`,
  `codex/workspaceWrite.ts`) at each start; never the Agent's own, whose
  answer, with an MCP server's keys in it, would be in the journal. Where
  neither says (it did not answer, or DevHub was started again under a running
  Agent), the Auto choice says that they are not used and that Restart session
  reads them again.
- Not drawn:
  - the whole-turn diff (each file change shows its own);
  - the thread list, archive, rename, queue, projects and environments;
  - hooks;
  - automatic approval review progress;
  - raw response events;
  - MCP server events and progress (their status is in the MCP panel, see
    [MCP servers](#mcp-servers-mcp));
  - `command/exec` output.
- A request DevHub does not handle is answered "cannot", and a notice says so.

**Both CLIs**

- **Images** go with a message: paste one (a screenshot) into the message
  box or drop image files on it. Each is a thumbnail over the field with its
  own remove button, and a message can be images alone. The pictures
  DevHub knows are one table (`model/pictures.ts`: PNG, JPEG, GIF, WebP,
  AVIF, BMP, SVG, told by their bytes, and which CLI reads each); one that
  some CLI does not read (a GIF, of which a CLI reads the first frame at
  most, AVIF, BMP, SVG) is sent as a PNG the page makes of it. Any other file
  is refused with a message naming it, not dropped. Claude is sent them as image blocks before the words of its
  stream-json user message; Codex as `image` inputs holding data URLs (the
  file is on this Mac, which need not be the Agent's machine). A message that
  waits keeps its images through an edit of its words, and a rewind puts a
  message's images back with its words.
- An event DevHub has never heard of is not dropped: it is a notice in the
  transcript, and the conversation goes on (its level: "Troubleshooting", "A
  notice about an event DevHub does not know").
- A known event whose shape DevHub does not accept stops a Claude
  conversation as _protocol mismatch_, naming where in the line it went wrong
  and the CLI's version. The transcript up to that point stays readable. This
  usually means the CLI was updated past what DevHub knows.
- A Codex conversation reads past it instead, because the journal is read
  again on every restart and a line refused once would refuse the
  conversation for good: it could never be resumed. A status or kind a newer
  Codex adds reads as a stated fallback, said once as information; an item, a
  notification or a
  line DevHub cannot read is a warning with what came; a request it cannot
  read is answered that DevHub cannot handle it, so the turn is not left
  waiting. Only a `thread/start` or `thread/resume` answer without a thread
  DevHub can read breaks the conversation, and Restart session tries again.
- A Codex turn ends where Codex says it failed. An `error` Codex will not
  retry (the plan's usage limit, a refused request) ends the turn at once:
  every call still running is interrupted, every approval it asked is
  closed, and the error is the turn's end. What Codex says of the turn after
  that (a command's output and result, the turn's own end with its usage) is
  still drawn. An error Codex retries (a rate limit, a dropped stream) is a
  warning, and the turn goes on.

## File paths are links

A path in the conversation that names a file is a link: a click opens the
file at the line or lines it names, in the レビュー tab beside the Agent
(its changes drawn in place; エディタで開く takes it on to the editor), or in
the editor for a file outside the Agent's Workspace (`docs/review.md`, "File
links").

**Where paths are found.** In the Agent's prose and inline code, once the
paragraph has finished streaming; in a tool call's title (_Read: src/a.ts_),
in its output (a command's output and stderr, grep's `path:line:` lines,
Glob's list) and in a diff's file header, which opens the file at its first
changed hunk. Not in a fenced code block of an answer: that is code, and a
word in it that happens to be a file is not the Agent pointing at it.

**What counts as a path.** One word — whitespace, quotes, backticks,
brackets and braces, `, ; | = * ?`, CJK punctuation and full-width forms, and
the other punctuation and symbols (`’ “” … →`) end it, as they end a URL
("URLs in the text"), so a path with a space in it is not found. A file name
running on into Japanese ends at its extension (`src/a.tsを参照` is
`src/a.ts`, `README.mdの通り` is `README.md`); one named in Japanese
(`docs/設計.md`) ends in its extension and is whole. Absolute (`/work/app/src/a.ts`), in the home
directory (`~/notes/todo.md`), or relative to the Agent's directory: a
relative word counts when it has a `/` in it or ends in an extension
(`README.md`). A path has no `:` in it; after the path come:

| Written                                | Opens at                   |
| -------------------------------------- | -------------------------- |
| `src/a.ts:12` or `src/a.ts#L12`        | line 12                    |
| `src/a.ts:12:5`                        | line 12, column 5          |
| `src/a.ts:12-20` or `src/a.ts#L12-L20` | line 12, the first of them |

A URL is never a path, and a trailing full stop is the sentence's.

**Markdown links to files.** A link the Agent writes whose target is not a
URL — `[a.ts](src/a.ts)`, `[a.ts](/work/app/src/a.ts#L12)`,
`[a.ts](file:///work/app/src/a.ts)` — is a file link too, with the same
positions, and opens in the editor rather than being handed to the browser
(which could only refuse it as an invalid URL). It goes through the same
check as a path in the prose before it is drawn (`FileHrefLink`): a link only
once the file is found; a target that names nothing is drawn as its text with
a dotted underline, its title saying what was looked for and where — never a
link that fails
when followed. A link with a scheme
(`https:`, `mailto:`) opens in DevHub's browser (`docs/browser.md`), and an
anchor (`#usage`)
opens nothing.

**Agents are asked to link files.** A bare `a.ts` is ambiguous when the
Workspace has several, and a GitHub link opens the browser, not the file the
Agent edited. So every GUI Agent is told, each time its CLI starts or its
session is resumed, to write the files it mentions as Markdown links to the
local path (`FILE_LINK_INSTRUCTIONS` in
`main/agent/conversation/linkInstructions.ts`):

> File links: this conversation is shown in DevHub, which opens Markdown links
> to local files in the editor. Whenever you mention a file, write it as a
> Markdown link whose target is its local path relative to your working
> directory (absolute only for files outside it), with the line as #L42 or a
> range as #L42-L50, e.g. [src/app.ts:42](src/app.ts#L42) or
> [README.md](README.md). Put a target that contains spaces in angle
> brackets: [my file.ts](<docs/my file.ts#L3>). Never link a GitHub or other
> remote URL for a file that is on this machine.

The rich-output instruction (below, "Previews") follows it in the same text.
Claude gets it as `--append-system-prompt`, after the profile's own: Claude
keeps only the last `--append-system-prompt`, so one in the profile's
arguments is folded into DevHub's, its text first
(`--append-system-prompt-file` adds to either and is left alone). Codex gets
it in the thread's `developerInstructions`, after the `/devhub` skill's
pointer. The
position is asked for as `#L` because the transcript's Markdown reads a target
whose first `:` comes before any `/` (`a.ts:12`) as a URL scheme and drops it.

**Only files that are there.** A word that could be a path is a link only
once DevHub has checked that it is a file on the Agent's machine — this Mac,
or the host an SSH Workspace's Agent runs on — so _and/or_ or _e.g._ stays
text. The check is one `/bin/sh` per batch of paths through that machine's
runtime (`main/agent/conversation/pathLinks.ts`), and its answer is kept for
as long as the conversation is on screen. A relative path is looked for under
the conversation's directory, then its Workspace's folder, and — in the
orchestrator's conversation and its forks', whose words are about the agents'
files — each managed agent's folder on the same machine; the first
that has it is the one linked (`resolveInFolders`). On the Orchestrator
screen, a task's question is looked up in its agents' folders, the
latest first, then the orchestrator's (`taskPlaces`). A link followed to a
file that has gone since says what was looked for, where and why
(`main/shell/fileGone.ts`): the absolute path on which machine, the folder it
was from, whether only the file is gone or a whole folder above it (a
worktree or checkout removed since), and the same path under another open
Workspace — the main checkout, another worktree — when it is there. A
check that could not be made — the machine, its connection or the probe
failed — is said as that (`<path> を確認できませんでした: <host> への接続 が応答しませんでした`), never as "not found": the file was not looked at. A file
that is there is handed to the Workspace's Editor (`docs/editor.md`,
"Opening a file from outside"), which reads it itself; a word that named nothing is
checked again when the Agent's turn ends, since the turn may have made it. A
folder is not a link.

**Which editor.** The Workspace on the Agent's machine whose folder contains
the file; if no open Workspace does, the Agent's own Workspace. It opens
in that Workspace's Editor at its pane, with the keys in the editor
(`routeAgentOpen` in `main/cli/route.ts`; `docs/editor.md`, "Opening a file
from outside"). It is the same open `devhub <file>` makes, weighed the
other way round: a terminal's `devhub` opens in the window it was typed in,
a link opens where the file's folder already is.

**When it cannot.** A file that has gone since the link was drawn, a
Workspace whose editor cannot be reached, or a machine that could not be
asked is said once, the way every other failure in the window is — never
an empty editor for a file that is not there.

## Issue and pull request references open on GitHub

`#128`, `repo#128` and `owner/repo#128` are links to that Issue or pull request
on GitHub, opened as any link is (`docs/browser.md`): DevHub has no Issue or
pull request view of its own for them to open in. A pull request's link has
the pull request's mark and opens `https://github.com/owner/repo/pull/128`;
an Issue's has the Issue's mark and opens `…/issues/128`. GitHub numbers
both in one sequence, so which one 128 is is read, not guessed (see
"Pull request or Issue" below). The grammar
and the choice of repository are one mechanism for every surface
(`model/issueReferences.ts`): the conversation, a thread's text on the
Orchestrator screen, and a terminal's output
([terminal-mode.md](terminal-mode.md), "Links").

**Where they are found.** In the conversation, exactly where paths are: the
prose and inline code once the paragraph has finished streaming, a tool
call's title and output (`git log`'s `(#128)`, `gh`'s lists), and nowhere in
a fenced code block. The two are found by one pass over the text
(`shell/conversation/textLinks.ts`), so a word is at most one of them:
`owner/repo#128` is a reference and not a path, and `src/a.ts#L12` is a
path's line and not a reference.

**What counts as one.** `#` and a number (no leading zero, at most ten
digits), with a repository's name before it or not, and an owner before
that or not, inside one word as a path is. It does not run on from `/`, `.`,
`#`, `&`, `@` or `-` before it (`a/b/c#12`, `&#12;`, `##12`) nor into a
letter or digit after it (`#12a`, so no colour `#a1b2c3` or anchor
`#usage`); anything else may stand either side, CJK included, so `#128を` is
`#128`. A word with `://` in it is a URL, and a `#12` in it is the URL's: a
GitHub link the Agent wrote stays the link it wrote. A Markdown heading's
`#` is never one — it is followed by a space, and the heading's text is
drawn without it. A colour of digits alone (`#123456`) is spelled as a
number and is read as one.

**Which repository**, in this order:

1. `owner/repo#128` is as written.
2. `repo#128` takes its owner from the clones on this machine: every
   Workspace's `origin` and, in a fork, its `upstream`, as the repository
   status already reads them (no disk is searched, nothing is asked of
   GitHub). One clone of that name: that one. Several owners' clones of that
   name: the current repository's owner's, else it is not a link. No clone
   of that name (`C#7`, `PR#12`, `a.ts#12`): text.
3. A bare `#128` whose number was written before with its repository — a
   github.com Issue or pull request URL, `repo#128`, `owner/repo#128` — is
   that repository's; written under two, the later one's.
4. A bare `#128` next in sequence (127 or 129) to a number whose repository
   is known is that one's, and is then known itself, so a run (`#210`,
   `#211`, `#212` after `acme/tracker#209`) is one repository's. Between two
   repositories' numbers, the one mentioned later.
5. A bare `#128` that nothing before it says anything about is read by what
   comes after it in the same text, by 3 and 4.
6. Else it is numbered in the current repository: the Agent's Workspace's —
   the one DevHub reads the Workspace's pull request from, `upstream` in a
   fork, else `origin` (`issueRepository` in the repository status); a
   thread's task's on the Orchestrator screen. With none (an `origin` that
   is not on github.com), it stays text.

A repository merely named nearby moves nothing: after `acme/tracker#7`, a
`#300` is still the current repository's. The guess can be wrong, so the
link's tooltip says what it resolved to (`acme/tracker#211`) before it is
followed.

**What came before.** In a conversation, the entries before the reference's
own, every string of each; then its own text. A Markdown answer is one
document: a number anywhere in it is read by the whole of it (a link written
under it counts), and of two repositories for one number the one written
later in the document wins, unless the same run of text names one first. A
thread's text on the Orchestrator screen is its document alone. A bare
number looks back over the last 200 mentions whose repository is known.

**Which Issue and pull request a Workspace has.** The Issue is the one its
checked-out branch names (`feature/128-…` → #128, numbered where the
Workspace numbers its Issues; `feature/acme/tracker#128-…` → acme/tracker#128,
a tracker's Issue worked on in this code repository, named as GitHub writes a
reference across repositories, so it is never read as the code repository's
own #128), and only that one: a pull
request's own title or closing references never replace it, and a branch that
names none has no Issue on its row. The pull request is the one whose head
_is_ the branch — matched by the branch's name on the remote and the head
repository's owner, never by a commit it shares with another branch. A remote
name that belongs to some other branch is not taken as this one's: the trunk
a branch was started from, or a branch naming a different Issue
(`feature/130-…` still tracking `origin/feature/128-…`); the local name is
asked about instead.

**Pull request or Issue.** The Workspace's own Issue and pull request are
what the Sidebar's status already says they are. Any other number is read
after the link is drawn — never while it is drawn: GitHub's
`issues/{n}`, whose answer marks a pull request (`readItemKinds`), every
reference a document draws in a moment asked in one request, and the answer
kept for as long as the document is open, since a number never changes
which it is (`shell/conversation/itemKinds.ts`). Until it is known, the
link has no mark and opens `…/issues/128`, which GitHub sends on to the pull
request when 128 is one. Not signed in to GitHub, it stays so (the Sidebar
says why); a refusal by GitHub is said once for the request, and the number
is asked about again a minute later when it is drawn again. A number GitHub
has none of in the resolved repository stays a link without a mark. A
terminal's reference is not drawn before it is pointed at, and opens
`…/issues/128`.

Nothing else is asked of GitHub to draw a link. Hovering one says its title
only when DevHub already has it — the Workspace's own Issue and pull request,
from the Sidebar's status — and the URL otherwise. A browser that could not
be opened is said the way every other failure in the window is.

## The Orchestrator screen

The Orchestrator row's screen is two halves side by side: on the right the
orchestrator agent's own conversation — this GUI Agent pane, the same as
every other — and on the left three pages, as tabs (`docs/orchestrator.md`,
"The screen"):

1. **グラフ** — the plan as a layered diagram, left to right: what can be
   worked on now in the first column, top to bottom in the plan order,
   what depends on each right of it, arrowed lines between (a node pointed
   at or focused draws out its own, and its edge turns the accent — one
   line, no ring); a node awaiting an answer glows and ripples outward
   (static under Reduce Motion); each node's state
   (処理中, 確認中, 回答待ち, 待機, 放置 —
   `docs/orchestrator.md`, "What the board shows" —, a gate with its satisfier — or, for one
   DevHub cannot check, its last check and next) and flags (予定超過, 遅れ気味,
   間に合わない, 期限超過) at a glance, with no coloured edges: the
   state word says it. Every node opens a popover beside it — a gate in
   full (every condition uncut, its note), a task in full (state, flags,
   queue place or 実行中, deadline and risk, agents, Issue and pull
   request rows, what is before and after it as links that move the
   popover, its recent history), or a 回答待ち node's question in full,
   answerable there. A task's popover and a question's are one family,
   one column that scrolls as one (nothing in it scrolls apart). A
   question's popover is its task's, the escalation below: the head (the
   task's title and number, its state and flags, its workflow Step, its
   Workspace — a button that selects it as the sidebar does, `t` in a
   task's popover), then the task's controlling Issue and pull request
   rows, then its other facts (agents, other links, pin, start, deadline;
   not what is before and after it: the diagram's lines say that), then the escalation (its kind, title, who raised it,
   for which agent, when, what DevHub recorded, its whole body — the keys
   start there and scroll the popover — the choices and the composer).
   Each fact once: an Issue or pull request is one row however many URLs
   name it (case, a comment's anchor, `/pull/` for an Issue), and no chip
   says it again; a task has one controlling Issue, and any other the data
   has is said once, as an anomaly. There is no button for the full view:
   the popover says all the page does, and a pane too small for it fills
   with it. **A popover is the state of its history entry, not a
   place of its own**: Back and
   Forward bring the diagram back with the popover it was left with —
   following a link out of one and coming Back finds it open, and
   Forward still goes where the link led; Back with one open closes it
   and moves nothing else; and opening, moving or closing one (Escape, a
   click outside, the node again, an answer sent) writes the entry on
   screen, never a visit, so one opened after Back cuts nothing off. The
   mouse's side buttons are Back and Forward there too, not a click
   outside. Everything in a popover wraps and scrolls, never cut. Done work
   is not drawn. Its chips work
   as everywhere — its agents' pills, their Workspaces, link chips (Issue, PR,
   `devhub:`), the Issue rows and the pull request rows, the links in the body; click or
   Enter, and the right-click menu. Jumping to an agent is a
   navigation of its own; Back from the agent comes back to the diagram
   with the popover open.

   **A task's agent pill**, in a task's view and in the popover, is the
   way to it: open, a click (or Enter) jumps to it; stopped, with a
   conversation or without, a click opens it as it ended, whose 「再開」
   resumes it — the path `agent resume <id>` takes, in its own Workspace and
   folder — and jumps to it once it is back (the button shows the spinner
   meanwhile; a second click does nothing). It is the person's own act: never refused for the run
   queue (it counts, and may take it over the limit). A failure stays put
   and is reported as any other. With no conversation to go on with, a new Agent is offered
   in place of 「再開」.

2. **ターミナル** — the orchestrator's folder's terminal.

In the strip they stand グラフ, ターミナル (the arrows cycle between them);
what opens is the tab last shown, else グラフ. There is no questions tab:
a question is answered in its node's popover, or on its task's page
(a `devhub:escalation` link), which is a page over the diagram — its
back link 「← グラフ」 returns to the diagram. The diagram's header says 回答待ち n; a click on it
puts the keys on the first node awaiting an answer.

**`Cmd+Q Cmd+J`** (`toggle_workspace_agent`) has no answer of its own
here: as on any Workspace it goes to the Agent of the row's Workspace the
person was last in.

**The seam.** The board and the leader's pane are the two panes of the
row's locked tab (`docs/orchestrator.md`), and the seam between them is
the tree's: drag it, as any pane seam, and the share is kept with the
tab's layout; a double click makes the two equal.

It follows the light and dark themes through the same design tokens as the
conversation, and every card and task node is a button in the tab order.

**In the Sidebar**, under the Orchestrator row, the group and each lane
start folded and open only when the person opens them, each fold kept for
the session; a Workspace in a lane does not fold — it is always open. A managed Workspace is always its
own row, even with one agent in it, so the Workspace its terminal belongs to
stays a row to see and select. A managed Workspace holding agents of the
person's own is drawn in both places, each row with its own agents, both
shown selected while the Workspace is (`docs/orchestrator.md`, "The
orchestrator's work in the Sidebar"). The lanes are 回答待ち, 処理中 and
待機: there is no 完了 lane. A managed Workspace whose work is done is
closed by DevHub a minute later, a worktree it made for that work removed with
the agents' leftovers in it and its branch kept, any other folder kept and
said, logged in `orchestrator events`; one it
keeps (an agent at work, text not saved in its Editor, a program running in a
terminal the person opened, the person's own agents in it) stays in 待機 with
**要整理** and the reason in its tooltip.

## URLs in the text

A bare URL in Markdown (an answer, an escalation's thread, a
document, an editor popup), in the terminal and in an MCP sign-in's output
is found by one rule (`model/urlText.ts`), so it ends in the same place
wherever it is drawn. remark-gfm's own literal autolinks are replaced by it
(`remarkUrls.ts`): they ran on through Japanese and full-width brackets.

- **Start.** `http://`, `https://`, `ftp://`, `mailto:`, `devhub:` or
  `www.` (opened as `http://www.…`), not run on from a letter, digit or
  `+ - . _ / @`. Japanese may stand right before it: `詳細はhttps://…`. A
  bare `devhub:` link in Markdown is drawn as its chip; the terminal opens
  only the web and mail.
- **What it holds.** Printable ASCII but `<`, `>`, `"` and a backtick, and
  the letters and digits of other scripts (`…/wiki/Zürich`). Whitespace,
  CJK punctuation and full-width forms (`、。「」（）・：！？`), ideographs,
  kana and hangul, and other punctuation and symbols (`“”…→│`) end it:
  `https://example.com/fooを参照` is `https://example.com/foo`, and
  `（https://github.com/acme/app/pull/12）` is the pull request.
- **A raw Japanese path** (`…/wiki/東京`) is cut before the Japanese: a
  browser copies one percent-encoded, which is whole, and Japanese right
  after a URL is almost always the sentence's. `<https://…/wiki/東京>` and
  `[東京](https://…/wiki/東京)` are Markdown's own links and are whole.
- **Brackets and punctuation.** A closing `)`, `]` or `}` at the end stays
  only while it closes one the URL opened (`…/wiki/Foo_(bar)`); trailing
  `. , : ; ! ? ' " * _ ~`, and an entity reference (`&amp;`), are the
  sentence's, trimmed again and again, GitHub's way.
- Markdown's links and code (inline or fenced) are not looked into.

## A link's right-click menu

Every link the conversation's renderer draws has a native right-click menu
(`shell/conversation/linkMenu.ts`, put up by main the way the Sidebar's row
menus are), here and in the Orchestrator's task view alike:

| Link                            | Menu                                                       | ⌘C on it focused |
| ------------------------------- | ---------------------------------------------------------- | ---------------- |
| a `devhub:` chip                | 開く, リンクをコピー, Markdown のリンクをコピー            | リンクをコピー   |
| a file path, a link to a file   | 開く, パスをコピー, リンクをコピー (`devhub:file/…:L`)     | パスをコピー     |
| a URL, an Issue or PR reference | 内蔵ブラウザで開く, システムブラウザで開く, リンクをコピー | リンクをコピー   |
| an image's thumbnail            | 開く (large, in the lightbox), 画像をコピー, 画像を保存…   | 画像をコピー     |

A copy goes through main, which writes the clipboard and says so in the same
quiet コピーしました notice the row menu's copy of a link shows; a `devhub:` chip's
Markdown link names the place, as the row menu's does. A file's path is the
absolute path main found for it. There is no Reveal in Finder: DevHub
has no such action yet.

**From the keyboard.** A link is focusable (Tab); Shift+F10 or the menu key on
it opens the same menu under it — macOS has no keyboard menu key of its own,
so these are DevHub's — and ⌘C with no text selected runs the menu's copy in
the table. A right-click on text selected across a link is left to the page,
so a selection is copied the ordinary way.

## Tables copy as CSV

Raw HTML in an answer is the text it was written as (`<id>` in a command, a
component's name), never markup and never left out; a `<br>` is a line break
and a comment is nothing (`render/markdownHast.ts`).

A Markdown table in an answer scrolls sideways in its own box rather than
widening the transcript (`shell/conversation/Table.tsx`). While the pointer
or the keyboard is in it, a quiet copy button sits in its top corner, in
room the last column keeps for it, and puts the table on the clipboard as
CSV (RFC 4180: a field with a comma, a quote or a line break is quoted). A
right-click offers 「CSV としてコピー」 and 「TSV としてコピー」 — TSV is what a
spreadsheet takes as cells when pasted. Both are read off the drawn table
(`tableCopy.ts`), so a cell is what it shows: a link's text, inline code
without its backticks. A right-click on text selected in the table is left
to the page.

## Previews: diagrams, documents and slides

Some blocks of an answer are drawn as what they say rather than as their
source. Which ones is one registry (`shell/conversation/previewKinds.ts`):
each kind names the fence words and the file extensions it may be, and a test
of the contents (` ```xml ` is an SVG only when it is one `<svg>`; a Markdown
block is a Marp deck only when its front matter says `marp: true`). The kinds
are tried in order, the particular before the general. Every kind is drawn
through one mechanism (`Preview.tsx`): the drawing, in the code block's
quiet icon-only header, with a toggle to its source and back. A kind's drawing is shown
first once its fence has closed; a block still being written is its source,
like any other fence. A drawing that is still loading, or a source that does
not draw, is its code — with one quiet line under it saying why, when it
failed. While the source is shown the drawing stays drawn, so going back is
the same picture (the same slide).

| Fence                                                         | Drawn as                       |
| ------------------------------------------------------------- | ------------------------------ |
| ` ```svg `, ` ```xml ` of one `<svg>`                         | the image it is                |
| ` ```mermaid `                                                | a Mermaid diagram              |
| ` ```marp `, or ` ```markdown ` / ` ```md ` with `marp: true` | slides                         |
| ` ```markdown `, ` ```md `                                    | the Markdown, rendered         |
| ` ```diff `, ` ```patch `                                     | the change, file by file       |
| ` ```vega-lite `, ` ```vegalite ` (a JSON spec)               | a chart                        |
| ` ```html `                                                   | the page, in a sandboxed frame |

Every kind can also be a file the answer embeds (below).

### Opening a drawing large

A click on a picture — a diagram, a chart, an SVG, an embedded image — or on
a slide opens it large (`Lightbox.tsx`): an overlay over the page,
the page dimmed behind it. The header's 「拡大」 button does the same, and
is the way for a page, whose frame takes its own clicks. A picture is fitted
to the window, however small it is; a click on it shows it at its own size,
scrolling inside the overlay to pan, and a click again fits it. A page is
the same sandboxed frame, large and scrollable; a deck is the slide viewer,
large, ←/→ still flipping, and the deck in the answer is left on the slide
the viewer was. Esc, 「閉じる」 or a click outside the content closes it, and
the focus goes back where it was. It arrives the way a popover does (a fade
and a small scale on the motion tokens), and without motion under reduced
motion.

**A picture's thumbnail** — what a message was sent with, what a tool gave
back, an escalation's attachments, in the conversation, an escalation's full
page or a question's popover — stays its size, always:
a click on it, or Return, opens it in the same lightbox, **filling the
window** — enlarged past its own size when the window is the larger; a click shows its own pixels,
scrolled to pan, and back. Pictures in one row — a message's, an
escalation's — are stepped through with ←/→, `2 / 3` under them. Nothing
behind it scrolls while it is open (`overscroll-behavior: contain`). Esc, 「閉じる」
or the backdrop closes it, the focus back on the thumbnail — and so
do **Back and Forward** (the key, the mouse's side buttons, the title bar's
arrows): with a lightbox open they close it and nothing else moves — the
popover or the page under it stays. It is not a place in the history, so Forward never brings one back.
Any page that draws a lightbox tells main while one is open
(`reportLightboxes`, `LIGHTBOX_CALLS`), and main sends the close in
place of the move (`closeLightboxInstead`). Its right-click is the table's above.

### Embedding a file: `![alt](path)`

So that an Agent need not write a big or often-edited picture, deck or page
into its reply again and again, a Markdown image alone in its paragraph
whose target is a file on the Agent's machine embeds that file
(`FileEmbed.tsx`): `![sales](out/sales.png)`, `![](deck.md)`,
`![](charts/trend.vl.json)`. The path is found as a link's is — relative to
the Agent's directory (inside an embedded Markdown file, to that file's
folder), absolute, or `~/…` (`resolvePaths`) — and drawn as the kind its
name and contents say, through the same mechanism as a fence of that kind:

| File                                                | Drawn as                                          |
| --------------------------------------------------- | ------------------------------------------------- |
| `.png` `.jpg` `.jpeg` `.gif` `.webp` `.avif` `.bmp` | the picture (copies as a PNG)                     |
| `.svg`                                              | the image                                         |
| `.md` `.markdown`                                   | the Markdown, or slides when it says `marp: true` |
| `.mmd` `.mermaid`                                   | a Mermaid diagram                                 |
| `.diff` `.patch`                                    | the change                                        |
| `.html` `.htm`                                      | the page, in the sandboxed frame                  |
| `.vl.json` `.vega-lite.json`                        | a Vega-Lite chart                                 |

The header says what the answer calls the file (its `![name]`, else its path)
instead of the language, as a button that opens it in the editor, its path in
the tooltip; the toggle, the copy and the menu are the kind's. An image of
a file inside a line of text is a link to it.

**Live.** While an embed is on screen, every two seconds it asks main for the
file's signature — its size, modification time and (under 2 MB) checksum —
and when that has changed reads the file again and draws it in place, so an
Agent editing a chart file over and over is seen doing it. An embed off
screen, or in a page that is hidden, asks nothing.

**What main reads** (`main/agent/conversation/embedFiles.ts`). The bytes come
from the Agent's machine — this Mac, or the host over its ssh master — in one
`/bin/sh` per question: only a regular file, named by an absolute path, of
one of the types above, and at most 20 MB (a larger one is refused before it
is read). Nothing else of the machine is readable through it, and what is
read is drawn the way the same format in a fence is — as an image, or in a
frame that loads nothing — so a file shown reaches nothing either. A file
that is not there, may not be embedded or will not draw is one quiet line
naming it and saying why. A PDF is not
embedded.

### A picture from the web: `![alt](https://…)`

To fetch a picture is to send its address to whoever is there, and an address
is words the Agent wrote. So drawing one is not a request to fetch it: its
place says what the picture is called and its address, in the box the picture
is then drawn in (4:3 at the column's width, `docs/motion.md`), and a press
fetches it, with every other one of the same message (`RemotePicture.tsx`). An
address asked for once is drawn wherever it is written again, until the window
is loaded anew; a picture that comes later in the message, or in the next one,
is asked for on its own. One that does not load says so, and a press tries
again. A file on the Agent's machine, a drawing and an attachment are DevHub's
own to draw, and are drawn as they arrive.

It is one rule for all Markdown DevHub draws: an answer, an escalation's
thread, a hover, the Editor's Markdown preview, and the same on the phone. A
picture a tool or a message names by its web address (`EntryParts.tsx`) is
drawn by it too, at a thumbnail's size, its call's or message's together.

Once it is shown it is a picture like any other (`OpenPicture.tsx`): a click,
or Return with it focused, opens it in the lightbox, and its menu opens it,
copies it and saves it. A page may not read a picture of another origin, so a
Copy or a Save has main read it again from its address (`readWebPicture`). The
lightbox steps to one nobody has asked for as to any other, and shows its place
there: the step fetches nothing, a press does. A picture that is a link's own
words (a badge) keeps the link's click and menu.

### Markdown

A ` ```markdown ` block is drawn by the conversation's own renderer, one
level deeper, in a frame of its own a step smaller than the answer
(`MarkdownPreview.tsx`) — links, tables, code and math as an answer draws
them. A Markdown block inside one is drawn too, and one inside that is its
source: previews stop at `MAX_PREVIEW_DEPTH`, so a document that quotes
itself is not drawn forever. (Write the outer fence with more backticks than
any fence inside it, as CommonMark asks.)

The copy puts the Markdown on the clipboard as text, with the drawn document
beside it as HTML (`writeClipboardRich`, main's `clipboard.write`): an
editor pastes the source, a mail or a document pastes it formatted. The
conversation's own controls (headers, buttons) are not in the HTML. A
right-click offers 「ソースをコピー」; a right-click on text selected in the
preview is left to the page.

### Slides (Marp)

A ` ```marp ` block, or a ` ```markdown ` block whose front matter says
`marp: true`, is drawn as a deck by Marp Core (`marp.ts`, `MarpPreview.tsx`):
one slide at a time at the column's width, with a quiet line under it —
previous, _3 / 12_, next — and ←/→ while the deck has the focus. The header
holds the toggle, a save button (a native menu: as a PDF, every slide as an
image, this slide as one) and a copy of the slide shown as a
PNG. A right-click offers the same copy, the source's and the saves. A
slide keeps its theme's colours whatever DevHub's theme is: a deck is a
document with a look of its own, copied and printed as shown.

**Safe by construction.** Marp turns the deck into HTML and CSS, and neither
is ever markup in the page. Marp runs with `html: false` (raw HTML in a deck
is its text), no script of its own and emoji as characters (not images from a
CDN), and its CSS loses its `@import`s. Each slide is wrapped with the deck's
CSS in a standalone SVG and drawn as an `<img>` of a `data:` URL — the
diagram's boundary: no script runs and nothing is fetched, so a slide's image
that points at the network is not drawn. Only Marp's lightweight core is
loaded: no math, syntax colouring or Mermaid inside slides.

**Saving.** The page asks main (`main/shell/slideExport.ts`), which asks
where with a save dialog over the window. A PDF is printed by Chromium from
the deck's own markup (its text stays text), one slide a page at the slide's
size (16:9, 1280×720 CSS pixels, unless the deck says `size:`), in a hidden
window made for that print and destroyed after: JavaScript off, sandboxed, no
preload, an in-memory session of its own, a Content Security Policy that loads
nothing but data: images as the document's first element, every request but
its own temporary file cancelled, no navigation and no window. Images are
rasterised by the page at twice the slide's size (or the screen's ratio),
checked to be PNGs by main, and written as the name chosen for one slide or
`<name>-01.png`, `<name>-02.png`… beside it for several. The save dialog asks
before it replaces the one name it was given; before any other file is
written over, DevHub asks the same, saying how many are there, and refusing
goes back to the dialog.

**Loading.** Marp Core is its own chunk, loaded by the first deck.

### Diffs

A ` ```diff ` or ` ```patch ` block with a change in it (a hunk, a
`---`/`+++` pair or a `diff --git` line) is drawn as the change
(`patch.ts`, `DiffPreview.tsx`), its lines as a tool call's or a request's
diff has them (`DiffFile.tsx`): each file under a header naming it — _added_, _deleted_, or
_old → new_ for a rename — its lines numbered as the hunks say, removed on
red and added on green, in the colours of the file's language where DevHub
colours it (each side of a file is coloured as one text, the file before and
after, so a line is coloured in its context). `git diff`, `diff -u` and bare
hunks are read; words before the first file are left out of the drawing. A
toggle in the header shows the lines inline or side by side (old left, new
right, each run of removed lines beside the added run that follows it); the copy
and the right-click copy the patch.

### Charts (Vega-Lite)

A ` ```vega-lite ` block is a chart: its JSON spec compiled by Vega-Lite and
drawn by Vega (`vegaLite.ts`), both chunks of their own loaded by the first
chart. Vega-Lite rather than a charting library with callbacks: a spec is
declarative data — values, marks, encodings — with nothing an Agent could
make run. The chart is drawn headless (a `View` that renders nothing,
written out with `toSVG`) and shown as a picture, exactly like a diagram:
the same header, toggle, transparent PNG copy and right-click menu, drawn in
DevHub's colours on screen (axes, grid, labels and a calm category palette
from the tokens) and in the light copy palette when copied; the spec's own
`config` wins over both. Nothing of Vega is in the page, so there are no
tooltips or actions menu. Its expressions are interpreted
(`vega-interpreter`), never compiled to functions, and its loader loads
nothing: a spec with `data.url` is its source, with a line that says to put the
data in `values`.

### HTML pages

A ` ```html ` block is the page it is, in an `<iframe>` of its source
(`srcdoc`, `HtmlPreview.tsx`) with `sandbox` and no permission at all — no
script, form, popup or same origin, so it cannot reach the page —
under a Content Security Policy that loads only what the page carries
(`data:` images, fonts and styles), placed first in its document and asked
of the frame (`csp`). A navigation of the frame away from its own document
— a link, a `<meta refresh>` — is refused by main (`will-frame-navigate`,
`main/shell/externalLinks.ts`), not sent to the browser. Without script the
frame cannot say how tall its page is: it is 360px high, drags taller, and
scrolls inside. A press in it makes its pane the focused one and gives it the
keys (it scrolls by them); they go back to the composer as the person comes
back to the conversation (`docs/window-and-pages.md`, "A press in a frame").
Its ground is white, as a page's is. The copy and the
right-click copy the HTML.

### Diagrams

A closed ` ```mermaid ` block in an answer is drawn as a diagram, and a
` ```svg ` block — or a ` ```xml ` block whose whole content is one `<svg>` —
as the picture it is (`shell/conversation/Diagram.tsx`); while Mermaid is
loading or drawing, the block is its code.

**Safe by construction.** What an Agent writes is not trusted, and neither is
what Mermaid makes of it. Both are drawn as an `<img>` of a `data:` URL, never
as markup in the page, and a copied PNG is painted from the same image: an
SVG loaded as an image runs no script, fires no handler and fetches nothing.
The markup is only checked to be one `<svg>` and given its namespace and size
(`diagramSvg.ts`). Mermaid runs with `securityLevel: "strict"` and SVG text
labels.

**Large or invalid.** A Mermaid source over 20,000 characters, an SVG over
512 KB, or anything that does not parse is drawn as its code with one quiet
line under it that says why, the way an
unparsable formula is drawn as its source. It never breaks the transcript.

**Colours.** Mermaid draws with its `base` theme in DevHub's tokens
(`--surface`, `--primary`, `--accent`, the lines and washes;
`diagramTheme.ts`), which follow the Workbench's colour theme, and every
diagram is drawn again when the theme or the system appearance changes. An
SVG's `currentColor` is the theme's ink.

**Source, copy, menu.** The header is a code block's, icon-only with
tooltips: a toggle between the picture and its source (「ソースを表示」 / 「図を表示」), and a
copy. On the picture the copy puts it on the
clipboard as a PNG with a transparent ground — rasterised at twice its size
(or the screen's pixel ratio, if higher) with a margin, and written by main
(`writeClipboardImage`, `clipboard.write` with an `image/png` item), since the page's own
clipboard needs the focus; on the source it copies the code. A right-click
on the picture opens a native menu (the Sidebar's mechanism,
`main/shell/contextMenu.ts`): 「画像をコピー（透過）」, 「画像をコピー（白背景）」 and 「ソースをコピー」.

A copied picture is not the one on screen. It is pasted into a document or a
slide, which is almost always light, so it is drawn again in a fixed light
palette (`COPY_THEME` in `diagramTheme.ts`: dark ink, soft fills; an SVG's
`currentColor` is that ink), whatever DevHub's theme is — copied from a dark
theme, the screen's picture would be light-grey lines that vanish on white.

**Loading.** Mermaid is not in the page until the first diagram asks for
it: it and each diagram type are chunks of their own, so the page
starts without them.

**Agents are told.** With the file-link instruction, every GUI Agent is told
about rich output (`RICH_OUTPUT_INSTRUCTIONS` in
`main/agent/conversation/linkInstructions.ts`), on the same one line, and
then about the browser (`BROWSER_INSTRUCTIONS`, `docs/browser.md`: DevHub's
browser through `/devhub-browser`, only a site's entrance opened by its URL
and the rest walked by its links, screenshots of a finished deliverable in
its report, never a Playwright of its own):

> Rich output: DevHub draws closed ` ```svg `, ` ```mermaid `,
> ` ```markdown `, ` ```marp ` (Marp slides, `marp: true` front matter),
> ` ```diff `, ` ```html ` and ` ```vega-lite ` (JSON spec) blocks, and
> embeds a local file written as `![alt](path)`, the path as for a file link
> — PNG/JPEG (e.g. from matplotlib), .svg, .md (Marp too), .mmd, .diff,
> .html, .vl.json — redrawn when the file changes. Keep them self-contained:
> no scripts or external resources (chart data inline in values). A diagram
> or figure: an inline ` ```svg ` first; once it is being revised, write the
> SVG to a file and embed it. The ground is the person's theme, dark or
> light: draw text and lines in `currentColor` (the theme's ink), or give the
> picture a ground of its own (black by default is unseen on a dark one). A
> chart or graph: inline ` ```vega-lite `, or
> embed a script's output (a PNG, a spec file). Slides: Marp, best as a .md
> file embedded. A write-up or document: HTML, best as a file embedded. A
> proposed change: ` ```diff `. Never ASCII art: anything picture-like is
> SVG. Unasked, draw only where a picture explains better than prose, and
> keep it small.

Small and one-off goes inline; what is large or edited again and again goes
in a file the answer embeds, so it is not written out in full each time and
redraws as the Agent changes it.

## Messages that wait, and sending one into a turn

Every message you send is DevHub's first: held, on disk and shown, before
anything is written to the CLI (`AgentConversation.send`, `Transcript.pending`).
So sending waits for no host, however slow or far away, and there is one path
from your words to the CLI. What the Agent is doing decides only what comes
next (`#onItsWay`):

- **The Agent is idle**: the message is on its way. Its bubble is at the end of
  the conversation at once, quieter (_sending_), while DevHub writes it to the
  host, and stays so until the CLI takes it: Claude's echo of the message
  (`--replay-user-messages`), its word that it ran a slash command (above), or
  Codex's `userMessage` item puts the message itself in the same place, and so
  does the end of the turn that answers a local command the CLI never echoed
  (above). A sleeping Agent's CLI is woken first, and the message is on its way
  meanwhile. A message the CLI refused (Codex's `turn/start` or `turn/steer`
  failing) did not arrive: the refusal is a notice, and the message waits again
  in its place and goes by itself (`HeldQueue.refused`). Codex refuses what
  comes in a compaction or a review, which it may have begun a moment before,
  so the message goes once a turn has ended, or five seconds have passed, with
  the Agent idle. Refused again with no turn ended in between, it is held with
  the reason, as one that could not be written is. Which messages were
  written and not yet taken is read from what was written (`in.log`), so after
  a restart such a message is sending again.
- **The Agent is busy** (a turn running, a request waiting, the CLI still
  connecting or being started again by a rewind), or its host is out of reach:
  the message waits.
- **It could not be written**: it is held with the reason, and goes when you
  press Send now, or you change it or take it back. A host that refused it has
  nothing of it. One that did not answer in time may have taken it all the
  same, and the message says so: read the conversation before sending it again.

**The page waits for none of this.** In the frame of the key the message is at
the end of the conversation, drawn as the held message it is about to be, and
the field is empty for the next one
(`shell/conversation/outbox.ts`): sending or waiting by what the Agent is doing,
and behind any sent before it. DevHub's own word of it then takes its place,
the same bubble. Nothing you type or attach afterwards is touched by it, and
messages sent one after another go in that order. The words are never in one
process only: until the conversation holds the message on disk, they are part
of the draft on disk (_The unsent draft_, below), and a page that reloads or a
conversation engine that ends meanwhile loses nothing. Only when DevHub could
not hold the message (its disk refused it, say) is there no message: the words
and images go back into the field, ahead of what you have typed since, with the
caret where it was in that, and the reason is a notice. Nothing else puts words
back into the field.

A message has a name from the moment you send it (`PendingId`, made by whoever
sends it), so asking for the same one twice sends it once. That is what the
phone does when its network gives no answer: it asks again under the same name
until DevHub answers, one message to an Agent after another
(`web/calls.ts`). What is asked for while the phone cannot reach DevHub is in
that page alone until it can.

Waiting messages are the transcript's last lines, oldest first, after the activity line: they
scroll with the rest of the conversation, follow it to its end as new ones
arrive, and a long one is cut to six lines with 「すべて表示」 under it (a find
match in the cut opens it). Find searches their words, not the line that says
where each stands. DevHub's own words for the Agent are in the same list,
each saying whose they are. One behind a message that was not sent waits for you
to send or remove that one, since the order is kept, and its line says so; it
can be sent now itself. What can be done to one is at the end of its line,
always drawn: it does not move with the bubble's width. The Agent has not seen
them yet, so each one can be:

- **edited** in place (⌘Return saves, Esc gives up), the caret at the end of
  its words, in a field that grows with its text from three lines up to the
  composer's own limit. While the editor is open the message is not sent, and neither is
  anything behind it: when a turn ends meanwhile, the next turn waits. Saving
  sends the new words in their turn; giving up sends the old ones. Either way
  the keyboard goes on in the composer. Closing
  the pane or the page with the editor open gives the edit up, and no edit open
  on another (the window's, a phone's);
- **removed**, so it is never sent. A notice quotes it with 「取り消す」, the
  undo a group's changes have, which puts it back where it stood (behind your
  others when the one it stood before has gone). DevHub's own words get no
  such notice: whoever had them said keeps them;
- **sent now**, into the running turn, instead of waiting for it to end.

⌘Return in an empty composer (no words, no images) while messages wait is Send now
for the oldest of yours that is not open for change; press it again for the
next. With words typed it sends them, as always.

When a turn ends, the oldest waiting message is sent and starts the next
turn, and the rest keep waiting for their turn. A message being written can be
neither changed nor removed any more; one you send, change or remove while
another is being written waits for none of that write.

"Send now" is the same action for both CLIs:

- **Codex**: `turn/steer` with the running turn's id (`expectedTurnId`).
  The message joins that turn, as typing during a turn does in Codex's own
  terminal UI.
- **Claude Code**: a stream-json user message with `priority: "next"`. The
  CLI takes it into the running turn at its next step, between tool calls,
  and does not stop the turn. `now` would stop the turn and `later` would wait
  for it to end. When `priority` is left out, the CLI assumes `next`. The
  field is in the CLI's input schema, but Claude's docs don't describe it.

Held messages live in DevHub, not in the CLI or the journal, so DevHub
keeps them itself: each GUI Agent's are in `held-messages.json` beside
`state.json`, written whenever one is added, changed, removed or sent
(`main/agent/conversation/heldMessages.ts`). After a restart of DevHub (or of
its conversation engine) they are in the list as they were — none open for
change — and go as waiting messages do, or wait for your next word to an
Agent whose program is gone ("Its program gone"): none is sent before the journal has
been read up to now, so a turn the replay passes through is never taken for
the Agent being idle. A message is marked as being written before it is
written and taken off the list only after, so it is never sent twice: one
DevHub was writing when it quit may or may not have reached the CLI, and
comes back in the list saying so, as a failure — read the conversation, then
Send now or remove it. One on its way to the conversation engine when that
process ends is main's to hold, and is in what the next engine opens with. A
file that does not read is moved aside to
`held-messages.json.corrupt` and said at start. They live exactly as long as
their Agent: one opened again on its session has the draft back, not them, so
closing an Agent that holds any asks first and says how many are lost
(`closingInterruptsNothing`).

**What DevHub says to an Agent** (a template or Smart Button, an Issue's
first message, `devhub tell`, an extension, the browser's comments, a fork's
first words, the orchestrator's deliveries, a group chat's turn) is held in
the same list, behind every message of yours, and written by the same rule:
at once to an Agent at its prompt, at the end of a turn that runs, and never
while the Agent asks you something. Three things differ. One that a host
refused is tried again by itself, since nobody is there to press Send now; one
that may have arrived all the same waits for you, as yours does. After a turn
that failed, DevHub's words wait for a turn that ends well. And its wording is
not yours to change: you can only remove it, or send it now. Its line in the
list says which of these it waits for. One under its review sheet waits for the
sheet, holds nothing behind it, and cannot be sent before.

The list is the conversation's from the Agent's making on, before its CLI
starts and whatever becomes of the process that runs it
(`main/agent/conversation/heldRecord.ts`), and main tells whoever had words said
what became of them, once: written, taken back, or never delivered since the
Agent ended first. All of the list is on disk but two kinds: one still
under its review sheet (quitting closes the sheet, as Cancel does), and one
whose sender waits to hear what became of it — the orchestrator's
deliveries, which it keeps on its tasks and says again after a restart
(`docs/orchestrator.md`), a group chat's turn, which the group reads back and
sends once if it never arrived (`docs/group-chat.md`), and the browser's
comments, which are lost with a restart while they wait (their drawer has
already let go of them). Words you take out of the conversation are not said
again by the orchestrator: you are done with them. Nothing is held for an
Agent that runs your own command (`custom`): it is refused, with why.

### The unsent draft

What you have typed and not sent is kept, though (`docs/drafts.md` has the
whole rule, every field's): each GUI Agent has one _draft_, the words in its
composer with the words of any waiting message you are changing ahead of them.
It is handed back when the pane attaches again, after a restart of DevHub or of
the page, and comes back into the composer ahead of anything typed since. The
waiting message you were changing goes as any waiting message does (kept as it
was before the change, and sent so after a restart of DevHub or when only the
page went away); the words you were typing into it come back, in the composer.
Emptying the field clears the draft. So does sending, once the message is held:
until then its words stay in the draft on disk, ahead of the field's (`Drafts`),
and a page that attaches meanwhile is given its draft when that is settled. The
images attached are kept with the words.

The draft lives as long as its conversation. Closing the Agent keeps it, without
asking; it is in the composer again when the Agent is reopened, or when any
Agent goes on with that session, and goes when the conversation does.

## Rewinding to an earlier message

Each of your messages has a **Rewind** action beside Copy while nothing is
running and nothing is waiting. It asks first. Rewinding drops that message
and everything after it from the conversation, and puts the message's words
back in the composer, ahead of anything you had typed. Template messages
can't be rewound to. While a turn runs there is no Rewind: stop the turn
first. A rewind that can't be done is refused with the reason.

**Files are not changed back.** Rewinding changes only the conversation.
Files the Agent edited and commands it ran after that point stay as they are.
Rewind says so before it does anything.

How each CLI takes turns back:

- **Codex**: `thread/revert` with the turn the message started
  (`beforeTurnId`), which drops that turn and every later one. A thread is
  cut by turns, so only a message that started a turn can be rewound to. A
  message sent into a running turn has no Rewind. This works only on a
  paginated thread, which is what `thread/start` makes by default
  (`thread.historyMode`). On a legacy thread (an old one resumed) there is no
  Rewind. When app-server refuses, a notice says why and nothing is dropped.
  (`thread/rollback` was removed from app-server; `thread/revert` replaces
  it.)
- **Claude Code**: stream-json has no documented way to take turns back, so
  the host starts the CLI again on the session cut after the message before
  yours: `--resume <session> --resume-session-at <that message>`. This is the
  flag behind the Agent SDK's `resumeSessionAt`, and it drops everything after
  the cut. DevHub doesn't pass `--resume-drops-turn` (the SDK's
  `resumeDropsTurn`). That flag names the one turn a cut is meant to drop, and
  the CLI refuses a cut that drops content from any other turn. A rewind
  deliberately drops every later turn. Rewind needs Claude Code 2.1.223 or
  later, the version that has `--resume-drops-turn`; an older CLI has no
  Rewind. If your message was the first one, there is nothing to resume, and
  the CLI starts a fresh session instead, with a new session id.
- **OpenCode**: ACP has no request that takes turns back, but OpenCode's own
  server does: `POST /session/<id>/fork` with a `messageID` copies everything
  before that message into a new session (documented in OpenCode's server
  API; checked against opencode 1.19.6). So the host stops the CLI and, before
  `opencode acp` starts again, runs `opencode serve` on loopback for a moment,
  with a password of its own (`OPENCODE_SERVER_PASSWORD`, never in an argv),
  forks the session there with `curl`, and stops it (`OPENCODE_FORK_SCRIPT`
  in `opencode/launch.ts`). Its first line says the new session
  (`devhub_forked`), and the adapter goes on with it by `session/resume`, so
  nothing is replayed twice. The session cut is left as it was, and stays in
  the picker. ACP names the replies of a live turn but not your message
  itself, so the cut is made at the reply's `parentID`: a message has Rewind
  once OpenCode's first reply to it has arrived (a message read back from a
  session has it at once). Rewinding to your first message begins a new
  session instead, as Claude does. When the fork fails (no `curl` on the
  Agent's machine, the server not starting), a notice says why, nothing is
  dropped, and the CLI goes on with the session as it was.

The host writes a line of DevHub's own, `devhub_rewind`, into the journal
between the old CLI's output and the new one's. A DevHub that restarts reads
the journal the same way and gets the same shortened transcript.

## A workflow's card

A Workflow call (Claude's multi-agent orchestration) draws a card under its
row (`shell/conversation/WorkflowCard.tsx`): the script's name and errand,
a facts line (its state once it has ended, agents finished of all, time
taken, tokens), a meter of its agents (done, failed, running), then a fold
per phase with its mark and counts, open
while the phase has agents at work or failed. Each agent is a row: its mark,
label, what it last did (its last tool's summary) or its error's first line,
and how long it has run; unfolded, what it was asked and the start of what
it returned. The CLI's line about how the run ended closes the card. No
coloured edge carries the state: the marks and words do.

The adapter folds it from the task events (`claude/taskEvents.ts`, `claude/workflow.ts`): claude
2.1.328 sends the run's whole list of phase and agent rows in each
`task_progress` and the final list in `task_notification`
(`workflow_progress`), and DevHub replaces its rows with each list as the
CLI's own hosts do. A resumed session's file keeps only the call's launch;
`claude/history.ts` reads the run's end from `<session>/workflows/<runId>.json` and
replays it as that `task_notification`. An agent's own transcript
(`<session>/subagents/workflows/<runId>/agent-<id>.jsonl`) is not opened
from its row yet.

## A goal

A goal is an objective an Agent keeps working toward by itself, across turns,
until it is met, paused, cleared or out of budget. Claude Code and Codex have
one each, their own; for an Agent whose CLI has none (every ACP one) DevHub
keeps it. `SessionFacts.goals` says whose it is (`by`: `cli` or `devhub`) and
what it takes, and all three are drawn and set the same way: `/goal <目標>` in
the composer sets it, `/goal clear` clears it, and for Codex and DevHub's own
`/goal pause` and `/goal resume` pause and resume it and `/goal --budget
<tokens> <目標>` gives it a token budget. `devhub --tell agent goal <a> --text <t>|- [--budget <n>]`
and `agent goal <a> pause|resume|clear` ask the same of a GUI Agent (never
the asking Agent's own goal: an Agent's goal is set for it, and Codex records
it as the person's instruction); the orchestrator may run it unasked, as it
may `agent send`. A
`/goal` line is never sent as words: it is read by one function
(`model/goal.ts`, `goalRequestOf`) into a goal request, which is written to
the CLI at once, whatever the turn is doing (a goal is changed most when the
Agent is busy with it), and never held like a message. The line leaves the
field in the frame of the key and is in the conversation as being sent until
the CLI has been asked, as a message is; it stays in the draft meanwhile, and
comes back into the field, with the reason, if the CLI could not be asked. What
the CLI's goal does not take is refused before anything is written, the line
left in the field, with the reason (pause for Claude, a budget for Claude).

Where the CLI has a goal, the goal is the CLI's, and DevHub keeps nothing of it
beyond the CLI's last report. Whoever's it is, it is `Transcript.goal`, drawn
over the composer: the objective, its status
(取り組み中, 一時停止中, 行き詰まり, 使用上限で停止中, トークンの上限に到達,
達成, and for DevHub's own 確認中…, 確認に失敗、再試行待ち with when, 確認に失敗, 確認回数の上限に到達), what it has spent (tokens against the budget, and time, for Codex; how
many checks found Claude's or DevHub's condition unmet, saying which are DevHub's (DevHub が確認), and the last check's reason), and
buttons for what it takes now (一時停止 or 再開, 再試行 where a check failed, and
外す), each the same
request `/goal pause` and the others make. The bar is the conversation's only
readout of tokens and time, because it says how far the Agent has gone on by
itself, which decides whether the person steps in.

**Codex** (app-server's thread goal, `codex-rs/ext/goal` and
`codex-rs/app-server/src/request_processors/thread_goal_processor.rs` at
`rust-v0.165.0`): `/goal` is DevHub's command for it (app-server lists no
slash commands; Codex's own `/goal` is its terminal UI's). The objective is
`thread/goal/set` with `status: "active"` and `tokenBudget` (or `null`, the
configured `[goals] max_goal_token_budget`); a new objective over a goal
there is replaces it whole, cleared first as Codex's terminal UI does (a set
over it would keep its spending and a status its budget ended:
`update_thread_goal` in `codex-rs/state`); pause and resume are `thread/goal/set` with
`paused` or `active`; clear is `thread/goal/clear`. Each is sent with
`origin: "user"`, so Codex records it as the person's instruction. The goal
drawn is the main thread's last `thread/goal/updated` (or none after
`thread/goal/cleared`); a thread opened has none until Codex says, and a
resumed one's arrives right after `thread/resume`'s answer. None of this is
experimental: `thread/goal/*` carry no `#[experimental]` marker at
`rust-v0.165.0` (upstream tests that they do not), and the `goals` feature is
stable and on by default, so DevHub's handshake stays `experimentalApi:
false`. While an active goal's thread is idle, Codex starts the next turn
itself, with a continuation prompt given to the model as context
(`steering.rs`), not as a user message; DevHub reads such a turn as it reads
any turn Codex starts. Not checked against a real run: what app-server shows
of that prompt as items, and how a goal's own turns meet DevHub's waiting
messages (one written at a turn's end may meet the turn Codex starts next and
be refused, which says so), asleep when idle, the prompt-cache keeper and
`agent wait … --until idle`, which all see the Agent idle between two of them.
A refusal
(the feature turned off in `config.toml`, an ephemeral thread, a status with
no goal) is a notice with Codex's words.

**Claude Code** (its own `/goal [<condition> | clear]`, "Set a goal Claude
checks before stopping"): a condition a check reads each time Claude would
stop, sending it back to work while it is not met. DevHub offers it where the
CLI lists it in `system/init`'s `slash_commands` (as the 2.1.281 capture,
`fixtures/claude-session.capture.ndjson`, does)
and writes it as the CLI's own `/goal …` line, the same line the person would
type; a line written during a turn runs at the turn's end, as every command
does. Claude reports the goal as `active_goal` (the Agent SDK's
`SDKActiveGoalMessage`: the condition, `iterations`, `last_reason`; `null`
once cleared or met), which the SDK passes on to its stream. Claude has no
pause of the person's (it pauses by itself when blocked and goes on with the
next message) and no budget. `/goal` alone, which the CLI answers with the
goal it has, is refused in DevHub with the usage: the bar already shows it. Not checked against a real run: whether the CLI
reports `active_goal` as soon as the goal is set, or only after the first
check (the SDK's type says it is "emitted when the user's /goal Stop hook
reports met … or not-yet-met"); until it reports, nothing is drawn.

**DevHub's own** (`goalKeeper.ts`), for an ACP Agent, whose protocol has no
goal. After each turn that completed, with nothing held, on its way or running
in the background, one `quick_text` question (`goalPrompt`, `quickAsk.ts`;
`docs/orchestrator.md`, "quick_text steps") reads the objective, the
conversation's last entries (`activityExcerpt`) and the Agent's last words, and
answers `MET`, `NOT_YET` or `IMPOSSIBLE` with a reason. Not met, the reason is
sent to the Agent as DevHub's message (the origin `goal`, which
`session/prompt` carries in `_meta`, the protocol's place for a client's own,
so that a replay says whose words they are). The Agent's own `/goal`, should it
list one, is not offered: a notice says once that DevHub's is used.

**An Agent closed and opened again** has its goal, and nothing goes on toward
it unasked. DevHub's own is paused, and _再開_ gives it to the Agent again.
Codex's is paused before the close (`#pauseGoal`), since Codex goes on with an
active one as soon as its thread is opened; Codex is given three seconds for
it. Claude Code restores its own with the session and checks it after the next
turn (its documentation; its count of checks begins again). Not checked against
a real run.

DevHub's always ends, and says why it did. While the goal reads 取り組み中, 確認中… or
確認に失敗、再試行待ち, a turn is running, a check is out or due again at a time,
or a message is on its way or ahead of it; anything else leaves it in another status with the reason:

| What happened                                                                                                                                                                                                            | Status               | 再開                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- | ------------------------------------------------------------------------------ |
| The check finds it met                                                                                                                                                                                                   | 達成                 | no                                                                             |
| The check finds it impossible, or three checks in a row found it unmet over turns that called no tool                                                                                                                    | 行き詰まり           | gives the goal again                                                           |
| `[agents] goal_max_checks` checks (30) found it unmet                                                                                                                                                                    | 確認回数の上限に到達 | no: set it again                                                               |
| The turns since it was set spent its budget, and it is unmet                                                                                                                                                             | トークンの上限に到達 | no: set it again                                                               |
| The check failed, could not be read or did not come in time, four times in a row                                                                                                                                         | 確認に失敗           | judges the same turn again                                                     |
| The usage limit                                                                                                                                                                                                          | 利用上限で停止中     | goes on by itself with the next turn (the limit's own resume, or the person's) |
| The turn was stopped, failed or was cut; the conversation was rewound or moved to another session; a message could not be sent; the Agent's program is gone; no tokens are reported under a budget; the person paused it | 一時停止中           | gives the goal again, or judges a turn that ended unjudged                     |

A check that fails, cannot be read or does not come in time is asked for again
after each of `RETRIES_MS` (on DevHub's one timer for what is due
later, `dueSend.ts`), and only then ends the goal. The Agent is sent nothing
meanwhile, and may sleep. 再試行 asks at once, with all the tries before it
again; a message of the person's ends the wait. The time is in the goal's
record, so a DevHub that restarts keeps it.

A budget counts the input and output tokens each turn's end reports (`usage` on
`session/prompt`'s answer, which the protocol leaves open), without what the
cache gave. OpenCode reports it; for another Agent `--budget` is offered once a
turn has. (`usage_update` is how full the context is, not what was spent.)

Nothing starts unless it could be judged: with no usable `quick_text` profile,
setting or resuming a goal is refused with the setting to fill
(`QuickText.ready`). A message of the person's drops a check that is out and
goes first; the turn it starts is judged instead. The Agent is not put to sleep
under a check, and is woken for the message that follows one.

The goal is kept in the journal, one whole record per change (`devhub_goal`,
`ownLines.ts`), numbered, the newest standing. A verdict is kept before
anything is sent on it: a DevHub that restarts asks again for a check that was
out, sends what it had not sent, and sends nothing twice. `agent wait … --until
idle` sees the Agent idle while a check is out, as it does between two turns of
a goal of Codex's.

## A question on the side

`/btw <質問>` in the composer asks about the conversation without joining it:
the turn at work goes on, nothing is added to the conversation, and the Agent
is never told. The question and its answer (Markdown) are in a pane named 横の質問 among
the subagents': in the column beside a wide conversation, filling a narrow
one, with a field for the next question. Filling the pane, that field is the
only one: the composer, the goal's and the loop's panels and the Smart Buttons
come back with ←, and only what waits for the person is still said, in the
line that leads back to it. `/btw` alone opens the pane with what was
asked before. While it is closed, a line under the composer leads back to it. 「メインに引用」
puts a question and its answer in the composer's field, unsent; 「履歴を消す」
takes them all away. Pictures cannot be asked about.

DevHub offers `/btw` in every GUI Agent's composer (`OWN_COMMANDS`,
`model/composerLine.ts`), before a command of that name the CLI lists. An
Agent whose session has no way to answer (`SessionFacts.aside`) refuses it
with the reason, and the line stays in the field: that is an ACP agent that
does not advertise `session/fork`. The person is told that this Agent does not
take side questions; the protocol's name for it is in the failure's detail to
copy and in what `devhub --tell` answers.

`devhub --tell agent ask <a> --text <q>` asks the same from the command line
and waits for the answer. The question is in the pane too, with who asked. The
leader may ask its own members, which it reads and writes to as it is. Any
other Agent, and the leader of one that is not its member, needs the grant
ほかのエージェントに横で聞く (`ask_agents`): in the asking Agent's status bar item
with its other grants ([browser.md](browser.md), "Where they are changed"),
`agent_access_ask_agents`, or `devhub --tell agent-access <agent>
ask_agents=on`. It is off by default, and every Agent starts at `[agents]
agent_access`. Without it the refusal says so and how it is got. A leader's turn
that screens a report may not ask, as it may not read the conversation.

The questions are DevHub's own (`Transcript.asides`, `model/aside.ts`), kept
as lines of its own in the host's `in.log` (`ownLines.ts`), so they are there
after a restart of DevHub; one whose answer had not come says so. They go
when the session does (`/clear`, `/resume`). They are answered one after
another, each on its own from the conversation as it is then, with the
questions and answers before it: nothing runs between two of them. Each comes to an end within
five minutes, by an answer or a reason.

**Claude Code** answers by its public fork (`claude/asideFork.ts`): one
process on the Agent's machine, composed as the Agent's own would be started
again now (backend, account, profile, system prompt) on the model and effort
its session is on, with `--resume <session> --fork-session
--no-session-persistence --max-turns 1`, the question on its stdin, which
then ends. It is no Agent of DevHub's and leaves no session. All tools stay
listed, since taking them off the list changes the start of the request and
the whole conversation would be paid for again without the prompt cache; a
`PreToolUse` hook in `--settings` refuses each one. A profile that gives
`--settings` as a file is refused, since Claude reads one `--settings`. The
pane says ツールなし, and, once the prompt cache has gone cold, about how many
tokens the next question reads again. The control request `side_question`,
which Claude Code has but the Agent SDK does not declare, is not used.

The other two fork it on the Agent's own process, by the same steps
(`asideForks.ts`).

**Codex** answers on the Agent's own app-server (`codex/asideThreads.ts`):
`thread/fork` of the conversation's thread, `ephemeral` so that it is kept
nowhere, with a read-only sandbox and no approvals; one `turn/start` with the
question; `thread/unsubscribe`. It can read files and search, and the pane says
読み取りのみ. A conversation with no turn yet has nothing to fork, and the
refusal says to send a message first.

**An ACP agent** that advertises `sessionCapabilities.fork` (OpenCode and
Antigravity do) answers on its own process (`acp/asideSessions.ts`):
`session/fork`, one `session/prompt`, then `session/delete` or
`session/close`, whichever it advertises. An agent with only `session/close`,
as OpenCode is, keeps the fork among its own past sessions. ACP cannot open a
session without tools: the question says to use none, the first tool call
stops the answer, and every permission it asks for is turned down. In a mode
where the agent asks for nothing before it acts, that first tool may already
have run.

What is said on such a fork is taken before the conversation's adapter reads
it, so none of it is drawn or counted there.

Not checked against a real account, for Codex: a fork in the middle of a turn;
that its request reads the prompt cache; what `thread/unsubscribe` answers for
an ephemeral thread. For ACP: a fork in the middle of a turn, which an agent
may refuse (the reason says to ask again after the turn); that permissions are
asked on the fork's session.

For Claude: that a fork made in the middle of a turn
is taken, and what it sees of that turn; that its request reads the session's
cache (`cache_read_input_tokens`); that the hook refuses every tool; that a refused call ends the run at `--max-turns`;
what the person's own hooks (`SessionStart`, `Stop`) do in it; that the CLI
answers and exits with its stdin at an end. Each of these, going wrong, ends
in a reason under the question.

## A loop

A loop (繰り返し) is the same instruction sent to an Agent again and again, by
DevHub, for every kind of Agent alike:

- `/loop 10m <指示>` in the composer sends it now and then every ten minutes
  (`5m`, `2h`, `1d`; 30 seconds at least);
- `/loop <指示>` leaves the interval to the Agent: ten minutes at first, then
  what it last said with `devhub --tell agent loop next <30s〜1h>`;
- `--times <n>` ends it after that many. One time is a reminder: `/loop 45m
--times 1 <指示>` sends once, in 45 minutes, and leaves nothing behind;
- `/loop pause`, `/loop resume` and `/loop stop`, and the same as buttons on
  the bar over the composer.

`devhub --tell agent loop [<a>] …` asks the same. With no Agent named it is
the asking Agent's own, which is how an Agent told "check in 45 minutes" does
it: what DevHub appends to every GUI Agent's instructions says so
(`linkInstructions.ts`, `LOOP_INSTRUCTIONS`), and so does the `/devhub` skill.
Its own first run comes after the interval, since it is at work already. An
Agent has one loop; setting another takes its place, except that an Agent
cannot put its own in the place of one somebody else set. It may end that one.

While it goes on, the Agent's row in the Sidebar has a mark, and its tooltip
says so (`ongoingWork`).

**When it is sent.** At its time, once nothing is in the way: a turn, a
card, a usage limit that has not reset, a message that waits. One that came due during a turn goes
at that turn's end, also while a goal goes on: the goal is judged by the turn
the loop leads to, and its next words follow that. Meanwhile it is
_実行待ち_, and it goes once, however many of its times passed. What the person
is typing is never touched: a loop's message is one of its own, and the draft
stays. Background work does not hold it. A sleeping Agent is started again
for it, and one it is about to be sent to is not put to sleep first
("Asleep when idle"). At a usage limit it goes on
once the limit is over (the reset and thirty seconds, "Going on after a usage
limit"), and the bar says from when. The resume is about the turn the limit
stopped, so with `[agents] resume_after_limit` off, or the resume cancelled,
the loop goes on all the same; where that turn is to be gone on with, by DevHub or
by the Orchestrator, the loop goes after it. A limit whose reset nothing says is
in its way until something moves the conversation on, and the bar says so. The message is the instruction with a line about how to
end or pace the loop, drawn as DevHub's (`InjectedOrigin` `loop`); a command
of the CLI's (`/loop 10m /review`) goes alone. A message that could not be
sent is said on the bar, that run is left out, and the next comes at its time.

**What it stands on.** One rule in `main/agent/conversation/loopKeeper.ts`,
looked at after every event and at the loop's time (`dueSend.ts`, as for a
usage limit). The loop is a line of DevHub's own in the Agent's journal
(`devhub_loop`, `ownLines.ts`), each change one whole record, so it is where
the Agent is.

- **DevHub restarted**: it goes on. A time that passed meanwhile is not made
  up for; it comes at the next one, so starting DevHub sends nothing.
- **The Agent's program gone** ("Its program gone"): it stands paused and says
  why. Nothing starts a CLI unasked; _再開_ does, and one whose time had passed
  comes at once.
- **The Agent closed and opened again**, on the same session: the same, saying
  that the close paused it.

**What ends it**: stopping it; `--times`; the Agent's own `agent loop stop`;
another session (`/clear`, `/resume`); and two caps,
`[agents] loop_max_runs` (100) and `loop_max_days` (7), both on the bar
and fixed when the loop is set. All but the person's own stop leave the bar
saying which it was, until it is put away.

`devhub --tell agent wait <a> --until idle` says when a loop comes again, and a
task's member that is idle between two runs is not reminded that its task
does not move ([orchestrator.md](orchestrator.md)).

**Claude's own schedules are turned off** in the Claude Code DevHub runs:
`CLAUDE_CODE_DISABLE_CRON=1` in its environment, and `--disallowedTools
CronCreate ScheduleWakeup` (`claude/argv.ts`). They fire only while the
process runs, and DevHub stops an idle one, so what they promised would not
come. The variable alone leaves `ScheduleWakeup` offered (read in 2.1.326).
DevHub's `/loop` stands in the place of the CLI's. A Claude Code that still
lists either tool is said in the conversation. Not checked against a real run.

## Messaging a subagent

A subagent has a message box of its own when its CLI lets you talk to it
directly, and an Agent shown as a subagent always has one. The box goes with its work: under it in the card, or under its pane
when it is in the column beside the conversation or filling the pane. What you
send there goes to that subagent, not to the Agent that
started it. It joins the subagent's running turn, or starts a new turn if it
has none.

- **Codex**: a subagent is a thread of its own, and `turn/start` and
  `turn/steer` take any thread's id. DevHub offers the box only when
  app-server's `thread/started` for that thread says `canAcceptDirectInput:
true`. Codex's own terminal UI uses the same field to decide whether a
  subagent takes input. The field is not in the pinned protocol schema, and
  a thread that doesn't mention it gets no box. Whether a real multi-agent
  subagent says true hasn't been seen yet: DevHub has been checked only
  against a hand-written fixture.
- **Claude Code**: no box. The Agent messages its own subagents with its
  `SendMessage` tool. stream-json has no input that reaches a subagent: a
  user message's `parent_tool_use_id` names where output came from, not where
  input goes, and no control request addresses a subagent.

## An Agent's children

An Agent hands a part of its own work to another with
`devhub --tell agent child --text "<what>"`
(`main/shell/childAgents.ts`), as readily as to a subagent of its CLI. It is
an Agent like any other, of any profile, and is shown and used as a subagent
is: in its parent's conversation, in the list of background tasks and in the
column beside it, with a message box, and nowhere else (no row, no tab).

- **Only the words are required.** It runs in its parent's Workspace, on its
  parent's profile and model; `--profile` and `--model` say otherwise, `--name`
  names it (else its request's first line). It may do what any Agent of its
  profile may, editing files included.
- **Its answer is the command's output**: the last words of its conversation
  once its turn is over and nothing it started works on in the background.
  Asked for with `--background`, or once the command was stopped or has waited
  `MAX_AGENT_WAIT_SECONDS`, the answer comes to the parent as a message.
- **Then it is closed.** Its session stays: the answer ends with the line that
  goes on with it (`--resume <session>`), and New Agent lists it. It is closed
  with its parent too. A restart of DevHub closes it, and tells its parent.
- **Its questions are its parent's**: its CLI's question tool is declined
  (`child_question`) and it says what it needs decided in its answer. What it
  asks leave for (a tool's permission) is the person's to answer, in its
  parent's conversation.
- **It has none of its own**: a session shown in another's conversation starts
  no child.
- A task has one Agent, and what another is wanted for (a review, say) its
  member asks of a child (`docs/orchestrator.md`, "The task's member"). A
  child at work is the member at work
  (`memberOf`, `model/taskMoment.ts`).

## Not signed in, and the CLI in a terminal

A usage limit does not stop the conversation: the CLI says so in the turn
(its message, and a notice), and the next message is written as the CLI's own
prompt would take it. A `rate_limit_event` that names no limiting window
(its `rateLimitType` is optional) changes no window's readout.

When the CLI is not signed in, or its sign-in is refused, the conversation
stops (「認証に失敗」):

- Claude reports it on an answer: an assistant message whose `error` is
  `authentication_failed` (`SDKAssistantMessageError`), or another API
  error whose words say so ("OAuth token has expired", "OAuth token
  revoked"). What the message says ("Invalid API key · Please run /login",
  an expired token) is the reason the failure gives.
- Codex reports it at `account/read` (no account, `requiresOpenaiAuth`), or
  as a turn that failed with `codexErrorInfo` `unauthorized`, or whose
  words say so (a refresh token expired, revoked or already used), with its
  message.
- OpenCode, Cursor and any `acp` agent report it as a refusal
  (`auth_required`, or words such as "Authentication required") of the
  session's opening or of a turn. For an `acp` agent the reason lists the
  sign-in methods it advertised in `initialize` (`authMethods`), since DevHub
  knows no command of its own for it.

The words are read in one place (`signInSaid`), so the stop is the same
condition whichever CLI said it (`signInStop`), in a plain conversation and
for an orchestrator member alike (docs/orchestrator.md, "Stopped members").

The fix is the CLI's own sign-in, in a terminal on the Agent's machine:
`claude auth login` (or `/login` inside claude), `codex login`,
`opencode auth login`, `cursor-agent login`, or what an `acp` agent's own
documentation says (Antigravity: `agy`, or `agy acp --login`). DevHub never
signs in on your behalf, and never sends an `acp` agent `authenticate`. An
`acp` Agent's failure offers no "open a terminal to sign in": its profile's
command is the protocol server, which has no screen to sign in on, and
DevHub knows no other command of its. Then **再試行** restarts the Agent's CLI on the same session
([Restart Session](#restarting-the-session)) — a fresh process, so it reads
the new sign-in — and nothing is lost: once it is ready DevHub writes, for
you, 「サインインが切れて止まっていました。…止まったところから作業を続けてください。」
(marked _停止から再開したときに自動送信_), so the refused turn goes on from
where it stopped. Still not signed in, the new CLI is refused again and the
failure is said again. A turn that failed for any other reason goes on the
same way once the CLI is started again on its session: DevHub writes
「失敗して止まっていました。起動し直したので、止まったところから作業を続けてください。」
(`resumeAfterStopMessage`, `after-stop`).

### How a failure is shown

A failure of a GUI Agent's conversation — authentication failed, the CLI
refused to start, a protocol mismatch, the host lost — and the runtime
failures of an Agent in a terminal are all said the same way, as the trouble of
that Agent's page (`model/agentFailureNotice.ts`, `docs/page-notices.md`):

- **A page notice**, said as DevHub's notice naming the Agent (with
  「そのページを表示」 first), for as long as the Agent's readings say it (keyed `agent-failure:<agent>`, its words moving
  with the failure): the failure's name, its sentence, the detail (the
  CLI's reason and the fix), and its buttons, carried out in main
  (`answerAgentFailure`, which runs one only while the failure still offers
  it; a button's own failure is said as the page's failure):
  - **再試行**, the first: following the conversation again where its
    machine stopped it, launching the Agent again where its launch failed
    (with its profile as the settings have it now), following it again where
    its machine's Tailscale sign-in did not finish, and otherwise Restart
    Session where it can be taken — the same `restart_agent` as the Sidebar's menu. A CLI
    that stopped itself (signed out, refusing to start) runs nothing, so
    nothing is asked first.
  - The way out the failure has: **ターミナルを開いてサインイン** (a plain
    terminal in the Agent's folder on its machine, with its profile's and
    its account's environment, that runs the CLI's own sign-in; no Agent:
    `main/shell/agentCliTerminal.ts`) for authentication,
    **CLI をターミナルで開く** (below) for a conversation DevHub cannot
    follow, of a CLI whose sessions it can name; **エージェントを閉じる** for an Agent
    whose launch failed.
  - A machine waiting on its Tailscale sign-in is its machine's notice, not
    each Agent's: the Agent's notice then offers no button.
- **The page keeps it.** The notice says it as it happens, and goes. For as
  long as the Agent does not go on (its launch failed, or its CLI takes no
  more input), the page says the same where its conversation would be, or at
  the end of what is drawn of it, with the first remedy and the way out
  (`components/shell/AgentStopped.tsx`): the same words and the same
  operations, `agentFailureNotice`'s. The composer of a failed launch still
  takes words, and has the keys; a stopped CLI's stays closed, and the first
  remedy has them.
- **Said once.** It is the page's notice and no other notice of main's;
  its Sidebar row marks the failure too (`agentNote`, its note after the
  name).

### The CLI itself, in a terminal

「CLI をターミナルで開く」 is for the day a new version of a CLI breaks its
conversation view: the session is in the CLI's own storage, and the CLI can
go on with it. It is in the Agent row's menu, in the command line
(`open_cli_in_terminal`), and on the failure's page notice when the
conversation cannot be followed.

- It opens a plain terminal, no Agent, in the Agent's folder on its machine,
  with its profile's and its account's environment
  (`main/shell/agentCliTerminal.ts`, as a sign-in's), and types the CLI's own
  command for the session there, with the profile's command and arguments:
  `claude --resume <session id>`, `codex resume <thread id>`, or
  `opencode --session <session id>`. It is **typed and not run**: Return is the
  person's.
- The Agent is left as it is, so its CLI may be on the same session: a notice
  says to stop the Agent first, or the two write to one conversation.
- The session is the one the conversation says its CLI is in, or, when that
  cannot be read, the one DevHub has on record. With neither, the CLI alone
  is typed, and the notice says so.
- A profile's secrets are not in the terminal's environment, where every
  program run in it would have them; the notice names those the profile has.
  For an Agent on the API key it also says that the terminal runs on the
  subscription.
- It is offered for Claude, Codex and OpenCode. Cursor and an `acp` agent
  have no command DevHub knows for going on with the session.

**A message DevHub queued for a `custom` Agent.** The bottom right of its
pane says what became of it (from an Issue assignment or the Agent actions
sheet): what it waits for, or a cancel. One that could not be sent is a toast
(`inject:<agent>`), with the reason. In a GUI pane a message that went is not
said there, because the transcript shows it where it went, marked by who had it
sent, in one label per origin (`ORIGIN_NOTES`,
`shell/conversation/UserView.tsx`).

**Smart Buttons.** While a GUI Agent is idle (or done but for something it left
running in the background), one row — a grip, the automatic actions' bolt, then a
pill per button — stands on its composer's top right edge: what
the Workspace's repository says could be done next — commit, push, open a
pull request, get a draft ready, address review comments, fix CI
(`smartButtonTriggers` in `model/agentActions.ts`, read from the repository status the Sidebar already
has; nothing is polled for them). A terminal has none: the state of the
person's own command is not known, so there is no moment to offer it
anything. Each is an Agent action whose trigger
holds and whose `button` is on; pressing one queues its wording exactly as the
Agent actions sheet does: until it goes it is among the waiting messages. They go when the Agent starts working or the condition stops
holding. There is no box round them: what to say next belongs to the
composer, not to the transcript, so the row stands on the composer's edge
(on the goal's and the loop's panels, when they stand on the composer)
as its accessory, and it is at full strength whenever it is there — a
suggestion seen is seen plainly. Each pill is a hairline on the
conversation's own opaque ground with its words in the secondary ink (dragged
over the transcript, the row covers it where a pill is); a row too long for the
pane wraps, still flush right. On the composer it has a strip of its own under
the transcript, as tall as it is and kept while no button is offered. Any part of it drags it anywhere in the pane, a button included: a press
that moves more than the threshold (`isDrag`) is a drag and
presses nothing; one that does not, a trackpad tap included, is a click of
the button under it. With anything in it focused, ⌥ and the arrow keys move
it 8px at a time. Within `SMART_BUTTONS_SNAP` of the composer's top edge
— or its right edge, when there is room beside it — the box snaps to that edge
(gliding onto it in 180ms, and springing back after the pointer, with a little
overshoot, when it is pulled off; carried freely it is exactly under the
pointer, and under Reduce Motion it never glides) and is dropped _anchored_: remembered as an edge and a distance along it, and
measured from the composer every time it is drawn, so it rides up as the
composer grows with a long prompt. Dropped anywhere else it is free:
an offset from the pane's right and bottom edges, drawn standing on the composer and its panels while those reach over it. Main remembers the spot for every GUI Agent (`state.json`
`smart_buttons.gui`:
`{"anchored": "top" | "side", "along": px}` or `{"right": px, "bottom": px}`;
absent is the default, anchored on the top edge), and a double-click between
the pills (not on one) — or ⌥Home — puts it back; a drop on the default spot is the default and
is forgotten.

**Automatic actions.** An action whose trigger may be automatic
(`AUTOMATIC_TRIGGERS` in `model/automaticActions.ts`: commit, push, review
comments, failing CI) is switched in the header only: its bolt (with a count of what is on) opens the switches
for every such action, whether or not its button is on screen, each with a
line saying what makes it fire. A button whose action is switched on is edged in the accent; one whose condition does not hold is still drawn in its place, edged but not pressable (`aria-disabled`), since it fires on its own.
An automatic action is sent on its own when its button would appear, and
when it is switched on while its condition already holds. The
choice is on the Agent (`Agent.automaticActions`, the `set_automatic_action`
intent), off by default and not restored after DevHub restarts. Main decides
when, on the two clocks the conditions move on — the projection (an Agent going idle, a box
ticked) and the repository status (comments, CI) — and sends through the same
`runAgentAction` a press does. A condition is read as a run of events: an
episode starts each time it starts to hold, and for review comments a rise in
the number of unresolved threads is a new event within one; another pull
request is another episode. Each event is sent once, and an event answered
by a press of the button is not sent. Ticking a box while the condition holds
sends once (and so does an Agent that reappears with the box ticked); un-ticking
and ticking again sends once more. A reading with no repository status is no news, not the end of an
episode. Nothing goes to an Agent that is not idle or has something queued,
and one trigger at a time, in trigger order, so pushing is decided on the
repository committing left. With no button offered and nothing switched on
there is no box: only the bare bolt stands where the box would, shown while
the pane is pointed at — an empty box with a bolt in its corner would read
as buttons that had failed to appear.

## Resuming an earlier session

An earlier session is taken up in two ways: **New Agent** (and Assign
Issue's agent step) offers the folder's earlier sessions under its new ones
(below), and **`/resume`** inside a GUI Agent (below) has that Agent go on
with another session.

**The agent picker.** New Agent's rows are 「新しいエージェント: …」, one per profile, in
the settings' order, and under them the
earlier sessions of each Claude, Codex or OpenCode profile that ran in the folder the
Agent is for, newest first across
profiles, each with its title (the precedence below), how long ago it last
changed, and the git branch it was on when the CLI recorded one (Claude's
`gitBranch`, Codex's `gitInfo.branch`). A session two profiles of one kind
both list is offered once, under the first. Cursor and custom profiles keep no
sessions DevHub can list, so they have their New row only.

OpenCode's sessions are read with its own documented commands, on the
folder's machine, with the profile's program and environment:
`opencode session list --format json` run in the folder (the sessions of the
project it belongs to, each with the directory it ran in, of which those of
the Workspace's checkouts are offered) and, for the preview,
`opencode export <session>` (its messages' text parts). OpenCode records no
git branch for a session, so its rows have none.

- **Which folder.** The Workspace's own, on its machine, and every other
  worktree of its repository (`git worktree list`), including the ones
  removed since: a session that ran in a folder under DevHub's worktree
  prefix beside the clone (`<repo>_…`) is that worktree's, and so is one
  that ran in a worktree DevHub itself removed, whatever it was named
  (`--worktree-name`). git forgets a removed worktree and such a name says
  nothing, so closing a Workspace with its worktree writes the relation
  down (`removed_worktrees` in `state.json`, `model/removedWorktrees.ts`:
  machine, clone, folder, branch; newest 300), and that branch, not the
  one the CLI last wrote in the session, is the one it is made again on.
  A worktree named by its caller and removed outside DevHub, or before
  DevHub kept this, is still listed under no clone. Claude's
  listing reads each checkout's `projects/` folder, every one under that
  prefix and each recorded folder's; Codex is asked with every checkout's
  `cwd`, and its newest threads are looked through for the prefix and the
  recorded folders. A folder git says is in no
  repository (`not a git repository`) lists its own sessions only. Any
  other failure of git there (no git on the machine, a refusal, a timeout)
  refuses the listing with git's reason, in the sheet's note, in `devhub
--tell session list` and on the log (`[sessions]`), rather than listing this
  folder's sessions alone as if there were no other worktrees.
- **Another worktree's session** says which, after its time, and that a removed
  one is made again. A session is its checkout's work, on that checkout's
  branch, so
  taking one goes on with it _there_, never in the Workspace the list was
  asked for (`sessionWorktree.ts`): that worktree's Workspace is opened (or
  focused) and a new Agent of the profile starts on the session in it. A
  removed worktree is made again on the branch the session was on (local,
  or a remote's checked out as a local branch tracking it), at the folder
  it ran in when that path is free, which is where Claude looks for the
  session; otherwise at DevHub's usual name for the branch's worktree, or
  in the worktree that branch is checked out in already. A branch that is
  gone everywhere is cut again under its name from the default branch,
  and a session that recorded none gets one named for its folder, cut the
  same way: the conversation goes on there and its Agent puts the work
  back (what was only on the deleted branch is not brought back). A
  removed worktree is never in the way of a resume. Claude keeps a
  session under the directory it ran in and resumes only what is under the
  one it is started in, so when the folder differs the session's file is
  copied under the new one's name (the original is left). `/resume` inside
  a GUI Agent does the same: the other worktree's session goes on in a new
  Agent there, and this one is left as it is. Assign Issue's agent step and
  the workspace picker's Command gesture list the folder's own sessions
  only.
- **A resume is checked before anything is drawn**
  (`model/resumeObstacle.ts`, one check and one sentence per obstacle).
  A session Claude no longer keeps where it ran is refused before a
  worktree is made (`ResumeRefused`). A refusal has opened and drawn
  nothing, so nothing is taken back; it is one notice
  (「このセッションを続けられません。」) with the obstacle's sentence and the
  program's detail in the journal. Any other failure of the resume (a
  machine that does not answer) is reported by whoever asked.
- **A task's agent whose folder is gone** (`agent resume %T`, the task's
  pill) is listed by the one clone it was a worktree of, never by the
  folder itself: a folder that is not there has no real path and lists
  nothing. No such clone, more than one, or a file in its place is said
  before any session is listed or anything opened; a branch that is gone
  is cut again, as for a session's row.
  These refusals are typed (`ResumeRefused`, carrying the obstacle): the
  CLI prints its own English sentence, and the window words it from the
  one table (`obstacleSaid`), never from the message. The pill reads the
  same check from the task's record: what the folder is (a file, or gone
  with no one clone to make it again) is asked of the filesystem once when
  the agent stops (`ResumeFolders.folderObstacle`) and again when it is
  resumed, which writes what it finds (`TaskAgent.folderGone`, dropped
  when the folder serves). Main reads `taskAgentObstacle` from the records
  and what it holds in memory — the profiles, the open workspaces, the
  worktrees DevHub removed (`removed_worktrees`), so opening the clone or
  DevHub's own removal of the worktree is seen at once — on launch, on
  each save of the state and whenever a record changes, and puts the
  answer on the board (`TaskAgentWire.obstacle`); drawing a pill never
  probes a folder. Such an agent reads 「停止中 ·
  再開できない」, not 「再開できる」 (`model/stoppedAgent.ts` says every
  stopped Agent), with the obstacle's sentence in its
  tooltip (and in the Sidebar row's facts). The pill can still be pressed:
  it opens the ended conversation, which carries the sentence. Where the
  person can take the obstacle away (`obstacleYields`), its 「再開」 asks
  main, which checks again and either resumes it (the obstacle has
  cleared) or refuses with one notice carrying the sentence; where they
  cannot, a new Agent in its Workspace is offered instead. `agent resume %T` makes the same check first, so it refuses what
  the pill says is in the way, and makes a removed worktree again on the
  branch the task's record names; it never goes by the branch the CLI last
  wrote in the session, which may be one checked out in another folder.
- **Resumable is one fact**: DevHub has the
  CLI's session id, the CLI resumes sessions, a profile of that CLI is
  configured and the folder is there or can be made again. Whether the
  CLI still keeps the session is asked of its own store by the id
  (`sessionPresent`: Claude's file under the folder's project directory, a
  Codex rollout named for the thread — in the day's folder its UUIDv7 id
  names, and the days beside it, or in `archived_sessions`, never a walk
  of the tree; OpenCode's listing of the folder) — never by looking for it
  in a listing, which offers only the newest few (`LISTED`), and a member's
  session can be older than those. It is asked only when it matters: once when the agent stops (a
  CLI that stopped before it wrote the session down keeps none), and again
  when the person or the leader resumes it. The answer is the task's
  record (`TaskAgent.sessionGone`), which the pill reads: drawing the
  board, or reading its obstacles on a save, never asks the CLI's store. A resume that finds the session gone refuses and writes the
  record, so the pill stops offering it. Each check that fails is an
  obstacle of the one table (`model/resumeObstacle.ts`), said with what
  the person can do (open the clone, put the profile back, start a new
  agent) — a record from before DevHub kept where its agent ran included;
  the pill does not offer what one of them refuses.
- **Resume tears down, then starts afresh.** A row still running the
  session — the task's own, or another known to run it — is left alone
  when it is well (`agent resume` says it is open). When it is broken (a
  failure on its row: the CLI exited, its host or journal was lost; or a
  Stop that did not finish) it is stopped first, its pane and CLI ended,
  and the CLI is started again on the session id: never a second CLI
  beside a leftover of itself, and never an error instead. A failure on
  the way that is a machine's or a CLI's answer (sessions not readable, a
  launch refused) is its own named notice, not a bare error.
- **Typing** narrows the rows by title (and by profile and branch), the New
  rows too. The highlighted session is previewed beside the list, as
  `/resume` previews it.
- **Not waiting.** The New rows are drawn at once; the sessions are read on
  the folder's machine after the sheet is up, and fill in as each profile's
  listing answers, with 「以前のセッションを読み込み中…」 until they all have. A listing that
  fails says why in the sheet's note
  (`sessions_unreadable`, or the profile's own refusal), and the New rows stay.
- **Taking one.** Return starts a new Agent from that profile resuming the
  session (a launch that resumes, below), ⌥Return beside the editor,
  exactly as a New row does.
- **Assign Issue** makes the folder before it asks which agent. Its agent list
  also has an **エディタだけを開く** row, after the New rows (so Return still starts the
  first
  profile): it opens the folder as the selected Workspace with its editor, and
  starts no agent and sends no Issue prompt. In "Where to work on
  owner/repo#128" the rows that create `feature/128-wip` (in a new worktree,
  or in the root checkout) come last, after the existing branch's rows and
  「ルートのチェックアウトをそのまま開く」, so Return on the sheet as it opens never
  cuts a branch; `↑` from the top reaches them. This is the rule of every
  DevHub picker: a row that makes a branch is listed last and is never the
  default while any other row is there. Once the person picks a row of "Where to work
  on owner/repo#128", DevHub does the folder work and nothing else: it creates
  the worktree, or takes the worktree that branch is already checked out in,
  or the root checkout as it stands. A new worktree is named for the Issue,
  not the branch: `../<repo>_128` for Issue #128 whichever branch it holds
  (`feature/128-wip`, or the name it is renamed to later), and for a pull
  request the Issue its branch names (`feature/128-…` → `../<repo>_128`, the
  same rule the Sidebar links a Workspace to its Issue by; a tracker's,
  `feature/acme/tracker#128-…` → `../<repo>_acme-tracker-128`), or the pull
  request's own number when the branch names none. A branch already checked
  out is found by git's record of which worktree holds it, whatever that
  folder is called. When `../<repo>_128` exists holding a different branch, or
  is not a worktree at all, nothing is made and the reason is said. A
  worktree's Workspace has its row in the Sidebar from there on, which says how
  far it is ([decisions/window.md](decisions/window.md), 8). It is not selected
  and no editor starts, so the keyboard stays in the picker. It then asks which agent with
  New Agent's picker, about that folder by its path on its machine: New rows,
  the folder's earlier sessions with their preview (read by cwd, as New
  Agent's are), ⌥Return. An existing worktree or the root checkout
  offers its sessions — the session that wrote a pull request is there when
  review comments arrive; a worktree just created has none, so it offers the
  New rows only. Choosing the agent is one act: the folder is opened as the
  selected Workspace (or the Workspace already open for it is selected), the
  Agent is created there — the editor starting as it does for any Workspace,
  the keyboard landing as arriving at a Workspace puts it — and the Issue is
  told to it: the action's template is queued (after the review sheet, when
  the action asks for one) and sent when the CLI is idle, a resumed one
  included. A folder that cannot be made (a directory in the way, a branch
  nowhere to be fetched) is said under the branch question and no agent is
  asked about; a fetch that failed asks whether to start from the copy on disk
  first. An agent that cannot start is said under the agent question.
  Escaping the agent question goes back to the branch question. A worktree it
  created stays, with its Workspace among the rows (closing that asks whether
  to delete the worktree, as any close does), and the branch question offers it
  next time.
- **Several at once in one clone** (`agent new --branch`, `workspace open
--worktree`, Assign Issue, the picker's branch rows, a resume that makes its
  worktree again) take turns (`main/shell/repositoryTurns.ts`): fetching, and
  looking for a branch and making its worktree, are one at a time per clone,
  which is its common git directory on its machine, whichever of its
  checkouts was named. Those that came before a `git fetch` began share its
  result, a failure included, so launches together fetch once; one that comes
  while it runs gets the next. Two that want one branch get the one worktree.
  A branch that has its worktree already is answered without a turn. A git
  outside DevHub that holds a lock of the clone (a `git fetch` in a terminal)
  is waited for, 15 s at most, and what it refused is run again
  (`main/shell/gitContention.ts`); after that the launch is refused with the
  lock's path, the git that may hold it, and what to do. DevHub deletes no
  lock file.

A launch that resumes is an ordinary launch whose arguments end with the
terminal mode's resume: `--resume <session id>` or `resume <thread id>`. They
are part of the Agent's recorded profile, so a restart of DevHub knows what
it resumed.

- **Claude GUI** runs `claude --resume <id> -p …` in stream-json. stream-json
  prints nothing of the past, so DevHub reads the session's file at launch
  and writes its conversation at the head of the journal, before the CLI
  starts, as `devhub_history` lines: the chain of messages from the last one
  back to the first (a rewound branch and a subagent's lines are not part of
  it; across a compaction the earlier messages are). A record's parent is the
  last line above it with that uuid (Claude writes some records twice under
  one uuid), or the last line with it when it was written only after its
  child. A record whose parent names nothing the walk has not drawn yet goes
  on at the conversation standing above it in the file (the last line of the
  main chain above it): a compaction boundary's logical parent can be a
  reminder Claude wrote only after the summary, under it, or not be in the
  file at all. The adapter draws them as
  the entries a live turn makes, without a turn running. The task
  notifications Claude recorded (as user messages or queued commands) come
  along, and end the tasks they name; they are nobody's words and draw no
  message. So does the rest of what a live conversation would have shown:
  the system events on the chain (the compaction, a command the CLI ran, an
  away summary; the adapter draws or leaves out each by the same rule as
  live), a message you queued while a turn ran, and a file you attached or
  that changed outside the conversation, as a notice. The other attachments
  are the CLI's notes to the model (reminders, listings, the environment),
  which nothing live shows either.
- **Codex GUI** has no argument for it: DevHub takes `resume <id>` off the
  argv and sends `thread/resume` instead of `thread/start`. Its answer carries
  the thread's turns, which are drawn as the conversation.

A session that is not there (Claude's file is missing) refuses the launch
with the path. Otherwise DevHub never refuses a Claude session the CLI can
resume on account of reading its history: the CLI resumes it and has all of
it, whatever DevHub makes of the file. The walk above never draws a line
twice and always reaches the session's first record, so the pre-compaction
conversation, the compaction and what followed it are all drawn; a file over
32 MiB is resumed with a warning that its past is not drawn.
Nothing public asks the CLI for a session's past messages over stream-json:
`claude --help` has no such option (`--replay-user-messages` echoes only what
is written to stdin), and the Agent SDK's `getSessionMessages()` /
`get_session_messages()` are the SDK's own functions reading the session
files on disk, not a control request. So DevHub reads the file too, on the
Workspace's machine, where the CLI runs.

The agent picker and `/resume`'s sheet list the CLI's own sessions, read on
the Workspace's machine:

- **Codex**: `thread/list` on a short-lived `codex app-server`, filtered to
  the Workspace's directory (`cwd`), sorted by `updated_at`.
- **Claude** has no listing command. It keeps each session as JSONL under
  `~/.claude/projects/<the directory, every non-alphanumeric character as
->/` (or under `$CLAUDE_CONFIG_DIR`, from the profile's environment or the
  machine's; with `[claude] accounts`, under every listed account's,
  `docs/multi-account.md`). DevHub reads the newest 50 files there and never writes to
  them. A title follows the Agent SDK's precedence for a session's display
  name: the latest name a person gave it (`custom-title`, from `/rename` or
  `--name`), else Claude's latest `ai-title`, else its first prompt. Codex's
  is likewise the thread's `name` when a person set one, else its `preview`.

A listing that fails says why in the sheet instead of showing an empty list.
The sheet lists 「このプロジェクト」 first; 「すべてのプロジェクト」 lists every
directory's sessions, as the CLIs' own pickers do: every
`<config>/projects/*` directory for Claude (newest 50 files across them, by
modification time), and `thread/list` without `cwd` for Codex. Claude resumes
a session only in the directory it ran in (its file is kept under that
directory's name), so another directory's session is listed with that reason
and cannot be taken; Codex resumes a thread in whatever directory it is given,
so every thread can. Beside the list, the highlighted session's last few
messages are previewed: the last 256 KiB of its file (Claude's session file,
or Codex's rollout, found by its thread id under `$CODEX_HOME/sessions`),
read when the pointer or the arrows rest on the row, and kept while the sheet
stands. Only the person's words and the answers are shown, not tools.

**`/resume` inside a GUI Agent** opens that sheet for the Agent's
Workspace, and the chosen session is carried on by this Agent, in place of
the one it is in (which is left as it is, and can be resumed again). Typed out
whole and sent, or picked from the completions, it is DevHub's command and
nothing is sent to the CLI. It is refused while a turn runs or a request is
open.

- **Claude**: the host starts the CLI again on `--resume <id>`, in place of
  whatever session its launch picked (the mechanism a rewind uses). The mark it puts in the journal between the two
  CLIs is `devhub_resume` followed by the session's past as `devhub_history`
  lines, read from its file before the CLI is touched, so a session that
  cannot be read back is refused and the running one goes on. The adapter
  drops what the conversation held (`session-switched`), draws the past, and
  greets the new CLI.
- **Codex**: the host starts app-server again, and the new server's
  handshake opens the other thread (`thread/resume`), with
  `{"type":"devhub_resume","session":<thread id>}` in the journal between the
  two servers. Its answer replaces the conversation with that thread's turns,
  and the next turn starts on it. A refusal is a notice, and the new server
  goes on with the thread the conversation was on. It is not `thread/resume`
  on the server already running: app-server keeps a thread
  it has open loaded after its client goes on with another one, and with it
  the thread's writer lock, so the thread left could not be reopened by any
  other Codex process — another Agent, `codex resume` in a terminal — while
  this Agent ran (below).

Either way it is in the journal, so a restart of DevHub replays to the same
conversation. The Agent's recorded profile still names what it was launched
with; the conversation's session is the one it goes on with.

**One Codex process writes a thread.** Codex (0.166) keeps one writer per
thread across processes: the process that opens a thread holds an OS lock on
`$CODEX_HOME/thread-writer-locks/<thread id>.lock` until it unloads the thread
or exits (`codex-rs/rollout/src/writer_lock.rs`), and every other process is
refused the thread with _thread … already has an active writer_. The lock
goes with its process — a lock file left behind holds nothing — so nothing on
disk is ever removed for it. A Codex terminal falls back to showing such a
thread read-only, so its `exit` frees nothing. A GUI Agent's app-server holds
only the thread it is on (and that thread's subagents), and Stop ends it
(the hang-up its PTY's end sends, which a stdio app-server does not catch). A GUI
Agent refused a thread another process holds says so, and what to do: close
it there, then **再試行** on its toast.

## Restarting the session

**Restart Session** stops an Agent's CLI and starts it again on the same
session, in the same Agent: the pane, the transcript and the Agent's name
stay. It is for when the CLI has to start afresh to see a change — a
configuration or plugin that changed, a CLI that was updated. (One MCP server
is reconnected from the [MCP panel](#mcp-servers-mcp) without a restart.)

- It is in the Agent row's menu in the Sidebar, under `Cmd+Q Shift+R`
  (`restart_agent`), and — for a GUI Agent — typed as `/restart` in the
  composer, which is DevHub's own command like `/resume`, offered for Claude
  and Codex alike.
- For a GUI Agent it goes the way a rewind and `/resume` do: the host stops
  the CLI and starts it again, with a mark between the two in the journal
  (`{"type":"devhub_restart"}`), so a replay draws the same. Claude is started
  with `--resume <session id>` (a CLI that has named no session yet starts a
  new one); Codex's app-server is started again and resumes the same thread in
  its handshake (`thread/resume`), which draws nothing a second time.
- A GUI Agent's transcript says 「セッションを再起動しました。」 once the new CLI is
  ready, as one quiet information line; a CLI that does not start says why
  instead. Nothing the stopped CLI had going goes on: a call still
  running is marked interrupted, a question it asked closes, and its subagents
  and background tasks end with it (「不明」). A message written to it and
  not yet taken never reached it; messages DevHub still holds are written to
  the new CLI once it is ready.
- It is what a conversation its CLI stopped is for — signed out, or refusing
  to start: after signing in, **再試行** on the failure's toast (or
  Restart Session) starts the CLI again, and the new CLI's start lifts the
  stop. The same session goes on.
- When the Agent is not idle it asks first, on the same sheet and by the same
  rule as Stop (`interruptsNothing`); an idle Agent, and one
  whose CLI stopped itself, is restarted at once.
- An answered question is over, whether or not what it asked for worked: a
  restart that failed says so, and the question is not left up to be
  answered a second time (main takes a confirmation once).
- An Agent of a `custom` profile has no session: its command is started again
  from the beginning, in the same terminal. Its state is never known, so it is
  always asked about first, in words that say so.
- Where it cannot be taken it is not offered, and asked for anyway (the
  chord, `/restart`) it is refused with why — one rule, `agentRestart`:
  - The host lost: the host is what starts the CLI again. DevHub attaches
    again every round.
  - A protocol mismatch, or DevHub failing on what it read: DevHub stopped
    reading the journal there, and would stop at the same line again. Go on
    with it by 「CLI をターミナルで開く」.

### Asleep when idle

A GUI Agent's CLI that has nothing at all going on — no turn, question or
permission prompt, held or unsent message, background task or shell,
subagent or teammate, MCP sign-in, usage-limit resume due or goal's check
out, and no loop that comes before it would be worth stopping — is stopped to
free its memory, and so is everything it started: the host reads the CLI's
process tree (by parent pid, `processTree.ts`) before it sends the SIGTERM,
and once the CLI has ended, stops what is still running of the tree
(SIGTERM, 3 s, SIGKILL) — MCP servers, a tool's background shell, a dev
server it set going detached. A CLI that ignores SIGTERM is killed the same
way. The host then runs `sleep` in the CLI's place, with
`{"type":"devhub_sleep"}` in the journal. The row, transcript and session stay
(how the row says it: "Its program gone"), and nothing the stopped CLI ran is
drawn as running.
Whatever needs the CLI next (a message, a command, Restart Session) starts it
again on the session as Restart Session does, and a message waits until it is
ready.

One watcher decides when, and it watches one fact: the prompt cache's end
(the last response's time plus the TTL of its last cache write, which a
Claude GUI Agent reports). From then on the next message writes the whole
prefix again whether the CLI was kept up or not, so keeping it up buys
nothing. Just before the end — `[agents] auto_compact_lead_seconds` (60)
before it, while the cache is still warm — it fires:

1. **Compact, for a large context.** A context of at least
   `auto_compact_min_tokens` (100,000) is compacted by DevHub first
   (`[agents] auto_compact_before_cache_expiry`, on by default), reading
   the prefix from the warm cache; the compacted conversation is small to
   cache again. A conversation not moved on since its last compaction is not
   compacted again.
2. **Then sleep.** The CLI falls asleep when that `/compact` turn ends and
   nothing is going on — or at once, below the threshold or with the
   compaction off.

One whose cache was already cold when it became idle (it was waiting on the
person, or at work in the background, or in a long turn, when it expired; a
DevHub that was not running) is due at once: too late to compact, it just
falls asleep. A watcher that comes late (the Mac slept) does the same. The
cache's end the watcher acted on is spent: one started again for something
that took no turn has no cache end to watch, and falls back on the limit
below. A response that read or wrote no cache (an error) leaves no expiry
either.

**The limit**, for a CLI with no cache end to watch — one that reports none
(Codex, OpenCode), a Claude Agent never sent a message, or one started again
on a spent end: `[agents] sleep_idle_after_seconds` (default 3600, an hour)
after the Agent last became idle, however small the context, whether its
last turn succeeded or failed, managed or not, focused or never, on this Mac
or another machine. A Claude Agent with a cache end ahead of it does not
use it. `sleep_idle_after_seconds = 0` turns sleeping off altogether, the
cache's end included; the compaction is its own setting and still runs. Every
GUI Agent DevHub finds running is followed by the round whether or not it was
ever shown, so its hour runs from the start.

When it becomes idle, DevHub records on the host, by the host's own clock,
the journal offset it became idle at and when (`idle` in the state
directory, `HostLink.markIdle`). A DevHub attaching again (after a restart
of DevHub) reads the journal to that offset and counts from the record
(`HostLink.lastActivity`), so neither the restart nor anything that changed
the journal since — the CLI's own lines, what DevHub writes on attaching —
starts the hour again; one past the limit falls asleep at once. With no
record of that idle period (a DevHub that ended before writing it) it
counts from the journal's last change, which is never earlier, and records
that. The timer is set for a minute at a time and the clock decides, so a
Mac that slept through the hour or the cache's end (whose timers do not
count it) puts it to sleep within a minute of waking. An Agent started
again for something that took no turn falls asleep again an hour later.

An Agent waiting on the person (a question, a permission prompt) or running
something in the background is not idle: stopping it would lose the prompt or
the work. It stays up, and reads as waiting or in the background, never as
idle; its hour starts once that is over. The compaction asks less: a
background task or an MCP sign-in does not stop it, only the sleep after it.
What runs in the background is the
one list the row and the composer show (`Transcript.backgroundTasks`: Claude's
own `background_tasks_changed` and its teammates at work, Codex's subagents
running), never what a call still says of a task: a call drawn as in the
background whose task the CLI dropped from its list without a notification,
or a subagent that sits idle, keeps nothing up.

What never ends by itself, a dev server above all, would so keep an Agent up,
and its "Finished" notification back, for good. So it is said: an Agent of
yours that has read as in the background for 10 minutes since its turn is
notified once for that turn (`main/shell/agentNotifications.ts`, under
`[general] notify_on_idle` like the others), naming what is left and where
what runs is stopped; DevHub never stops it. "Finished" still comes when it
ends. The same bound tells you of a CLI that says a task ended and then never
takes the turn it owes on it: that one is said, here, on the row and in the
list, to have ended with its result not received yet, never to run. A message
of yours settles it: nothing is owed once the CLI rests after that turn. A
task's member is the orchestrator's to watch, by the same 10 minutes
([orchestrator.md](orchestrator.md), "Members: illegal waiting").

A sleep that could not be done is never let go: the Agent shows 「待機中の CLI が動作中」
(`conversation_release_failed`) with why — the host could not
stop the CLI (tried again the next time it sits idle), or a stop left
processes it started running even after SIGKILL, by pid. Stop (closing an
Agent, or its Workspace) takes the same tree with the session, a `custom`
Agent's too: what survives it fails the Stop with the pids.

A `custom` Agent is not put to sleep: its command is the pane the person
works in. A process that left the CLI's tree before it was read (double-
forked, re-parented to init while the CLI ran) is out of reach.

### Its program gone

An Agent leaves DevHub only when it is closed: by the person, by an Agent
allowed to, or by the Orchestrator's own clean-up. That its program is gone —
the machine restarted, the tmux server was killed, somebody killed its window,
the CLI exited or crashed — is not a close. The Agent stays in its pane and
the Sidebar with its draft, its waiting messages and its settings, **asleep**,
as one put to sleep for sitting idle is; what wakes that one wakes this one,
and the CLI resumes the session. There is one difference: a sleeping CLI's
host is still there to start it again, and here a new host is started on the
same files (`REPLACE_SCRIPT`, as for a host that cannot start its CLI again).

DevHub writes it down in the journal, once: `{"type":"devhub_over", …}` with
how the host ended (`OVER_SCRIPT`, `hostOver.ts`), as it attaches or as the
journal's stream ends. A replay then reads it where it happened, and one that
slept as the machine went down needs no line: the journal ends on its sleep.

**No CLI is started because of it**, at the launch or later, however many
Agents there are. What starts one is a word to it:

- **A message to an idle one** wakes it and goes, whoever it is from. Nothing
  is said of a program that was taken away while nothing was going on, nor of
  one that exited with 0. One that crashed is said once, in the conversation.
- **A turn it was in the middle of is cut**, and the conversation says so. It
  is not gone on with until somebody says to: 「続ける」 on its end, and on a
  failed turn's, says it for the person (`goesOnFrom`); a permission or question it
  waited on is closed, and what it ran in the background, subagents included,
  is drawn as ended. The notification says that it was cut, not that it
  finished, and the Agent's row in the Sidebar wears 「途中で停止」 until
  its next turn starts (`stoppedAt`). One merely asleep wears no word: its
  mark is in the quieter ink, and its tooltip says 「スリープ中」.
- **What waited for that turn to end** — your messages in the list, and what
  DevHub queued — does not go by itself now, and says so
  (「次のメッセージと一緒に送信」): it was written for an Agent at work, perhaps
  days ago. The next word to the Agent, Send now, or Restart Session sends it,
  first and in order.
- **A message written to the CLI that it never said it took** is not sent
  again: it is back in the list as a failure that says so, for you to send or
  remove.
- **What DevHub was to do there later** does not go by itself either: going on
  after a usage limit (the line at the end says so, and that a message goes on
  with it), a loop or a goal (paused), a move to another account or to the API.
  It is one rule, `Transcript.unasked`, after every kind of end, for a CLI at
  work or idle, with DevHub there or away.
- **One that never took a turn** has no session to resume, and starts a new
  one.

**A CLI that ends before it is ready** did not start: it is not installed, or
refuses the session (its file is gone). Starting it again by itself would end
the same way, so the Agent reads as stopped with the CLI's last words, keeps
what waits, and starts again when you restart it (再試行).

**Not known is not gone.** While the Agent's machine does not answer (an ssh
host still starting, a sign-in that stands), the pane says that, as for any
lost link, and whether its program is there is read once it does. Host files
that are gone leave nothing to go on in: the pane says so, and that its
session can be resumed in a new Agent.

The Orchestrator treats one of its own the same: a member or the leader is
asleep and is woken by what it is told next (`docs/orchestrator.md`, "Stopped members").
DevHub's own sessions, a fork for a delivery above all, live only as long as
the call that started them: one whose program is gone has failed, and is
closed. A `custom` Agent is its program and goes with it.

The cache is on the Agent's Sidebar row, on hover: under the row's leading
text, a line that counts down as the box is up — whether it is warm, the time
left of its TTL, the auto-compact due, the hit rate and the misses, drawn in the
waiting colour
in the last fifth of the TTL, or, once cold, how many tokens the next message
caches again (`promptCacheFacts.ts`). It comes from the conversation's own
reading
(`ConversationReading.promptCache`, with `autoCompactAt` for the compaction due
when `auto_compact_before_cache_expiry` is on), is told to the window beside
the snapshot (`onPromptCaches`: it moves with every request to the model, and
the snapshot is not another one for it), and is said nowhere else.

### Switching the profile

Switching profiles is common, so it is one act on the Agent: **Restart
Session from another profile of the same CLI** (Claude to Claude, Codex to
Codex). The same session goes on, in the same
Agent: its pane, transcript, name, metadata and task stay; its label follows
the new profile (`Claude Work 1`) unless it has a name of its own.

- Offered on the agent page as the **プロファイル** picker, first in the
  composer's toolbar beside モデル / Effort / 権限 (the same DevHub list
  primitive). It lists the configured profiles of the Agent's CLI only, each
  with its description and what its CLI's plan has left as last read (as
  `profile list` says it) on the row's second line; it is read when the page
  draws it and when the list opens, from the settings and the usage readout
  — nothing is asked of a CLI for it. With no other profile of its CLI it is
  not shown. On the command line each such profile is an entry
  `agent_profile:<id>` (「このエージェントのプロファイルを「…」に切り替える」),
  for the selected Agent. From a terminal: `devhub --tell agent restart <a>
--profile <p>`.
- It is Restart Session itself (`restart_agent` with a profile), so it stops
  the CLI where it stands as a restart does: an idle Agent switches at once; a
  busy one asks first on the same sheet (`interruptsNothing`), and the
  command line's form takes the question as answered, so a running turn stops
  with it — it does not wait for the turn to end. A GUI Agent's host starts the
  new CLI under the same journal (the CLI is composed from the Agent's profile
  at each start).
- Refused before anything is asked or touched, in words that say what to
  do: a profile that is not configured; a profile of another CLI (a session
  goes on only under the CLI that keeps it, so that is a new Agent); a bare
  profile for an Agent that is not bare, or the other way; a session the new
  profile's CLI does not keep where the old one's does (a `CODEX_HOME` of its
  own), asked of the CLI's store by the session id at that moment; the
  Orchestrator, which runs from `[orchestrator]`, not from a profile. And
  whatever refuses Restart Session (`agentRestart`).
- A model the Agent's start chose (`--model`) goes on with it; a model only
  the old profile's arguments named is the new profile's now. To change the
  model itself, stop the Agent and `agent resume --model`.
- The model holds the new profile as the restart starts, and the state is
  written down once the CLI runs from it; a restart that fails leaves it on
  the new profile, and Restart Session tries it again.
- A task's Agent that is closed has no pane to keep: `agent restart %T
--profile <p>` resumes it under that profile, as `agent resume --profile`
  does, with the same obstacles.

## MCP servers (`/mcp`)

`/mcp` in a GUI Agent opens DevHub's MCP panel, a sheet drawn like the other
pickers: every MCP server the Agent's CLI reports, how it stands
(`STATUS_WORDS`, `McpPanel.tsx`; a failed one with its reason) and where it is
configured, in the person's words (自分の設定, このプロジェクト,
claude.ai のコネクタ, 組織の設定, from Claude's `scope`; a scope DevHub does
not know, as Claude says it; for Codex, the plugin it came with). Nothing about MCP is written
into the conversation itself. It is DevHub's own command, offered for Claude
and Codex alike.

- **The list** is the CLI's answer to its documented status request, asked
  when the panel opens and again after each action is done: Claude's
  `mcp_status` control request (the Agent SDK's `mcpServerStatus()`, which a
  Claude Agent also asks once it is up and after each turn, beside the
  statuses each turn's `system/init` reports), Codex's `mcpServerStatus/list`
  for the thread (every page). Plugins Claude says did not load are listed
  under it. While the CLI is connecting to a server, which neither CLI says
  the end of, the panel asks again by itself after 2, 4, 8, 16, 30, 30 and
  30 seconds; after that the server's detail says how it stood last and offers
  to ask again. One list is on its way at a time: asked for meanwhile, it is
  asked for once more when that one is in.
- **Actions** are only the ones the CLI has a documented request for, offered
  per server as it stands:
  - 「再接続」 — Claude: `mcp_reconnect` (`reconnectMcpServer(name)`).
    Codex has no per-server request; its `config/mcpServer/reload` reconnects
    every server, and the panel shows them all working until it answers.
  - 「有効にする」 / 「無効にする」 — Claude: `mcp_toggle` (`toggleMcpServer(name,
enabled)`). Codex keeps this in its config file, which DevHub does not
    write, so it is not offered.
  - 「サインイン…」 — for a server that needs it (Claude `needs-auth`; Codex
    `authenticationRequired`, or no sign-in yet), see below.
    A request the CLI refused is said in the panel's footer with the CLI's
    words, until the next action replaces it.
- **Signing in** runs the CLI's own documented `mcp login <server>` (Claude
  Code's CLI reference, "claude mcp login"; Codex's `codex mcp login`) on the
  Agent's machine, with the Agent's profile's program and environment, in the
  Workspace folder, so the credentials land where the Agent reads them. It runs
  on a pseudo-terminal, because Claude's command needs an interactive terminal
  when it cannot open a browser (over SSH it prints the authorization URL and
  asks for the redirect URL to be pasted back). The panel shows what it prints
  as it prints it, its URLs as links, and a
  line typed under it goes to its prompt — paste the address the browser ended
  on there if the command asks. On this Mac the command may open the browser
  itself. When it succeeds DevHub has the Agent reconnect that server, and the
  list is asked again. One sign-in runs at a time per Agent; it can be
  cancelled, and one that has ended stays in the panel until it is dismissed
  or the next starts. It is DevHub's, not the journal's: quitting DevHub stops
  it.
- **The browser's way back.** The authorization URL's `redirect_uri` is
  `http://localhost:<port>/…` on the machine the command runs on. For an Agent
  on an SSH host DevHub forwards that port from this Mac to the host for as
  long as the command runs (`ssh -O forward -L localhost:<port>:localhost:<port>` over
  the host's existing master), and cancels the forward when the command ends,
  whether it succeeded or not; the panel says it is forwarded. A local Agent
  needs no forward. A forward that cannot be made (the port is taken on this
  Mac) is said in the panel with ssh's words, and the sign-in goes on: pasting
  the redirect address at the prompt still finishes it. A Workspace whose
  editor is in a dev container runs its Agents where its folder is, not in the
  container, so its sign-in is forwarded (or not) exactly as that machine's
  other Agents' are.

## Folder trust: DevHub asks before the Agent starts

Whether to trust a Workspace's folder is DevHub's decision, the same for every
kind of GUI Agent, because the CLIs do not agree on what they do unasked
(each row is from the CLI's own documentation):

| CLI      | What it does with a project's own configuration, run as a GUI Agent                                                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude   | `claude -p` and the Agent SDK show no trust dialog and no per-server prompt: they run the hooks of the project's `.claude/settings.json` and connect the servers of its `.mcp.json`, "even in a folder you've never trusted".                          |
| Codex    | Loads a project's `.codex/config.toml` (MCP servers, hooks, rules) only when the project is trusted, marked in the user's own config (`projects.<path>.trust_level`). What an unmarked project gets, and whether `app-server` asks, is not documented. |
| opencode | Connects the servers of a project's `opencode.json` / `.opencode/` automatically, with no trust prompt; its security policy puts MCP servers outside its trust boundary.                                                                               |
| Cursor   | Asks for its own approval of a project's `.cursor/mcp.json` servers (`agent mcp enable`, `--approve-mcps`) and for workspace trust (`--trust`, headless).                                                                                              |
| `acp`    | Unknown to DevHub: an agent declared by its command alone. DevHub asks about the repository or folder as for every kind, lists no project MCP server for it (it knows no file the agent reads them from), and tells the agent nothing of the answer.   |

So DevHub asks before a GUI Agent's CLI runs (a launch, before its session
starts the CLI; or DevHub finding the Agent again after a restart; not each
restart of its CLI), the same for every kind of Agent, about two things:

- **The repository, or the folder.** The unit of trust is the git repository
  the Agent's folder belongs to, so trusting it once covers every committed
  folder in it and every worktree of it. A repository is identified by its
  machine and its common git directory (`git rev-parse --git-common-dir`,
  absolute), which all worktrees of one repository share: a linked worktree
  made later is already trusted, and the same path on another machine (an SSH
  host) is a different repository. The folder itself is the unit instead
  when:
  - it is in no git repository;
  - it is inside one whose `HEAD` does not have it (an untracked or ignored
    folder, or a repository with no commit yet): trusting a repository does
    not vouch for what nobody committed to it, so a dotfiles repository at
    `~` that is trusted does not cover `~/Downloads/something`;
  - DevHub cannot run git on that machine (it asks about less, never more).
    The question names which of these it is, with the exact path and machine.
    Telling the repository needs git 2.31 or newer on that machine
    (`--path-format=absolute`); an older one fails the start, saying so, rather
    than being guessed around. Trusting it is what covers the project's hooks
    and the rest of its CLI configuration (`.claude/settings.json`, the
    non-MCP parts of `.codex/config.toml` and `opencode.json`).
- **Each folder above it whose files that CLI loads too and that name code**,
  as its own repository or folder, with what it would run
  ([Folders above](#folders-above)).
- **Each MCP server** the Agent's CLI would connect from the project's own
  files, one row per server (`main/trust/mcpServers.ts`). Each CLI looks in
  its own places, checked on the CLI where it could be run:

  | CLI      | Where its project servers come from                                                                                                                                                                                                                                                                                                                                       |
  | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Claude   | `.mcp.json` in the folder and in every folder above it, up to `/`, past the repository's top (Claude Code 2.1.332: a `.mcp.json` above a repository is connected from inside it).                                                                                                                                                                                         |
  | Codex    | `.codex/config.toml` in each folder from the repository's top down to the folder (Codex 0.172.0, `codex mcp list`); outside a repository, the folder's own.                                                                                                                                                                                                               |
  | opencode | `opencode.json(c)` and `.opencode/opencode.json(c)` in the folder and in every folder above it, up to the top of the work tree the `git` it runs finds, or up to `/` where that finds none (opencode 1.19.6: outside a repository, with no `git` on its PATH, or at a `.git` that is none). DevHub asks the same `git` the same thing, in the environment the Agent gets. |
  | Cursor   | `.cursor/mcp.json` in the folder and, by its documentation, in parent directories; how far up it does not say, so every folder up to `/` is looked at but the home folder, whose file is the person's own for every project.                                                                                                                                              |

  A server is trusted by its **identity** (`main/trust/mcpIdentity.ts`),
  never by its name or the file it is in, so one trusted once is trusted
  wherever it appears on that machine, and anything that changes what runs
  asks again:
  - **A package launcher** (`npx`, `npm exec`, `bunx`, `pnpm dlx` and
    `pnpx`, `yarn dlx`, `uvx`, `pipx run`, `docker run`/`podman run`; the table
    is `model/packageRunners.ts`): the package or
    image spec as written, whether it is pinned to one release, and what it
    resolves to now — npm's exact version and integrity (`npm view` on that
    machine, so its `.npmrc` and registry are the ones asked; a copy
    installed in the project's `node_modules`, which `npx`, `npm exec` and
    `bunx` prefer, is identified by that copy instead), PyPI's version and the sha256 of the
    release's files (pypi.org's JSON API; a custom index the machine's own
    settings name is not consulted), the digest in an image spec or the id
    of the image `docker run` would use on that machine. An **unpinned** spec
    (`@latest`, no version, a tag) is shown as unpinned and trusted as what it
    resolves to now, so a new release asks again; a pinned one asks again if
    the same version comes back under another integrity. Where a flag or a
    variable of the server's own says where the package is taken from
    (`--registry`, `UV_INDEX_URL`), no release is named: the question says that
    it cannot be told. And a launcher the file names by a path (`./tools/npx`),
    or finds by a `PATH` of the server's own, is asked about as the program it
    is too: it may be anything of that name.
  - **A local path** (`/…`, `./…`, `~/…`): its real path and the sha256 of
    the file, so the next start after it changes asks again.
  - **Any other command**: the command and its arguments, the program it is
    found as on that machine's PATH (real path and sha256), and the sha256 of
    script files its arguments name (`node ./server.js`). With a `PATH` of the
    server's own, the question says that where it is found cannot be told.
  - **An HTTP server**: its URL and its headers' names.
  - **Anything else the file says of a server**: each field DevHub does not
    know, by its name and as it stands, with the script files it names. The
    CLI reads the file itself and may do more with a field than DevHub knows
    (Claude's `headersHelper` is a command), so it is on the question and part
    of what is trusted. Only fields that say how long or how little (a
    timeout, a list of the tools to use) are left out.

  An entry with both a command and an address fails the start, saying which
  to take out: which of them is used differs from CLI to CLI. So does one of
  opencode's whose command or address is read from another file (`{file:…}`).

  Resolving never runs the server or installs anything: a registry is read,
  a file is hashed, an image is inspected; registry answers are kept for ten
  minutes. What cannot be told (offline, no npm on the machine, an image not
  pulled yet) is shown on the row as such, with why, and is trusted as
  "could not be told" (not by the wording of the failure, which changes from
  one try to the next), so it asks again once it can be told, not at every
  failed lookup. Arguments, env values and
  headers are part of the identity, but what may be a secret is neither shown
  nor stored. One rule says what that is, for the question, Settings, the file,
  a notice and a log alike (`model/secretShapes.ts`): every header value; what
  a name of a secret is given (a variable, a flag, a header, a field: `…KEY`,
  `…TOKEN`); and what is shaped as one (a long token, a known key prefix). It is
  kept only as a hash salted with a value of `folder-trust.json`'s own, and
  shown as `‹hidden›`; an address, a command or a longer text is shown with
  `[redacted]` in the secret's place. A `${VAR}` reference is kept as written,
  and the default in one is a value like any other: shown or masked as the same
  value would be alone. What makes a server the same one is its values, not how
  much of them is shown, so a value that comes to count as a secret later is
  masked where it is stored (as DevHub next starts) and asks nobody again.
  A server is remembered only together with the trust of its
  repository or folder.

### Folders above

A CLI loads files of folders above the one it starts in, and what they name
runs as the person. So trusting the folder is not enough where a folder above
is not part of the same trust: that folder is on the question by its own name
(`main/trust/codeAbove.ts`), with each file and what it would run. One already
trusted, itself or by a parent grant, asks nothing; nor does one whose files
name no code (a prompt, a rule, a model, a permission), or the home folder's
own `.claude`, `.opencode` and `.agents`, which are the person's.

What a start loads, its servers' files among it, is looked at in one command on
the Agent's machine (`main/trust/projectFiles.ts`), however many folders are
above.

| CLI      | What of a folder above is looked at                                                                                                                                                                                                                                                                                                                                                                                                                                  | Seen on the CLI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude   | `.claude/commands`, `skills` and `agents` (a shell command in the text, `hooks` or `mcpServers` in the frontmatter) and `.claude/workflows`, up to the repository's top; outside one, up to the home folder, or `/`.                                                                                                                                                                                                                                                 | Claude Code 2.1.357 lists all four from above, up to the folder with a `.git` (a linked worktree's too); a skill's shell command and the hooks of a command and a skill above ran when it was used. The hooks of `.claude/settings.json` above did not run: the folder's own alone are read. An agent's `hooks` and `mcpServers` are by its documentation.                                                                                                                                                                                            |
| opencode | `opencode.json(c)` and `.opencode/opencode.json(c)` (`plugin`, `formatter`, `lsp`, `shell`, a `command` with a shell command, a `provider` from a package that is not opencode's or the AI SDK's, `skills` from elsewhere, and a key DevHub does not know, said as 「DevHub が知らない項目」); `.opencode/plugin(s)`, `tool(s)`, and `command(s)` and `skill(s)` with a shell command; `.claude/skills` and `.agents/skills` likewise. As far up as for its servers. | opencode 1.19.6: a plugin above, named in `opencode.json` or in `.opencode/plugin`, runs as soon as `opencode acp` makes a session; a language server named above is started. All of it stops where its servers do, seen for the configuration, the commands and the skills in a repository (its top, a linked worktree's too), outside one, and without `git`. The rest is by its code.                                                                                                                                                              |
| Codex    | Nothing: a layer above is loaded only when the repository's top is told as trusted, which DevHub does only when that is. The skills of `.agents/skills`, up to the repository's top, are loaded without any trust, and are text alone.                                                                                                                                                                                                                               | Codex 0.180.0 (`codex mcp list`): with the folder alone marked trusted, only its own layer loads. The skills are by its public code (`ext/skills/src/host_roots.rs`): nothing in one runs by itself, and the MCP servers one says it needs are installed only for OpenAI's own clients, which DevHub does not say it is.                                                                                                                                                                                                                              |
| Cursor   | Nothing but its MCP servers.                                                                                                                                                                                                                                                                                                                                                                                                                                         | Not checked on the CLI. By its documentation, hooks are those of the project root's `.cursor/hooks.json`, and skills those of `.cursor`, `.agents`, `.claude` and `.codex` in the repository, whose scripts the agent runs. What it does not say, and DevHub so cannot know: which folder the project root is for an Agent started below a repository's top, and whether hooks or skills of a folder above are loaded. A folder the repository's trust does not cover (one it does not have) can so run hooks of the top that nobody was asked about. |

Left unchecked, a folder above keeps the Agent from starting, and the refusal
names the files: neither CLI can be told to pass over one folder's plugins,
tools, commands or skills. Only when all it names are opencode's formatters and
language servers does the Agent start, with each of them turned off by its name
(so one of that name the folder itself has is off too), and DevHub says which.
A file above that cannot be read, or a folder there that cannot be listed
whole, fails the start, as a server's file does.

### A folder that holds DevHub's own

A CLI lets its Agent write in the folder it starts in. Where that holds one of
DevHub's own folders (the home folder, `~/.config`), the Agent can change
DevHub's settings, what it was allowed and its records
(`main/trust/ownFolders.ts`: this DevHub's settings, data and state folders on
this machine; `~/.devhub` and `~/.devhub-server` on every machine; each where
it really is, so one linked into the folder counts).

- **Codex** is told to keep them read-only, and nothing is asked. A sandbox
  policy cannot leave out a folder within a writable one, but a permission
  profile can: a Codex started in such a folder, and no other, is given one of
  DevHub's, `permissions.devhub`, Codex's own `:workspace` with those folders
  `"read"`. Its thread starts on it (`default_permissions` in place of
  `sandbox_mode`), since a goal's turn is Codex's own, and a turn on Auto names
  it (`permissions`, an experimental field of `turn/start`, so DevHub greets
  that one with `experimentalApi`). What `[sandbox_workspace_write]` gives
  (network, more folders, no `/tmp`) is in the profile too: DevHub asks that
  Codex what its configuration comes to (`config/read`,
  `codex/workspaceWrite.ts`), once before the question, without the project's
  own, and once the folder is trusted with it. So a turn put on Auto there has
  them as well, as one elsewhere does by its sandbox policy. Tried on codex
  0.180.0 on Linux, with a server in the model's place: the folder is written in
  and those are not, through a link too, and after a turn on another mode. On
  macOS it is by its public code. Full Access has no sandbox, there or anywhere.
- **Every other CLI**, a Codex without such profiles (before 0.134; 0.128.0
  tried) or that does not say what it has, and one whose own arguments name an
  approval policy and no `sandbox_mode`: the folder's question says it in one
  line, with those folders. Claude's deny rules do not bind a command run
  outside its sandbox, and the others have none. A folder trusted before without
  that line is asked about once more, and the answer remembers which folders it
  named (`told` in `folder-trust.json`).
- A Workspace that is itself one of them is opened to be written in: Codex may,
  and the question says it.

### The question

**One question, for everything that waits.** Everything every starting Agent
needs is asked at once, on one sheet over the window (the `trust-review` modal,
`main/shell/trustSheet.ts`): each repository, folder and MCP server with what it
is and its exact path; then, on the warning's ground, what it runs or uses of
the machine (a server's command, its package and what it resolved to, or its
program and hash; when a server of that name there was trusted as something
else, which of these changed, each as it was trusted and as it is, a hidden
value only said to have changed; what a dev container's first build runs and reaches,
[container-workspaces.md](container-workspaces.md)); then its machine, which
Agents wait for it by name (or the Editor, asked to read a folder's settings
files, [language-servers.md](language-servers.md)), its file, and whether a
waiting Agent can start without it. Nothing of it is folded or cut: a sheet
taller than the window scrolls whole, its buttons after all they are about. The
line above the buttons says what goes on once it is trusted: only what waits
now.

**One thing is trusted by the button that names it** (「このフォルダを信頼」; with
a folder above chosen in its popup, the button says that it is everything under
that), and Cancel is the filled button. **Several are checkboxes, and nothing
starts checked**: 「選択したものを信頼」 is disabled until something is. What arrives
while the sheet stands (another Agent being restored, say) joins it: what was
checked stays checked, one thing alone becomes a row that is not, and a sheet
that has had several keeps its boxes. Two Agents asking about the same
repository or the same server share one row. The keyboard starts on neither a
row nor a button, where Space and Return do nothing: a person who types without
reading has trusted nothing and refused nothing, and what joins under a hand
already on Return cannot be trusted by that keypress. Keys: the rows are one tab
stop, Up and Down move between them, Space checks, Return is 「選択したものを信頼」,
Escape (or a click outside) is _Cancel_, Tab reaches the active row's popup and
then the buttons.

Behind the sheet each waiting Agent has a question of its own in the register
of questions (`docs/native-picker.md`, "A question is words"), so `pane asks` lists who
waits and for what. `pane answer` does not answer it: only the sheet does, row
by row, in DevHub's window.

**What each way the sheet goes means.**

| The sheet                                                                                         | Each Agent waiting                                                                                                             |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 「選択したものを信頼」                                                                            | is told yes for the rows checked, and no for the other rows that were on it                                                    |
| _Cancel_, Escape, `C-c`, a click outside                                                          | is told no to the rows that were on it                                                                                         |
| the Agent is closed                                                                               | is gone, and the rows only it asked go with it; with the last of them, so does the sheet. The others wait on                   |
| DevHub takes it down (another sheet of the kind takes its place), or there is no window to ask in | is told that nobody answered: it does not start, nothing is remembered, and opening it again asks again                        |
| the window is closed                                                                              | waits on: closing hides the window, and the sheet is there when it comes back. So is it when the window's page is loaded again |
| DevHub quits                                                                                      | has no answer, and nothing is remembered: started again, it asks again                                                         |

An answer is about what was on the sheet as the person pressed. A row that
joined in that moment was never seen: it is asked on a sheet of its own, and
is nobody's no. Agents that start in different folders of one repository
share its row, so the parent picked on it may not be above every one of them.
One it does not cover is granted nothing by it, and is asked for its own folder
with a row of its own.

**A start waits for the answer.** The launch that asks is not timed out
while its own question stands (`operationDeadline.ts`: the bound on a deferred
operation is for one nothing completes, and this one ends when the person
answers), so `devhub --tell agent new` waits for it and answers with the
running Agent, or with the refusal when nothing was trusted. The Agent is in
the Sidebar and in `agent list` meanwhile (`launching`), so a caller that
asked can see it is still waiting. Other Agents start past it.

**Trusting everything under a folder.** A repository or folder row has a
popup: 「このリポジトリ」 (or 「このフォルダ」), or 「… 以下をすべて」 for each
folder above it (its real path's ancestors, never `/`). Checked with a parent
chosen, it is remembered as a **parent grant**: every repository and folder
whose real path (symlinks resolved, on the machine, before matching) is that
folder or beneath it, matched by whole path segments (`~/work` does not cover
`~/workshop`), on that machine only (the same path on an SSH host is not
covered). A row on the sheet that such a choice covers is checked by it and
says which choice covers it. A parent grant covers
repositories and folders, and so their hooks; it never covers an MCP server,
which is still asked about one by one. Parent grants can also be added in
設定 ▸ 信頼.

**What an unchecked row does.** A repository or folder left unchecked, or
_Cancel_, is a refusal: that Agent does not start, its pane says what was not
trusted, and opening it again asks again (a folder above may be left out
instead: [Folders above](#folders-above)). A server left unchecked is **left
out** of that start when the Agent's CLI can be started on only some of its
servers, and the Agent starts without it, saying app-wide which servers were
left out; it is a refusal where the CLI cannot (Cursor). Nothing is
remembered for a no; the answer holds for that open of the Agent (its CLI's
restarts keep the same servers out), and the next open asks again.

**Reading is not starting.** A conversation DevHub kept is read from its
host's files whether or not its folder is trusted; the question comes when its
CLI is started again. Refused then, what was said to it stays held and says
why, and is sent when the person asks for it again.

How each CLI is started (`withProjectTrust`, `canStartWithout`), each checked
on the CLI:

- **Claude**: the servers left out go in `disabledMcpjsonServers` of a
  `--settings` object (merged into one the profile already passes; Claude
  keeps only the last `--settings`). Checked on Claude Code 2.1.332 with a
  marker per server: a project server in the list does not start, the
  person's user and local servers still do, and the list wins over
  `enabledMcpjsonServers` and `enableAllProjectMcpServers` in the project's
  own settings. `--mcp-config` with `--strict-mcp-config` was not used: it
  drops the person's own user and local servers too. A profile whose
  `--settings` is a file cannot be started without some servers (the file is
  not DevHub's to rewrite), so for it every server is required.
- **Codex**: `-c 'projects={"<repository top>"={trust_level="trusted"}}'`
  (what marking the project in its config does, keyed by the repository's
  top as Codex keys it, and Codex then loads the top's `.codex/config.toml`
  down to the folder; so the top is named only when the start is covered by
  the repository's grant or a parent grant above the top, and the folder
  itself otherwise, an untracked folder trusted alone; an inline table, because `-c` splits a dotted key at
  every `.`, even inside quotes), and for the servers left out
  `-c 'mcp_servers={"<name>"={enabled=false}}'`. Checked on Codex 0.172.0:
  with the trust flag the project's layer loads (without it, it is disabled
  with "add <folder> as a trusted project"), and the second flag shows the
  server `disabled` while the others stay enabled.
- **opencode**: `OPENCODE_CONFIG_CONTENT={"mcp":{"<name>":{"enabled":false}}}`
  in its environment, merged into one the profile already sets. Checked on
  opencode 1.19.6 with a marker per server, for a server named in each of the
  four project files (`opencode.json(c)`, `.opencode/opencode.json(c)`): in a
  session of `opencode acp`, and in `opencode mcp list`, which shows it
  disabled, the server is never started, and the one beside it is. A formatter or
  language server of a folder above is turned off beside them, by
  `{"disabled":true}` (checked with `opencode debug lsp diagnostics`: the
  language server named above runs without it and not with it). A profile whose `OPENCODE_CONFIG_CONTENT` is not a JSON
  object, or is a secret (which takes the place of what DevHub sets),
  requires every server.
- **Cursor**: `--trust --approve-mcps`, only ever with every server trusted:
  it approves a project's servers all at once or not at all, and its own
  per-server approvals (`agent mcp enable`) are kept in its config for every
  session, not given for one. Its root options before `acp` are accepted by
  the parser; that `acp` acts on them is not confirmed.

A project file that is not its CLI's documented shape (not valid JSON or
TOML, no `mcpServers` object, a server with neither a command nor a URL)
fails the start instead of being trusted unseen.

DevHub does not mark a folder trusted for Codex or approve a server for Cursor
on the person's behalf in their own config: those remain each CLI's own, after
DevHub's. What is remembered is in `folder-trust.json` beside `state.json`
(mode 0600), with when each was granted. For an Agent of a `custom` profile
DevHub asks nothing: a command that has such a question asks it itself.

**設定 ▸ 信頼** lists every remembered decision as a tree, one group per
machine: its parent grants, each with the repositories and folders it also
covers stepped in under it, then the repositories and folders no parent
covers; then that machine's MCP servers, each with its identity (the package
spec, pinned or not, and the version and hash it was trusted at; or the
program's path and hash; the URL), the name and file it was trusted under.
The inspector shows the selected one exactly, with what
covers it. A filter narrows the list by anything shown. `+` adds a parent
grant without an Agent asking: a machine (this Mac, or an SSH host with an
open Workspace), and a folder on it, chosen by typing its path or browsing its
folders; DevHub resolves it to its real path there and refuses `/`. 「取り消す」 (or
`−`) forgets one at once and writes the file; an Agent already running
keeps running, and the next open of an Agent's host it covered asks again.
Everything is reachable from the keyboard: the list is one tab stop moved
with the arrows, the folders are buttons.

**Grants in an older form of the file.** What versions 1 and 2 of
`folder-trust.json` remembered of a folder or a whole configuration is not
honored. A version-1 grant of
a folder (kept, settled or not, as a folder "granted before"), and an
approval of a folder's whole MCP and hook configuration from version 1 or 2
(kept unexpanded in version 3 as `legacyConfigs`), are dropped when DevHub
loads the file, each with a `[devhub] folder trust:` line naming its folder
and machine, and the file is written back as version 3 without them. That
folder, and its servers, are asked about again at the next open of an Agent
there: dropping a grant only ever asks more. The repository, folder, parent
and server grants of versions 2 and 3 are kept as they are; one showing no
time is from before DevHub recorded when.

### DevHub's own git in a folder not trusted

A repository's configuration and its hooks can name programs for git to
start. In a trusted folder they are used, as in a terminal. In one that is
not trusted (or not known to be), DevHub's git runs as if the repository
named none: your own `~/.gitconfig` and the machine's hold as ever, and where
they say nothing, git's default does. It is one rule for every git DevHub
runs in a folder (`main/shell/gitGuard.ts`); git that you, an Agent or an
extension's own program runs is not DevHub's, and is as it was.

What does not work there until the folder is trusted:

- a file that needs the repository's filter (Git LFS set up in the repository
  alone, say) may show as changed;
- a new worktree is made without the repository's hook;
- the repository's own credential helper, ssh command and proxy are not used,
  and a remote that names its own program is reached by HTTP(S) and `git:`
  only;
- a submodule is left alone: uncommitted changes inside it are not counted,
  and it is not moved along when DevHub switches the branch.

Each such folder is listed in 設定 ▸ 信頼 with what is not used there and
「信頼を確認…」, from the first git that ran without it until the folder is
trusted (`main/shell/gitTrust.ts`). A standing note says it once for a folder,
across restarts, with the same question and 「今はしない」
(`docs/window-and-pages.md`); the message of a git that failed says it too.
Trusting takes effect at once. It needs git 2.31 or newer on the machine: an
older one is run only for what starts no program (the branch, the worktrees,
the remotes), and otherwise refused, saying so.

What the rule does not cover: whoever can write the folder at the very moment
git runs, and a trusted folder that something else (a container it is mounted
in) can write.

## Permissions follow the mode DevHub starts Claude on

A GUI Claude Agent asks what its permission mode and your Claude settings say
it should ask, like the terminal UI does. DevHub names the mode
(`[agents.claude] mode`, `auto` built in; see "Settings in the composer"), so
your `permissions.defaultMode` is not what a session starts on; your allow
and deny rules still apply. DevHub only answers the requests the CLI sends. In
`auto`, Claude approves many tool calls itself, and no permission card
appears for them. The composer's Permissions picker shows the mode the
session reports and changes it for this session; a CLI started again (Restart
Session, a rewind) is on its starting mode again.

## Commands that always ask

Some commands are put to you before they run, even in Auto: those of
`[agents] ask_before_commands` in `settings.toml` (設定 → 一般 →
エージェント), built in as `ssh`, `scp`, `sftp`, `rsync` and `mosh`. It is a
question, never a block, and the ordinary one: the permission card in the
conversation, which an Agent the orchestrator manages raises as an escalation
on the board. An entry is how a command starts, so `git push` can be one; an
empty list asks for none. An Agent has the list as it was when it was
started. A list that cannot be read (not a list, or an entry that is not
the plain first words of a command) asks before more, never fewer: the
whole built-in list and every entry of yours that reads, until the list is
rewritten; the notice says so.

DevHub keeps no rule of its own: it hands the list to the CLI in the CLI's
own published terms, or not at all.

| CLI         | Asked | How, or why not                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | yes   | `--settings` with a `permissions.ask` rule for each, `Bash(ssh *)`. Such a rule asks in `auto` and `bypassPermissions` too; in `dontAsk`, which asks nothing, Claude refuses the command instead.                                                                                                                                                                                                                                  |
| Codex       | no    | A `prompt` rule goes to the automatic reviewer in Auto, not to you, and rules are read from files only, never from the command line. The rule that does reach a person (`prompt-user`) is taken only from the machine's managed `requirements.toml`, and by app-server only for a client on its experimental interface, which DevHub does not use.                                                                                 |
| Antigravity | no    | `agy acp` reads its permission rules from `~/.gemini/antigravity-cli/settings.json` only: `agy --settings … acp` checks them and then does not use them (run with 1.5.32), and ACP has no request for rules. DevHub does not write that file. A rule you put there yourself is kept, `"permissions": { "ask": ["command(ssh)"] }`, and its question reaches you as any other, unless an `allow` rule there names the same command. |
| The others  | no    | DevHub hands them none.                                                                                                                                                                                                                                                                                                                                                                                                            |

Settings lists, under the field, the profiles the list does not reach.

- A profile whose arguments give Claude `--settings` as inline JSON keeps it:
  DevHub's rules are added to it, since Claude reads only the last
  `--settings`. One that names a **file** is left as it is and not covered;
  put the rules in that file.
- A rule reads the command as the Agent writes it. Claude sees through `&&`,
  pipes, `$(…)`, variable assignments, `timeout`, `nohup` and the like, and a
  full path (`/usr/bin/ssh`); it does not see an `ssh` inside `bash -c '…'`, a
  script, or another program that connects by itself (`git push` over SSH,
  Ansible). The list is a checkpoint for the usual case, not a security
  boundary.
- `rsync` between two local folders asks as well: a rule reads how a command
  starts, not where it goes.

## What has been checked against the real CLIs

- **Claude Code** (claude 2.1.281):
  - The adapter is tested against a scrubbed capture of a real session through
    DevHub's host (`fixtures/claude-session.capture.ndjson`). It covers:
    - the handshake;
    - a Markdown answer with a table and TypeScript;
    - a Bash call;
    - `set_model` and `set_permission_mode`;
    - an Agent-tool subagent running in the background, whose Bash call raised a
      real permission request after the turn had ended, answered Allow once;
    - the turn the CLI then started on its own;
    - thinking the API withheld.
  - The page's rendering of that capture is tested too.
  - A live pass in DevHub with the real CLI drew and copied that kind of answer,
    nested a subagent, and brought the conversation back unchanged after a
    DevHub restart, sending the CLI nothing again.
- **Codex** (codex 0.156.1; protocol types vendored at 0.165.0):
  - Only the real `app-server` handshake and the not-signed-in path have been
    checked against the real CLI, from a signed-out capture
    (`codex/fixtures/signed-out.capture.ndjson`).
  - Turns, approvals, subagents and everything else are tested only against
    fixtures written by hand from the vendored protocol types (multi-agent v2
    subagents from the 0.158.0 sources). Expect a
    protocol-mismatch notice where the real CLI differs.
- **OpenCode** (opencode 1.19.6, ACP protocol version 1):
  - Captured without an OpenCode account, on the free model the CLI offers to
    anyone, with `HOME` in a scratch directory
    (`opencode/fixtures/*.capture.ndjson`; how, in its `README.md`). The
    adapter is tested against those captures for:
    - the handshake, and the model, agent (mode) and slash commands a session
      offers;
    - streamed thinking and text;
    - a command, a read and an edit, each with the permission OpenCode asked,
      allowed once or refused;
    - a turn cancelled while it ran;
    - `session/set_mode`;
    - `session/load` replaying a session, and `session/resume` going on with
      it from a second CLI (Restart session);
    - `session/resume` of a session that is gone.
  - **Read from the ACP specification only, not checked**: what needs an
    account. That is how a refusal for want of sign-in reads (taken to be
    ACP's `auth_required`, or an error whose words say so, and shown with
    `opencode auth login`), a prompt the provider refuses (OpenCode Go's usage
    limits among them: shown as a failed turn with the provider's words, with
    no Sidebar usage-limit meter and no going on after the limit), plan
    entries, and a `thought_level` setting (drawn as Effort). Expect a notice
    where the real CLI differs.
  - Checked against the real CLI as well (`rewind*.capture.ndjson`,
    `session-*.json`): `opencode session list` and `opencode export` as the
    picker reads them, and a rewind — the fork the host makes with
    `opencode serve`, the CLI going on with it, and a fork that failed. ACP's
    own `session/list` and `session/fork` answer too, but DevHub does not
    need them: the listing is read without starting `acp`, and ACP's fork
    takes no message to cut at.
  - Offered for OpenCode as for Claude and Codex: the earlier sessions in
    New Agent and Assign Issue (with their preview), `/resume`, `/restart`,
    Rewind, the CLI in a terminal on the session, the session's name and
    metadata kept for the picker, and
    reopening a closed Agent on its session. `/compact` is OpenCode's own
    (ACP's prompt runs it), sent as written.
  - **Not offered for OpenCode, because neither ACP nor OpenCode's CLI has a
    way to do it:**
    - The MCP panel (`/mcp`). ACP has no request for MCP servers' status, and
      OpenCode does not report them over it; DevHub hands `acp` no servers of
      its own, and OpenCode connects those of its own configuration. Manage
      them with `opencode mcp list`, `opencode mcp auth <server>` in a
      terminal.
    - Background tasks, and moving a call to the background (Ctrl+B): ACP
      has no notion of either.
    - Messages to a subagent: OpenCode's subagents are sessions of their own,
      and ACP has no request that writes to one.
    - The usage-limit meter in the Sidebar and going on after a usage limit:
      ACP reports a session's context and cost (`usage_update`), shown under
      the composer, but no rate-limit windows. OpenCode Go's limits reach
      DevHub only as a refused turn.
    - A message sent into a running turn: ACP takes one prompt at a time, so
      it is held until the turn ends.
    - Token usage (the Token Manager): DevHub reads it
      from Claude's and Codex's own session files; OpenCode's sessions are in
      its database, which DevHub does not read.
- **Any ACP agent** (`kind = "acp"`): driven end to end — the real host,
  adapter and conversation — by a fake agent written on the official SDK,
  `@agentclientprotocol/sdk` 2.12.0 (`acp/acpAgent.test.ts`,
  `test/fixtures/agent-conversation/fake-acp-agent.mjs`): the handshake, a
  streamed turn, a permission allowed and refused, `fs/*` and
  `terminal/create` refused inside the Workspace and out, an unknown
  notification and request, a cancelled turn, a restart by
  `session/resume`, a refusal for want of sign-in, and the agent crashing.
  One real agent's handshake is a capture: Google's Gemini CLI 0.71.1
  (`gemini --acp`, from npm, signed out), whose `session/new` is refused with
  `auth_required` and read as not signed in, naming its four sign-in methods
  (`acp/realAgent.test.ts`, `acp/fixtures/`). Another is Antigravity's
  (`agy acp` 1.5.32), up to an open session and its modes; no signed-in turn
  of it has been run; see [Any ACP agent](#any-acp-agent-antigravity).
- **Commands that always ask** were run through the real Claude Code 2.1.354
  with a stand-in for the model that asks for the command: `auto`,
  `bypassPermissions` and `dontAsk`, a compound command, a full path and
  `bash -c`, as "Commands that always ask" says of each. Antigravity's rules
  were run the same way through `agy acp` 1.5.32, in its `default` mode.
  Codex's were read in its source (`main`, 2026-12-21, and `rust-v0.175.0`),
  not run.
- **SSH Agents** have not been checked on a real remote host.

## Any ACP agent (Antigravity)

Any agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com)
(version 1) on stdio is a GUI Agent by declaration alone: a profile of
`kind = "acp"` whose `command` and `args` start the agent's ACP server.
There is no code for any one such agent: the one ACP adapter
(`main/agent/conversation/acp/adapter.ts`) that reads OpenCode and Cursor
reads it, and it is known by what it says of itself in `initialize`
(`agentInfo`). Both `command` and `args` are required as written: DevHub adds nothing.

### Google Antigravity

Antigravity's CLI, `agy`, has an ACP server, `agy acp` ("ACP server (agy
acp)", Antigravity CLI docs), and Google publishes it in the ACP registry as
`antigravity-acp`. Install the CLI and sign in once, in a terminal on the
Agent's machine, as Google's docs say — an interactive `agy` session, or
`agy acp --login` — then add
to `~/.config/devhub/settings.toml`:

```toml
[[agent_profiles]]
id = "antigravity"
display_name = "Antigravity"
kind = "acp"
command = "agy"
args = ["acp"]
```

`command` may be a full path (`~/.local/bin/agy`). The ACP registry's own
entry starts it as `antigravity acp --process-per-session` from its archive;
`--process-per-session` is that entry's, and not needed here, since DevHub
starts one agent process per Agent. A key, if Antigravity is to read one from
the environment, is never in `args` or `env`: keep it in DevHub's secret
store and name it in `secret_env` (`secret_env = { NAME = "devhub://local/<name>" }`,
`docs/secrets.md`). What
variable Antigravity reads a key from is not something DevHub has checked.

**The mode its sessions start in** is `[agents.antigravity] mode`
(`default`, `accept-edits`, `plan` or `auto`; built in: `auto`, as for Claude
and Codex). `agy acp` opens every session in its `default` mode, whatever
`--mode` or its own `agentMode` says, and keeps no mode with a session, so
DevHub asks for the mode (`session/set_mode`) as each session opens, before
any message, a restarted one included. It knows Antigravity by the name it
gives itself in `initialize`, as the quota does (below); another `acp` agent
keeps the mode it opens in, since its modes are its own. Antigravity offers
`auto` only where it can sandbox commands and to accounts that have it.
Where it does not, DevHub asks for nothing: the session stays in the mode it
opened in, and a warning in the conversation says so.

**Not checked against a signed-in Antigravity.** What DevHub knows of it is
its real `agy acp` 1.5.32 (the ACP registry's binary), run without an
account up to an open session, its modes and its config options, and a turn
of one command with a stand-in for the model; its changelog; Google's
documentation (read through search results: `antigravity.google` could not be
fetched from where this was written); and the ACP registry's entry and
protocol probe of 2026-12-12. It offered no `auto` there, so that id is the
changelog's (1.5.25 and before: "`auto` and `accept-edits` modes" of `agy
acp`) and the CLI's own refusal of it by name, not one seen offered. The rest
is read as the ACP specification describes it; expect a notice where it
differs.

### Antigravity's quota

DevHub reads Antigravity's plan quota as it reads Claude's and Codex's
([Usage limits in the Sidebar](#usage-limits-in-the-sidebar)): the same
reader, the same readout, the same Sidebar row and tooltip, named
_Antigravity_.

**Which profile is Antigravity.** An ACP profile's command is free-form, so
DevHub never reads it for a name. The agent says what it is itself: the
`agentInfo.name` of its answer to ACP's `initialize` (the protocol's field
for programmatic use). Antigravity's ACP server says
`Antigravity ACP Server` (`agy acp` 1.5.32). At start, DevHub starts each
`acp` profile in Settings' order — its command _with_ its arguments, since
they are what start the ACP server — sends `initialize` alone, which opens no
session (and answers signed out too), and stops it; the first that says it
is Antigravity is the one read, as the first profile of a kind is for Claude
and Codex. A profile is asked once per start of DevHub; one whose command is
not on this Mac, or that does not answer within 30 s, is passed over, and the
log says so (`[devhub] usage reader antigravity: …`). With no ACP profile that
is Antigravity, nothing is read and the readout does not list Antigravity at
all (Claude and Codex are always listed).

**What is read.** `<the profile's program> usage --json`: the Antigravity
CLI's documented command for account quota without starting a conversation
("Model quotas (/usage)", CLI reference; 1.5.22 and later). No model is
called. One process per reading, read whole once it has ended; only exit
code 0 is a reading. Each bucket of each group (`command.data.groups[]`, a
pool of models such as _Gemini Models_ or _Claude and GPT models_) is one
window, named by its length and its pool — `5-hour Gemini Models`,
`7-day Claude and GPT models` — so the tooltip labels it as it labels
Claude's per-model weeks. Used is `1 − remaining_fraction`; a bucket without
`remaining_fraction` (count-based, or no figure) has no percentage, never 0
or 100; a `reset_time` of the epoch is no reset; a group with no buckets is
informational and has no window. Any other shape is a failure, said with
where it did not match. An Antigravity whose `agentInfo.version` is older
than 1.6.1 is never started with `usage`: before 1.6.1 a headless
`agy usage` opened `/dev/tty` and started `tmux` for terminal probes, and on
macOS concurrent token refreshes across `agy` and `agy acp` could sign the
other sessions out — what a reading every minute beside live Agents is — and
a CLI older than 1.5.22 may take `usage` for a prompt. The readout says so,
with `agy update`. Its stdin is closed at once: it is sent nothing. Signed out, the CLI says
`Please sign in to view account usage` (exit code 1), and that is the
failure the tooltip quotes.

It is read every 60 s whatever the reading says: each reading is a start of
the CLI beside the live `agy acp` Agents that share its sign-in. No Agent's
report moves Antigravity's readout: only the reader reads it. None of its
windows counts toward the orchestrator's saving threshold or a profile's
usability: each is one pool of models, which, full, stops only those models,
as Claude's per-model weeks do.

**Not checked against a signed-in Antigravity.** The `initialize` answer, the
help and the signed-out failure were read from the real `antigravity` 1.5.32 binary
(the ACP registry's, run with an empty home); a signed-in
`agy usage --json` was not. Its shape is the CLI changelog's
(`remaining_fraction`, `remaining_amount`, `reset_time`, left out when
absent) and a published sample's. What it answers for a Gemini API key
sign-in (Google's docs: the command is not available then) is not known,
and is read as whatever failure it says, not as 「プランの上限なし」.

### What is mapped to what

| ACP                                                                                                | In DevHub                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize` (`agentInfo`, `authMethods`, `agentCapabilities`)                                     | The agent's name and version; the sign-in methods named when it is not signed in; whether a restart can go on with the session. A protocol version other than 1 stops the conversation, saying so. |
| `session/new` with the Workspace's folder as `cwd`, no MCP servers                                 | The conversation's session.                                                                                                                                                                        |
| `session/prompt`, its `stopReason`                                                                 | A message you send, and the end of its turn (completed, interrupted, failed; `max_tokens`, `max_turn_requests`, `refusal` said).                                                                   |
| `session/update`: `agent_message_chunk`, `agent_thought_chunk`, `user_message_chunk`               | Streamed text and thinking in the transcript.                                                                                                                                                      |
| `tool_call`, `tool_call_update` (`diff` content, text content)                                     | Tool calls with their status, output and diffs.                                                                                                                                                    |
| `plan`, `available_commands_update`, `current_mode_update`, `config_option_update`, `usage_update` | The plan, slash commands, Mode, Model and Effort pickers, and context and cost under the composer.                                                                                                 |
| `session/request_permission`                                                                       | DevHub's permission card with the agent's own options; answered there or with `devhub --tell agent answer`, as any other.                                                                          |
| `session/cancel`                                                                                   | Stop (interrupt).                                                                                                                                                                                  |
| `session/set_mode`, `session/set_config_option`                                                    | The Mode, Model and Effort pickers; the mode Antigravity's sessions start in.                                                                                                                      |
| `session/resume`, where advertised                                                                 | Restart session going on with the session; without it, a new session, with a warning saying so.                                                                                                    |
| The agent exiting                                                                                  | As for every GUI Agent: a notice naming the Agent, the exit code and the end of its stderr.                                                                                                        |

**Never swallowed**: an update kind, a notification or a request DevHub does
not read is said in the transcript (once per kind); a request is also
answered with JSON-RPC's `-32601`, so the agent is never left waiting.

### What is not supported

- **Files and terminals.** DevHub tells the agent it offers neither
  (`clientCapabilities`: `fs` and `terminal` false). ACP lets an agent use
  the editor's files and terminals instead of its own, but DevHub's
  conversation is a replay of the agent's journal on whichever machine the
  Agent runs on (local, SSH, a container), with no I/O of its own; the agent
  reads, writes and runs commands itself, in the Workspace's folder, under
  its own permissions — which it puts to you as permission cards. An
  `fs/*` or `terminal/*` request anyway, inside the Workspace or out, is
  refused and said.
- **Sign-in from DevHub**: no `authenticate`, no key passing. Sign in as the
  agent documents; a key goes only through `secrets`.
- **`/resume`, the earlier sessions in New Agent, and Rewind**: DevHub lists
  no past sessions of an agent it knows nothing of, and ACP has no request
  that takes turns back. `session/list`, `session/load` and `session/fork`
  are not used.
- **The CLI in a terminal**: the command is a protocol server.
- **DevHub's own additions**: the `/devhub` skill, the link instructions and
  the orchestrator's charter are not given to an `acp` agent (ACP v1 has no
  request for instructions that every agent takes), so it does not know the
  `devhub` CLI unless you tell it.
- **MCP servers**: none are handed over (`mcpServers: []`), the `/mcp`
  panel is not offered, and DevHub lists none of the project's for folder
  trust.
- **Messages into a running turn, subagents, background tasks, usage-limit
  windows, token reports**: as for OpenCode, ACP has no way to them.
- **ACP's newer, unstable methods** (`session/close`, `session/delete`,
  elicitation, the v2 draft): not used.

## Usage limits in the Sidebar

The foot of the Sidebar says how much of Claude's, Codex's and — with an ACP
profile that is Antigravity ([Antigravity's quota](#antigravitys-quota)) —
Antigravity's rate limits is used: one slim row per CLI — its name, a bar, the percentage and when that
window resets — for its shortest window, by the length
the CLI gives it (Codex's `windowDurationMins`, Claude's by its key): the
five-hour one over the seven-day one, and a window of no known length last.
No window is required: a plan without a five-hour limit (Claude's Ultra)
shows its week, the account's before the per-model ones. The reset is the time on
the 24-hour clock while it is within twelve hours, past midnight too, and the
date alone in the reader's locale (_10/3_) when further off; an unknown reset
has no parenthesis, and a narrow column cuts the parenthesis before the
percentage. When the shown window's last reading has passed its reset, the
window has started again — the account reports an unstarted window as nothing,
so that old reading is what stays — and the row says so, faded, 「リセット済み」, rather
than turning to a longer window. The row's bar and numbers are quiet grey until
75%, orange to
90%, red beyond — by the strictest of the CLI's windows (a reset one counting as
empty), not only the shown one; when the colour comes from another window, a small caption under
the bar names it with its own figure (_週間枠 81%（上限に接近）_, _週間枠
96%（上限にほぼ到達）_), since the row's figure is of the shown window. A
window has one name wherever the person meets it (`usageWindowWords`). The rows share one grid, so every CLI's bar has the same
width and edges whatever the words beside it. On the collapsed rail the words
go and the bars stay. The tooltip draws every window each CLI reports — Claude's
five-hour, seven-day and per-model weeks, whichever the plan has
(`unifiedWindows` of its `rate_limit_event`, `get_usage`'s `rate_limits`),
Codex's `primary` and `secondary`, named by their length and, for a per-model
week, its model (`usageWindowWords`) — as a labelled bar with the percentage and
its reset (how long until it and the time of day, or the date alone when over
twelve hours away), worked out by the tooltip as it opens. A reading
whose reset has passed is history: faded, and said to be (「以降の報告なし」).

The numbers come from two places, merged per window in main. **DevHub asks
the accounts itself**, in the background (`main/shell/usageReaders.ts`): one
process per reading, started for it and stopped once it has answered,
failed or timed out (nothing is kept between readings: a start of
`claude -p` is about 0.5–0.7 s of CPU, an idle one about 180 MB resident) —
started on this Mac with the _first_ profile of that kind in Settings' order
(its command and environment, not its arguments, which are for a
conversation). With several profiles of a kind, only the first is read. Claude's is
`claude -p` in stream-json with `--no-session-persistence` and hooks off
(`disableAllHooks`), sent the control requests `initialize` and then
`get_usage` (the SDK's `SDKControlGetUsageRequest`, which it marks
experimental); every window its types name is read — `five_hour`,
`seven_day`, `seven_day_opus`, `seven_day_sonnet`, `seven_day_oauth_apps`
and `model_scoped`'s per-model weeks, by their `display_name` — already
0–100 with the reset as an ISO time; one that is null or has a null
`utilization` is a window the plan does not have, and is left out, as
the CLI's own `/usage` leaves it out. The keys and their lengths are one
table (`CLAUDE_WINDOWS`, `claude/usageWindows.ts`) both of Claude's sources read. Codex's is `codex app-server`, sent
`initialize`/`initialized` and per reading `account/read` and, for a ChatGPT
sign-in, `account/rateLimits/read` (the request Codex's own TUI polls) — the
same `RateLimitSnapshot` as the notification. Antigravity's is
`agy usage --json` (see [Antigravity's quota](#antigravitys-quota)). None is
ever sent a message or a thread, so no turn and no model call happens. They are read at start and
then on Codex's TUI rule, by the most used window of the last reading: every
60 s, 30 s from 75%, 15 s from 90%, 5 s from 99%; Claude's experimental
endpoint stays at 60 s until a window reaches 90% (then 15 s, and 5 s from
99%); Antigravity's stays at 60 s whatever it reads. While no DevHub window is shown, or the machine is idle or locked, the
wait is at least ten minutes; a window shown or
focused, or the machine back, ends that wait. **And the running GUI Agents
report** the same limits — Claude's `rate_limit_event`, Codex's
`account/rateLimits/updated` — and they come first: a reading that falls due
while an Agent of that CLI moved the readout within the cadence is skipped,
for at most ten minutes since the reader's own last attempt (an Agent's
report can name one window only, and only the reader reads the extra usage).
The readout says one freshness per CLI, whichever source it came from: when
its limits were last read, and whether by the reader or by an Agent (「14:02
にエージェントが更新 · …」). An Agent's report counts only when it moves
the readout to a newer reading, since a usage event repeats the
conversation's last limits with each token count and a replayed journal says
old ones again. Both go through one
entry, per window of each CLI, the newer of two readings being the one with
the later reset (or, for the same reset, more used), since journals replay in
no particular order at startup. A report that leaves a window out (Codex's
sparse updates) keeps that window as last seen.

A sign-in with no plan limits — Claude's `rate_limits_available: false`, a
Codex API key or Bedrock — is a state, not a failure: with no window read, the
row says 「プランの上限なし」 in place of a bar (nothing on the rail), and the
tooltip says why. A profile whose command is not on this Mac starts no reader,
and the tooltip says that instead. A reading that fails — its process will not
start or stops, the CLI refuses the request, answers in a shape DevHub does
not read (checked strictly, because `get_usage` is experimental), or does not
finish within 30 s (the process is killed) — says so once as a notice
(`usage_unreadable`, with the reason) and is tried again at
the usual cadence, then after 2, 5 and 10 minutes, staying at 10, until a
reading succeeds; the next failure after that is said again. Retries are silent.
The reason, in the notice and in the tooltip, is DevHub's sentence in Japanese,
with what the CLI itself said quoted in it and named as the CLI's
(`（Claude: …）`); the log has it as DevHub and the CLI wrote it. Claude answering that it could not fetch the limits just
now (`rate_limits: null`) is no reading and no failure. Claude's request is
sent with `skip_behaviors`, so the CLI does not scan session history for
recommendations the readout never shows. The readout goes on with what GUI
Agents report meanwhile. A CLI nothing has read says so in the tooltip (「未取得」)
rather than showing zero, and while neither has anything to say nothing
is drawn. The conversation itself shows no rate limits, except when one has
stopped it (below).

## Going on after a usage limit

When a usage limit stops a GUI Agent's turn, DevHub goes on with it by
itself once the limit has reset. Which turns count is each CLI's own
documented word, read by its adapter onto the turn's end
(`TurnEndEntry.stopped`):

- **Claude**: the turn's answer is the API's `rate_limit` error (the
  `error` of the `assistant` message, the SDK's `SDKAssistantMessageError`),
  or the turn failed (`result.is_error`) after a `rate_limit_event` whose
  `status` was `rejected`. The reset is that event's own `resetsAt`, the
  window `rateLimitType` names; it is on the turn's end.
- **Codex**: the turn failed with `codexErrorInfo` `usageLimitExceeded`,
  which names no reset.

A limit is a plan's, never an API key's own, whose lifting DevHub does not
wait for: the turn then failed, with the provider's words. The writer every
adapter draws by holds to it (`TranscriptWriter.turnEnd`), by what each CLI
says it runs on: Claude's `apiKeySource`, and Codex's `account/read`, for
Codex says `usageLimitExceeded` of a key out of quota too. ACP does not say
what an agent runs on: its limits are read from words only a plan's has.

Where the CLI said none of the stop itself, the reset is that of a window it
reports as used up (100%) and not reset by then (`limitReset`), one reported
after the turn ended included. That is read once for a stop, as the window
says another once it has reset. Else the reset is the time its words name (_try
again at 5:18 AM_, _in 2 hours_, `limitResetAt`). Words count from when DevHub
saw the turn end, so what they came to is kept with what was decided of the
stop; of a turn it only read back after a restart they say nothing. The CLI's
own time, come later, replaces them.

When the limit resets, and whether it is over, is known in this one place
(`LimitResumer.limit`). It is in the Agent's reading (`AgentLimitStop`), said
once more when the limit is over, and the accounts, the billing and the
Orchestrator go by that.

A turn the person stopped is never a limit. While such a turn's end is the
last thing in the conversation — nothing running, written, held or asked
since — the conversation stands stopped at the limit, and a quiet line at
its end says what DevHub will do, or why nothing (its program ended, "Its
program gone"): 「使用上限に到達 — 16:50 に再開」 (the
time as the Sidebar gives it, within twelve hours; the short date and time
further off), beside 「続ける」, which goes on at once. The page's notice says the
same with **キャンセル**, and is in the notification history once put away. Thirty seconds after the reset (the CLI's clock
and this Mac's differ), DevHub writes `[agents] resume_after_limit_message`
(default _続けて_) through the conversation's one send, as the person's: it
is drawn as their bubble, marked 「上限のリセット後に自動送信」, and can be rewound to like
their own. Nothing is written sooner
than thirty seconds after the line appeared.

One rule ends it: anything that moves the conversation on — the person's
words, a turn the Agent starts on its own, Restart session, a rewind,
`/resume`, the Agent stopped or closed — leaves the
stop no longer standing, and the resume goes with it; so does キャンセル. A
limit whose reset nothing says is not resumed, and the line says so, as it
does for one whose reset had already passed when DevHub read it; 「閉じる」 puts
either away. A write that fails is said on the line, as an error, and is not
tried again.

A member of an open task goes on when the Orchestrator has a place for it, not
by the clock (`LimitOthers.orchestrators`), and its line says so
([orchestrator.md](orchestrator.md), "Usage limits"). Main says who they are
whenever it changes; nothing is decided for a stop. Once its task is closed the
line goes and the clock has it: at the reset, or, where that has passed, not by
itself, and the line says so.

An Agent moved to another account or to the API stands at a limit that is not
the new one's (`RestartOptions.limitLifted`): the same message goes at once
when its CLI is back, whether or not DevHub was to go on after the reset. It
goes through the conversation's one send like all others, so what the person
wrote meanwhile goes in its place.

It survives a restart of DevHub. What was decided about a stop — its turn
end, when the message is due or the limit resets, and that it is over — is a line of DevHub's
own in the Agent's journal, beside its goal's and its loop's
(`main/agent/conversation/ownLines.ts`). The next DevHub reads the journal
back, and only then looks at the stop that stands at its end: it is gone on
with at the same time, or thirty seconds after start when the time passed
while DevHub was down; one nothing was decided about (it happened while
DevHub was down) is new. 設定 → 一般 → エージェント turns it off (`[agents]
resume_after_limit = false`) and sets the message, which may not be empty;
turned off, a resume already shown is not written when it comes due.

## Voice input

**Off by default.** Voice input needs a speech model of about half a
gigabyte, which is not in the app. Turn it on in 設定 → 一般 →
音声入力, or just press the microphone (or ⌘⇧M): either way DevHub first asks,
in a sheet that states the model (`Whisper small`, `ggml-small.bin`), its size
(about 466 MiB), where it is downloaded from (`huggingface.co`), where it is
kept (`<userData>/devhub/whisper/`, i.e.
`~/Library/Application Support/DevHub/editor/devhub/whisper/`), and that from
then on it runs on this Mac and no audio leaves it. **ダウンロード** turns voice
input on (`[voice] enabled = true` in `settings.toml`) and downloads the
model; **キャンセル** — the first row, so Return and Escape take it — leaves it
off and downloads nothing. While it downloads, the composer whose
microphone was pressed shows the progress under the field, and Settings
shows it with 中止; the microphone is ready the moment the model is checked.
A failed download says why, with 再試行, which resumes from what arrived. A
model already on this Mac (turned off and on again) is not asked about.

This is the one thing DevHub downloads while it runs, and only on that yes:
the URL and the model's hash are pinned in `product.json`, the file is
hashed before it is used and deleted if it does not match
(`docs/bundled-binaries.md`, "The one exception").

設定 → 一般 → 音声入力 → モデル chooses between `small` (the default) and
`large-v3-turbo` (q5_0, 547 MiB: more accurate, much heavier); choosing one
that is not on the Mac asks and downloads it the same way. Turning voice
input off asks whether to keep the model or delete it to free the space;
Settings also lists the downloaded models, each with 削除…, which asks first.
While voice input is off or its model is missing, main refuses to start the
recogniser or a dictation (`main/voice/voiceSetup.ts`, `voiceIpc.ts`).

The microphone beside Send dictates into the composer. Click it, or press
**⌘⇧M** (`field:dictate`; Ctrl+Shift+M on Windows and Linux) in the field, and speak; click or press it again to stop. What you
say is transcribed **on this Mac while you speak**: the words of the phrase
you are saying show, lighter and in italics, under the field and are
corrected as more is heard; when you pause, the phrase goes into the field at
the caret (over the selection, if there was one), and the next one follows
it. Typing elsewhere in the field meanwhile is kept. When you stop, the last
phrase is transcribed once more and put in. Nothing is sent: you read it and
send it with ⌘Return as usual. **Esc** while recording throws away what has
not gone in yet and stops (it does not stop a running turn). The button
turns red the moment it is pressed and pulses while the microphone opens
(pressing it again then gives up); recording starts as soon as the
microphone is open, before the recogniser has answered, and nothing heard
in between is lost. While it records its halo follows your voice and the
composer's box draws what the microphone hears behind the words — thin bars
in the accent colour flowing right to left (under Reduce Motion, a still
level meter along the box's bottom edge); while it finishes the last phrase
it pulses. A microphone that does not open within ten seconds is given up on
and said so, and in a build with no recogniser pressing the button says
why. A recogniser that cannot read its model says to delete the model in
Settings and download it again; one that does not answer in time says to
speak in shorter pieces and, on `large-v3-turbo`, to choose `small`.

The small label beside it is the language Whisper listens for: **日本語**
(the default), **English** or **Auto**, cycled by clicking and remembered on
this Mac. Naming the language spares Whisper guessing it, which it gets wrong
on a short utterance; English words inside Japanese still come out. Auto is
for dictating whole messages in either language. A Latin word dictated next to Latin text gets a space; next to
Japanese it gets none.

**Nothing leaves the Mac.** The recogniser is
[whisper.cpp](https://github.com/ggml-org/whisper.cpp) (pinned to v1.9.4,
built with Metal, no network code compiled in), inside the app at
`DevHub.app/Contents/Resources/whisper/`, reading the `small` model (f16,
`ggml-small.bin`) downloaded when voice input was turned on. The model is
the only thing ever downloaded for it, once; dictating sends nothing
anywhere. The recogniser is loaded when you point at the microphone or start
dictating — and, once you have dictated on this Mac, whenever the composer
gets the keyboard — (a second or two, once) and stays loaded until dictation has been
unused for ten minutes. While loaded, the words of what you are saying show,
dimmed, about once a second; a phrase goes into the field shortly after the
pause after it (0.4 s of quiet ends it), and stopping takes about as long as
transcribing the last phrase.

The first time, macOS asks whether DevHub may use the microphone. If you said
no, the button says so when pressed; allow it in System Settings → Privacy &
Security → Microphone.

**What it costs.** The model is 466 MiB on disk once downloaded, and nothing
in the app, which would be that much bigger for everyone, dictating or not.
The programs are about 9 MB. It is `small` and not `large-v3-turbo` (q5_0, 547
MiB), whose Japanese is better: that one is too heavy to run as often as
streaming does, and `small` is several times cheaper per pass, with Japanese
decent for dictation. f16 rather than a quantised
`small` because it is the one whisper.cpp publishes a hash for, and a
quantised model this size is not clearly faster on Metal.
Settings offers turbo for a person who wants its accuracy.

**How it is built.** `scripts/build_whisper.py` clones whisper.cpp at the
pinned tag (refusing it if the tag no longer names the pinned commit),
builds `whisper-cli` and `whisper-server` statically with the Metal shaders
embedded, and caches them under `~/.cache/devhub/whisper/`
(`DEVHUB_WHISPER_CACHE`). It installs no model by default. `pnpm build` runs
it when `dist/whisper` is missing or stale; it needs `cmake`
(`brew install cmake`). Packaging copies the programs and never a model.
`--without-whisper` packages without them, and the composer then shows the
microphone as unavailable with the reason. In a source run DevHub looks for
the programs in `dist/whisper` (or `DEVHUB_WHISPER_DIR`), so run
`scripts/build_whisper.py` once to dictate there; voice input then downloads
its model like the app does, or, for local work, `scripts/build_whisper.py
--model ggml-small.bin` (or `DEVHUB_WHISPER_MODEL`) puts a verified model
beside the programs, which is used instead and downloads nothing. A `dist/whisper`
without `devhub-whisper-server` still dictates, but transcribes only when you
stop; `scripts/build_whisper.py` builds both programs.

**How it runs.** The page records (`getUserMedia`, echo cancellation
and noise suppression on), brings the samples down to 16 kHz 16-bit mono as
they come, and streams them to main four times a second (at most five
minutes). Main keeps `devhub-whisper-server` running with the model loaded,
listening on 127.0.0.1 only, on a port and under a random path it chooses —
the path is the key to every route — and built without network code, so it
can fetch nothing; it runs with half the cores (2 to 4) and flash attention.
Each dictation is cut into utterances as it arrives: an energy test per 20 ms frame with hysteresis — 200 ms above a start
threshold begins one, 400 ms below a lower end threshold ends it — with
300 ms of audio kept either side, anything shorter than 0.8 s dropped, and
one that runs 10 s without a pause cut at its quietest point. The thresholds
follow the noise floor of the last three seconds, under a fixed cap. While an utterance is spoken it is transcribed from its start
when the recogniser is idle and at least a second more has come in — greedy,
no temperature fallback — and that is the tentative text; when it ends it is
transcribed once more, on its own, with the fallback, and committed — it
never changes, is never transcribed again, and is passed to Whisper as the
prompt for the next. Whisper's segments are joined into one paragraph
without its non-speech markers (`[BLANK_AUDIO]`, `(music)`, `【拍手】`…) or
what it says over silence (「ご視聴ありがとうございました」 and its kin).
One transcription runs at a time. See `shell/conversation/dictation.ts`,
`main/voice/dictationStream.ts`, `main/voice/whisperServer.ts` and
`ipc/voice.ts`.

## Known limits

- **`claude -p` may start defaulting to `--bare`**, which reads an API key
  only. Anthropic has announced it. DevHub never passes `--bare`, but if the
  default flips, it will need a way to opt out.
- **`--permission-prompt-tool stdio`**, the flag that routes permission
  requests to DevHub, is what the Agent SDK passes, but the CLI's own docs do
  not list it.
- **`codex app-server` is marked experimental** by OpenAI, and its schema
  changes between versions. DevHub's types are pinned to one version
  (`codex/protocol/`, regenerated by
  `apps/desktop/scripts/vendor-codex-protocol.mjs`). Whether every profile
  argument is accepted before `app-server` is not yet verified.
- **busybox `tail -f` polls once a second.** On a host with busybox, a
  NAS for example, streaming arrives in one-second steps. The BSD tail on macOS
  and GNU tail are immediate.
- **Rewinding does not change files back.** Neither CLI's way of
  taking back turns touches the working tree. Claude Code's file
  checkpoints (`--rewind-files`, the SDK's `rewindFiles`) have to be turned on
  when the session starts, and DevHub does not turn them on.
- **Rewinding a Claude conversation restarts the CLI.** MCP servers and background
  tasks start again with it. Right after a compaction, the resume point is
  the last message DevHub saw before it, not the compaction summary.
- **The journal is never trimmed.** Partial messages are journaled too, so a
  long session's `out` can reach tens of megabytes, and a restart reads all of
  it once.
- **Resuming a Claude session reads its file's format**, which Claude does not
  document: the directory naming, the record fields, `parentUuid` chains.
  A very long directory name, which Claude shortens with a hash, is not
  found; a session file over 32 MiB is resumed without its past drawn rather
  than read in part.
  Past turns show no context figure until the next turn reports one (neither
  CLI hands it back), and a Claude history has no turn endings between its
  messages.

## Troubleshooting

- **The pane says it is connecting (接続中) and stays there.** The sidebar
  shows the Agent as unknown. Check whether its host is alive: its PTY is a
  window of the tmux session `devhub-pty` on the profile's socket
  (`tmux -L devhub list-windows -t devhub-pty` for the installed app,
  `-L devhub-<profile>` for another profile), and
  `~/.devhub/agents-<tag>/<id>/` has `pid` and no `exit`. An Agent whose host
  is gone reads as asleep. A live host that DevHub cannot follow
  should be reported over the pane as the host being lost. If it is not,
  that is a bug: report it with the host directory's file listing. 「CLI を
  ターミナルで開く」 still works, because the session is in the CLI's own
  storage.
- **"Protocol mismatch".** Note the path and CLI version in the detail, and
  use 「CLI をターミナルで開く」 to keep working. Updating DevHub, or pinning the
  CLI to the version DevHub knows, fixes it.
- **A notice about an event DevHub does not know.** Nothing is wrong with
  the conversation. The notice carries the event as the CLI printed it, which is
  what a bug report needs, and each kind of
  event is said once, however often it arrives. Its level follows one rule:
  - An event _beside_ the conversation, which the CLIs add with new versions
    — a Claude `system` event of a subtype DevHub has never heard of, a
    Codex notification of a method DevHub has never heard of — is a quiet
    information line. The CLI is telling DevHub something about itself; the
    conversation's
    content does not arrive this way, so nothing of it is missing.
    Every system subtype and line type claude 2.1.328's schema names is
    known (`decodeOtherSystem` in `claude/decode.ts`): a few are said in a
    line of their own (a `notification`, saved memories, stopped background
    agents, an oversized CLAUDE.md, lost session writes, a failed plugin
    install, `auth_status` errors), `local_command_output` is drawn as a
    local command's output, and the rest — cloud-session, Remote Control and
    pane-protocol events, levels a session list reads, heartbeats — are
    passed over, each group with its reason in a comment. `ui_*` is passed
    over by its prefix. Only a subtype newer than that falls to this line.
  - An event that may _be_ the conversation — a Claude line of a type,
    stream event, delta or content block DevHub has never heard of, a Codex
    item of a type the protocol does not name — is a warning: something the
    Agent said or did may not be drawn.
  - An event DevHub knows that arrives broken — a line that is not JSON, a
    known event without a field DevHub reads, a system event with no
    subtype — is not a notice at all for Claude: it is a "Protocol mismatch"
    (above). For Codex it is a warning, said once per kind, and the
    conversation goes on; a word Codex added to a status or kind DevHub reads
    is information, said once per place.
- **「… は起動の途中で終了しました」.** The CLI ended before it was ready; under
  it is the end of `err`. A CLI that is not on the host's `PATH` shows up here
  as `command not found`. Put it right and press 再試行.
- **For a bug report,** the host directory has everything: `out` is what the
  CLI printed, and `in.log` is what DevHub wrote. **Both contain the
  conversation**: your messages, file contents and command output. Read them
  before sharing them.

## Sources

The Agent Client Protocol and Antigravity, read on 2026-12-13:

- The ACP schema, protocol version 1, in `@agentclientprotocol/sdk` 2.15.0
  (`schema/v1/schema.json`), and the SDK's own README — Apache-2.0,
  <https://github.com/agentclientprotocol/typescript-sdk>
- The ACP registry, `antigravity-acp/agent.json` (version 1.5.29, authors
  "Google LLC", binaries on `storage.googleapis.com/antigravity-public`,
  started as `antigravity acp --process-per-session`), `AUTHENTICATION.md`,
  and `.protocol-matrix/latest.json` of 2026-12-12 —
  <https://github.com/agentclientprotocol/registry>
- Antigravity CLI, "Model quotas (/usage)" —
  <https://antigravity.google/docs/cli/commands/usage/> (`agy usage`,
  `--json`, 1.5.22 and later; not with a Gemini API key), read through
  search results on 2026-12-21; the CLI's `CHANGELOG.md`
  (<https://github.com/google-antigravity/antigravity-cli>: `agy usage` in
  1.5.22, `remaining_fraction` and `remaining_amount` left out when absent
  in 1.5.28, informational groups in 1.5.30; headless `agy usage` no
  longer opening `/dev/tty` or starting `tmux`, and concurrent macOS token
  refreshes no longer signing other sessions out, in 1.6.1); `antigravity usage --help`
  and `initialize` of the registry's `antigravity` 1.5.32 binary (its
  sha256 as the registry gives it), run signed out on 2026-12-21
- Antigravity CLI, "Agent permissions" (`permissions.allow` / `ask` / `deny`,
  `command(…)`) — <https://antigravity.google/docs/cli/permissions/>, read
  through search results on 2026-12-21; its `CHANGELOG.md` for Auto mode in
  `agy acp`, and saved rules honoured there from 1.5.30
- Antigravity CLI, "ACP server (agy acp)" —
  <https://antigravity.google/docs/cli/acp/>, and its command reference —
  <https://antigravity.google/docs/cli/reference/> (read through search
  results only: the site could not be fetched from where this was written)

_Commands that always ask_ rests on these, read on 2026-12-21:

- Claude Code, "Configure permissions" and "Choose a permission mode" —
  <https://code.claude.com/docs/en/permissions>,
  <https://code.claude.com/docs/en/permission-modes> (an ask rule prompts in
  auto mode; what a Bash rule matches)
- openai/codex: `codex-rs/app-server/README.md` ("Managed human command
  checkpoints"), `codex-rs/core/src/exec_policy.rs` (which files rules are
  read from), `codex-rs/config/src/state.rs` (`config_folder`: none for the
  command line's settings), `codex-rs/ext/guardian-reviewer/src/routing.rs`

A goal (_A goal_) rests on these, read on 2026-12-21:

- openai/codex at `rust-v0.165.0`: `codex-rs/app-server-protocol/src/protocol/common.rs`
  (`thread/goal/set`, `get`, `clear`, `updated`, `cleared`, and the tests
  `thread_goal_methods_are_not_marked_experimental` and
  `thread_goal_notifications_are_not_marked_experimental`),
  `codex-rs/app-server-protocol/src/protocol/v2/thread.rs`,
  `codex-rs/features/src/lib.rs` (`goals`: stable, on by default),
  `codex-rs/ext/goal/` (`api.rs`, `runtime.rs`, `steering.rs`,
  `templates/goals/continuation.md`) and `codex-rs/tui/src/goal_display.rs`
  and `chatwidget/slash_dispatch.rs` (its `/goal [<objective>|clear|edit|pause|resume]`)
- `@anthropic-ai/claude-agent-sdk` 0.3.326, `sdk.d.ts` (`SDKActiveGoalMessage`)
  and `sdk.mjs` (which passes `active_goal` on to the stream), and Claude Code
  2.1.353's own command list (`/goal [<condition> | clear]`)

What this page says about the other transports and the terms rests on these,
read on 2026-09-25:

- Claude Code headless mode and CLI reference —
  <https://code.claude.com/docs/en/headless>,
  <https://code.claude.com/docs/en/cli-reference>
- Claude Agent SDK overview and licence —
  <https://code.claude.com/docs/en/agent-sdk/overview>
- Anthropic legal and compliance, authentication and credential use —
  <https://code.claude.com/docs/en/legal-and-compliance>
- Anthropic Consumer Terms — <https://www.anthropic.com/legal/consumer-terms>
- Claude Code 2.1.282's own `--help` text for `--resume-session-at` and
  `--resume-drops-turn`, and its stream-json input schema (`priority`:
  `now`, `next`, `later`; `next` when absent), read from the installed CLI
- A terminal session's own record, observed on 2026-09-26 with a scratch
  config directory and no prompt sent: Claude Code 2.1.282 run in tmux wrote
  `<config>/sessions/<pid>.json` (`pid`, `sessionId`, `cwd`, …) at start,
  rewrote its `sessionId` on `/clear`, and removed it on exit; `--session-id`
  was reflected in it. Codex 0.154.0's TUI, run as `codex resume <id>`, held
  the thread's rollout open (`lsof`) and still held it after `/new`
- Codex's terminal UI, `codex-rs/tui/src/app_server_session.rs`
  (`thread_blocks_direct_input`, `canAcceptDirectInput`) at `rust-v0.156.1`
- MCP from the command line (`claude mcp login`, `--no-browser`, the paste
  step over SSH) — <https://code.claude.com/docs/en/mcp> and
  <https://code.claude.com/docs/en/cli-reference>; the control requests
  `mcp_status`, `mcp_reconnect`, `mcp_toggle` and `McpServerStatus` in the
  Agent SDK's `sdk.d.ts`; Codex's `mcpServerStatus/list`,
  `config/mcpServer/reload` and `codex mcp login` in
  `app-server-protocol/schema/typescript` and `codex-rs/cli/src/mcp_cmd.rs`
  at `rust-v0.158.0` in openai/codex
- Claude Agent SDK TypeScript reference, `resumeSessionAt`,
  `resumeDropsTurn`, `forkSession`, `enableFileCheckpointing` —
  <https://code.claude.com/docs/en/agent-sdk/typescript>
- Codex app-server `thread/revert` and the removal of `thread/rollback`:
  `codex-rs/app-server/README.md` and
  `app-server-protocol/schema/typescript/v2/ThreadRevertParams.ts` at
  `rust-v0.156.1` in openai/codex
- A local slash command's answer over stream-json, observed on 2026-09-28
  with Claude Code 2.1.273, 2.1.281 and 2.1.283 (`/mcp`, `/mcp reconnect`,
  `/cost`, with `--no-session-persistence` and no network, so no prompt
  reached a model): the turn's `init`, one `<synthetic>` assistant message
  carrying `local_command_run` and `local_command_source`, and a `result`
  with `num_turns` 0; no echo and no `local_command` event. On 2026-09-29
  with 2.1.284 in a fresh session (`--no-session-persistence`): `/compact`
  with nothing to compact answers the same way (`local_command_outcome`
  failed, an empty `result`), `/cost` names `usage` in `local_command_run`
  and `cost` in the `result`'s `local_command`, and `/clear` prints
  `conversation_reset`, its `init` and its `result` only. The Agent SDK's
  types say a local command's output comes on a synthetic assistant message
  (`context_usage`) and that `terminal_reason` is unset when the loop was
  bypassed for a local slash command
- `/compact` and `/clear` in the Agent SDK —
  <https://code.claude.com/docs/en/agent-sdk/slash-commands> (a
  `compact_boundary` only when compaction ran, and a `success` result either
  way); `SDKStatusMessage` (`status` `compacting`, `compact_result`,
  `compact_error`), `SDKCompactBoundaryMessage` (`pre_tokens`,
  `post_tokens`) and `SDKConversationResetMessage` in the Agent SDK's
  `sdk.d.ts`
- Codex skills: `skills/list` and `UserInput`'s `skill` in
  `app-server-protocol` at `rust-v0.156.1` in openai/codex, and "run
  `/skills` or type `$` to mention a skill" —
  <https://learn.chatgpt.com/docs/build-skills>
- Codex app-server and authentication —
  <https://learn.chatgpt.com/docs/app-server>,
  <https://learn.chatgpt.com/docs/auth>
- openai/codex (Apache-2.0) — <https://github.com/openai/codex>
