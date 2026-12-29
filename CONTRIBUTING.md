# Contributing to DevHub

DevHub is a local-first personal application. A change keeps to the domain
model and to who owns what, as the documents say them, before it adds
convenience around an existing implementation.

## Before changing code

Read [`README.md`](README.md) for the product's shape, then
[`docs/README.md`](docs/README.md): it says what to read first and which
document covers the part you are changing. A document says what is; why it is
so is in the decision records (`docs/decisions/`), which are only added to.
A change that makes a document untrue corrects it in the same commit.

- **Main owns the state and the decisions** (`apps/desktop/src/main`, with the
  pure rules in `src/model`). A page draws the snapshots it is sent and asks
  for what the person wants (`src/ipc`); it decides nothing of its own.
- **`src/model` imports nothing above it**, and a CLI's own protocol stays in
  its adapter (`src/main/agent/conversation`): no vendor's word reaches the
  model's types.
- **One thing, one mechanism.** Before adding a control, a list, a store or a
  setting's reader, look for the one there is
  ([`docs/design/primitives.md`](docs/design/primitives.md) for what is drawn).
  This and the rest of how DevHub is designed is [`CLAUDE.md`](CLAUDE.md),
  "Design principles".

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

The app build builds DevHub's own tmux and bash for every target the app
carries, and OpenSSH for this machine (`scripts/build_tools.py`), and keeps
them in `~/.cache/devhub/tools` under the key of what is run to build them, so
only the first build, and the first after a change to them, takes minutes.
This machine's are built natively; a Linux target of another architecture is built in
Docker, so a Mac needs Docker Desktop, and Linux needs `musl-tools`,
`build-essential`, `patch`, `libkrb5-dev`, `bison` and `pkg-config` (plus
Docker, able to run the other architecture, for its tools). See [docs/bundled-binaries.md](docs/bundled-binaries.md).

`pnpm test:local` (`scripts/test-local.sh`) runs everything CI runs, on this
machine, Linux included, in minutes. `scripts/test-local.sh --help` is the list
of its stages, what each runs and how a run is made short. Name stages to run
only those (`scripts/test-local.sh vitest pty`); the first, `provision`,
installs what the tests need and is quick once done. A run uses every core, so
on a machine several agents share, run it under the lock they share. While
iterating, `scripts/test-local.sh --changed` checks only what a change reaches,
without the Electron suites and the app. Under root the test stages run as an
unprivileged `devhub-test` user, so tests that rely on a permission being
refused behave as on CI. Iterate with it. This repository runs no CI; the
public mirror runs it once a day on its snapshot of `main`, as a check whose
failures are fixed here ([docs/ci.md](docs/ci.md)).

The fmt stage checks the Markdown too: everything under `docs/` and the
three files at the root are prettier's (`fmt:check` in
`apps/desktop/package.json`). A table a test renders from the code (the
Orchestrator spec's kinds, verdicts, decoys and verbs:
`apps/desktop/src/model/ruleCards.test.ts`) stands between
`<!-- prettier-ignore-start -->` and `<!-- prettier-ignore-end -->`, so the
formatter leaves it as rendered; write it from the renderer, never by hand.
The design book's pages (`docs/design/book`) are not formatted. They show the
app's own components under its own sheets; after a component or a page changes,
`pnpm book` in `apps/desktop` draws them anew, and a test fails until it has.

A test that hands a class a part it does not have whole makes it with
`fakeOf` (`apps/desktop/src/model/fake.testKit.ts`), never with a cast: what
the test does not answer is then refused by name.

Types are checked with TypeScript 7 (`typescript-native`, README.md), every
program at once. One alone: `pnpm --filter @devhub/desktop run
typecheck:shell` (or `main`, `extension-host`, `ui-runner`, `preload`,
`test`).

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
record updates. Do not commit build output, package-manager stores,
the tools cache, or release artifacts.
