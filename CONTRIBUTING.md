# Contributing to DevHub

DevHub is being built as a local-first personal application. Changes should
preserve the domain model and the ownership seams in the design records before
adding convenience code around an existing implementation.

## Before changing code

Read [`README.md`](README.md) for the product shape.
Rust owns application state and decisions; frontend code consumes immutable
snapshots and sends narrow intents through adapters. Provider details do not
cross into product-domain types.

## Local checks

Use the pinned pnpm version from `package.json`, and Go (`cli/go.mod`; the
app build compiles the `devhub` command, `docs/devhub-cli.md`), and run:

```sh
CI=true pnpm install --frozen-lockfile
CI=true pnpm run check
CI=true pnpm run build
git diff --check
```

Run focused commands while iterating, e.g. `CI=true pnpm --filter
@devhub/desktop test`.

The app build builds DevHub's own tmux, bash and OpenSSH for every target
the app carries (`scripts/build_tools.py`), and keeps them in
`~/.cache/devhub/tools` under the key of their inputs, so only the first
build, and the first after a change to them, takes minutes. This machine's
are built natively; a Linux target of another architecture is built in
Docker, so a Mac needs Docker Desktop, and Linux needs `musl-tools`,
`build-essential`, `patch`, `libkrb5-dev`, `bison` and `pkg-config` (plus
Docker, able to run the other architecture, for its tools). See [docs/bundled-binaries.md](docs/bundled-binaries.md).

`pnpm test:local` (`scripts/test-local.sh`) runs everything CI runs, on this
machine — Linux included: fmt, lint, every typecheck, vitest, `test:pty`
under DevHub's own Electron, the script tests and the app smoke test (on an
Xvfb display of its own on Linux, `scripts/with-xvfb.sh`, against the packaged layout `package-nightly.py
--layout-only` writes, since the bundle itself is macOS-only). Its first
stage installs what the tests need (system packages, the test user, tmux,
`pnpm install`, npm's Electron, the desktop build) and is quick once done.
Name stages to run only those (`scripts/test-local.sh vitest pty`;
`--help` lists them). A bare run runs every stage, in about 3.5 minutes on 4
CPUs: the source checks side by side, then vitest (in one process per CPU,
each a share of the files balanced by their last times;
`DEVHUB_TEST_WORKERS` sets how many), the Electron suites and the app side
by side, then, each on its own, the latency guard (the `latency` stage, the
last of `test:pty`, `apps/desktop/test/latency`: its bounds are a quiet
machine's, and beside the suites its pace fell under them) and quitting the
app while it is busy (the `quit` stage, `apps/desktop/test/app/quit-fuzz.mjs`); a step whose inputs have not changed (the install, the desktop
build) is skipped. It uses every core, so on a machine several agents share,
run it under the lock they share. While iterating, `scripts/test-local.sh
--changed` checks only what a change reaches, in well under a minute for a
change to a few modules: fmt and lint on the changed files, the typecheck,
and the vitest files that import them (`apps/desktop/scripts/related-tests.mjs`),
against where the branch left `origin/main` (or `--changed <base>`). It runs
no Electron suite and no app: run the full suite before pushing. Under root the test stages run as an
unprivileged `devhub-test` user, so tests that rely on a permission being
refused behave as on CI. Iterate with it. This repository runs no CI; the
public mirror runs it once a day on its snapshot of `main`, as a check whose
failures are fixed here (docs/ci.md).

The fmt stage checks the Markdown too: everything under `docs/` and the
three files at the root are prettier's (`fmt:check` in
`apps/desktop/package.json`). A table a test renders from the code (the
Orchestrator spec's kinds, verdicts, decoys and verbs:
`apps/desktop/src/model/ruleCards.test.ts`) stands between
`<!-- prettier-ignore-start -->` and `<!-- prettier-ignore-end -->`, so the
formatter leaves it as rendered; write it from the renderer, never by hand.
The design book's pages (`docs/design/book`) are not formatted.

Types are checked with `tsgo` (pinned `@typescript/native-preview`); if its
result looks wrong, compare with `pnpm --filter @devhub/desktop run
typecheck:tsc` before changing code.

Do not claim hosted CI, macOS artifact generation, signing, or release status
from a local run. Hosted CI runs on the public mirror only:
`.github/workflows/ci.yml` (once a day, on the snapshot: the checks above,
split across Linux and macOS jobs, plus a test build of the app and the tests
that start it) and `.github/workflows/nightly.yml` (the product build and its
release); [docs/ci.md](docs/ci.md) describes both.

### Case-insensitive filesystems

macOS is case-insensitive and CI is off, so a case mistake that Linux
tolerates breaks the Mac build. `apps/desktop/src/caseSensitivePaths.test.ts`
(part of `vitest`) fails on Linux for:

- two tracked paths that differ only in case (`Foo.ts` and `foo.ts`);
- module files that differ only in case and extension (`Float.tsx` next to
  `float.ts`: on macOS `import "./Float"` finds `float.ts`);
- a relative import, export, `require`, `import()`, `new URL()`, `?worker`,
  CSS `@import`/`url()` or HTML `src`/`href` whose case differs from the file.

Spell every specifier exactly as the file is named. Rename a file with a
case-only change in two steps, since a one-step `git mv` is a no-op on macOS:
`git mv -f Foo.ts foo.tmp && git mv -f foo.tmp foo.ts`.

## Change boundaries

Keep one coherent change per local commit and include its tests and design
record updates. Do not commit build output, Cargo targets, package-manager
stores, generated Tauri caches, or release artifacts.
