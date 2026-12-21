# Drops: what a page does with what is dragged onto it

The owner: 「ドラッグの挙動について、ページごとにそれぞれハンドリングできる
ようにしてほしい」. Files dragged from the OS (Finder, Explorer, any app that
hands over files) and rows dragged from DevHub's file tree are taken by the
page they are let go on, each page its own way, through one mechanism.

## One router, one declaration per page

- **The router** (`shell/pageDrops/router.ts`, installed once by the
  window's document, `ShellDocument`) hears every drag of paths anywhere in
  the document — a drag whose types carry `Files` (the OS's) or
  `application/x-devhub-tree-path` (a tree row, `TREE_ROW_TYPE`) — and
  hands it to the page under the pointer. Other drags (a pane's handle, a
  Sidebar row, text) are not its business.
- **The page** is the element marked with its key (`dropPageProps`): each
  pane's page (`PageApp`), a side page's card. Its key is the one its status
  items and its page notices are under (`StatusPage`). Anywhere else (the
  Sidebar, the title bar) takes nothing: the pointer says the drop is
  refused there, and Chromium never navigates to the file.
- **The declaration** (`shell/pageDrops/registry.ts`): a page declares how
  it takes a drop under its key — `usePageDrop(drop)` in a component, as
  `usePageNotices` is, or `declarePageDrop(key, drop)` for what holds its
  page's key itself (the Editor's windows). A declaration is

  ```ts
  interface PageDrop {
    over(drag: PageDrag): DropLanding | undefined; // where and how it lands, or refused
    left?(): void; // the drag left: a mark of its own goes
    take(drop: PageDropped): Promise<void>; // carry it out; a rejection is said
  }
  ```

  `over` is asked at every `dragover`, before any path can be read (the
  browser gives only the types then), with the element under the pointer,
  where it comes from (`os` or `tree`) and whether the platform's copy
  modifier is held (`copiesOnDrop`: Option on the Mac, Control on Windows
  and Linux). It answers the effect (`copy`, `move`) and the element the
  drop mark outlines, or no element when the page marks the place itself
  (the file tree's folder). `take` gets the entries let go — each path
  (this machine's for the OS's, read once by the router with
  `webUtils.getPathForFile`; the Workspace machine's for a tree row),
  whether it is a folder, and the OS's `File`.

- **A page that declares nothing** takes a drop as every page does
  (`insertDrop`): the paths, as they are, typed into the page's input.

## The page's input

The input is found at the drop, in this order: the input under the
pointer, the one with the keys, else the first shown input the page
registered. An input is a text field of the browser's (`input`, `textarea`,
`contenteditable`; typed into as a person types, so its `input` is heard and
undo keeps it), or one registered with `useDropInput` / `registerDropInput`
— a terminal (`ControlTerminalSurface`: pasted as a terminal pastes) and a
composer (`MessageBox`: typed into its field, and it can attach pictures).
An input says how it takes paths (`droppedText`, `model/droppedPaths.ts`):

| Input        | Text                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A terminal   | each path one POSIX shell word (the app's one quoting rule, `shellQuote`), bare when nothing in it is the shell's, a space after the last |
| A text field | the paths as they are, a space between                                                                                                    |

## Each page

| Page                                                                                                              | What a drop does                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **An Agent** (its terminal, or its conversation)                                                                  | Files from the OS: the quick pick asks 「そのままのパスを挿入」 or 「ワークツリーにコピーして挿入」 (and, in a composer when every file is a picture it can send, 「画像として添付」), then that goes into the Agent's input. Rows of the file tree are the Workspace's already: their paths go in as they are, unasked (`pageDrops/agentDrop.ts`, `main/shell/droppedFiles.ts`). |
| **The Orchestrator** (a task's composer: an instruction, or an answer to its escalation)                          | As on an Agent's page: the same quick pick, the copy made in the Workspace of the task whose composer takes the drop (`DropInput.workspaceId`; none open on this Mac: the copy row is there, unavailable, saying why), and pictures attached are placed in the words as a paste is (`docs/orchestrator.md`, "Pictures with the person's words").                                  |
| **A terminal**                                                                                                    | The paths as they are, shell-quoted (the default).                                                                                                                                                                                                                                                                                                                                |
| **An Editor window**                                                                                              | Opens the files as they are, in place (`docs/editor.md`, "Files dropped on the Editor").                                                                                                                                                                                                                                                                                          |
| **The file tree**                                                                                                 | Moves rows into the folder under the pointer, copies with the copy modifier; copies files from the OS (`docs/editor.md`, the tree).                                                                                                                                                                                                                                               |
| **Any other page** (a browser's toolbar, the group chat, an extension's page drawn by DevHub, a side page's card) | The paths as they are, into the input under the pointer or with the keys (the default). A page with no input refuses the drag.                                                                                                                                                                                                                                                    |
| **A live web page** (a browser tab's `<webview>`, an extension's frame)                                           | Its own, as on the web: the drag never reaches the window's document, so a site's upload takes the file. A file the page does not take would navigate the tab to it; the tab's navigation guard refuses `file:` (`main/browser/workspaceBrowser.ts`, `whereTo`) except inside a local folder's own profile.                                                                       |

### The copy into the worktree

「ワークツリーにコピーして挿入」 copies each file (or folder) into the Agent's
Workspace folder, under **`.devhub/dropped/`** (`DROPPED_FILES`, beside
the Workspace's settings and an Agent's `.devhub/downloads/`), and types the
copies' **absolute** paths — what the Agent's tools read wherever its
working directory is. The copy is the file tree's own (`EditorHost.copyDropped`
→ `EditorFiles.treeOp`, `transfer` from outside the root): never over a
file; a name already there gets a free one (`a copy.png`), and the page's
notice says which were renamed. What could not be copied is said with why,
and the rest still go in. The copies stay out of git, as the downloads do:
the Workspace's `.devhub/` carries its own `.gitignore`
(`model/devhubFolder.ts`, written once when DevHub first writes there,
never over one that is there) that ignores everything in it, itself
included, but the repository's settings file
(`.devhub/editor-settings.toml`).

A Workspace on another machine (SSH, Tailscale) has no road for this Mac's
files: the row is listed, unavailable, with the reason
(`このワークスペースは <host> にあるため、この Mac のファイルはコピーできません`).

## The mark, and what could not be done

- **The drop mark** (`.page-drop-mark`, `pageDrops/pageDrops.css`) is the
  one drop mark's look (`--selection-focused` with an accent edge,
  `docs/design-language.md`, "Dragging a pane"), over the element `over`
  named: the input a path is typed into, the Editor window a file opens in.
  The file tree marks its folder with its own rows' drop state.
- **Never swallowed.** A drop that could not be done — no input on the
  page, a Workspace elsewhere, a copy that failed, a handler that threw —
  is said as the page's notice (`docs/page-notices.md`), under one key
  (`page-drop`), which the person may put away: the last drop's word
  replaces the one before. A handler throws a `DropRefusal` for words the
  person should read; anything else is a bug, said as
  「ドロップしたものを受け取れませんでした」, its own words logged (never on
  the band).

## Trust

A drop adds no road of its own to open, load or run a file. The Editor's
open is the road every open from outside takes (`openOutside`, as
`:e /abs/path`); the Editor has no trust gate on reading a file as text, and
the drop neither adds one nor goes around one. The copy is the file tree's.
Nothing dropped is executed or loaded as a page: a `file:` load stays the
one grant of the browser's trusted folders (`main/shell/fileInBrowser.ts`),
and the owner's rule that a local file is not opened by a link unless its
folder is trusted (`main/shell/outsideLinks.ts`) is untouched.

## Known edges

- A file let go on a live web page that does not take it would navigate the
  tab to `file:`; the tab's guard refuses it (`pageNavigable`: `never`)
  without saying so, as it refuses any `file:` navigation.
- The copies' paths are absolute on this Mac: an Agent that runs in a
  container whose mount puts the worktree at another path reads them there.
- The phone's page (`docs/web-ui.md`) has the same router: a browser's
  `File` carries no path, so a drop there is said to have none.
