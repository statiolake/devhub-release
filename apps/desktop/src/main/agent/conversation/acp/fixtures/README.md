# ACP fixtures

Captured, not hand-written. Each line is one line that crossed the agent's
stdio: `{"dir":"in","line":…}` is what DevHub (the client) wrote,
`{"dir":"out","line":…}` what the agent printed, in the order they happened.

- `gemini-cli-signed-out.capture.ndjson`: Google's Gemini CLI 0.71.1
  (`@google/gemini-cli`, Apache-2.0, installed from npm), run as
  `gemini --acp` — the command the ACP registry gives for it — with `HOME`
  and `XDG_*_HOME` pointed at a scratch directory and no key in its
  environment. DevHub's `initialize` (as `AcpAdapter.opening()` writes it)
  and `session/new`; the agent, signed out, refuses the session with ACP's
  `auth_required` code (-32000). It is a real agent declared `kind = "acp"`
  getting as far as it can without an account. The project folder's path
  is generalised to `/home/user/project`; nothing else was touched.
- `antigravity-no-auto.capture.ndjson`: Google's Antigravity CLI 1.5.32 (the
  ACP registry's Linux build, its sha256 as the registry gives it), run as
  `agy acp` with `HOME` pointed at a scratch directory whose `settings.json`
  says `modelProvider: "gemini"`, and a placeholder as `GEMINI_API_KEY`
  (never sent: no prompt was). DevHub's `initialize` and `session/new`; the
  agent opens a session in its `default` mode and advertises `default`,
  `accept-edits` and `plan`. It offers `auto` only where it can sandbox
  commands and the account has it, and this machine could not. The project
  folder's path is generalised to `/home/user/project`; nothing else was
  touched.
