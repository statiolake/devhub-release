# Install DevHub

DevHub requires macOS 15 or later on Apple Silicon (arm64). Nothing else has to
be installed: the application bundle carries its own editor.

## From a nightly release

Every night that `main` has moved, `.github/workflows/nightly.yml` packages
it and publishes a release of its own, tagged `nightly-<date>`, holding
`DevHub-darwin-arm64.zip`. The newest nightly is always the repository's
latest release, so the download link never changes:

```text
<homepage>/releases/latest/download/DevHub-darwin-arm64.zip
```

where `<homepage>` is `homepage` in `apps/desktop/product.json`, DevHub's
public repository. An older build stays downloadable from its own release.

The build is signed ad-hoc, not by a registered developer, and it is not
notarised, so the browser's quarantine flag has to come off before macOS will
open it. Take it off the _archive_, before unpacking:

1. Download the zip, and clear the flag on the zip file:

   ```sh
   xattr -d com.apple.quarantine ~/Downloads/DevHub-darwin-arm64.zip
   ```

   `No such xattr` means the download was never quarantined; carry on.

2. Unzip it (double-clicking is enough; the archive is produced with `ditto`,
   so `ditto -x -k` is the faithful command-line counterpart — plain `unzip`
   writes the bundle's extended attributes out as `._` files beside it).
3. Move `DevHub.app` to `/Applications`, or wherever you keep applications.

Order matters. Whatever unpacks the archive copies the flag onto every file it
writes — 20,000 of them for this app, which is why the usual `xattr -dr` on the
unpacked bundle is the slow way round. Clear it on the one file first and the
extraction has nothing to propagate; there is nothing left to clean up
afterwards.

If you unzipped first, the recursive form is still the way out:

```sh
xattr -dr com.apple.quarantine /Applications/DevHub.app
```

The first launch asks for access to the keychain item "DevHub Safe Storage".
That is the app creating the store the editor keeps secrets in; answer once and
it stops asking.

DevHub has no update mechanism. To update, replace the app with a later
nightly.

## From a local build

The packaging script assembles the same bundle from a built tree, and is the
only supported way to reproduce a release locally:

```sh
pnpm run build                       # scripts/build-app.sh: install, build, package
```

`scripts/build-app.sh` runs `pnpm install --frozen-lockfile`, `pnpm run
build:packages` (DevHub, with the tools it builds itself: tmux, bash and
OpenSSH, `docs/bundled-binaries.md`) and `scripts/package-nightly.py --zip`,
and refuses, with a message, anything but macOS on Apple Silicon and a
machine without the Xcode command line tools, python3 or pnpm. The `devhub`
command's build needs Go on PATH, and the speech recogniser's cmake. The
result is `dist/DevHub.app` and the archive beside it. The
script neither signs with a real identity, notarises, nor publishes
anything; it fetches only the pinned sources and releases the build names
(`docs/bundled-binaries.md`).

`scripts/package-icon.sh` regenerates `distribution/DevHub.icns` from
`assets/icon-master.svg` and `assets/icon-master-small.svg` — the second is the
same mark redrawn for 16 and 32 px, where the first collapses. Run it when the
icon changes and commit the result: packaging uses the committed file, and so
does the bundle a source run boots. It needs ImageMagick (`brew install
imagemagick`) alongside macOS's own `qlmanage` and `iconutil`.

## What is inside

`DevHub.app/Contents/Resources/app` holds DevHub's main process and App
Shell (`out/`, `dist/`), the npm packages they load (`node_modules/`, the
Claude Agent SDK and its Claude Code among them), and the tools DevHub
carries (`out/bash`, `out/rg`, `out/tmux`, `out/openssh`, `out/cli`, and
`out/host-tools` for SSH hosts); `Resources/whisper` holds the speech
recogniser's programs. `docs/bundled-binaries.md` lists each one. The
licences of everything redistributed are in
`DevHub.app/Contents/Resources/licenses`, named by its
`THIRD-PARTY-NOTICES.txt`; each nightly release also carries the source of
every tool DevHub builds (`DevHub-third-party-sources.tar`).
