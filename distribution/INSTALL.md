# Install DevHub

DevHub requires macOS 15 or later on Apple Silicon (arm64). The app
carries the programs of its own that it runs (`docs/bundled-binaries.md`); the
Agents' CLIs, git and `gh` are yours.

## From a nightly release

Every night that `main` has moved is a release of its own, tagged
`nightly-<date>` (`docs/ci.md`, "Nightly"). The newest is always at one link:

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

macOS may ask once for access to the keychain item "DevHub Safe Storage". It is
Electron's own; DevHub keeps none of your secrets in it (where they are is
`docs/secrets.md`).

DevHub has no update mechanism. To update, replace the app with a later
nightly.

## From a local build

One command builds the same bundle, and is the only supported way to reproduce a
release locally:

```sh
pnpm run build                       # scripts/build-app.sh: install, build, package
```

What the machine needs first, and what the build leaves, is in the README,
"Building the app". The script neither signs with a real identity, notarises,
nor publishes anything; it fetches only the pinned sources and releases the
build names (`docs/bundled-binaries.md`).

`scripts/package-icon.sh` regenerates `distribution/DevHub.icns` from
`assets/icon-master.svg` and `assets/icon-master-small.svg` — the second is the
same mark redrawn for 16 and 32 px, where the first collapses. Run it when the
icon changes and commit the result: packaging uses the committed file, and so
does the bundle a source run boots. It needs ImageMagick (`brew install
imagemagick`) alongside macOS's own `qlmanage` and `iconutil`.

## What is inside

`DevHub.app/Contents/Resources/app` holds DevHub's main process and App
Shell (`out/`, `dist/`), the npm packages they load (`node_modules/`), and the tools DevHub
carries (`out/bash`, `out/rg`, `out/tmux`, `out/openssh`, `out/cli`, and
`out/host-tools` for SSH hosts); `Resources/whisper` holds the speech
recogniser's programs. `docs/bundled-binaries.md` lists each one. The
licences of everything redistributed are in
`DevHub.app/Contents/Resources/licenses`, named by its
`THIRD-PARTY-NOTICES.txt`; each nightly release also carries the source of
every tool DevHub builds (`DevHub-third-party-sources.tar`).
