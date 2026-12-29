# The public mirror

DevHub is developed in a private repository and published in a public one,
its mirror, named after it with `-release` appended. The mirror holds the
same tree, byte for byte: nothing in it is patched, filtered or generated
for publication, so what is built from either is the same and a difference
cannot break the mirror silently. Neither repository's name is written in
the tree.

## What runs where

- **The development repository** runs one workflow,
  `.github/workflows/release-mirror.yml`: once a day it publishes `main` to
  the mirror. It runs no CI and no CD: every other workflow's jobs are gated
  to the mirror (`docs/ci.md`). What CI runs can be run on a developer's
  machine (`scripts/test-local.sh`).
- **The mirror** runs CI and the nightly build (`ci.yml`, `nightly.yml`,
  both building the tools through `tools.yml`), on public runners. The one
  release, the nightly app, is published there.

Each repository stands on its own. The mirror's workflows use only its own
`GITHUB_TOKEN`, and nothing in them reaches the development repository; no
build, in either repository or on anyone's machine, asks which repository
it is in or fetches anything from the other one. The snapshot is the only
thing that crosses, from the development repository to the mirror. A
snapshot that arrives is checked by CI, and built and published by the
nightly, from the mirror's tree alone:

1. the snapshot's push starts CI, once a day; the nightly starts on its
   schedule three hours later, and again twelve hours after that when the
   first published nothing (`docs/ci.md`);
2. each builds DevHub's tools (tmux, bash, OpenSSH) first, in the same run
   (`tools.yml`; a target whose inputs are unchanged since an earlier run is
   taken from the Actions cache);
3. the jobs that build the app take those tools, and the nightly packages
   the app with them and publishes it.

The mirror's CI is a check, not a gate: the snapshot never waits for it.
When it is red, the fix is made on the development repository's `main` and
reaches the mirror with the next snapshot.

Each workflow tells the two repositories apart by one rule: the repository
it runs in (`github.repository`) ends in `-release` or not. The mirror's name
is derived from the development repository's, never written.

## The snapshot

`release-mirror.yml` runs every day at 00:00 JST, and by hand (of `main`,
whichever branch the run is started on); not on each
push to `main`, so the mirror gets, and runs its CI on, one snapshot a day.
It:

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
  Actions secret `DEVHUB_RELEASE_DEPLOY_KEY`. It does not expire. Until the
  secret is set, every run fails at its first step.

  ```sh
  ssh-keygen -t ed25519 -N "" -C devhub-release-sync -f ./sync_key
  gh repo deploy-key add ./sync_key.pub -R <owner>/<repo>-release --allow-write -t devhub-sync
  gh secret set DEVHUB_RELEASE_DEPLOY_KEY -R <owner>/<repo> < ./sync_key    # on the day publishing starts
  rm ./sync_key ./sync_key.pub
  ```

- **The denylist**, the Actions secret `DEVHUB_RELEASE_DENYLIST`: one
  identifier per line that must never appear in the published tree, matched
  as a fixed string, ignoring case. Give `gh` the list on its standard
  input: its interactive prompt takes a single line (Enter submits it), so
  a list pasted there keeps only its first entry.

  ```sh
  gh secret set DEVHUB_RELEASE_DENYLIST -R <owner>/<repo> <<'EOF'
  first-identifier
  second-identifier
  EOF
  ```

  or, on a Mac, with the list copied one entry per line:

  ```sh
  pbpaste | gh secret set DEVHUB_RELEASE_DENYLIST -R <owner>/<repo>
  ```

  It is required: a run without it, or with only blank lines, fails. The
  account name the mirror is published under is in the tree on purpose (it
  is DevHub's public home, `product.json`'s `homepage`), so listing it fails
  every run. To change the list, set the secret again; it is never shown.

- **The mirror's default branch is `main`**, holding at least one commit
  before the first run.
- **Actions enabled on the mirror**, with "Read and write permissions" for
  `GITHUB_TOKEN` (the nightly publishes its release with it).
- **Immutable releases on the mirror** (the repository's settings,
  "Immutable releases"; or the organization's). `nightly.yml` checks it
  after publishing and fails, saying so, while GitHub does not report the
  release `immutable`.

  An immutable release's tag can never be moved or reused, so each nightly
  is a release of its own, tagged `nightly-<date in JST>` (`-2`, `-3`, ...
  for another build that day), and none is replaced or deleted. Each new
  nightly is marked the repository's latest release, and its asset is always named
  `DevHub-darwin-arm64.zip`, so one link always serves the newest nightly:

  ```text
  https://github.com/<owner>/<repo>-release/releases/latest/download/DevHub-darwin-arm64.zip
  ```

## Building anywhere else

A build needs nothing from either repository's releases. The tools the app
bundles are built by `scripts/build_tools.py`, the same script on a
developer's machine as on the mirror's runners, and kept in the tools cache
(`~/.cache/devhub/tools`) under the key of their inputs
(`docs/bundled-binaries.md`). A clone of either repository builds the app
from its own tree.
