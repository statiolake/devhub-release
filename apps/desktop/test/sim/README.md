# Simulated-use tools

Helpers for `docs/simulated-use.md`: using an isolated DevHub by hand (or by
an agent) at the end of a big change. They are tools, not tests: no test
stage runs them, and they are only formatted and linted.

| File                | What                                                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `launch.mjs`        | Starts DevHub on the harness (allowlisted environment, scratch HOME), stays up, writes `<root>/state.json` and `<root>/bin/devhub`; its head lists what it takes |
| `cdp.mjs`           | Runs one step script against the running app over CDP (Playwright): `page`, `pageOf`, `shot`, `tell`, `cli`, console errors                                      |
| `x.sh`              | `xdotool` and whole-screen screenshots on the app's own Xvfb display                                                                                             |
| `puppet-claude.mjs` | A scripted stand-in Claude CLI (stream-json) for the Orchestrator: turns come from `$SIM_DIR/policy.mjs`; header lists the actions                               |

Never start DevHub any other way (`docs/simulated-use.md`, "Isolate DevHub").
Typical run:

```sh
scripts/with-xvfb.sh --screen 2880x1800x24 \
  node apps/desktop/test/sim/launch.mjs /tmp/sim --size 1440x900 --scale 2 \
  --puppet --settings-tail my-tail.toml --env SIM_DIR=/tmp/sim-dir &
node apps/desktop/test/sim/cdp.mjs /tmp/sim my-step.mjs
apps/desktop/test/sim/x.sh /tmp/sim key ctrl+k
```

The fake GitHub is `../fakeGitHub/`.
