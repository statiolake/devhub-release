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

`pnpm test:local` (`scripts/test-local.sh`) runs everything CI runs, on this
machine — Linux included: fmt, lint, every typecheck, vitest, `test:pty`
under DevHub's own Electron, the script tests and the app smoke test (under
`xvfb-run` on Linux, against the packaged layout `package-nightly.py
--layout-only` writes, since the bundle itself is macOS-only). Its first
stage installs what the tests need (system packages, the test user, tmux,
`pnpm install`, npm's Electron, the desktop build) and is quick once done.
Name stages to run only those (`scripts/test-local.sh --no-provision vitest
pty`; `--help` lists them). It runs its tests on one worker, since other
agents test on the same machine at once, beside a second for the few files
that mostly wait on a real tmux or ssh (`apps/desktop/vite.config.ts`).
A bare run runs every stage. Under root the test stages run as an
unprivileged `devhub-test` user, so tests that rely on a permission being
refused behave as on CI. Iterate with it; push and let CI be the final check.

Types are checked with `tsgo` (pinned `@typescript/native-preview`); if its
result looks wrong, compare with `pnpm --filter @devhub/desktop run
typecheck:tsc` before changing code.

Do not claim hosted CI, macOS artifact generation, signing, or release status
from a local run. Hosted CI is `.github/workflows/ci.yml` (every push: the
checks above, split across Linux and macOS jobs, plus a test build of the app
and the tests that start it) and `.github/workflows/nightly.yml` (the product
build and its releases); [docs/ci.md](docs/ci.md) describes both.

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
