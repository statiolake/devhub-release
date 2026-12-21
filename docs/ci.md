# CI

Two workflows answer two different questions, and nothing is done twice:

- **CI** (`.github/workflows/ci.yml`), once a day, on the snapshot of `main`
  pushed to the public mirror (or by hand): _is this tree broken?_ It
  packages nothing anyone downloads.
- **Nightly** (`.github/workflows/nightly.yml`), once a day when `main` has
  moved (or by hand): _build the product._ The tools, the speech recogniser,
  the zip, the tests against that packaged app, and the release.

Both build DevHub's tools (tmux, bash, OpenSSH) in the same run, through
`tools.yml`, and nothing else is published than the nightly release.

Neither touches the `vscode` submodule: DevHub has no VS Code to build
(`docs/without-vscode.md`). Every job's set-up is `pnpm install`.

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
tools are built in the run that needs them (`tools.yml`), and the only
release, the nightly, is published by the repository that built it. The
snapshot is the one thing that goes from one repository to the other.

## CI: once a day

```
Test: static checks and script tests (Linux) ───────────────────────┐
Tools ──┬─> Test: host tools run on a baseline CPU (Linux) ─────────┤  in parallel
        ├─> Test: desktop unit tests (macOS) ───────────────────────┤
        └─> Build: DevHub.app test build (macOS) ──> Test: app ─────┘
```

`Tools` (`tools.yml`, below) builds the tools for the three targets, or
takes them from the Actions cache when their inputs are unchanged; each job
that builds the app takes them from it.

