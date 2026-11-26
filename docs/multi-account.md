# Several accounts: going on with the next one when one runs out

Status: **built** (project-items#8), for Claude GUI Agents on this Mac.
Two separate options:

- **`[claude] accounts`**: several Claude subscriptions. When the one an
  Agent uses runs out, the Agent moves to the next and the conversation
  goes on.
- **`[claude] api_keys`**: several API keys for the API backend. When one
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
env = { CLAUDE_CONFIG_DIR = "/Users/me/.claude-b" }

[claude]
accounts = ["claude", "claude-b"]    # used in this order
```

Sign the second one in: `CLAUDE_CONFIG_DIR=~/.claude-b claude`, then
`/login` with the other account.

Fewer than two accounts: nothing changes. Settings refuses an id that is not
a Claude profile, or the same id twice.

### When an account counts as out

- **Its usage reading is at the limit.** DevHub reads each listed account's
  windows on its own (the same reader as the Sidebar, with that profile's
  environment). The 5-hour window at 100%, or the weekly at
  `api_switch_weekly_percent`, is out until its reset.
- **An Agent on it was stopped at the usage limit.** Out until the reset the
  CLI named.

It is back once the reset has passed, or its reading is below the limit
again.

### What happens

- **An idle Agent** whose account is out is moved before its next turn.
- **An Agent stopped at the limit** is moved and sent
  `[agents] resume_after_limit_message`, at once.
- **A running turn is never moved.** It is moved when the turn ends.
- **A new Agent** starts on the first account with room.
- **Every account out:** the existing order takes over, unchanged: the API
  key (`api_switch`), extra usage, then waiting for the reset.
- **No moving back early.** An Agent stays on its new account until that one
  is out too.

A move is a restart of the Agent's host between turns, the same restart the
API switch uses. Before the CLI starts, DevHub copies the session file
(`<config>/projects/<project>/<id>.jsonl`, and the folder of the same name
beside it) into the new account's config dir, then starts the CLI there with
`--resume <id>`. The old copy stays.

### What you see

- The Agent's row shows the account name (like the `API` tag).
- One notice per move, e.g. `Fixer goes on with the Claude account “Claude (B)”: “Claude” stopped at its usage limit (resets 14:00).`
- `[accounts] …` lines in `devhub-main.log`: an account out or back, a move,
  a session copied.
- Which account each Agent is on is kept across a restart of DevHub
  (`claude-accounts.json`).

### Not covered yet

- Agents on an SSH host, and terminal (TUI) Agents: unchanged.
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
api_keys = ["work", "personal"]      # used in this order
```

Each label is one secret in DevHub's store, named after it:

| label      | secret name                  | macOS Keychain item (service)       | elsewhere (0600 file)                |
| ---------- | ---------------------------- | ----------------------------------- | ------------------------------------ |
| `work`     | `anthropic-api-key.work`     | `devhub.anthropic-api-key.work`     | `secrets/anthropic-api-key.work`     |
| `personal` | `anthropic-api-key.personal` | `devhub.anthropic-api-key.personal` | `secrets/anthropic-api-key.personal` |

The Keychain account is `devhub` for every item, as before. Store each key
once, piped in:

```sh
pbpaste | devhub --tell secrets set anthropic-api-key.work
pbpaste | devhub --tell secrets set anthropic-api-key.personal
```

Labels are lower-case letters, digits, `_` and `-`. With `api_keys` empty,
`api_key_secret` / `api_key_env` work as before.

### What happens

- An Agent's API backend starts with the first key that can be read and has
  not been refused.
- When the API refuses that key with "credit balance is too low", the key is
  out for 6 hours (time to add credit in the Console), and the Agent is
  restarted on the next key and told to go on. One notice, and
  `[api-keys] …` in the log.
- With every key out, the API is out as before: Agents go back to the
  subscription when idle, with one notice.
- `api_monthly_limit_usd` stays one limit on DevHub's tracked API spend,
  across all keys.

## What has been checked, and what has not

Checked here (Linux, offline), in the tests:

- choosing the account, moving, stops, readings and resets
  (`claudeAccounts.test.ts`), and the key pool (`apiKeyPool.test.ts`);
- the settings, written and read back (`config.test.ts`);
- **the move itself, for real**: a session copied to another config dir by
  DevHub's copy is resumed there by the installed `claude -p --resume`,
  which writes to the copy (`claudeSessionFiles.test.ts`: a local command,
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
   `security find-generic-password -s devhub.anthropic-api-key.work` prints the
   item's attributes (never the key).
