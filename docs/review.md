# The レビュー tab: reviewing an Agent's changes beside it

The right area beside a full Agent (`model/sideArea.ts`) has a third tab,
Review, next to Terminal and Browser (statiolake/project-items#90). It shows
the Workspace's changes as a diff, takes the person's comments on them, and
sends them to the Agent beside it as the master's words. No editor plugin,
no review-relay server: the Agent is told, it does not have to look.

## What it shows

- **The changed files** of the Workspace's folder, against a base the
  person picks: ブランチ (the merge base of `HEAD` with `origin/HEAD`, every
  change the branch makes, committed or not), 未コミット (`HEAD`) or 指定,
  a revision written in the toolbar: `X` (from `X`) or `X...` (from the
  merge base of `X` and `HEAD`, incremental-diff's `--merge-base X`).
  Revisions written before are offered again, and 履歴から消す forgets one.
  The right side is always the work tree, the files the Agent edits, so a
  range `X..Y` is refused rather than drawn as something it is not.
  Untracked files are listed too.
  ブランチ's base is where DevHub starts a branch (`git.ts` `baseRef`):
  `origin/HEAD`; in a repository with no `origin`, the branch checked out
  in its main worktree (in that worktree itself, the merge base is `HEAD`,
  so ブランチ shows what 未コミット does); and before the first commit
  (a fresh `git init`), ブランチ and 未コミット both start from the empty
  tree, every file added (the toolbar says コミットなし). A repository whose
  `origin` has never been told its HEAD is not guessed at: git's sentence
  is shown (`git remote set-head origin --auto` sets it), as is every
  failure — its words, never its wire — and the file open in the tab says
  差分の基準なし rather than 変更なし, nothing pretended.
- **The list beside the file**, or above it when the tab is narrower than
  640px (the side area's own width, about 460px): there a column of names
  would leave neither the names nor the lines room. A name that does not
  fit is shortened in its middle (`middleSplit`): its folders give way, the
  file's own name stays. Buttons and labels are one line each; a row of
  them that does not fit wraps as a whole.
- **As folders or as paths** (ツリーで表示 / 一覧で表示, `t`): a folder with
  only one folder in it is one row (`src/main`). Each file has its status
  (追加, 変更, 削除, 名前変更 with the old path on hover, コピー, 種別変更).
- **One file**, every line of it, with its change drawn in place (added and
  deleted lines on their own ground, both line numbers). A file with no
  change is drawn as it is, so any file can be read and asked about.
- **The comments** on it, under the line they end on: pending or sent.

## Viewed, and what changed since

vscode-incremental-diff's incremental review, in the tab:

- **確認済み** (`Space`, or the box before the file in the list): the file
  is marked viewed. A folder's box marks every file under it. 確認して次へ
  (`v`) marks the file and opens the next one still to view. The toolbar
  counts them (確認済み 3/10) and the tab's name carries the number still
  to view.
- **A snapshot** is kept of the file as it was when it was marked: a blob
  written with `git hash-object -w`, kept from `git gc` by a ref of the
  folder's own, `refs/devhub-review/<id>`, pointing at a tree of every
  snapshot (`git update-ref -d` it to forget them all at once).
- **Changed since viewed**: when the file is no longer its snapshot, its
  box shows `•` and it is to view again. It opens with only what changed
  since (the snapshot against now); `s` (確認後の変更だけ) switches to all
  of its changes and back, for every file. Showing all of them, the lines
  changed since are marked `•` in the column before the numbers. A file
  whose content comes back to the snapshot is viewed again; one that leaves
  the diff keeps its mark for when it returns.
- **未確認のみ** (`u`) lists only the files still to view. **確認済みを消去**
  (`X`, asked first) forgets every mark of the diff shown.

Marks are kept per diff (ブランチ, 未コミット, each revision) in
`review.json`, with the comments. A snapshot that git no longer has (its ref
deleted by hand and the blob pruned) is said, with "mark it viewed again".

## Refreshing

While the tab is on screen it follows the folder: a change to a file (a
watch of the folder on this Mac; on an SSH host, which has no watch to give,
a poll at the host's cadence) or to `HEAD` (a commit, a checkout) reads the
diff again half a second after the last one. Nothing is redrawn when
nothing changed. 再読込 (`r`) reads it at once.

Git runs on the Workspace's machine (`runtimeById`), with the git DevHub
resolved there (`git.ts`), so an SSH Workspace reviews the same way.
The diff is read again whenever the tab is shown, as the files change
(Refreshing, below), and on 再読込 or `r`.

## File links

A file link in an Agent's conversation, and a `devhub:file` link followed
beside one of the Workspace's Agents, open in this tab at that line, not
in the Editor. **エディタで開く** (`e`) takes the line on to the
Workspace's Editor: the エディタ tab where the レビュー tab is (beside the same Agent, or in the Workspace's own view), at that line
(`docs/editor.md`, "Opening a file from outside"). A link to a file outside
the Agent's Workspace, and `devhub <file>` from a terminal, open in the
Editor too.

## Sending

GitHub's two ways, chosen in the toolbar (レビューにまとめる / 単発で送る)
and both on every composer:

- **単発で送る**: the comment goes to the Agent at once.
- **レビューに追加**: it is kept pending, with the others; **レビューを送信**
  (`S`) sends them as one message with an overall comment.
- **質問** (`?`): a question about the chosen lines, of any file, changed
  or not; always sent at once, and the Agent is told to answer rather than
  change code.

A message is the master's (`memberMessages.ts`: `reviewCommentMessage`,
`reviewSubmittedMessage`; the texts `review_comment`, `review_submitted`,
`review_question` in `[orchestrator.texts]`), each comment with its
`path:line` range, the lines quoted as a diff, and what was said. It is
queued like every injected text (`queueInjection`, confirmed), so it wakes
an idle Agent as its next turn and waits for a busy one's turn to end.
The recipient is the Agent beside the area; with none (the area is not
beside one of this Workspace's Agents) sending is refused and nothing is
recorded as sent.

Comments are kept per folder and machine in `<userData>/review.json`;
a file that cannot be read is moved aside and said at startup.

## Keys

`Cmd+Q Cmd+R` goes to the tab from a full Agent (showing the area), and
from the tab back to the Agent, as `Cmd+Q Cmd+J` does with ターミナル.

Everything is on the keyboard; the tab takes the keys when the area has
them. In the file: `j`/`k` or the arrows move the line, with Shift (or
`J`/`K`) they grow the range; `PageUp`/`PageDown`; `n`/`p` the next and
previous file, `]`/`[` the next and previous change; `c` comment, `?`
question, `e` open in the editor, `r` read again, `S` submit, `Escape`
drops the range; `Space` viewed, `v` viewed and next, `s` changes since
viewed or all, `u` only those to view, `t` tree or paths, `X` clear the
marks. The mouse selects text in the diff to copy (the numbers are left
out); a click without a selection moves the line, Shift+click grows it. In a composer `Cmd+Enter` sends the way the mode says,
`Cmd+Shift+Enter` the other way, `Escape` leaves. The file list is a list
box: arrows, `Space` viewed (a folder: its files), `Enter` into the file.
Tab walks the toolbar.

## Relation to review-relay and incremental-diff

The Neovim plugins (vscode-review-relay, vscode-incremental-diff,
review-relay-ui.devhub) are the master's, run in a Neovim he starts in a
terminal; DevHub no longer hosts one (`docs/editor.md`). This tab shares neither their storage nor their servers: its comments are sent
to the Agent rather than kept for it to poll, and its diff is read with
git directly. The viewed marks are this tab's own too (`review.json`, the
snapshots under `refs/devhub-review/`), not incremental-diff's
`.git/incremental-diff/state.json`: the two key a review differently (a
`git diff` argument list there, a scope here), and sharing a file two
writers change would need its server's protocol.

What incremental-diff has that the tab leaves out, and why:

- **Split layout** (two sides by side): the right area is a third of the
  window; one column, the change drawn in place, is what fits it.
- **Multi-file diff editor** (Open All / Unreviewed / Changes Since
  Review): the tab is one file at a time with `n`/`p` and `v`; 未確認のみ
  is the list those commands open.
- **File history** (`:IncDiffHistory`): a commit's change to a file is not
  a change the Agent beside the area made for review; the editor's plugin
  has it.
- **Ranges whose right side is a commit or the index** (`X..Y`, `--cached`):
  see 指定 above.
- **Settings** (`autoRefresh`, `refreshDelay`, `openChangesSinceReview`,
  `viewMode`): following is always on while the tab is shown, and `s` and
  `t` are remembered per folder instead.
