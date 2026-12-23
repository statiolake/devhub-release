# DevHub without VS Code

DevHub began as a patched VS Code and holds nothing of it now: no submodule, no
patches, no workbench, no extension host of VS Code's. `pnpm install` is the
whole set-up; there is nothing to provision. The public repository is a daily
snapshot of the tree (`docs/release-mirror.md`), and its history does not reach
back to before the removal.

## What stands where VS Code did

- **The main process** is DevHub's own from its first line (`src/main/main.ts`),
  on npm's `electron`, pinned in `apps/desktop/package.json` and fetched on first
  use (`apps/desktop/scripts/electron-path.sh`).
- **The editor** is DevHub's own ([editor.md](editor.md)), and there is no other
  to choose. It draws with the `monaco-editor` package, which is VS Code's editor
  component alone.
- **Extensions** are DevHub's ([extensions.md](extensions.md)): a
  VS Code extension does not run here.
- **node-pty** is a dependency with prebuilt N-API binaries, so nothing is
  compiled at install.
- **`apps/desktop/product.json`** is DevHub's alone: its names, and the versions
  and sources of the binaries it carries ([bundled-binaries.md](bundled-binaries.md)).
- **The package** is npm's `Electron.app` renamed, with the app's files plain
  beside it, no archive (`scripts/darwin_bundle.py`, `scripts/package-nightly.py`).

## What VS Code left on a machine

- The user data folder is still named `editor`
  (`~/Library/Application Support/DevHub/editor` by default), and DevHub's state is
  under it ([state-files.md](state-files.md)). What VS Code kept there (`User/`,
  `workspaceStorage/`, `CachedData/`, its own `logs/`), the extensions under
  `…/DevHub/extensions` and `~/.devhub-shared` are not read and can be deleted by
  hand.
- A `settings.toml` that still has a key of the workbench's (`editor`,
  `workbench_freeze`, `workbench_discard_minutes`) is refused, naming the key and
  why it went, and DevHub runs on the settings it last read.
