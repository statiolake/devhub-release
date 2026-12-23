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
_program_ is not run. The guard test `src/main/bundledBinaries.test.ts`
scans the runtime sources for every literal program in an `argv`, a `file`, a
`spawn`/`execFile`, an array that starts a `-c`, and a script's `#!`, and fails
on one that is not on its list with a reason; it also fails on any
`/usr/bin/env` lookup, on a script that starts `sh`, `bash`, `node`, `tmux`,
`rg`, `ssh`, `python`, `perl` or `ruby` by name, and on a `?? "ssh"`-style
default that would fall back to the PATH's ssh.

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

The versions in brackets are the ones `apps/desktop/product.json` pins.

| binary                                                                                                                                                                                                                 | here (this Mac)                                                                                                                                                                                                                                                                                                | on an SSH host                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron 44.12.2 (its Node, 24.23.0, runs main and every utility process: process host, pty host, conversation engine; and the login-environment printer and `Runtime.nodeProgram()` here as `ELECTRON_RUN_AS_NODE=1`) | the app                                                                                                                                                                                                                                                                                                        | —                                                                                                                                                                                                                          |
| Node (`nodeVersion`; the extension host on a host or in a container, `Runtime.nodeProgram()`)                                                                                                                          | — (Electron's, above)                                                                                                                                                                                                                                                                                          | delivered from `out/host-tools`, `~/.devhub-server/node/<v>[-glibc-217\|-musl]/bin/node`: the build the host's C library runs (`-glibc-217` on every x64 glibc host), chosen there (see [Node on a host](#node-on-a-host)) |
| bash (`bashVersion`)                                                                                                                                                                                                   | `out/bash`: DevHub's own build (`scripts/build_bash.py`); macOS links libSystem only, signed by packaging                                                                                                                                                                                                      | delivered from `out/host-tools`, `~/.devhub-server/bash/<v>` (static, musl)                                                                                                                                                |
| tmux (`tmuxVersion`: a release and the upstream fixes in `scripts/tmux-patches/`)                                                                                                                                      | `out/tmux`: DevHub's own build (`scripts/build_tmux.py`); macOS links libSystem only, signed by packaging                                                                                                                                                                                                      | delivered from `out/host-tools`, `~/.devhub-server/tmux/<v>` (static, musl)                                                                                                                                                |
| OpenSSH (`opensshVersion`), the client (every ssh an SSH Workspace runs, `runtime/ssh.ts`), with LibreSSL 4.4.1 and zlib 1.4 linked in                                                                                 | `out/openssh/bin/ssh` and `out/openssh/libexec/ssh-pkcs11-helper`: DevHub's own build (`scripts/build_openssh.py`); macOS links the OS's libraries only (Kerberos from its framework), Linux glibc and the OS's MIT Kerberos (`libgssapi_krb5.so.2`) dynamically; signed by packaging; `runtime/bundledSsh.ts` | — (never sent to a host: a host's sshd is the host's)                                                                                                                                                                      |
| ripgrep (`rgVersion`; the Editor's search, `main/editorHost/search.ts`)                                                                                                                                                | `out/rg/rg`: ripgrep's own release (Apple Silicon build), signed by packaging; `Runtime.rgProgram()`, `runtime/bundledRg.ts`                                                                                                                                                                                   | delivered from `out/host-tools`, `~/.devhub-server/rg/<v>/rg` (ripgrep's static musl build)                                                                                                                                |
| the `devhub` command (Go)                                                                                                                                                                                              | `out/cli/<os>-<arch>/devhub`, exec'd by the launcher                                                                                                                                                                                                                                                           | delivered, `~/.devhub-server/devhub/<digest>`                                                                                                                                                                              |
| libghostty-vt                                                                                                                                                                                                          | `out/vt/ghostty-vt.wasm`                                                                                                                                                                                                                                                                                       | —                                                                                                                                                                                                                          |
| node-pty                                                                                                                                                                                                               | its N-API prebuild in `node_modules`                                                                                                                                                                                                                                                                           | —                                                                                                                                                                                                                          |
| Claude Code of the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`, pinned in `apps/desktop/package.json`)                                                                                                          | its platform package in `node_modules`, `@anthropic-ai/claude-agent-sdk-<os>-<arch>/claude` (darwin-arm64 in the app; darwin-x64, linux-x64 where built there), resolved by the SDK itself                                                                                                                     | — (the SDK backend is this Mac's only)                                                                                                                                                                                     |
| helpers                                                                                                                                                                                                                | `out/native/devhub-exec-clean`, `devhub-footprint`, `devhub-input-source` (C, built by `build:native`)                                                                                                                                                                                                         | —                                                                                                                                                                                                                          |
| speech recogniser (whisper.cpp v1.9.4, ~9 MB)                                                                                                                                                                          | `Resources/whisper/devhub-whisper{,-server}`; its model is **not** bundled — see below                                                                                                                                                                                                                         | —                                                                                                                                                                                                                          |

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
runtime, for this Mac or for an SSH host — with one deliberate exception,
the speech model, below.

- **Built by DevHub, with the app.** tmux and bash have no good upstream
  distribution: DevHub needs a static, musl-linked tmux with its own
  terminfo database, and a static bash with every upstream patch.
  `scripts/build_tools.py` builds them, and the OpenSSH client (below), one
  tarball per tool and target (darwin-arm64, linux-x64, linux-arm64), and
  every build of the app runs it (`build:binaries`, `fetch-binaries.mjs`): the
  tools are built in the same run as the app that bundles them, on CI and
  on a developer's machine alike. There is no tools release, nothing is
  downloaded for them, and no repository is asked: a build is made from its
  own tree alone (`docs/release-mirror.md`).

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
  Actions cache, per target, under `build_tools.py --print-key TARGET` (the
  keys of that target's tools and the baseline check they passed, `tools.yml`).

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
    built natively there, and handed to the jobs that build the app
    (`docs/ci.md`); a macOS runner has no Docker. Each being its runner's own
    target, OpenSSH is built for all three: that is the check that it still
    compiles on Linux and starts on an old CPU.

  When Docker is needed and missing, or its daemon does not answer, or the
  image cannot run on this machine, the build ends, saying which and what
  to install. A first build takes a few minutes per target natively, and
  longer emulated; every later one with the same keys, none.

  What makes a build short:
  - **Everything at once.** Every target not in the cache is built at the
    same time (this machine's natively, each Linux one in its own
    container), and within a target its tools are built at the same
    time: most of a tool's build is configure, which runs one small program
    after another on one CPU. Each `make` gets its share of the CPUs.
    The build takes as long as its slowest tool, not the sum of nine.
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
    which targets came from the cache, which tools are being built, what
    each step of each took (below), and for a failure the target, the tool,
    its log and the log's last lines. A failure does not stop the others: what they built
    stays in the cache, and the next run builds only what failed.
  - **Downloads do not hold it up.** bash's 21 files (its release and a file
    per patch) are fetched six at a time, a server that says nothing for a
    minute is asked again, and a file already there is only checked against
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

  Where the time of a build went is in its output. OpenSSH's, on a busy Linux
  machine with `make -j2` and no kept answers:

  ```
  linux-x64: a program starts in 0.9 ms here, and one linked just now in 1.0 ms the first time. ...
  linux-x64: openssh built in 2m42s
      openssh         download 0.0s, prepare 0.0s, check 0.8s, pack 2.9s
      zlib 1.4        unpack 0.1s, configure 0.7s, compile 2.3s, install 0.1s
      libressl 4.4.1  unpack 0.4s, configure 8.6s, compile 1m06s, install 0.2s
      openssh 10.6p2  unpack 0.2s, configure 57s, compile 23s
  ```

  For a target built in a container, the time its image took is a line of its
  own, and what starting a program costs in there is in the target's log
  (`tools-work/logs/<target>.log`). Each tool's log has the same table at its
  end, a failed build's too, and says when a configure took kept answers
  ("configure's answers from ..."). When it is the configures that are slow,
  compare the first line's figures: thousands of starts of the one, a few of
  the other.

  The app build checks each tool's version against `product.json` and its
  sha256 before unpacking anything.

- **OpenSSH, built by DevHub, for this machine only.** The tools build
  also holds the OpenSSH client (`scripts/build_openssh.py`),
  and every ssh `SshRuntime` starts is that one, by its path
  (`runtime/bundledSsh.ts`, given to each runtime by `registry.ts`); a
  build without it has SSH Workspaces that fail, saying so, and never look
  for an ssh on the PATH. Before its first use in a run, DevHub asks it
  `-V` and refuses one that is not `OpenSSH_<opensshVersion>`
  (`runtime/sshClient.ts`). It is linked against LibreSSL and zlib
  statically (both pinned and checksummed with OpenSSH's source), and
  against the OS's Kerberos for GSSAPI (Linux: `libgssapi_krb5.so.2`, so a
  distribution's own `GSSAPIAuthentication yes` is an option it knows), and
  against the C library dynamically: glibc on Linux, not musl like tmux,
  because it runs on the desktop, where an LDAP/sssd user's home is found
  through NSS and a PKCS#11 provider is `dlopen`ed. The Linux build may need
  a glibc no newer than `GLIBC_CEILING` (`scripts/build_openssh.py`: the tools
  runners' and the build container's own); it cannot be held to Electron's 2.25
  floor without an older build root, and is for development and CI on Linux,
  DevHub's own platform being macOS. What changes for the person, and why, is in
  `docs/remote-ssh.md` ("DevHub's own ssh").
- **A tools change** is a change to a recipe: a new pin, a patch, a build
  option. Nothing else is bumped. The next build of the app anywhere builds
  that tool again, and the control directories' stamp (`bundledSshBuild`,
  OpenSSH's own key; `docs/remote-ssh.md`) tells the new ssh from the old.
- **ripgrep, from upstream.** ripgrep publishes exactly what DevHub needs
  (a static musl build for each Linux architecture and one for Apple
  Silicon, with checksums), so it is pinned from its own release
  (`rgVersion`, `rgDownloadUrls`, `rgDownloadSha256` in `product.json`) and
  downloaded by `build:binaries`, with retries
  (`scripts/download.mjs`). Its archive puts the binary at the top
  (`toolBinaryPath("rg")` is `rg`, not `bin/rg`). The Editor's search runs
  this one and nothing on the PATH: if a build has none, the search says so
  (`bundledRgMissing`) instead of looking further.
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
- **Node, from upstream, for the hosts only.** Pinned like ripgrep
  (`nodeVersion`, `nodeDownloadUrls`, `nodeDownloadSha256`), one build per
  C library and architecture, keyed by Node.js's own name for it:
  `linux-arm64` from nodejs.org, `linux-x64-glibc-217`, `linux-x64-musl`
  and `linux-arm64-musl` from unofficial-builds.nodejs.org. On x64 glibc
  only the glibc-217 build is carried, not nodejs.org's `linux-x64`: it ran
  on every x64 glibc host tested (2.17 to 2.36), links libstdc++ in, and
  leaves out 58 MB.
  The glibc builds are carried in `out/host-tools` as published; a musl
  build is Node.js's tarball with the C++ runtime it links appended under
  its `lib/`, taken from Alpine 3.21's own packages (`nodeMuslLibraries`:
  each `.apk` pinned by URL and sha256, and the file in it), composed by
  `fetch-binaries.mjs` (its own digest goes in the manifest). The app grows
  by about 247 MB for Node: linux-x64 64 (glibc-217) + 63 (musl) MB,
  linux-arm64 58 + 62 MB, still gzip, since a host's `tar` may not read xz. Nothing is
  unpacked for this Mac: here DevHub's Node is Electron's, run as Node.
- **The Agent SDK's Claude Code.** The Claude Agent SDK ships the Claude
  Code it drives as an optional dependency per platform
  (`@anthropic-ai/claude-agent-sdk-darwin-arm64`, `-darwin-x64`,
  `-linux-x64`, `-linux-arm64`, and `-musl` builds), and finds it itself
  from its own directory (it would take `pathToClaudeCodeExecutable` only
  to run another). pnpm installs the one for the machine it runs on;
  packaging (`scripts/package-nightly.py`, `claude_sdk_executable`) copies
  that platform's package next to the SDK in `Resources/app/node_modules`,
  and fails the build when it is not installed. The smoke test's layout
  check requires it (`check_app_layout`). It is not the person's `claude`: it is
  the version the SDK is
  built against, it is DevHub's to carry like every other binary, and the
  SDK backend works whether or how the person installed Claude Code. It is
  large (about 370 MB on disk for linux-x64 at 0.3.326); the person's `claude` stays
  what the CLI backend runs. The SDK backend's bridge itself runs on DevHub's
  Electron as Node (`ELECTRON_RUN_AS_NODE=1`, set by a `/bin/sh` bootstrap
  for that one process; `docs/claude-billing.md`).
- **Built with the app.** The `devhub` command (Go, `cli/`) is cross-compiled
  by every app build (`build:devhub-cli`) and is not one of these tools. It
  talks to the app it came with over the app's socket, and its version on a
  host is that build's digest, so it is part of the build, not a separately
  versioned tool. Building it from source for all three
  platforms takes seconds and needs nothing outside the repository. The
  libghostty-vt module, the native helpers and the speech recogniser's
  programs are built with the app.

### The one exception: the speech model

Voice input (`docs/agent-gui.md`, "Voice input") reads a Whisper model of
466 MiB (`ggml-small.bin`; 547 MiB for `large-v3-turbo`), which would be half
the app. It is the one thing DevHub downloads while it runs,
and it is held to the same rules as everything above:

- **Only on an explicit opt-in.** Voice input is off by default
  (`[voice] enabled = false`). Turning it on — Settings ▸ 一般 ▸ 音声入力,
  or the first press of the composer's microphone — first shows what would
  be downloaded: the model, its size, the host (`huggingface.co`), where it is
  kept, and that it runs on the Mac afterwards with no audio leaving it.
  Nothing is fetched unless the person chooses ダウンロード; キャンセル leaves voice
  input off. A model already on disk is not downloaded again.
- **Pinned.** `product.json` holds each model's URL and hash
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
  `~/Library/Application Support/DevHub/editor/devhub/whisper/`. Turning voice
  input off offers to delete the models; Settings deletes one on request,
  asking first.

It is fetched by main with Electron's `net.fetch`
(`src/main/voice/modelDownload.ts`, `voiceSetup.ts`); the recogniser itself
still has no network code (`-DWHISPER_CURL=OFF`). For working on DevHub, a
model beside the programs — `scripts/build_whisper.py --model NAME` into
`dist/whisper`, or the directory `DEVHUB_WHISPER_DIR` names — is used
instead, and nothing is downloaded; packaging never bundles one.

### The second exception: an extension the person named

Installing an extension (`docs/extensions.md`, "Packaging, versions,
updates") downloads while DevHub runs: `gh release download <tag> -R
owner/repo -p devhub-extension.tgz`, with the person's own `gh` and GitHub
sign-in, for a repository and a tag they wrote in `[extensions."owner/repo"]`.
It is held to the rules above where they apply: nothing is fetched until the
person names it and presses Install or Update in Settings ▸ 拡張機能
(DevHub's start fetches nothing); only an immutable release is taken, and the asset must match
its release attestation (`gh release verify-asset`); the asset is hashed and the sha256 locked
(`<userData>/extensions/lock.json`), and bytes that differ for a locked tag are
refused; it is unpacked in Node, never by `tar` on this Mac, refusing any path
that leaves the extension's directory and any link. It is JavaScript the person
pinned, run under Node's permission flags and the broker, not a binary DevHub
carries, so the table below does not list it. `bundledBinaries.test.ts` names
the exception: `main/extensions/install.ts` is the only place that fetches a
release. The update check (`gh api repos/<owner>/<repo>/releases`) downloads
nothing. No extension is bundled: every one is installed this way.

### The third exception: a language server package the person named

A server whose settings name a mason-registry `package`
(`docs/language-servers.md`, "Language servers from mason-registry") is downloaded while DevHub runs, on this machine, and
delivered to its place (`~/.devhub-server/language-servers/<sha256>/`),
which never reaches the internet. Held to the rules above where they apply:
nothing is fetched until the person names the package; the registry is
mason-registry's latest release, its asset checked against
the sha256 its release's `checksums.txt` states and kept, so DevHub works
offline from it; each artifact's sha256 is
locked at the first install (`<userData>/devhub/language-servers/lock.json`)
and a changed one refused; archives are unpacked in Node, never by `tar` or
`unzip` on this Mac. npm for an npm package is the one inside the Node
DevHub delivers (`out/host-tools`), run on Electron as Node, never the
person's. A `pkg:pypi` package runs on DevHub's own Python:
python-build-standalone's
CPython, pinned per target by sha256 in `main/languageServers/fetch.ts`,
downloaded here only when such a package is named and delivered to the
place by digest (`~/.devhub-server/python/<sha256>/`); pip is the one
inside it, run here, wheels only. The person's Python is never run by name.
A `pkg:golang` package is built on its place with that place's own `go`
(DevHub carries no Go), resolved like git under the place's
login PATH and run by that path. The program is the person's
choice, as a configured server's is ("the person's programs").
`bundledBinaries.test.ts` names the exception: `main/languageServers/fetch.ts`
is the only place that names a release download.

`product.json` pins every upstream asset the app build downloads (DevHub's Python
for a pypi package, downloaded at run time, is pinned in
`main/languageServers/fetch.ts` instead): `<tool>Version`, and per
`<os>-<arch>` its URL (`<tool>DownloadUrls`) and sha256
(`<tool>DownloadSha256`) for `rg` and `node` (Linux only). DevHub's own tools
are built, not downloaded (above), and `product.json` states the
`tmuxVersion`, `bashVersion` and `opensshVersion` they must be
(`opensshVersion` is also what the app expects `ssh -V` to say). One step,
`build:binaries` (`apps/desktop/scripts/fetch-binaries.mjs`), runs
`build_tools.py` and downloads the rest into `~/.cache/devhub/downloads`,
checks each upstream one against its pin, and
lays out:

```
out/tmux, out/bash, out/rg       this machine's, unpacked (darwin-arm64 in the app)
out/openssh                       this machine's ssh: bin/ssh, libexec/ssh-pkcs11-helper, licenses/
out/host-tools/linux-x64/         tmux, bash, rg, node: one .tar.gz each, as built or published
out/host-tools/linux-arm64/       the same
out/host-tools/manifest.json      the tools' key; per tool: version, binary path; per platform: file, sha256, directory
```

A warm cache builds without a network. `runtime/toolDelivery.ts`
(`BundledArchiveDelivery`) sends a host the tarball for its architecture
from `out/host-tools`, after checking it against the manifest
(`docs/remote-ssh.md`).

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
| `/usr/bin/security`                                                                                                                                                                                                                                         | `secrets/secretStore.ts` (every read, write and probe of the store, run by main)                                           | the macOS Keychain: DevHub's secret store on macOS, where `devhub://` references are kept (`devhub --tell secrets set`, `docs/secrets.md`)                                                                                                       |
| `/usr/bin/open -a DevHub.app`                                                                                                                                                                                                                               | `cli/install.ts`'s launch command                                                                                          | macOS's launcher, starting the app itself                                                                                                                                                                                                        |
| Electron's `shell.openExternal` / `openPath`                                                                                                                                                                                                                | links, files                                                                                                               | the system's handler for a URL or file, by design                                                                                                                                                                                                |

### The person's

| program                                                                                     | where                                                               | why                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git` (`runtimes.git`)                                                                      | `shell/git.ts`, `repositoryStatus.ts`                               | the person's repositories, config, hooks, signing and credential helpers                                                                                                                                               |
| `gh`                                                                                        | `shell/ghCli.ts`                                                    | the person's GitHub sign-in                                                                                                                                                                                            |
| `op` (`runtimes.op`)                                                                        | `secrets/sources/op.ts`                                             | the person's 1Password CLI: their 1Password accounts and its app integration, which authorizes it (`docs/secrets.md`, "1Password")                                                                                     |
| `go` (resolved on the place, `resolveProgram("go", PATH)`)                                  | `languageServers/golang.ts`                                         | builds a mason `pkg:golang` language server on the place it runs on (`language-servers.md`, "Language servers from mason-registry"): the person's Go, which a Go server's place has by definition; DevHub carries none |
| the Agent CLIs (`claude`, `codex`, a profile's `command`), their usage readers, MCP sign-in | `agentHosts.ts`, `hostCommand.ts`, `lineProcess.ts`, `mcpSignIn.ts` | the programs the person chose and keeps up to date; DevHub runs them by the path it resolved. A Claude Agent on its Agent SDK backend runs the SDK's bundled Claude Code instead (above)                               |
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
| glibc ≥ 2.17, x64 (every version)         | unofficial-builds `linux-x64-glibc-217` (libstdc++ linked in; needs nothing but glibc 2.17)                                                                                                                                      | `node/<v>-glibc-217` |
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

What was checked (Node 24.22.3; the probe is
`scripts/node-permission-probe.mjs`, the tarball piped into each
userland's own `tar` (busybox on Alpine, GNU tar 1.26 on CentOS 7) as the
install does, in a chroot of the distribution's image, except on Alpine
3.12/3.13, where the musl build was started from an unpacked directory;
the baseline start under `qemu-x86_64 -cpu qemu64` inside each userland):

| build                                                                            | Debian 10 (glibc 2.28) | Debian 12 (2.36) | Ubuntu 18.04 (2.27)     | CentOS 7 (2.17)                                                                   | Alpine 3.12 / 3.13 (musl 1.1.24 / 1.2.2) | Alpine 3.16 / 3.21 / 3.22 (musl 1.2.3 / 1.2.5) | baseline CPU                                 |
| -------------------------------------------------------------------------------- | ---------------------- | ---------------- | ----------------------- | --------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------- | -------------------------------------------- |
| nodejs.org `linux-x64` (not carried: the glibc-217 row below serves these hosts) | starts, probe          | starts, probe    | `GLIBC_2.28' not found` | `CXXABI_1.3.11' not found`, then `CXXABI_1.3.8`, `GLIBCXX_3.4.21`, `GLIBC_2.28` … | no glibc loader                          | no glibc loader                                | starts on `qemu64` (Debian 10)               |
| `linux-x64-glibc-217`                                                            | starts, probe          | starts, probe    | starts, probe           | starts, probe                                                                     | no glibc loader                          | no glibc loader                                | starts on `qemu64` (CentOS 7, Ubuntu 18.04)  |
| `linux-x64-musl` + `lib/`                                                        | no musl loader         | no musl loader   | no musl loader          | no musl loader                                                                    | `pthread_getname_np: symbol not found`   | starts, probe                                  | starts on `qemu64` (Alpine 3.16, 3.21, 3.22) |
| `linux-x64-musl`, no `LD_LIBRARY_PATH`                                           | —                      | —                | —                       | —                                                                                 | —                                        | `Error loading shared library libstdc++.so.6`  | —                                            |

Every "probe" printed the same answers (the delivered Nodes agree with
each other and with `extensions.md` "Permissions"; only paths in
messages differ). arm64, under `qemu-aarch64 -cpu cortex-a53` with each
root as `-L`: nodejs.org `linux-arm64` starts with Debian 10's glibc and
not Ubuntu 18.04's (`GLIBC_2.28' not found`); `linux-arm64-musl` with
its `lib/` starts on Alpine 3.21's musl and not 3.13's
(`pthread_getname_np`). The probe could not run there (it starts children,
which qemu-user cannot without binfmt here). `ci.yml`'s `baseline-cpu`
starts every build on a runner of its architecture, the musl ones in a
pinned Alpine 3.21 minirootfs (`check_baseline_cpu.py --musl-root`), and
probes the glibc ones.

`check_baseline_cpu.py --disasm` cannot hold Node, built by DevHub or not:
its runtime-dispatched SIMD paths are AVX by design (138,429 AVX
instructions in nodejs.org's x64 build, all behind V8's, simdutf's and
OpenSSL's runtime CPU checks), so every build is held to the start check
(`qemu64`, `cortex-a53`), as every upstream tool is. A binary linked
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

## Checked

`scripts/package_nightly_test.py` (the SDK's Claude Code for this platform
resolves from the installed SDK), `src/main/agent/conversation/claude/sdkBridge.realSdk.test.ts`
(the SDK spawns its own platform package's `claude`),
`src/main/bundledBinaries.test.ts` (the guard, which also fails on a runtime
source that names a download URL), `runtime/toolDelivery.test.ts` (the
bundle a host is given, and this build's `out/host-tools` against
`product.json`), `runtime/bundledBash.test.ts`
(the bundled bash is the pinned version and is what a local Claude Agent
gets), `runtime/nodeBuild.test.ts` (each host's C library, as real hosts printed it,
and the build it is given), `runtime/nodeProgram.test.ts` (the local runtime's Node is Electron as
Node; `scripts/node-permission-probe.mjs` under it and under the delivered
Node says what `extensions.md` "Permissions" records), the Node block
of `ssh.test.ts` (the delivered Node installed on a fake host, and run; fake
hosts reporting glibc 2.17, musl and too-old C libraries get their build, its
`LD_LIBRARY_PATH`, or nothing and the reason; this build's glibc-217 Node
installed for a host reporting glibc 2.17, and run; an x64 glibc host of any version gets it),
`runtime/sshClient.test.ts` (the ssh a runtime runs is the one it was
given, never one first on the PATH; the `-V` check; the helpers' environment
on every spawn; the sweep), `runtime/realSshd.test.ts` (the bundled ssh
against a real sshd, `docs/remote-ssh.md`), `scripts/build_openssh_test.py`,
`runtime/bundledRg.test.ts` (the same for ripgrep and the Editor's
search; `editorHost/search.test.ts` runs the delivered one on the local runtime
and a fake host, and fails over to nothing on the PATH), `runtime/agentShell.test.ts` and the host install in `ssh.test.ts`; the
smoke test (`scripts/smoke_packaged_app.py`) requires `out/bash/bin/bash` in
the packaged layout and runs it with an empty environment, and so for
`out/rg/rg`, and for `out/openssh/bin/ssh` (`-V`, with its helper required), requires every
host tool for both Linux architectures in `out/host-tools` and matching its
manifest, and requires
`out/tmux/bin/tmux`, runs it, and checks that the app's tmux server is that
binary and that a pane's `tmux` runs it. `scripts/check_baseline_cpu.py`
starts every Linux binary on a baseline CPU (`tools.yml` for tmux, bash and
OpenSSH,
`ci.yml`'s `baseline-cpu` for everything in `out/host-tools`).
