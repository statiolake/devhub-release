# CI

Two workflows answer two different questions, and nothing is done twice:

- **CI** (`.github/workflows/ci.yml`), on every push to `main` and every pull
  request: _is this change broken?_ It is built to answer as fast as possible.
  It packages nothing anyone downloads.
- **Nightly** (`.github/workflows/nightly.yml`), once a day when `main` has
  moved (or by hand): _build the product._ The speech recogniser, the zip, the
  tests against that packaged app, and the release.

Neither touches the `vscode` submodule: DevHub has no VS Code to build
(`docs/without-vscode.md`). Every job's set-up is `pnpm install`.

Job names say which stage a job is: `Decide:`, `Build:`, `Test:` or
`Publish:`.

## Where they run: the public mirror

The same tree is in the private development repository and in its public
mirror, `<repository>-release`, which gets a snapshot of `main` on every push
and every day (`.github/workflows/release-mirror.yml`,
`docs/release-mirror.md`). CI, the nightly and the tools release run on the
mirror only, where the runners are free: their first jobs carry
`if: endsWith(github.repository, '-release')`, and the jobs after them need
those. In the development repository they show as skipped. The snapshot
workflow is the reverse: it runs there and is skipped on the mirror.

Each snapshot is pushed with a deploy key, so it starts the mirror's CI (a
push with `GITHUB_TOKEN` would not). A pull request in the
development repository gets no CI: its change is checked on the mirror once
it is on `main` and snapshotted. Nothing is merged on the mirror; the next
snapshot would replace it.

## CI: per push

```
Test: static checks and script tests (Linux) ───────────────────────┐
Tools ──┬─> Test: host tools run on a baseline CPU (Linux) ─────────┤  in parallel
        ├─> Test: desktop unit tests (macOS) ───────────────────────┤
        └─> Build: DevHub.app test build (macOS) ──> Test: app ─────┘
```

`Tools` (`tools.yml`, below) publishes `tools-<toolsVersion>` first when it
is not published yet; when it is, it is a check of seconds.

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

- `concurrency` cancels a branch's older run as soon as a newer commit lands.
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
Tools ──┐
Decide ─┴─> Build: DevHub.app ──> Test: packaged app ──> Publish: nightly release
```

where Tools (`tools.yml`, called by CI and the nightly alike) is:

```
Check: published? ──> Build: tools darwin-arm64, linux-x64, linux-arm64 ──> Publish: tools release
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
  latest. The tools releases are prereleases, never latest.
- The visual-stability and chaos jobs that ran here went with the Neovim
  editor they were mostly about (their suite drove it); the app-level
  harness they started DevHub with is kept, `apps/desktop/test/harness/`.
- **Tools** (`.github/workflows/tools.yml`) is a reusable workflow that CI
  and the nightly call first; every job of theirs that fetches the bundled
  binaries needs it. `Check` asks whether `tools-<toolsVersion>` (from
  `apps/desktop/product.json`) is published. When it is, and immutable, the
  rest is skipped. When it is missing, a run on `main` builds DevHub's tools
  release (`scripts/build_tools.py`: tmux, bash and, since tools-4, the
  OpenSSH client) on macos-15, ubuntu-24.04 and ubuntu-24.04-arm, publishes
  the three tarballs as release `tools-<toolsVersion>` on this commit, and
  fails unless GitHub reports the release `immutable` (the repository's
  "immutable releases" setting). A pull request never publishes: one that
  bumps `toolsVersion` fails at `Check`, saying so. A CI run that a newer
  push cancels cancels its tools build too; the nightly, never cancelled,
  finishes it. Nothing is tagged by hand.

The `devhub` command a host is given is not a release: it is built from
`cli/` (Go) by the app build and carried inside the app
(`docs/devhub-cli.md`). Every job that builds the app gets Go from
`cli/go.mod` through `setup-node-pnpm`; `checks` runs `pnpm run test:cli`.

Every binary the app bundles and does not compile itself is fetched by one
step, `build:binaries` (`apps/desktop/scripts/fetch-binaries.mjs`): the tools
release, pinned in `apps/desktop/product.json`
by sha256 and found on the repository the workflow runs in
(`apps/desktop/scripts/repository.mjs`; through `gh` when an anonymous
download is refused, so the workflows set `GH_TOKEN`). It unpacks this machine's tmux, bash and ssh into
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
