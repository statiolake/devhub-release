# CI

Two workflows answer two different questions, and nothing is done twice:

- **CI** (`.github/workflows/ci.yml`), once a day, on the snapshot of `main`
  pushed to the public mirror (or by hand): _is this tree broken?_ It
  packages nothing anyone downloads.
- **Nightly** (`.github/workflows/nightly.yml`), one a day when `main` has
  moved (or by hand): _build the product._ The tools, the speech recogniser,
  the zip, the tests against that packaged app, and the release.

Both build DevHub's tools (tmux, bash, OpenSSH) in the same run, and the
nightly release is all that is published.

Job names say which stage a job is: `Decide:`, `Build:`, `Test:` or
`Publish:`.

## Where they run: the public mirror

They run on the public mirror alone, on its free public runners
(`docs/release-mirror.md`: the two repositories, and what crosses from one to
the other). The development repository runs no CI: every workflow but the
snapshot carries `if: endsWith(github.repository, '-release')` on its first
jobs, and the jobs after them need those, so there they show as skipped.

The mirror's CI is a check, not a gate. The snapshot never waits for it, and
nothing waits for it to pass. When it is red, the fix is made in the
development repository and reaches the mirror with the next snapshot; nothing
is ever fixed or merged on the mirror (the next snapshot would replace it), and
the mirror takes no pull requests.

## CI: once a day

```
Test: static checks and script tests (Linux) ───────────────────────┐
Tools ──┬─> Test: host tools run on a baseline CPU (Linux) ─────────┤  in parallel
        └─> Test: app and desktop unit tests (macOS) ───────────────┘
```

`Tools` is told under [Nightly](#nightly-the-product-build), which calls it too.

| Job            | Runner                              | What it runs                                                                                                                                                                                                                                                              |
| -------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checks`       | ubuntu-latest                       | `pnpm run fmt`, `pnpm run lint`, `pnpm run typecheck`, `pnpm run test:scripts`, `pnpm run test:cli`                                                                                                                                                                       |
| `baseline-cpu` | ubuntu-24.04, for each architecture | every tool the app carries for a Linux host, started on the oldest CPU of its architecture (`docs/bundled-binaries.md`, "For the oldest CPU of each architecture"), and the delivered Node's permission model                                                             |
| `test-mac`     | macos-15                            | a test build of the app (without the speech recogniser and the zip), the smoke test on it (`scripts/smoke_packaged_app.py`), and then, whether or not those passed, the `@devhub/desktop` tests: vitest, and the Electron suites under DevHub's own Electron (`test:pty`) |

Together they run everything `pnpm run check` runs, and more. An older run is
cancelled as soon as a newer snapshot lands.

`scripts/test-local.sh` (`pnpm test:local`) runs all of it on one machine,
Linux included, so CI is a check rather than the place a change is iterated on.
Its `--help` is the list of the stages, the job each stands for, and how a run
is made short. It runs the same checks as CI, not in CI's shape: vitest in
several processes, each running a share of the files (`DEVHUB_VITEST_SHARD`,
`apps/desktop/vite.config.ts`; without it the config is exactly what CI runs),
and independent stages side by side. The bundle is macOS-only, so on Linux the
`app` stage is a smoke test of the packaged layout. A run keeps of the
environment it is started in only what `apps/desktop/test/harness/passed.mjs`
names, so no test meets a credential or the session of whoever started it.

Two things run on a developer's machine and not in CI: the whole-app tests of
`apps/desktop/test/app/` on the source build (each file's header says what it
holds; their keys and clicks are X's, so most are Linux's), and quitting DevHub
while it is busy or starting (`quit-fuzz.mjs`), on its own after the suites,
because beside vitest its apps took the cores that vitest's clock-timed tests
need. An end-to-end suite for CI is a step of `test-mac`, against the bundle it
built: a macOS runner has a GUI session.

## Nightly: the product build

```
Decide ─┬─> Tools ──> Build and test: DevHub.app ─┬─> Publish: nightly release
        └─> Build: third-party sources ───────────┘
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
  are immutable, so none is ever replaced or deleted. Its assets have the same
  names every night, `DevHub-darwin-arm64.zip` and the source of what the app
  redistributes, `DevHub-third-party-sources.tar` (`docs/bundled-binaries.md`,
  "Licences and source"), so
  `<repository>/releases/latest/download/DevHub-darwin-arm64.zip` is always the
  newest nightly. The job fails unless GitHub reports the release `immutable` and
  latest.
- **Tools** (`.github/workflows/tools.yml`) is a reusable workflow that CI
  and the nightly call first. It builds DevHub's tools
  (`scripts/build_tools.py`; `docs/bundled-binaries.md`, "Where they come from")
  for each Linux target on a runner of its own architecture (a macOS runner has
  no Docker, so it could not build them itself), checks the binaries on a
  baseline CPU, and hands them on as an artifact. The job that builds the app
  makes the Mac's itself and puts the others beside them in the tools cache
  (`.github/actions/mac-tools`), where the app's build finds them. Each target's
  build is kept in the Actions cache under the key of what is run to build it
  and of the check it passed here (`build_tools.py --print-key TARGET`), so a run
  that would run the same takes it in seconds. The cache is saved only when every
  step of the job succeeded, so what a later run takes has passed the check: that
  run installs no compiler, builds nothing (`--cached`) and checks nothing again.
- **Clean up** is the last job of CI and of the nightly. It deletes the
  artifacts of its own run (`.github/actions/discard-artifacts`), whether the
  run passed or not: they only carry files from one job to the next, and the
  app is over 500 MB of them. So a failed job cannot be run again alone; the
  whole workflow is.

No job installs a tmux, a bash or an ssh client: the tests run the bundled ones,
which `build:binaries` puts in place (its downloads are cached with
`product.json` as the key). The OS's `sshd` is a test fixture
(`runtime/realSshd.test.ts`), never what DevHub runs.

## One macOS job in a run

GitHub's arm64 macOS runners are short, whichever image is named (`macos-15`,
`macos-26`): a job that gets none within 15 minutes is cancelled with no step
run ("The job was not acquired by Runner of type hosted"), and what needs it is
skipped. `timeout-minutes` does not count that wait. So:

- **A run has one macOS job**, and needs one runner once. Work that needs a
  Mac is a step of that job, never a job of its own.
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
`package.json`'s `packageManager` (through corepack) and Go from `cli/go.mod`, caches the pnpm store
and runs `pnpm install --frozen-lockfile`. Electron is npm's, at the version
`apps/desktop/package.json` pins, downloaded on first use.
