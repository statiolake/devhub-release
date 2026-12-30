# The binaries DevHub runs

**The rule: DevHub runs only the binaries it bundles or delivers — never
whatever happens to be installed on this Mac or on a host. Not node, not bash,
not tmux.**

A program DevHub carries is always named by a path DevHub computed —
`bundledBash()`, `Runtime.tmuxProgram()`, `Runtime.rgProgram()`,
`Runtime.nodeProgram()`, an installed
tool's `program`, `process.execPath` — never by a bare name looked up on a
PATH. What is left is named by a literal, and every such literal is either the
operating system's (the POSIX bootstrap and base utilities, macOS's own tools)
or the person's (their shell, their git and its credentials, the Agent CLIs
they chose). ssh is DevHub's own: the person's ssh
_configuration_ is read (`~/.ssh/config`, their keys and agent), their ssh
_program_ is not run. The guard test `src/main/bundledBinaries.test.ts` holds
the runtime sources to it: a program named by a literal is on its list with a
reason, or is refused.

## What an Agent is told to run

Words of DevHub's (a skill, a refusal, a setting's description) may name a
command an Agent runs itself, in its own shell; DevHub never starts it. Each is
listed with its reason in the guard test's `AGENT_RUNS`:

- `python3 -m http.server` — the Agent serves a local HTML file's folder over
  http so DevHub's browser opens it (`browser/policy.ts`'s
  `navigationRefusal`, the devhub-browser skill in `agent/devhubSkill.ts`).
- `bash -c` — which of an Agent's own commands the setting that asks before a
  command does not see (`model/configTables/agents.ts`).

## What DevHub carries

The names in brackets are the pins of `apps/desktop/product.json`, but where
another file is named.

