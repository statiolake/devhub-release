# CI

Two workflows answer two different questions, and nothing is done twice:

- **CI** (`.github/workflows/ci.yml`), once a day, on the snapshot of `main`
  pushed to the public mirror (or by hand): _is this tree broken?_ It
  packages nothing anyone downloads.
- **Nightly** (`.github/workflows/nightly.yml`), one a day when `main` has
  moved (or by hand): _build the product._ The tools, the speech recogniser,
  the zip, the tests against that packaged app, and the release.

Both build DevHub's tools (tmux, bash, OpenSSH) in the same run, and nothing else is published than the nightly release.

Every job's set-up is `pnpm install`.

Job names say which stage a job is: `Decide:`, `Build:`, `Test:` or
`Publish:`.

## Where they run: the public mirror

The same tree is in the private development repository and in its public
mirror, `<repository>-release`, which gets a snapshot of `main` once a day,
at 00:00 JST (`.github/workflows/release-mirror.yml`,
`docs/release-mirror.md`).

- **The development repository runs no CI and no CD.** Its one workflow is
  the snapshot. Every other workflow's first jobs carry
  `if: endsWith(github.repository, '-release')`, and the jobs after them
  need those, so there they show as skipped. Everything CI runs can be run
  on a developer's machine with `scripts/test-local.sh` (below).
- **The mirror runs everything else**, on its free public runners: CI once
  a day, on the snapshot's push (it is pushed with a deploy key, so it
  starts the mirror's workflows, which a push with `GITHUB_TOKEN` would
  not), and the nightly. The snapshot workflow is skipped there.

The mirror's CI is a check, not a gate. The snapshot never waits for it,
and nothing waits for the snapshot's CI to pass. When it is red, the fix is
made in the development repository and reaches the mirror with the next
snapshot; nothing is ever fixed or merged on the mirror (the next snapshot
would replace it), and the mirror takes no pull requests.

Each repository builds from its own tree alone. Nothing in a build asks
which repository it runs in or fetches anything from the other one: the
tools are built in the run that needs them, and the only
release, the nightly, is published by the repository that built it. The
snapshot is the one thing that goes from one repository to the other.

## CI: once a day

```
Test: static checks and script tests (Linux) ───────────────────────┐
Tools ──┬─> Test: host tools run on a baseline CPU (Linux) ─────────┤  in parallel
        └─> Test: app and desktop unit tests (macOS) ───────────────┘
```

`Tools` (`tools.yml`, below) builds the tools for the two Linux targets, or
takes them from the Actions cache when their inputs are unchanged; the macOS
job takes them from it and makes the Mac's own.

