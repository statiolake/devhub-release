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

Use the pinned pnpm version from `package.json`, Node from `.nvmrc` and Go
(`cli/go.mod`; the app build compiles the `devhub` command), and run:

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
Docker, able to run the other architecture, for its tools). See
[docs/bundled-binaries.md](docs/bundled-binaries.md), "Where they come from".

`pnpm test:local` (`scripts/test-local.sh`) runs everything CI runs, on this
machine, Linux included, in minutes. `scripts/test-local.sh --help` is the list
of its stages, what each runs and how a run is made short. Name stages to run
only those (`scripts/test-local.sh vitest pty`); the first, `provision`,
installs what the tests need and is quick once done. A run uses every core, so
on a machine shared with others, one at a time. While
iterating, `scripts/test-local.sh --changed` checks only what a change reaches,
without the Electron suites and the app. Under root the test stages run as an
unprivileged `devhub-test` user, so tests that rely on a permission being
refused behave as on CI. CI itself runs once a day, on the public mirror's
snapshot of `main`, as a check whose failures are fixed here
([docs/ci.md](docs/ci.md)); do not claim its result, a macOS artifact, signing or
a release from a local run.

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

A test's folders come from `makeTempDir`, or `makeSocketDir` where a socket
goes (`apps/desktop/src/model/temp.testKit.ts`): they are in the run's own
folder in `/tmp`, which goes with the run, and so do the files that programs a
test starts leave in their temporary place. A failed app test keeps its logs in
`.spike/test-local/app/`.

Types are checked, and the main process is compiled, by TypeScript 7, the
native compiler: `typescript-native` in `apps/desktop/package.json`, an alias
of the released `typescript` package. `typescript` itself stays at 5.9 for
what uses the JavaScript API that 7 no longer has: eslint, packaging's import
scanner and some tests. Both call their command `tsc`, so a script names the
compiler by its path, `node_modules/typescript-native/bin/tsc`.

`pnpm typecheck` runs the desktop's `typecheck:*` scripts side by side, one for
each program (`apps/desktop/tsconfig.*.json`), and reports the errors of every
one that fails; one alone is `pnpm --filter @devhub/desktop run typecheck:shell`.
A new program is a new `typecheck:<name>` script. The desktop's `build` clears
`out` and `dist`, then runs its `build:*` steps the same way: no step reads what
another writes, and what has an order is one step (`build:main` compiles, then
bundles).

### A DevHub of its own: the profile

`pnpm dev` runs under the `dev` profile. `DEVHUB_PROFILE` is the whole switch:
unset (every packaged run) is the default profile, and any other name derives a
complete, disjoint set of places: its own user data, settings, tmux socket,
control socket and `devhub-<profile>` command (`apps/desktop/src/model/profile.ts`).
A new profile's first launch copies the default profile's `settings.toml`, and says
so in the log; the two then drift. `runtimes.tmux_socket_name` is not taken from
the copy: a second DevHub on the first one's tmux server would manage the first
one's sessions.

### Case-insensitive filesystems

macOS ignores case and Linux does not, so spell every specifier exactly as the
file is named, and let no two files differ only in case, or only in case and
extension (`Float.tsx` next to `float.ts`: on macOS `import "./Float"` finds
`float.ts`). `apps/desktop/src/caseSensitivePaths.test.ts` fails on Linux for
what would break on a Mac. Rename a file with a
case-only change in two steps, since a one-step `git mv` is a no-op on macOS:
`git mv -f Foo.ts foo.tmp && git mv -f foo.tmp foo.ts`.

## Change boundaries

Keep one coherent change per local commit and include its tests and design
record updates. Do not commit build output, package-manager stores,
the tools cache, or release artifacts.