| binary                                                                                                                                                                                                                            | here (this Mac)                                                                                                                                                                                                                                                                                                | on an SSH host                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron (`apps/desktop/package.json`; its Node runs main and every utility process: process host, pty host, conversation engine; and the login-environment printer and `Runtime.nodeProgram()` here as `ELECTRON_RUN_AS_NODE=1`) | the app                                                                                                                                                                                                                                                                                                        | —                                                                                                                                                                                                                          |
| Node (`nodeVersion`; the extension host on a host or in a container, `Runtime.nodeProgram()`)                                                                                                                                     | — (Electron's, above)                                                                                                                                                                                                                                                                                          | delivered from `out/host-tools`, `~/.devhub-server/node/<v>[-glibc-217\|-musl]/bin/node`: the build the host's C library runs (`-glibc-217` on every x64 glibc host), chosen there (see [Node on a host](#node-on-a-host)) |
| bash (`bashVersion`)                                                                                                                                                                                                              | `out/bash`: DevHub's own build (`scripts/build_bash.py`); macOS links libSystem only, signed by packaging                                                                                                                                                                                                      | delivered from `out/host-tools`, `~/.devhub-server/bash/<v>` (static, musl)                                                                                                                                                |
| tmux (`tmuxVersion`: a release and the upstream fixes in `scripts/tmux-patches/`)                                                                                                                                                 | `out/tmux`: DevHub's own build (`scripts/build_tmux.py`); macOS links libSystem only, signed by packaging                                                                                                                                                                                                      | delivered from `out/host-tools`, `~/.devhub-server/tmux/<v>` (static, musl)                                                                                                                                                |
| OpenSSH (`opensshVersion`), the client (every ssh an SSH Workspace runs, `runtime/ssh.ts`), with LibreSSL and zlib (`LIBRESSL`, `ZLIB`) linked in                                                                                 | `out/openssh/bin/ssh` and `out/openssh/libexec/ssh-pkcs11-helper`: DevHub's own build (`scripts/build_openssh.py`); macOS links the OS's libraries only (Kerberos from its framework), Linux glibc and the OS's MIT Kerberos (`libgssapi_krb5.so.2`) dynamically; signed by packaging; `runtime/bundledSsh.ts` | — (never sent to a host: a host's sshd is the host's)                                                                                                                                                                      |
| ripgrep (`rgVersion`; the Editor's search, `main/editorHost/search.ts`)                                                                                                                                                           | `out/rg/rg`: ripgrep's own release (Apple Silicon build), signed by packaging; `Runtime.rgProgram()`, `runtime/bundledRg.ts`                                                                                                                                                                                   | delivered from `out/host-tools`, `~/.devhub-server/rg/<v>/rg` (ripgrep's static musl build)                                                                                                                                |
| the `devhub` command (Go)                                                                                                                                                                                                         | `out/cli/<os>-<arch>/devhub`, exec'd by the launcher                                                                                                                                                                                                                                                           | delivered, `~/.devhub-server/devhub/<digest>`                                                                                                                                                                              |
| libghostty-vt                                                                                                                                                                                                                     | `out/vt/ghostty-vt.wasm`                                                                                                                                                                                                                                                                                       | —                                                                                                                                                                                                                          |
| node-pty                                                                                                                                                                                                                          | its N-API prebuild in `node_modules`                                                                                                                                                                                                                                                                           | —                                                                                                                                                                                                                          |
| helpers                                                                                                                                                                                                                           | `out/native/devhub-exec-clean`, `devhub-footprint`, `devhub-input-source` (C, built by `build:native`)                                                                                                                                                                                                         | —                                                                                                                                                                                                                          |
| speech recogniser (whisper.cpp, `WHISPER_CPP_VERSION`, ~9 MB)                                                                                                                                                                     | `Resources/whisper/devhub-whisper{,-server}`; its model is **not** bundled ([the first exception](#the-first-exception-the-speech-model))                                                                                                                                                                      | —                                                                                                                                                                                                                          |

## Licences and source

What the app redistributes, with its licence and where its text is in the
bundle, is one list, `scripts/third_party.py`, read from the same pins as
the table above (the tools' `Source`s and patches, `product.json`, the
installed npm packages). `distribution/THIRD-PARTY-NOTICES.txt` is its
rendering (`scripts/third_party.py --write`; `third_party_test.py` fails
when it is stale), packaging writes every licence text into
`Contents/Resources/licenses` (the npm packages' into one generated
`npm-packages.txt`), and the packaged app's smoke test fails when the
bundle carries a tool, host tool or npm package without an entry or a
text. Each nightly release attaches `DevHub-third-party-sources.tar`: the
source of every tool DevHub builds, fetched from each pin and checked
against it, with the tmux patches, bash's official patches and the build
scripts (`--sources`, `.github/workflows/nightly.yml`).

Two GCC runtimes ship, and only one needs its source attached:

- **Alpine's `libgcc_s.so.1` and `libstdc++.so.6`** (GCC 14.2.0, package
  `14.2.0-r4`), in the musl Node tarballs. They are GPL libraries passed on
  as files of their own, so the tar carries their source under `gcc/`:
  GCC's release tarball, pinned by sha256, and Alpine's `APKBUILD` with its
  patches, pinned by the aports commit the packages' own `.PKGINFO` names.
  Moving `nodeMuslLibraries` means moving `ALPINE_GCC_PACKAGE`,
  `ALPINE_GCC` and `ALPINE_APORTS_COMMIT` in `scripts/third_party.py` too.
  `third_party_test.py` fails when the shipped packages' version changes
  without the version pinned there. It does not check that the aports commit
  is the packages' own: read that from the new `.apk`'s `.PKGINFO`
  (`tar xzOf <file>.apk .PKGINFO`, the `commit =` line).
- **`libgcc.a`, linked into the Linux tmux and bash.** `musl-gcc` runs
  Ubuntu 24.04's own GCC 13, so this is that compiler's, not Alpine's. The
  GCC Runtime Library Exception lets a program GCC compiled be conveyed
  under its own terms, so the notice names it and its source is not
  attached. Its exact version is whatever Ubuntu 24.04 serves when the
  tools are built; nothing pins it.

## Where they come from

All of it is put in the app when the app is built. Nothing is downloaded at
runtime, for this Mac or for an SSH host — with three deliberate
exceptions, below: the speech model, an extension the person named, and a
language server package they named.

- **Built by DevHub, with the app.** tmux and bash have no good upstream
  distribution: DevHub needs a static, musl-linked tmux with its own
  terminfo database, and a static bash with every upstream patch.
  `scripts/build_tools.py` builds them, and the OpenSSH client (below), one
  tarball per tool and target (darwin-arm64, linux-x64, linux-arm64), and
  every build of the app runs it, on CI and on a developer's machine alike.
  There is no tools release: the app is built from its own tree and the pinned
  upstream files alone.

  What each tool's build is, is **data**: `recipe(target)` in
  `scripts/build_tmux.py`, `build_bash.py` and `build_openssh.py` states every
  file it starts from (each upstream one by sha256, DevHub's patches as text),
  the environment, every command in order, what goes in the tarball and what
  is checked first. One small file, `scripts/build_recipe.py`, performs a
  recipe, and nothing else builds a tool.

  A build is named by its **key**, one per tool and target (`tool_key` in
  `build_tools.py`): the digest of the recipe, of `build_recipe.py`'s code and,
  for the Linux targets, of the container's instructions
  (`tools-build.Dockerfile`). So the key is what is run:
  - **Nothing that is run can be missing from it.** `perform` is given the
    recipe and nothing else to go by: a command, a file or a variable that is
    not in the recipe does not reach the build. It starts from empty source
    and install directories, so no object of an earlier build is there to be
    taken for this one's. `build_recipe_test.py` changes every field of every
    recipe and requires another key, and builds a small tool to see what
    reaches its commands.
  - **Nothing else is in it.** A comment or a docstring, where a file is
    downloaded from, how builds are run side by side and what they print
    change no key and build nothing again. An option for macOS builds nothing
    again for Linux, and a patch to bash builds only bash.
  - **It is the same on every machine**, whichever Python computes it: a Mac
    takes from the cache the linux-x64 build a CI runner made. So a Linux
    target's key has the container in it wherever it was built (CI's Linux
    runners are of the container's Ubuntu release).

  Each tool is kept in the tools cache, `~/.cache/devhub/tools`
  (`$XDG_CACHE_HOME`), as `<os>-<arch>-<tool>-<key>/`: its tarball, and a
  `tool.json` stating its key, version and sha256, which are checked whenever
  it is taken. Every checkout and worktree on the machine shares the cache,
  and it can be deleted at any time. CI keeps the same directories in the
  Actions cache (`docs/ci.md`, "Nightly").

  Where each target is built is one rule: natively when it is the build
  machine's own, otherwise in a Linux container of its architecture
  (`tools-build.Dockerfile`, Ubuntu 24.04 with the musl toolchain), with
  the same script running inside, as this machine's user (given an entry in
  the container's passwd: ssh will not start for a uid without one). There is
  no cross-compiler: each tool's build runs the binary it made, under
  emulation when it must.
  - **On a Mac** darwin-arm64 is built natively (Xcode's command line
    tools), and both Linux targets in Docker: linux-arm64 natively,
    linux-x64 as `--platform linux/amd64` under Rosetta. Docker Desktop (or
    another Docker that runs both) is required. What is built for them is
    what a host is sent, tmux and bash: OpenSSH runs on the app's own machine
    only, so it is built for that one alone (`tools_for`).
  - **On Linux** its own architecture is built natively, which needs
    `musl-tools`, `build-essential`, `patch`, `libkrb5-dev`, `bison` and
    `pkg-config`
    (`scripts/test-local.sh` installs them), and the other architecture in
    Docker, emulated: the kernel must run that architecture's binaries
    (`docker run --privileged --rm tonistiigi/binfmt --install all`, once).
    darwin-arm64 is a Mac's only, and a Linux build carries none.
  - **On CI** each target has a runner of its own architecture, so each is
    built natively (`docs/ci.md`, "Nightly"). Each being its runner's own
    target, OpenSSH is built for all three: that is the check that it still
    compiles on Linux and starts on an old CPU.

  When Docker is needed and missing, or its daemon does not answer, or the
  image cannot run on this machine, the build ends, saying which and what
  to install.

  A first build takes a few minutes per target natively, longer emulated, and
  a later one with the same keys no time. What makes it short:
  - **Everything at once.** Every target not in the cache is built at the
    same time (this machine's natively, each Linux one in its own
    container), and within a target its tools are built at the same
    time: most of a tool's build is configure, which runs one small program
    after another on one CPU. Each `make` is given twice its
    share of the CPUs.
  - **Only what is linked is built.** Of LibreSSL that is libcrypto and the
    headers: OpenSSH uses nothing of libssl, libtls and LibreSSL's own
    programs, about half of what it compiles.
  - **configure's answers are kept.** An autoconf configure keeps what it
    found in a cache file; `build_recipe.Configure` keeps each package's under
    the digest of everything that decides it (the configure script, its
    arguments and environment, every step of the recipe before it (a
    configure asks about the libraries built before it: OpenSSH's about
    LibreSSL), the compiler, the OS build and, on Linux, the installed
    packages) and hands it to the next configure that
    would ask the same questions. One that fails on kept answers runs again
    without them. zlib's configure is not autoconf's and is run as it is.
  - **One place to build in.** Sources are unpacked and built in
    `~/.cache/devhub/tools-work`, beside the cache, the same for every
    checkout, and with a PATH that leaves the checkout's own directories out
    (pnpm puts its `node_modules/.bin` first; `outside_the_checkout`): so
    the kept answers apply across worktrees. One build of a target runs at a
    time (a lock beside them); a second build of the same target waits and
    then takes what the first one built.
  - **Each tool its own log.** `tools-work/logs/<target>-<tool>.log`, and
    for a container `tools-work/logs/<target>.log` with its tools' logs
    under `tools-work/container-<target>/build/logs/`. The console says
    which targets came from the cache, which tools are being built, how long
    each step of each took, and for a failure the target, the tool,
    its log and the log's last lines. A failure does not stop the others: what
    they built stays in the cache, and the next run builds only what failed.
  - **Downloads do not hold it up.** bash's 21 files (its release and a file
    per patch) are fetched six at a time, a server that says nothing for a
    minute is asked again, GNU's by turns with its mirrors, and a file already there is only checked against
    its sha256.
  - **On a Mac, list the build's app under Developer Tools.** macOS assesses
    every program before it first runs it (syspolicyd, XProtect), and each
    configure links a few of its own and runs them: 3 for LibreSSL, 7 for
    tmux, 10 for libevent, counted on Linux. Those few wait for the
    assessment; the programs a configure starts thousands of times (4,495
    starts for LibreSSL, counted the same way) are ones that were there
    before. To stop it, open System Settings > Privacy & Security >
    Developer Tools and add and turn on that app: DevHub when the build runs
    in a DevHub terminal or from an Agent in DevHub, otherwise the terminal
    app it runs in. If the pane has no Developer Tools,
    `sudo spctl developer-mode enable-terminal` adds it. Quit and reopen the
    app afterwards. When the first start of a new program is much slower
    than the second, the darwin-arm64 build says this, with these steps.

    Where the time went is a table of steps, on the console and at the end of
    each tool's log, a failed build's too; a configure that took kept answers
    says so. The line above the tables is what starting a program costs, and
    what the first start of one linked just now does (for a container, in the
    target's own log): when it is the configures that are slow, compare the
    two, since a configure makes thousands of starts of the one and a few of
    the other.

  The app build checks each tool's version against `product.json` and its
  sha256 before unpacking anything.

- **OpenSSH, built by DevHub, for this machine only**
  (`scripts/build_openssh.py`; how it is run and checked, and what changes for
  the person, is `docs/remote-ssh.md`, "DevHub's own ssh"). It is linked against
  LibreSSL and zlib statically (both pinned and checksummed with OpenSSH's source), and
  against the OS's Kerberos for GSSAPI (Linux: `libgssapi_krb5.so.2`, so a
  distribution's own `GSSAPIAuthentication yes` is an option it knows), and
  against the C library dynamically: glibc on Linux, not musl like tmux,
  because it runs on the desktop, where an LDAP/sssd user's home is found
  through NSS and a PKCS#11 provider is `dlopen`ed. The Linux build may need
  a glibc no newer than `GLIBC_CEILING` (`scripts/build_openssh.py`: the tools
  runners' and the build container's own); it cannot be held to Electron's 2.25
  floor without an older build root, and is for development and CI on Linux,
  DevHub's own platform being macOS.
- **A tools change** is a change to a recipe: a new pin, a patch, a build
  option. Nothing else is bumped: the next build of the app anywhere builds
  that tool again.
- **ripgrep, from upstream.** ripgrep publishes exactly what DevHub needs
  (a static musl build for each Linux architecture and one for Apple
  Silicon, with checksums), so it is its own release's. The Editor's search
  says so when a build has none (`bundledRgMissing`) instead of looking further.
- **Nothing of the machine that built it.** Before a tool is packed, every
  file of it (the programs, the terminfo entries, the licences) is searched
  for the build's own directory and the building account's home, and one that
  names either fails the build, with the file and the path
  (`refuse_machine_paths` in `scripts/build_recipe.py`, for every tool, so no
  recipe can leave it out). Such a path tells everyone who built the file and
  where, and a program that looks for a configuration there reads whatever
  somebody has put at that path. So what a program looks for by a path
  compiled into it is in a system directory: LibreSSL's `/etc/ssl` (which
  DevHub's ssh never opens: OpenSSH loads an OpenSSL configuration only when
  built with engines, and this one is not), ncurses' `/usr/share/terminfo`,
  bash's `/usr`. Debug information names its sources from the top of the
  build's directories (`-ffile-prefix-map`) on Linux, and is not made on
  macOS, where a program would hold only the paths of its objects. The
  tarball's entries name no account either: they are packed as uid 0.
- **For the oldest macOS.** The Mac's tools are built for
  `darwinMinimumVersion` (`product.json`), on a newer macOS with a newer SDK,
  where a configure finds functions the oldest one lacks. So each autoconf
  configure is told that they are missing (`functions_too_new` in
  `scripts/build_recipe.py`; the compiler says which, from the SDK's headers),
  and the package uses its own replacement; the tool's log names each
  ("strchrnul is of macOS 15.4: configure is told it is missing"). Before a
  tool is packed, its imports are read (`nm -m -u`) and one that is newer, or
  any that is weak, fails the build (`OldestMacos`). The native helpers call
  the SDK's functions by its headers, and there the compiler refuses a newer
  one (`build-native.mjs`). The speech programs are not checked: whisper.cpp
  asks for newer parts of macOS by `@available`, for which a weak import is
  right.
- **For the oldest CPU of each architecture.** A Linux binary goes to
  whatever host the person has, an old NAS included, so tmux and bash are
  compiled for baseline x86-64 (`-march=x86-64 -mtune=generic`: SSE2, no
  AVX) and baseline ARMv8.0-A (no LSE atomics), stated in
  `scripts/build_tmux.py` (`BASELINE_CFLAGS`) and never left to the
  toolchain's default: a runner's GCC may default to `-march=x86-64-v3`, whose
  programs die of SIGILL on a Celeron. So the linux-x64 tools build on `ubuntu-24.04`
  (and in its image, `tools-build.Dockerfile`), not `ubuntu-latest`, and CI
  refuses a binary that does not start
  under `qemu-x86_64 -cpu qemu64` / `qemu-aarch64 -cpu cortex-a53` or that
  holds any AVX/BMI or LSE instruction (`check_baseline_cpu.py --disasm`).
  CI starts every upstream host tool the same way on each architecture's
  own runner (`ci.yml`, `baseline-cpu`), ripgrep's static builds included.
  A glibc-linked one (the glibc-217 Node) starts with the runner's own
  glibc and libstdc++, so that job too runs on `ubuntu-24.04`: Ubuntu
  26.04's runner installs their amd64v3 (x86-64-v3) builds, which die of
  SIGILL under `qemu64` whatever the binary itself holds.
- **Node, from upstream, for the hosts only**, one build per C library and
  architecture, keyed by Node.js's own name for it ([Node on a
  host](#node-on-a-host)). A glibc build is carried as published; a musl
  build is Node.js's tarball with the C++ runtime it links appended under
  its `lib/`, taken from Alpine 3.21's own packages (`nodeMuslLibraries`:
  each `.apk` pinned by URL and sha256, and the file in it), composed by
  `fetch-binaries.mjs` (its own digest goes in the manifest). The four are
  about 247 MB of the app, still gzip, since a host's `tar` may not read xz.
- **Part of the app's own build**, not tools with a version of their own: the
  `devhub` command (`docs/devhub-cli.md`, "One build"), the libghostty-vt
  module, the native helpers and the speech recogniser's programs.

### The first exception: the speech model

Voice input reads a Whisper model that would be half the app, so DevHub
downloads it while it runs:

- **Only on an explicit opt-in** (`docs/agent-gui.md`, "Voice input"): nothing
  is fetched unless the person chooses ダウンロード.
- **Pinned.** `product.json` holds each model's URL, size and hash
  (`whisperModels`): the SHA-1 whisper.cpp's `models/README.md` publishes, the
  one hash upstream states (a pin may add `sha256`, and every hash a pin
  states is checked). `scripts/build_whisper.py` reads the same pins.
- **Verified before use.** The download goes to `<file>.part`, resumes from
  there after a failure (`Range`), and is hashed when complete; a file that
  does not match is deleted, never loaded. A verified model is recorded
  beside it (`<file>.verified.json`: the hash it matched, its size and time),
  so a later launch knows it is the checked file without hashing it again. A
  record that does not read is set aside and said in main's log, and the model
  is downloaded again.
- **Kept in the profile.** `<userData>/devhub/whisper/` — on a Mac,
  `~/Library/Application Support/DevHub/editor/devhub/whisper/`.

Main fetches it (`src/main/voice/modelDownload.ts`); the recogniser itself has
no network code (`-DWHISPER_CURL=OFF`). For working on DevHub, a model
beside the programs — `scripts/build_whisper.py --model NAME` into
`dist/whisper`, or the directory `DEVHUB_WHISPER_DIR` names — is used
instead, and nothing is downloaded; packaging never bundles one.

### The second exception: an extension the person named

Installing an extension downloads its release while DevHub runs, with the
person's own `gh` and GitHub sign-in, for a repository and a tag they wrote in
`[extensions."owner/repo"]`, and only when they press Install or Update.
What is taken, and how its bytes are held to its release's attestation and to
the lock, is `docs/extensions.md`, "Packaging, versions, updates". It is
unpacked in Node, never by `tar` on this Mac. It is JavaScript the person
pinned, run under Node's permission flags and the broker, not a binary DevHub
carries, so the tables here do not list it. `main/extensions/install.ts` is the
only place that fetches a release (the guard test holds it).

### The third exception: a language server package the person named

A server whose settings name a mason-registry `package` is downloaded while
DevHub runs, on this machine, and delivered to its place, which never reaches
the internet. Nothing is fetched until the person names the package, the
registry is checked against its release's own sha256, each artifact's sha256 is
locked at the first install and a changed one refused, and archives are unpacked
in Node (`docs/language-servers.md`, "Language servers from mason-registry").
What runs meanwhile is DevHub's too: npm is the one inside the Node DevHub
delivers, run on Electron as Node, and pip the one inside DevHub's own Python,
which is pinned in `main/languageServers/fetch.ts` and downloaded when a
`pkg:pypi` package is named. Only a `pkg:golang` package is built with its
place's own `go`, resolved under that place's login PATH and run by that path.
The program itself is the person's choice, as a configured server's is ([The
person's](#the-persons)). `main/languageServers/fetch.ts` is the only place that
names such a download (the guard test holds it).

### The pins, and the step that lays it all out

`product.json` pins every upstream asset the app build downloads (`rg`, `node`):
`<tool>Version`, and per `<os>-<arch>` its URL (`<tool>DownloadUrls`) and sha256
(`<tool>DownloadSha256`). For the tools DevHub builds it states the version each
must be. One step, `build:binaries` (`apps/desktop/scripts/fetch-binaries.mjs`),
runs `build_tools.py` and downloads the rest into `~/.cache/devhub/downloads`,
checks each against its pin, and lays out:

```
out/tmux, out/bash, out/rg       this machine's, unpacked (darwin-arm64 in the app)
out/openssh                       this machine's ssh: bin/ssh, libexec/ssh-pkcs11-helper, licenses/
out/host-tools/linux-x64/         tmux, bash, rg, node: one .tar.gz each, as built or published
out/host-tools/linux-arm64/       the same
out/host-tools/manifest.json      the tools' key; per tool: version, binary path; per platform: file, sha256, directory
```

A warm cache builds without a network. How a host is sent its tarball is
`docs/remote-ssh.md`, "Everything a host is given comes from inside the app". The
packaged app's smoke test (`scripts/smoke_packaged_app.py`) requires every one of
these, starts each of this machine's with an empty environment, and checks that the
app's tmux server is the bundled one and that a pane's `tmux` runs it.

## The inventory

Every place DevHub starts a program at runtime: **DevHub's**, which it carries
or delivers, or **the system's** or **the person's**, and why.

### Shells and interpreters

| what                                                                                                                                                                 | where                                                                                    |              | why                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Agents' `CLAUDE_CODE_SHELL`, here                                                                                                                             | `LocalRuntime.claudeShell`                                                               | DevHub's     | `out/bash/bin/bash`, for the Agent's process only. `SHELL` is not set: tmux gives a pane its `default-shell` as `SHELL` whatever the session's environment says, and Claude Code reads `CLAUDE_CODE_SHELL` first                                                   |
| Claude Agents' `CLAUDE_CODE_SHELL`, on a host                                                                                                                        | `RemoteShellRuntime.claudeShell`                                                         | DevHub's     | always the delivered bash, whatever shells the host has                                                                                                                                                                                                            |
| `sh -c` (the Agent session readers of each CLI, `find -exec sh`)                                                                                                     | `claude/sessions.ts`, `codex/sessions.ts`, `terminalSession.ts`, `remoteShellRuntime.ts` | the system's | `/bin/sh` by path, like every other script                                                                                                                                                                                                                         |
| `/bin/sh` — the GUI Agent host and its scripts (`hostScript.ts`), `pathLinks`, `embedFiles`, tool installs, every host command, the `devhub` launchers (`#!/bin/sh`) | many                                                                                     | the system's | the POSIX bootstrap: the one shell every macOS and Linux (busybox included) has at that path, and the only one a host has before DevHub has delivered anything. The scripts are POSIX `sh` and exec DevHub's own binaries by path                                  |
| node                                                                                                                                                                 | `Runtime.nodeProgram()`                                                                  | DevHub's     | no system `node` runs anywhere: the login-environment printer, every utility process and the extension host here are Electron's Node; on a host or in a container the extension host runs the delivered Node by path, never the host's; the `devhub` command is Go |
| bash                                                                                                                                                                 | —                                                                                        | —            | no runtime script runs bash or has a `#!/usr/bin/env bash`; only build and development scripts do (`scripts/*.sh`, `apps/desktop/scripts/dev.sh`, which a checkout's launcher starts), and those are not part of the app                                           |
| the person's login shell (`$SHELL -i -l -c`) to import their environment                                                                                             | `loginEnvironment.ts`; on a host `$SHELL -lc 'env -0'` (then `/bin/sh -lc`)              | the person's | the environment being read _is_ their shell's: their PATH for their own tools (git, gh, the Agent CLIs). The printer is Electron (`ELECTRON_RUN_AS_NODE`), not a node                                                                                              |
| a terminal's shell (`terminal.shell`; empty, the default: the login shell)                                                                                           | `terminal/tmux.ts`                                                                       | the person's | the person's interactive shell in their terminals is theirs; Agents do not run in it                                                                                                                                                                               |

### Bundled programs, by path

| what                                                                                                                   | where                                                                      |                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| tmux, the server and every client (node-pty, `tmux -C`, bounded commands)                                              | `terminal/tmuxClient.ts`, `ptyHost/`, `surfaces.ts`                        | bundled (`terminal/bundledTmux.ts`) / delivered, by absolute path                                                                                                                          |
| a pane's `pbcopy`, `pbpaste`, `xclip`, `xsel`, `wl-copy`, `wl-paste`                                                   | `clipboardShimScript`, among the pane tools (`main/terminal/paneTools.ts`) | the `devhub` command by path (`devhub clipboard --as`); on this Mac a real tool further down the PATH (macOS's `pbcopy`) is run instead (`docs/clipboard.md`)                              |
| `ssh`, every one an SSH Workspace runs (the master, commands, `-G`, `-O`, the terminals' `ssh -T`, the Tailscale hold) | `runtime/ssh.ts`, `sshClient.ts`                                           | bundled (`runtime/bundledSsh.ts`), by absolute path, with `SSH_PKCS11_HELPER`/`SSH_SK_HELPER` naming its own helpers; the person's `~/.ssh/config`, keys and agent are still what it reads |
| `rg`, the Editor's file list and grep                                                                                  | `editorHost/search.ts` through `Runtime.rgProgram()`                       | bundled (`runtime/bundledRg.ts`) / delivered, by absolute path; never the PATH's                                                                                                           |
| the `devhub` command                                                                                                   | the launcher (`cli/install.ts`), a host's shim (`terminal/launcher.ts`)    | bundled/delivered                                                                                                                                                                          |
| `devhub-exec-clean`, `devhub-footprint`, `devhub-input-source`, `devhub-whisper{,-server}`                             | `cleanSpawn.ts`, `taskManagerReading.ts`, `inputSourceHelper.ts`, `voice/` | bundled                                                                                                                                                                                    |

### The system's

| program                                                                                                                                                                                                                                                     | where                                                                                                                      | why                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `rm`, `mv`, `test`, `sleep`, `true` as argv; `cat`, `tail`, `wc`, `mkfifo`, `kill`, `mkdir`, `chmod`, `mktemp`, `stty`, `printf`, `head`, `ls`, `id`, `uname`, `tar`, `env -0`, `awk`, `sed`, `sort`, `find`, `stat`, `date`, `readlink` inside the scripts | `conversation.ts` (`sleep` as a placeholder CLI), the host scripts, the shim                                               | POSIX base utilities, on whichever machine the runtime is. A host's layout is not known, so they are named, not pathed; DevHub relies on their POSIX behaviour only (and handles the GNU/BSD/busybox differences in `stat`, `date`, `sleep 0.1`) |
| `ps`                                                                                                                                                                                                                                                        | `machineProcesses.ts` (an Agent pane's process tree, here or on a host), `terminalSession.ts`'s pane script (else `/proc`) | POSIX base utility                                                                                                                                                                                                                               |
| `/bin/ps`                                                                                                                                                                                                                                                   | `taskManagerReading.ts` (this Mac's Task Manager), `controlMaster.ts` (whether a pid is an ssh master)                     | macOS's own, by path                                                                                                                                                                                                                             |
| `lsof`                                                                                                                                                                                                                                                      | `terminalSession.ts` (Codex's open rollout files where there is no `/proc`)                                                | macOS base system (`/usr/sbin/lsof`); Linux reads `/proc`                                                                                                                                                                                        |
| `/usr/sbin/sysctl`, `/usr/bin/vm_stat`                                                                                                                                                                                                                      | `diagnostics/systemMemory.ts`                                                                                              | macOS's own memory readings                                                                                                                                                                                                                      |
| `/usr/bin/security`                                                                                                                                                                                                                                         | `secrets/secretStore.ts` (every read, write and probe of the store)                                                        | the macOS Keychain: DevHub's secret store on macOS, where `devhub://` references are kept (`devhub --tell secrets set`, `docs/secrets.md`)                                                                                                       |
| `/usr/bin/open -a DevHub.app`                                                                                                                                                                                                                               | `cli/install.ts`'s launch command                                                                                          | macOS's launcher, starting the app itself                                                                                                                                                                                                        |
| Electron's `shell.openExternal` / `openPath`                                                                                                                                                                                                                | links, files                                                                                                               | the system's handler for a URL or file, by design                                                                                                                                                                                                |

### The person's

| program                                                                                     | where                                                               | why                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git` (`runtimes.git`)                                                                      | `shell/git.ts`, `repositoryStatus.ts`                               | the person's repositories, config, hooks, signing and credential helpers                                                                                                                                               |
| `gh`                                                                                        | `shell/ghCli.ts`                                                    | the person's GitHub sign-in                                                                                                                                                                                            |
| `op` (`runtimes.op`)                                                                        | `secrets/sources/op.ts`                                             | the person's 1Password CLI: their 1Password accounts and its app integration, which authorizes it (`docs/secrets.md`, "1Password")                                                                                     |
| `go` (resolved on the place, `resolveProgram("go", PATH)`)                                  | `languageServers/golang.ts`                                         | builds a mason `pkg:golang` language server on the place it runs on (`language-servers.md`, "Language servers from mason-registry"): the person's Go, which a Go server's place has by definition; DevHub carries none |
| the Agent CLIs (`claude`, `codex`, a profile's `command`), their usage readers, MCP sign-in | `agentHosts.ts`, `hostCommand.ts`, `lineProcess.ts`, `mcpSignIn.ts` | the programs the person chose and keeps up to date; DevHub runs them by the path it resolved, on the API key too (`docs/claude-billing.md`). DevHub ships no Claude Code                                               |
| a picker's command source (`[[workspace_sources]] command`)                                 | `workspacePicker.ts`                                                | the person's own command, by their configuration                                                                                                                                                                       |

## Node on a host

Which build a host is given is asked of the host, at install
(`runtime/nodeBuild.ts`). `HOST_LIBC_PROBE` runs `getconf
GNU_LIBC_VERSION` (glibc answers `glibc 2.17`; musl's fails), then `ldd
--version` (musl's says `musl libc (x86_64)` / `Version 1.2.5`), then looks
for `/lib/ld-musl-*.so.1`; `getconf` comes first because a glibc system
with the `musl` package also has a musl loader. Then:

| host                                      | build                                                                                                                                                                                                                            | installed as         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| glibc ≥ 2.17, x64 (every version)         | unofficial-builds.nodejs.org's `linux-x64-glibc-217` (libstdc++ linked in; needs nothing but glibc 2.17), so nodejs.org's `linux-x64` is not carried                                                                             | `node/<v>-glibc-217` |
| glibc ≥ 2.28, arm64                       | nodejs.org `linux-arm64`                                                                                                                                                                                                         | `node/<v>`           |
| glibc 2.17–2.27, arm64                    | none: Node.js publishes no arm64 build for a glibc older than 2.28 (nodejs.org's needs `GLIBC_2.28`), so `nodeProgram` is unavailable, saying so                                                                                 | —                    |
| glibc < 2.17                              | none, unavailable                                                                                                                                                                                                                | —                    |
| musl ≥ 1.2.3 (Alpine 3.16+), x64 or arm64 | unofficial-builds `linux-<arch>-musl`, with Alpine 3.21's `libstdc++.so.6` and `libgcc_s.so.1` (x64), `libgcc_s.so.1` (arm64, whose libstdc++ is linked in) in its `lib/`; `environment` is `{ LD_LIBRARY_PATH: <install>/lib }` | `node/<v>-musl`      |
| musl < 1.2.3                              | none, unavailable: Node's musl build calls `pthread_getname_np`, added in musl 1.2.3                                                                                                                                             | —                    |

A home shared between hosts of different C libraries keeps one install of
each. The pre-install question (`bin/node --version`) is asked with the
same environment, and when an unpacked build does not answer, the
unavailable reason carries the loader's last line.

**The musl build and `LD_LIBRARY_PATH`.** A bare Alpine has neither
`libstdc++` nor `libgcc_s`, and an ELF's search path cannot be changed
without rewriting it (no `$ORIGIN` RUNPATH in Node.js's build), so the
library path is in `NodeProgram.environment`. Every child the extension
host starts inherits it: on Alpine they see Alpine 3.21's libstdc++
(gcc 14.2) ahead of the system's, which serves programs built against it
or older; a program built against a newer libstdc++ (Alpine 3.23's gcc 15)
could fail to relocate under it. 3.21 is pinned because it is past its
end of support (November 2026): its repository no longer changes, so the
pinned URLs stay.

What was checked, in each distribution's own userland, with
`scripts/node-permission-probe.mjs`: the glibc-217 build starts on Debian 10 and
12, Ubuntu 18.04 and CentOS 7; the musl one, with its `lib/`, on Alpine 3.16,
3.21 and 3.22, and not on 3.12 and 3.13 (`pthread_getname_np: symbol not
found`); every one that starts gives the same answers to the probe, which
`extensions.md`, "Permissions, capabilities, the broker", rests on. On arm64
nodejs.org's starts with Debian 10's glibc and not Ubuntu 18.04's, and the musl
one on Alpine 3.21 and not 3.13; the probe was not run there. `ci.yml`'s
`baseline-cpu` starts every build on a runner of its architecture, and probes the
glibc ones.

`check_baseline_cpu.py --disasm` cannot hold Node, built by DevHub or not:
its runtime-dispatched SIMD paths are AVX by design (138,429 AVX
instructions in nodejs.org's x64 build, all behind V8's, simdutf's and
OpenSSL's runtime CPU checks), so it is held to the start check alone, as every
upstream tool is. A binary linked
against musl is started with `--musl-root <alpine root>` (qemu `-L`, its
`lib/` as `LD_LIBRARY_PATH`); without one it fails the check rather than
being passed unstarted.

## What is not DevHub's to fix here

- **The Agent CLIs' own interpreter.** Claude Code installed with `npm i -g`
  is a node script (`#!/usr/bin/env node`): it runs the machine's node, which
  DevHub cannot replace. Its native build (`claude install`, under
  `~/.local/bin/claude`) needs none. Codex is a native binary.
- **Codex's shell.** Codex runs its commands in the person's login shell, and
  reads no `CLAUDE_CODE_SHELL`; DevHub sets nothing for it.
- **What runs in a terminal** is the person's, and so is what it starts.
