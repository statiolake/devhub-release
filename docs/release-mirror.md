# The public mirror

DevHub is developed in a private repository and published in a public one,
its mirror, named after it with `-release` appended. The mirror holds the
same tree, byte for byte: nothing in it is patched, filtered or generated
for publication, so what is built from either is the same and a difference
cannot break the mirror silently. Neither repository's name is written in
the tree.

## What runs where

- **The development repository** runs one workflow,
  `.github/workflows/release-mirror.yml`: it publishes `main` to the mirror.
  Every other workflow's jobs are gated to the mirror (`docs/ci.md`).
- **The mirror** runs CI, the nightly build and the tools release
  (`ci.yml`, `nightly.yml`, `tools.yml`), on public runners. Releases (the
  nightly app, `tools-<toolsVersion>`) are published there.

The mirror stands on its own: its workflows use only its own `GITHUB_TOKEN`
and its own releases, and nothing in them reaches the development
repository. A snapshot that arrives is checked by CI, and built and published
by the nightly, from the mirror's tree alone:

1. the snapshot's push starts CI; the nightly starts on its schedule;
2. each calls `tools.yml` first: when `tools-<toolsVersion>` (the snapshot's
   `product.json`) is not published on the mirror, it is built on the three
   runners and published, immutable, on that commit; when it is, this is a
   check of seconds;
3. the jobs that fetch the bundled binaries need it, so they download the
   mirror's own `tools-<toolsVersion>` (`fetch-binaries.mjs` looks on the
   checkout's own repository, and a `-release` one has no mirror of its own),
   and the nightly packages and publishes the app.

A `toolsVersion` bump therefore needs nothing done by hand: the first run
that sees it builds the release. No tag is pushed to the mirror.

Each workflow tells the two apart by one rule: the repository it runs in
(`github.repository`) ends in `-release` or not. The mirror's name is
derived from the development repository's, never written.

## The snapshot

`release-mirror.yml` runs on every push to `main`, every day at 00:00 JST,
and by hand. It:

1. fails at once, saying so, when either secret, `DEVHUB_RELEASE_DEPLOY_KEY`
   or `DEVHUB_RELEASE_DENYLIST`, is not set;
2. scans every file of `main`'s tree with gitleaks (a pinned release,
   checked by sha256), with `.gitleaks.toml`: gitleaks' own rules, and an
   allowlist of exact test values that only look like secrets. Anything
   found fails the run, redacted in its log, and nothing is pushed;
3. checks the same tree, every file's contents, every path and every
   symbolic link's target, ignoring case, against the denylist: identifiers
   that must never be published (usernames, machine names and the like),
   from the secret `DEVHUB_RELEASE_DENYLIST`, one fixed string per line. The
   list is not in the tree, which would publish what it protects. Each entry
   is masked in the log, and a hit is reported by its file and line numbers
   (a path by its line in the sorted listing), never by what matched. Any hit
   fails the run, and nothing is pushed: the fix is on `main`;
4. fetches the mirror's `main` and, when its tree differs from this `main`'s
   tree, adds one commit on top of it whose tree is exactly this `main`'s
   (`git commit-tree`), titled `Snapshot of <date in JST>`, by
   the repository owner under their GitHub noreply address
   (`<id>+<owner>@users.noreply.github.com`). The development repository's history, authors and
   messages are not copied. The push is never forced. It goes over SSH
   with the deploy key in `DEVHUB_RELEASE_DEPLOY_KEY`, written to a file only
   the runner's user can read and removed at the end whatever happens, to
   github.com known only by GitHub's published host keys (pinned in the
   workflow; an unknown or changed host key is refused). A push with a deploy
   key, unlike one with `GITHUB_TOKEN`, starts the mirror's workflows.

A run whose tree the mirror already has does nothing. A mirror with no
`main` fails the run: a snapshot always goes on top of the mirror's own
history, which is seeded first.

## What the owner sets up

Each step is one command, run once. `<owner>/<repo>` is the development
repository and `<owner>/<repo>-release` its mirror.

- **The deploy key**: an SSH key pair whose public half may write the mirror
  and nothing else, and whose private half is the development repository's
  Actions secret `DEVHUB_RELEASE_DEPLOY_KEY`. It does not expire. The secret
  is set on the day publishing starts; until then every run fails at its
  first step.

  ```sh
  ssh-keygen -t ed25519 -N "" -C devhub-release-sync -f ./sync_key
  gh repo deploy-key add ./sync_key.pub -R <owner>/<repo>-release --allow-write -t devhub-sync
  gh secret set DEVHUB_RELEASE_DEPLOY_KEY -R <owner>/<repo> < ./sync_key    # on the day publishing starts
  rm ./sync_key ./sync_key.pub
  ```

- **The denylist**, the Actions secret `DEVHUB_RELEASE_DENYLIST`: one
  identifier per line that must never appear in the published tree, matched
  as a fixed string, ignoring case. `gh` prompts for the value; paste the
  entries, one per line:

  ```sh
  gh secret set DEVHUB_RELEASE_DENYLIST -R <owner>/<repo>
  ```

  It is required: a run without it, or with only blank lines, fails. The
  account name the mirror is published under is in the tree on purpose (it
  is DevHub's public home, `product.json`'s `homepage`), so listing it fails
  every run. To change the list, set the secret again; it is never shown.

- **The mirror's default branch is `main`**, holding at least one commit
  before the first run.
- **Actions enabled on the mirror**, with "Read and write permissions" for
  `GITHUB_TOKEN` (the nightly and tools workflows publish releases with it).
- **Immutable releases on the mirror** (the repository's settings,
  "Immutable releases"; or the organization's). A release's bytes are not
  pinned in the tree; what keeps them from changing is that the release is
  immutable. `tools.yml` checks it after publishing, and on every run that
  finds the release, and `nightly.yml` after publishing; each fails, saying
  so, while GitHub does not report the release `immutable`. A tools release
  published before the setting was on is not immutable: delete it, and the
  next run publishes it again.

  An immutable release's tag can never be moved or reused, so each nightly
  is a release of its own, tagged `nightly-<date in JST>` (`-2`, `-3`, ...
  for another build that day), and none is replaced or deleted. Each new
  nightly is marked the repository's latest release (the tools releases are
  prereleases, never latest), and its asset is always named
  `DevHub-darwin-arm64.zip`, so one link always serves the newest nightly:

  ```text
  https://github.com/<owner>/<repo>-release/releases/latest/download/DevHub-darwin-arm64.zip
  ```

## Building without the release

`apps/desktop/scripts/fetch-binaries.mjs` reads the repository from `git
remote get-url origin` and looks there, then on its mirror, then on
DevHub's public home (`product.json`'s `homepage`, a fixed fact). A clone of
the development repository, where no workflow publishes tools releases,
finds the mirror's unless the development repository still holds one of that
tag from before. It looks for every platform's tools before building anything.
When only this machine's are missing (as between a `toolsVersion` bump and
the mirror's run that publishes it), it says why for each place and builds
them from source (`scripts/build_tools.py`). Those bytes are no published
release's: the build says so, `out/host-tools/manifest.json` records it,
and `scripts/package-nightly.py` refuses to package it. Another architecture's
tools cannot be built here (there is no cross-build), and the app carries
both Linux hosts' tools, so a build that finds no release for one of them
ends at once, saying what to do.
