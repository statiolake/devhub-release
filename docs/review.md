# レビュー: the Review extension

Reviewing an Agent's changes beside it is an extension,
**`statiolake/review-relay`** (its `devhub/` front-end; the core, the
standalone viewer and the VS Code extension are released from the same
tag). DevHub has no Review of its own and bundles none: the レビュー tab
that was built in (`shell/side/ReviewTab.tsx`, `main/review/*`,
`model/review.ts`) was removed when the extension did everything it did
(RV4, [`editor-tasks.md`](editor-tasks.md)). How the extension is made,
and what it takes from the API, is
[`editor-extensions.md`](editor-extensions.md), "The Review extension".

## Installing it

The person's settings name it at a release, as every extension
([`editor-extensions.md`](editor-extensions.md), "Settings"):

```toml
# ~/.config/devhub/settings.toml
[extensions."statiolake/review-relay"]
version = "v0.7.0"   # a release tag of statiolake/review-relay; there is no "latest"
```

DevHub downloads that release's `devhub-extension.tgz` with the person's
`gh`, locks its sha256, and asks the capabilities question once per
version. Its release must be one written for this DevHub's extension API
(`apiVersion`); another is refused at install with what to do.

## What it is in DevHub

- **A side page**, レビュー, among the right area's tabs (ターミナル,
  ブラウザ, エディタ and the extensions' pages,
  [`window-and-pages.md`](window-and-pages.md)): the Workspace's changes as a
  diff, viewed marks and changed since viewed, and the person's comments,
  sent to the Agent beside the area. What it draws in its page is the
  extension's (its own frame); its README says what it shows and its keys.
- **差分を開く** (`d`), a task entry (`command.task`): on the Orchestrator
  screen's task popover, and in the command line beside a task's Agent, for a
  task with an open Workspace. It shows that Workspace's page with the
  Review side page (`pages.show`), beside the task's Agent.
- **Its command**, `show_page:statiolake/review-relay`, has no default
  key: the person binds it, as the old tab's `Cmd+Q Cmd+R` was bound:

  ```toml
  [[keybindings]]
  keys = "<D-q><D-r>"
  in = ["global"]
  command = "show_page:statiolake/review-relay"
  ```

  `show_review` went with the built-in tab; a binding that names it is
  refused, saying the command above.
- **File links** in an Agent's conversation and `devhub:file` links
  beside one of the Workspace's Agents go to the extension when it takes
  them (`links.handleFile`), else to the Editor.

## Its texts

The messages it sends are the extension's settings, not DevHub's
`[orchestrator.texts]`: `review_comment`, `review_submitted` and
`review_question`, under the extension's name in `editor-settings.toml`
(person-scoped):

```toml
# ~/.config/devhub/editor-settings.toml
[review]
review_comment = "マスターより: レビューコメント ({ROOT}):\n{COMMENT}\nこれに沿って直してください。"
```

The extension sends the text as written, so a `マスターより: ` the person
wants is part of it (its defaults have one). The three names in
`[orchestrator.texts]` are refused (`invalid_orchestrator_text`), saying
where they went.

## From the Review tab

The built-in tab kept each folder's review in `<userData>/review.json`,
and its viewed marks' snapshots under `refs/devhub-review/<id>` in the
folder's repository. DevHub converts them once, at its first start without
the tab (`main/extensions/reviewMigration.ts`), before any extension part
reads its storage:

- **Each folder's review** (on this Mac or an SSH host) becomes the
  extension's state in its Workspace storage
  (`<userData>/extensions/storage/statiolake__review-relay.json`, the key
  `review`, `ReviewState` version 1): the scope and its revision, the
  revisions written (at most ten), tree or paths, 確認後の変更だけ,
  未確認のみ, the send mode, and every comment, pending or sent.
- **Its viewed marks**, per diff, are handed to the extension in the same
  storage (the key `devhub-import`: `{ version: 1, ref, diffs: [{ scope,
  marks: { path: blob | "-" } }] }`). The extension's `machine` part,
  when it starts on that Workspace, gives each diff's marks to its core's
  import, which copies each snapshot's content out of git, and then empties
  `diffs`. A path whose blob git no longer has is skipped and logged; a
  diff its core refuses (a revision that no longer resolves) is dropped
  and logged.
- **The ref goes once the marks are in**: with `diffs` empty, DevHub
  deletes `refs/devhub-review/<id>` on the folder's machine
  (`git update-ref -d`) and the key. It is level-triggered: tried when the
  extension writes the key and at each start, so a host out of reach is
  done later.
- **`review.json` is deleted** once every entry is written. Each entry
  leaves it as it is written, so a write that fails keeps that entry alone,
  converted again at the next start; an import still pending is never
  written over.
- **What is dropped is said**, in the log with what it was, and in one
  notice at startup: an entry, comment or mark that does not read; and
  an entry for a folder the extension already keeps its own review of (the
  newer, the person's since; its ref still goes). A file that is not JSON
  is moved aside (`review.json.unreadable-<ms>`) and said, as the tab did.
- **The tab shown** on a Workspace (`side_tab = "review"` in the state
  file) is read as the extension's page.

Nothing else reads the old shapes.
