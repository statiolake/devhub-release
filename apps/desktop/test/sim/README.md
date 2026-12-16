# Simulated-use tools

Helpers for `docs/simulated-use.md`: using an isolated DevHub by hand (or by
an agent) at the end of a big change. They are tools, not tests: no test
stage runs them, and they are only formatted and linted.

| File                | What                                                                                                                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `launch.mjs`        | Starts DevHub on the harness (allowlisted environment, scratch HOME), stays up, writes `<root>/state.json` and `<root>/bin/devhub`. `--settings-tail`, `--env`, `--port`, `--size`, `--scale`, `--puppet` |
| `cdp.mjs`           | Runs one step script against the running app over CDP (Playwright): `page`, `pageOf`, `shot`, `tell`, `cli`, console errors                                                                               |
| `x.sh`              | `xdotool` and whole-screen screenshots on the app's own Xvfb display                                                                                                                                      |
| `puppet-claude.mjs` | A scripted stand-in Claude CLI (stream-json) for the Orchestrator: turns come from `$SIM_DIR/policy.mjs`; header lists the actions                                                                        |

Never start DevHub any other way (`CLAUDE.md`). Typical run:

```sh
scripts/with-xvfb.sh --screen 2880x1800x24 \
  node apps/desktop/test/sim/launch.mjs /tmp/sim --size 1440x900 --scale 2 \
  --puppet --settings-tail my-tail.toml --env SIM_DIR=/tmp/sim-dir &
node apps/desktop/test/sim/cdp.mjs /tmp/sim-root my-step.mjs
apps/desktop/test/sim/x.sh /tmp/sim-root key ctrl+k
```

`--puppet` makes the harness's `fake` profile (the first Claude profile,
which the Orchestrator's own sessions run) the puppet; point the purposes
at `fake` in the tail, and have the policy name `--profile fake` for the
members it starts. Keep the root short (a Unix socket path lives in it).
Agents find `devhub` on PATH (`<root>/bin/devhub`, written by `launch.mjs`).
The fake GitHub is `../fakeGitHub/`.
