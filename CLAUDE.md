# Working on DevHub

- Run the full suite locally: `pnpm test:local` (`scripts/test-local.sh`). It
  reproduces CI on this machine — Linux included — fmt, lint, every typecheck
  (the desktop's main process included), vitest, `test:pty` under DevHub's own
  Electron, the script tests and the app smoke test under `xvfb-run` against
  the packaged layout. Beyond `pnpm install` it needs Go on PATH, for the
  `devhub` CLI in `cli/` (`docs/devhub-cli.md`); there is no VS Code to
  provision any more (`docs/without-vscode.md`).
- Iterate locally with `scripts/test-local.sh --changed` (fmt/lint on the
  changed files, the typecheck, and only the vitest files that reach the
  change; ~30 s for a change to a few modules once the tree is provisioned:
  a fresh worktree's first run installs and builds first), or name only the
  stages you need, e.g. `scripts/test-local.sh vitest pty`. Run the full suite (~3.5 min
  on 4 CPUs; it uses every core) before pushing. Logs are in
  `.spike/test-local/<stage>.log`.
- Use CI only as the final check after pushing — not as the edit-test loop.
- Under root the test stages run as the unprivileged `devhub-test` user, so
  permission-based tests behave as on CI's macOS runner.
- You are likely running inside the person's own DevHub, on its live tmux
  server. Never launch a DevHub (Electron) by hand with the inherited
  environment: it joins that server and its startup sweep can kill the
  person's sessions and your own shell (seen as exit 137). Isolate it as
  `apps/desktop/test/harness/app.mjs` does: pass an allowlist of variables
  (PATH, locale, display, proxy and CA settings), not a copy, so `TMUX*`,
  `CLAUDE*`, `NVIM*` and host secrets (`GH_TOKEN`, `AWS_*`, ...) stay out; point
  `HOME`, `XDG_*_HOME` and `TMUX_TMPDIR` at a scratch directory (plus its own
  `--user-data-dir`). The test stages already do this.
- The extension API offers only contribution points that must blend into
  UI DevHub manages (a sidebar view, context menus, calls into DevHub's
  functions, the Editor's component embedded whole). What an extension
  draws in its own area (a chart, say) it draws in its own frame with its
  own library; never add such a component to DevHub. A component DevHub
  draws in its own UI (a page, a hover, Markdown) is fine
  (`docs/decisions/editor-extensions.md`, decisions 26 and 27).
- See `CONTRIBUTING.md` (Local checks) and `docs/ci.md` for what runs where.
- At the end of a big change, check it by simulated use (docs/simulated-use.md),
  scoped to what changed.