| Job            | Runner        | What it runs                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checks`       | ubuntu-latest | `pnpm run fmt`, `pnpm run lint`, `pnpm run typecheck`, `pnpm run test:scripts`                                                                                                                                                                                                                                                                                                               |
| `test-desktop` | macos-15      | `@devhub/desktop` tests: vitest, and the Electron suites under DevHub's own Electron (`test:pty`: node-pty, the browser's webviews, the Editor, Settings, the title bar, the window's focus, the extension host, and the latency guard: a key's way to the screen while three conversations stream, `docs/decisions/window.md`); the real-tmux tests run the bundled tmux (`build:binaries`) |
| `build-app`    | macos-15      | `scripts/build-app.sh --without-whisper --no-zip`; hands `DevHub.app` on as a tar                                                                                                                                                                                                                                                                                                            |
| `test-app`     | macos-15      | the app-level tests against that bundle: today `scripts/smoke_packaged_app.py`, which makes the app answer on its control socket and open a folder (a Workspace, its terminal's tmux session started by the tmux inside the bundle), runs that tmux, and checks that the app's tmux server is the bundled tmux and that a pane's `tmux` runs it                                              |

Together the jobs run everything `pnpm run check` runs, plus a test build and
the tests that start it.

`scripts/test-local.sh` (`pnpm test:local`) runs all of it on one machine,
Linux included, stage by stage — `Test: app` as a smoke test of the packaged
layout (`package-nightly.py --layout-only`) on an Xvfb display of its own
(`scripts/with-xvfb.sh`, which takes the display down however the run ends
and passes on none of the caller's descriptors), since the bundle is macOS-only — so CI is the final check rather than the place a change is
iterated on. The script's header lists the stages and the job each stands for.
It runs the same checks as CI, but not in CI's shape: vitest in several
processes, each running a share of the files (`DEVHUB_VITEST_SHARD`,
`apps/desktop/vite.config.ts`; without it the config is exactly what CI
runs), and independent stages side by side. Its `--changed` mode is a quicker
loop between edits (only what the change reaches, no Electron suites, no
app), not a substitute for the full run.

- `concurrency` cancels an older run as soon as a newer snapshot lands.
- `Test: app` is the home of app-level tests. macOS runners have a GUI
  session, so an end-to-end suite adds its steps there, against the bundle
  `build-app` handed on.
- The local `app` stage also runs a Workspace terminal's scroll
  (`test/app/terminal-scroll.mjs`) against the source build, not a bundle,
  beside the smoke test, and then, on Linux, where the keys go after
  `devhub FILE` from a terminal that had them, or with them in an Agent's
  composer (`test/app/cli-open-focus.mjs`:
  typed as X input with `xdotool`, so they go where the window and Chromium
  put the focus; statiolake/project-items#184), and then the window's
  document's renderer killed with an Agent's answer, an unsaved Editor change
  and a terminal in it (`test/app/shell-crash.mjs`: the document is drawn
  again with all three, the terminal taking keys), and a launch that
  restores an Agent with a notice to say before the runtimes are up
  (`test/app/restored-agents-start.mjs`: it comes up and stays up, no
  reconcile round asked before the Agent adapter is wired), and the title
  bar's Back and Forward clicked for as long as each is enabled
  (`test/app/history-back.mjs`: every press changes the place on screen).
  The local `quit` stage runs after the suites, on
  its own: quitting DevHub while it is busy (`test/app/quit-fuzz.mjs`, five
  seeds: Agents starting, the Orchestrator and a fake GitHub, a terminal
  burst, `devhub` commands in flight, each quit by a signal, twice, after
  the window hid, or with a command in flight). It fails on any uncaught
  exception or unhandled rejection in main, any ERROR or quit warning
  logged by the shutdown, an app that does not end, a `state.json` not
  marked clean, or a run with nothing under way at the quit. It runs alone because beside
  vitest its apps took the cores that vitest's clock-timed tests need.
  Neither test runs in CI yet: `test-app` has the bundle, not a source
  build.

## Nightly: the product build

```
Decide ──> Tools ──> Build: DevHub.app ──> Test: packaged app ──> Publish: nightly release
```

where Tools (`tools.yml`, called by CI and the nightly alike) is:

```
Build: tools darwin-arm64 (macos-15)          ─┐
Build: tools linux-x64 (ubuntu-24.04)         ─┼─> artifacts tools-<target>
Build: tools linux-arm64 (ubuntu-24.04-arm)   ─┘
```

- **Decide** stops a scheduled run when `main` has not moved since the last
  nightly, the latest release (`scripts/nightly-build-needed.sh`). A run started by hand always
  builds.
- **Build: DevHub.app** (macos-15): builds the speech recogniser (cached),
  runs `pnpm run build` — the same entry point a developer uses — and hands
  the zip on.
- **Test: packaged app** (macos-15) unpacks that zip, exactly what will be
  released, and tests it: today the smoke test.
- **Publish: nightly release**, only after the tests pass, publishes a
  release of its own, tagged `nightly-<date in JST>` (`-2`, `-3`, ... for
  another build that day), and marks it the repository's latest. Releases
  are immutable, so none is ever replaced or deleted; the asset is always
  `DevHub-darwin-arm64.zip`, so
  `<repository>/releases/latest/download/DevHub-darwin-arm64.zip` is the
  newest nightly. It fails unless GitHub reports the release `immutable` and
  latest. It is the only release there is: the tools go into its zip.
- The visual-stability and chaos jobs that ran here went with the Neovim
  editor they were mostly about (their suite drove it); the app-level
  harness they started DevHub with is kept, `apps/desktop/test/harness/`.
- **Tools** (`.github/workflows/tools.yml`) is a reusable workflow that CI
  and the nightly call first. It builds DevHub's tools
  (`scripts/build_tools.py`: tmux, bash and the OpenSSH client) for
  darwin-arm64, linux-x64 and linux-arm64, each on a runner of its own
  architecture (a macOS runner has no Docker, so it could not build the
  Linux ones itself), checks the Linux binaries on a baseline CPU, and hands
  each target's tarball on as an artifact. Every job that builds the app
  downloads the three into the tools cache, `~/.cache/devhub/tools`, where
  `build:binaries` finds them and builds nothing. Each target's build is
  kept in the Actions cache under the tools' key
  (`scripts/build_tools.py --print-key`: the digest of every file the build
  reads), so a run whose inputs are unchanged takes it in seconds, and a
  change to any of them builds it again (3 to 6 minutes per target).
  Nothing is published, tagged or versioned for the tools.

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

## Shared setup

Nothing is pinned in a workflow that the repository already states:
`.github/actions/setup-node-pnpm` takes Node from `.nvmrc`, pnpm from
`package.json`'s `packageManager` (through corepack), caches the pnpm store
and runs `pnpm install --frozen-lockfile`. Electron is npm's, at the version
`apps/desktop/package.json` pins, downloaded on first use.