| Job        | Runner        | What it runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checks`   | ubuntu-latest | `pnpm run fmt`, `pnpm run lint`, `pnpm run typecheck`, `pnpm run test:scripts`, `pnpm run test:cli`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `test-mac` | macos-15      | Three steps. `scripts/build-app.sh --without-whisper --no-zip`. The app-level tests against that bundle: today `scripts/smoke_packaged_app.py`, which makes the app answer on its control socket and open a folder (a Workspace, its terminal's tmux session started by the tmux inside the bundle), runs that tmux, and checks that the app's tmux server is the bundled tmux and that a pane's `tmux` runs it. Then, whether or not those passed, the `@devhub/desktop` tests: vitest, and the Electron suites under DevHub's own Electron (`test:pty`, `apps/desktop/test/electron-suites.sh`); the real-tmux tests run the bundled tmux (`build:binaries`) |

Together the jobs run everything `pnpm run check` runs, plus a test build and
the tests that start it.

`scripts/test-local.sh` (`pnpm test:local`) runs all of it on one machine,
Linux included, so CI is a check rather than the place a change is iterated on.
Its header (`--help`) lists the stages and the job each stands for. A run
keeps of the environment it is started in only what
`apps/desktop/test/harness/passed.mjs` names, so no test meets a credential or
the session of whoever started it. The bundle
is macOS-only, so on Linux the `app` stage is a smoke test of the packaged layout.
It runs the same checks as CI, but not in CI's shape: vitest in several
processes, each running a share of the files (`DEVHUB_VITEST_SHARD`,
`apps/desktop/vite.config.ts`; without it the config is exactly what CI
runs), and independent stages side by side. Its `--changed` mode is a quicker
loop between edits (only what the change reaches, no Electron suites, no
app), not a substitute for the full run.

- `concurrency` cancels an older run as soon as a newer snapshot lands.
- `test-mac` is the home of app-level tests. macOS runners have a GUI
  session, so an end-to-end suite adds its steps there, against the bundle
  it built.
- The local `app` stage also runs a Workspace terminal's scroll
  (`test/app/terminal-scroll.mjs`) against the source build, not a bundle,
  beside the smoke test, and then, on Linux, where the keys go after
  `devhub FILE` from a terminal that had them, or with them in an Agent's
  composer (`test/app/cli-open-focus.mjs`:
  typed as X input with `xdotool`, so they go where the window and Chromium
  put the focus), and then the window's
  document's renderer killed with an Agent's answer, an unsaved Editor change
  and a terminal in it (`test/app/shell-crash.mjs`: the document is drawn
  again with all three, the terminal taking keys), and a launch after the
  machine went down, DevHub and its tmux server killed at once
  (`test/app/restored-agents-start.mjs`: the Agents are asleep where they
  were with their draft and waiting message, no CLI starts until one is
  written to, nothing is sent twice, one that never started is there to be
  tried again, a terminal has a new shell in its folder; and with a notice
  to say before the runtimes are up it stays up), one whose login shell
  takes its time (`test/app/slow-login-shell.mjs`: what was kept is drawn
  meanwhile, the keys typed into a terminal still to come arrive in order,
  and nothing starts in another environment), and the title
  bar's Back and Forward clicked for as long as each is enabled
  (`test/app/history-back.mjs`: every press changes the place on screen),
  and the keys and a press in an extension page's web frame
  (`test/app/extension-frame-keys.mjs`: DevHub's chords work from it, and a
  press in it makes its pane the focused one), and the trust question coming
  up while a message is typed (`test/app/question-by-itself.mjs`: no key of
  it answers, and none is lost where a composer had them).
  The local `quit` stage runs after the suites, on
  its own: quitting DevHub while it is busy or starting (`test/app/quit-fuzz.mjs`, six
  seeds: Agents starting, the Orchestrator and a fake GitHub, a terminal
  burst, `devhub` commands in flight, DevHub's own start, each quit by a signal, twice, after
  the window hid, or with a command in flight). It fails on any uncaught
  exception or unhandled rejection in main, any ERROR or quit warning
  logged by the shutdown, an app that does not end, a `state.json` not
  marked clean, a Workspace or an Agent lost by a quit of the start, or a run with
  nothing under way at the quit. It runs alone because beside
  vitest its apps took the cores that vitest's clock-timed tests need.
  Neither test runs in CI yet.

## Nightly: the product build

```
Decide ──> Tools ──> Build and test: DevHub.app ──> Publish: nightly release
```

where Tools (`tools.yml`, called by CI and the nightly alike) is:

```
Build: tools linux-x64 (ubuntu-24.04)         ─┬─> artifacts tools-<target>
Build: tools linux-arm64 (ubuntu-24.04-arm)   ─┘
```

- **Decide** stops a scheduled run when `main` has not moved since the last
  nightly, the latest release (`scripts/nightly-build-needed.sh`): so of the
  two scheduled runs a day, the second builds only when the first published
  nothing. A run started by hand always builds.
- **Build and test: DevHub.app** (macos-15): makes the Mac's tools and
  builds the speech recogniser (both cached), runs `pnpm run build` — the same
  entry point a developer uses — and unpacks the zip that makes, exactly what
  will be released, in a folder of its own to test it: today the smoke test.
  Only a zip that passed is handed on.
- **Publish: nightly release**, only after the tests pass, publishes a
  release of its own, tagged `nightly-<date in JST>` (`-2`, `-3`, ... for
  another build that day), and marks it the repository's latest. Releases
  are immutable, so none is ever replaced or deleted; the asset is always
  `DevHub-darwin-arm64.zip`, so
  `<repository>/releases/latest/download/DevHub-darwin-arm64.zip` is the
  newest nightly. It fails unless GitHub reports the release `immutable` and
  latest. It is the only release there is: the tools go into its zip.
- **Tools** (`.github/workflows/tools.yml`) is a reusable workflow that CI
  and the nightly call first. It builds DevHub's tools
  (`scripts/build_tools.py`: tmux, bash and the OpenSSH client) for
  linux-x64 and linux-arm64, each on a runner of its own
  architecture (a macOS runner has no Docker, so it could not build the
  Linux ones itself), checks the binaries on a baseline CPU, and hands
  each target's tools on as an artifact. The job that builds the app makes
  darwin-arm64's itself and downloads the two
  (`.github/actions/mac-tools`) into the tools cache, `~/.cache/devhub/tools`, where
  `build:binaries` finds them and builds nothing. Each target's build is
  kept in the Actions cache under its key
  (`scripts/build_tools.py --print-key TARGET`: the digest of what is run to
  build that target's tools, and of the baseline check they pass here), so a
  run that would run the same takes it in seconds, and a change to a pin, a
  patch or an option builds it again (3 to 6 minutes per target). A change to
  a comment does not (`docs/bundled-binaries.md`). A Linux target's cache is saved only
  when every step of its job succeeded, so what a later run takes has passed
  the baseline check: that run installs no compiler, builds nothing
  (`build_tools.py --cached`) and does not check it again.
  Nothing is published, tagged or versioned for the tools.
- **Clean up** is the last job of CI and of the nightly. It deletes the
  artifacts of its own run (`.github/actions/discard-artifacts`), whether the
  run passed or not: they only carry files from one job to the next, and the
  app is over 500 MB of them. So a failed job cannot be run again alone; the
  whole workflow is.

The `devhub` command a host is given is not a release: it is built from
`cli/` (Go) by the app build and carried inside the app
(`docs/devhub-cli.md`). Every job that builds the app gets Go from
`cli/go.mod` through `setup-node-pnpm`; `checks` runs `pnpm run test:cli`.

Every binary the app bundles and does not compile in its own steps is put
in place by one step, `build:binaries`
(`apps/desktop/scripts/fetch-binaries.mjs`): DevHub's tools, from
`scripts/build_tools.py` (from the tools cache that `Tools` filled), and
the upstream ones, pinned in `apps/desktop/product.json` by URL and sha256.
It unpacks this machine's tmux, bash and ssh into
`out/tmux`, `out/bash` and `out/openssh`, and keeps every Linux host's tools,
compressed, in `out/host-tools`. The downloads are cached in
`~/.cache/devhub/downloads`, which `setup-node-pnpm` restores (keyed on
`product.json`). No job installs a tmux, a bash or an ssh client; the tests
run the bundled ones. The OS's `sshd` is a test fixture
(`runtime/realSshd.test.ts`: Apple's on the macOS runner, openssh-server
under `scripts/test-local.sh` on Linux), never what DevHub runs.

## One macOS job in a run

GitHub's arm64 macOS runners are short, whichever image is named (`macos-15`,
`macos-26`): a job that gets none within 15 minutes is cancelled with no step
run ("The job was not acquired by Runner of type hosted"), and what needs it is
skipped. `timeout-minutes` does not count that wait. So:

- **A run has one macOS job**, and needs one runner once. Work that needs a
  Mac is a step of that job, never a job of its own; what a Mac is not needed
  for runs on Linux.
- **The nightly is scheduled twice**, twelve hours apart (03:17 and 15:17
  JST; GitHub starts a schedule hours late when it is busy). `Decide` ends
  the second when the first published. CI is not: a snapshot's CI that got no
  runner is run again by hand (Actions > CI > Run workflow), or waits for the
  next snapshot.

An Intel image (`macos-15-intel`) is no way out: the app is built and started
on Apple Silicon only.

## Shared setup

Nothing is pinned in a workflow that the repository already states:
`.github/actions/setup-node-pnpm` takes Node from `.nvmrc`, pnpm from
`package.json`'s `packageManager` (through corepack), caches the pnpm store
and runs `pnpm install --frozen-lockfile`. Electron is npm's, at the version
`apps/desktop/package.json` pins, downloaded on first use.
