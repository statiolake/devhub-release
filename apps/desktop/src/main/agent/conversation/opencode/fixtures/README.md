# OpenCode ACP fixtures

Captured from `opencode acp` 1.19.6, not hand-written. Each line is one line
that crossed the CLI's stdio: `{"dir":"in","line":…}` is what DevHub (the
client) wrote, `{"dir":"out","line":…}` what the CLI printed, in the order
they happened.

They were made without an OpenCode account, with `HOME` and `XDG_*_HOME`
pointed at a scratch directory, on the free model OpenCode offers to anyone
(`opencode/big-pickle`). The project folder was a scratch one holding `a.txt`
and an `opencode.json` that sets `"permission": {"bash": "ask", "edit": "ask"}`,
so that the CLI would ask. Its path is generalised to `/home/user/project`;
nothing else was touched.

- `turn.capture.ndjson`: the handshake, a plain turn, a command whose
  permission was refused, a turn cancelled while thinking, `session/set_mode`,
  and `session/load` replaying the session.
- `allow.capture.ndjson`: a command, a read and an edit, each permission
  allowed once (and the CLI's `fs/write_text_file`, which DevHub never offered
  and did not answer here).
- `resume.capture.ndjson`: a second CLI going on with that session through
  `session/resume`, and a turn on it.
- `missing.capture.ndjson`: `session/resume` of a session that does not exist.
- `rewind.capture.ndjson`: a new session with two turns, the one a rewind
  then cuts before its second message.
- `rewind-fork.capture.ndjson`: the CLI the host starts for that rewind —
  `OPENCODE_FORK_SCRIPT` (`../../hostCommand.ts`), whose first line is the
  fork it made through `opencode serve`, then `opencode acp` going on with
  the fork by `session/resume`, and a turn on it, which knows only the first
  message.
- `rewind-fork-failed.capture.ndjson`: the same cut at a reply the session
  does not have: the script says why there is no fork, and `acp` goes on
  with the session as it was.
- `session-list.json` and `session-export.json`: what
  `opencode session list --format json` and `opencode export <session>`
  printed for the project, as the picker reads them. The repository root
  OpenCode records is generalised to `/home/user` too.

What needs an account (a prompt refused for want of sign-in, OpenCode Go's
usage limits) is not here; the adapter reads it from the ACP specification.
