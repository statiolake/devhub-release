# Several accounts: going on with the next one when one runs out

For Claude Agents. Two separate options:

- **`[claude] accounts`**: several Claude subscriptions, for Agents on this
  Mac (the accounts are its folders). When the one an Agent uses runs out, the Agent moves to the next and the conversation
  goes on.
- **`[claude] api_keys`**: several API keys for Claude Agents on the API
  key, on this Mac or an SSH host. When one
  has no credit left, the next is used.

They are separate because they run out separately: a subscription has usage
windows that reset; an API key's credit belongs to its Console organization
and does not reset.

## Claude accounts

### Setting it up

Each account is an agent profile with its own `CLAUDE_CONFIG_DIR` (an
absolute path), signed in once:

```toml
[[agent_profiles]]
id = "claude"
display_name = "Claude"
kind = "claude"                      # ~/.claude, the usual sign-in

[[agent_profiles]]
id = "claude-b"
display_name = "Claude (B)"
kind = "claude"
env = { CLAUDE_CONFIG_DIR = "/Users/user/.claude-b" }

[claude]
accounts = ["claude", "claude-b"]    # used in this order
```

Sign the second one in: `CLAUDE_CONFIG_DIR=~/.claude-b claude`, then
`/login` with the other account.

With fewer than two accounts there is nothing to move to. Settings refuses an id that is not
a Claude profile, or the same id twice.

### When an account counts as out

- **Its usage reading is at the limit.** DevHub reads each listed account's
  windows on its own (the same reader as the Sidebar, with that profile's
  environment), and takes what an Agent on it reports. The 5-hour window at 100%, or the weekly at
  `api_switch_weekly_percent`, is out until its reset.
- **An Agent on it was stopped at the usage limit.** Out until the reset the
  CLI named.

It is back once the reset has passed, or its reading is below the limit
again.

### What happens

- **An idle Agent** whose account is out is moved before its next turn.
- **An Agent stopped at the limit** is moved, and goes on from the stop at
  once ("Going on after a usage limit" in [agent-gui.md](agent-gui.md)).
- **A running turn is never moved.** It is moved when the turn ends.
- **A new Agent** starts on the first account with room.
- **Every account out:** the order of [claude-billing.md](claude-billing.md)
  takes over: the API key (`api_switch`), extra usage, then waiting for the
  reset.
- **No moving back early.** An Agent stays on its new account until that one
  is out too.

A move is a restart of the Agent's host between turns, the same restart the
API switch uses. Before the CLI starts, DevHub copies the session file
(`<config>/projects/<project>/<id>.jsonl`, and the folder of the same name
beside it) into the new account's config dir, then starts the CLI there with
`--resume <id>`. The old copy stays.

**Where a session is.** The listed accounts are one store: a session is in the
account that has its newest copy (`ClaudeAccounts.holding`), whichever profile
its Agent was started from. Everything that reads a session asks that: the past
drawn when a closed Agent is opened again, whether it is still there, its
preview, an ended Agent's conversation, and carrying it to another folder. The
list of past sessions looks through every account's folder and shows each
session once, from the account that holds it. A start copies that same copy, in
each project folder that has it. A profile that is not listed, and any profile
on another machine, keeps its sessions in its own folder.

A sign-in to an MCP server from an Agent's pane runs with the account the Agent
is on now, so what it saves is where that Agent's CLI reads it.

### What you see

- The Agent's row shows the account name (like the `API` tag).
- One notice per move, naming the Agent, the account it goes on with, the one
  it left, why, and when that one resets.
- `[accounts] …` lines in `devhub-main.log`: an account out or back, a move,
  a session copied.
- Which account each Agent is on is kept across a restart of DevHub
  (`claude-accounts.json`).

### Not covered yet

- Agents on an SSH host stay on their profile's account (they still move to the API key: [claude-billing.md](claude-billing.md)).
- The Sidebar's usage readout still shows the first Claude profile only.
- `[orchestrator.purposes]` does not know about accounts.
- Codex: not built (no Codex here to check that a copied rollout resumes).
- The first turn after a move has no prompt cache on the new account: it
  re-reads the whole conversation, which uses part of its window at once.

## API keys

### Setting it up

```toml
[claude]
api_switch = true
api_monthly_limit_usd = 50
api_keys = [                          # used in this order
  "devhub://work/anthropic-api-key",
  "devhub://personal/anthropic-api-key",
]
```

Each entry is a secret reference ([secrets.md](secrets.md)): a key in
DevHub's store, named as you like. On macOS each is a Keychain item whose
service is the reference itself (account `devhub`); elsewhere a 0600 file
`secrets/<namespace>/<name>` under DevHub's user data. The list is also in
Settings ▸ 一般, **API キーを使う順**: add a reference, move one up, remove it.
Once the list names
them, each stands under 未登録 in Settings ▸ シークレット until you type it
there ([secrets.md](secrets.md#the-settings-page)); from a terminal,
`devhub --tell secrets set <reference>` reads it from stdin.

An `op://` reference is read from 1Password through your `op` CLI at each
start of the API backend, or once per DevHub run when its vault is in
`[secrets] remember_until_quit` (`docs/secrets.md`, "1Password").

### What happens

- An Agent's API backend starts with the first key that can be read and has
  not been refused.
- When the API refuses that key with "credit balance is too low", the key is
  out for 6 hours (time to add credit in the Console), and the Agent is
  restarted on the next key and told to go on. One notice, and
  `[api-keys] …` in the log. A restart that failed says so, and puts no other
  key out.
- With every key out, the API is out as before: Agents go back to the
  subscription once no turn of theirs runs, with one notice.
- `api_monthly_limit_usd` stays one limit on DevHub's tracked API spend,
  across all keys.

## What has been checked, and what has not

Checked here (Linux, offline), in the tests:

- choosing the account, moving, stops, readings and resets
  (`claudeAccounts.test.ts`), and the key pool (`apiKeyPool.test.ts`);
- the settings, written and read back (`config.test.ts`);
- **the move itself, for real**: a session copied to another config dir by
  DevHub's copy is resumed there by the installed `claude -p --resume`,
  which writes to the copy (`sessionFiles.test.ts`: a local command,
  no model, no network);
- on Linux, each config dir keeps its own sign-in file
  (`<config>/.credentials.json`).

Not checked (needs two real subscriptions, or a Mac). How to check:

1. **A real turn on the second account after a move.**
   1. Set up two accounts as above, and start an Agent on the first.
   2. Use it until the first account's 5-hour window is full or a turn is
      stopped at the limit.
   3. Expected: the row shows `Claude (B)`, one notice, a
      `[accounts] … moved from claude to claude-b` log line, the Agent
      answers, and `/usage` in the second account goes up.
2. **Separate sign-ins in the macOS Keychain.** On macOS Claude Code keeps
   its sign-in in the Keychain, not in the config dir, so two dirs must get
   two items.
   1. Signed in to `~/.claude` as account A, run
      `CLAUDE_CONFIG_DIR=~/.claude-b claude` and `/login` as account B.
   2. Run `claude` and `/status` in `~/.claude` again: it must still say A.
   3. `security dump-keychain | grep -i "claude code"` should list two items.
   4. If A now says B, the two dirs share one item and `accounts` cannot work
      on that Mac: do not use it there, and report it.
3. **A key refused for credit.** Put a key of an organization with no credit
   first and a funded one second, and let an Agent go on the API. Expected:
   the first request is refused, the Agent goes on with the second key, one
   notice.
4. **The pool's Keychain items.**
   `security find-generic-password -s devhub://work/anthropic-api-key` prints the
   item's attributes (never the key).
