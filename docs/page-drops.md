# Drops: what a page does with what is dragged onto it

A page says what it does with what is dragged onto it, in one table with an
entry for each kind of thing: **files** (dragged from the OS — Finder,
Explorer, any app that hands over files — or rows of DevHub's file tree) and
**a page** of DevHub itself (an Agent, a terminal, …). One mechanism asks it,
draws the answer and carries it out.

## One router, one table per page

- **The router** (`shell/pageDrops/router.ts`, installed once by the
  window's document, `ShellDocument`) hears every drag of files anywhere in
  the document — a drag whose types carry `Files` (the OS's) or
  `application/x-devhub-tree-path` (a tree row, `TREE_ROW_TYPE`) — and
  hands it to the page under the pointer; and a page's
  (`application/x-devhub-page`, `DRAGGED_PAGE_TYPE`), whose identity is kept
  beside the drag (`carryPage`), because a drag's data cannot be read before
  it is let go. Text dragged is not its business.
- **The page** is the element marked with its key (`dropPageProps`): each
  pane's page (`PageApp`), and the card an extension's page has over a status
  item (`StatusPageCard`). Its key is the one its status
  items and its page notices are under (`StatusPage`). Anywhere else (the
  Sidebar, the title bar) takes nothing: the pointer says files are
  refused there, and Chromium never navigates to the file.
- **The table** (`shell/pageDrops/registry.ts`): a page declares it
  under its key — `usePageDrop(table)` in a component, as `usePageNotices`
  is, or `declarePageDrop(key, table)` for what holds its page's key itself
  (the Editor's windows):

  ```ts
  interface PageDrop {
    files?: Taking<FilesDrag, FilesDropped>; // not named: as every page does (`insertFiles`)
    page?: Taking<PageOver, PageOver>; // not named: no page is taken
  }

  interface Taking<Over, Dropped> {
    over(drag: Over): DropLanding | DropRefused | undefined; // asked while dragging
    left?(): void; // the drag left: a mark of its own goes
    take(drop: Dropped): Promise<void>; // carry it out; a rejection is said
  }
  ```

  `over` is asked at every move, with the element under the pointer. It
  answers one of three: where it lands (`DropLanding`: the effect, `copy`
  or `move`; the element the drop mark outlines, or none when the page
  marks the place itself, as the file tree does; and, for a page, the words
  said beside the pointer), that it is refused and why (`DropRefused`: said
  beside the pointer while it is dragged, and letting go does nothing), or
  nothing: not taken there.

  Of files, it is told where they come from (`os` or `tree`) and whether
  the platform's copy modifier is held (`copiesOnDrop`: Option on the Mac,
  Control on Windows and Linux); no path can be read yet (the browser gives
  only the types then). `take` gets the entries let go — each path (this
  machine's for the OS's, read once by the router with
  `webUtils.getPathForFile`; the Workspace machine's for a tree row),
  whether it is a folder, and the OS's `File`.

- **A page that names no `files`** takes them as every page does
  (`insertFiles`): the paths, as they are, typed into the page's input.

## The page's input

The input is found at the drop, in this order: the input under the
pointer, the one with the keys, else the first shown input the page
registered. An input is a text field of the browser's (`input`, `textarea`,
`contenteditable`; typed into as a person types, so its `input` is heard and
undo keeps it), or one registered with `useDropInput` / `registerDropInput`
— a terminal (`TerminalController`: pasted as a terminal pastes) and a
composer (`MessageBox`: typed into its field, and it can attach pictures).
An input says how it takes paths (`droppedText`, `model/droppedPaths.ts`):

| Input        | Text                                                                                                                                                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A terminal   | each path one POSIX shell word (the app's one quoting rule, `readableShellWord`), bare when nothing in it is the shell's, a control character other than a new line spelled (`$(printf '…')`), never typed, a space after the last |
| A text field | the paths as they are, a space between                                                                                                                                                                                             |

## Each page, with files

| Page                                                                                                                               | What a drop does                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **An Agent** (its conversation; a `custom` Agent's terminal)                                                                       | Files from the OS: the quick pick asks 「そのままのパスを挿入」 or 「ワークツリーにコピーして挿入」 (and, in a composer when every file is a picture it can send, 「画像として添付」), then that goes into the Agent's input. Rows of the file tree are the Workspace's already: their paths go in as they are, unasked (`pageDrops/agentDrop.ts`, `main/shell/droppedFiles.ts`). |
| **The Orchestrator** (a task's composer: an instruction, or an answer to its escalation)                                           | As on an Agent's page: the same quick pick, the copy made in the Workspace of the task whose composer takes the drop (`DropInput.workspaceId`; none open on this Mac: the copy row is there, unavailable, saying why), and pictures attached are placed in the words as a paste is (`docs/orchestrator.md`, "Pictures with the person's words").                                  |
| **A terminal**                                                                                                                     | The paths as they are, shell-quoted (the default).                                                                                                                                                                                                                                                                                                                                |
| **An Editor window**                                                                                                               | Opens the files as they are, in place, or beside it near one of its sides (`docs/editor.md`, "Files dropped on the Editor").                                                                                                                                                                                                                                                      |
| **The file tree**                                                                                                                  | Moves rows into the folder under the pointer, copies with the copy modifier; copies files from the OS (`docs/editor.md`, the tree).                                                                                                                                                                                                                                               |
| **Any other page** (a browser's toolbar, the group chat, an extension's page drawn by DevHub, in its pane or a status item's card) | The paths as they are, into the input under the pointer or with the keys (the default). A page with no input refuses the drag.                                                                                                                                                                                                                                                    |
| **A live web page** (a browser tab's, an extension's frame)                                                                        | Its own, as on the web: the drag never reaches the window's document, so a site's upload takes the file. A file the page does not take would navigate the tab to it: refused, as any `file:` is outside a local folder's own profile (`main/browser/workspaceBrowser.ts`, `whereTo`), without saying so.                                                                          |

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
(`main/shell/devhubFolder.ts`, written once when DevHub first writes there,
never over one that is there) that ignores everything in it, itself
included, but the repository's settings file
(`.devhub/editor-settings.toml`). A `.devhub` that is a link out of the
Workspace is written nothing through: the copy is refused, saying which link.

A Workspace on another machine (SSH, Tailscale) has no road for this Mac's
files: the row is listed, unavailable, with the reason
(`このワークスペースは <host> にあるため、このマシンのファイルはコピーできません`).

## Each page, with a page of DevHub

What is dragged is a pane by its handle's grip, a tab out of the strip, or
an Agent's row of the Sidebar (`DraggedPage.by`); a tab stands for the one
page it shows, and for none with several panes.

| Page                                 | What is taken                                           | What a drop does with Shift                                                             |
| ------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **An Agent**                         | another Agent                                           | The two become a group (`docs/group-chat.md`, "Making a group of Agents")               |
| **The group chat**                   | an Agent                                                | It joins the group                                                                      |
| **An Editor window** that shows text | another such window of its Workspace, on another buffer | Shows the dragged window's buffer at its cursors, and that window closes (`moveBuffer`) |
| **Any other page**                   | nothing                                                 | As without Shift                                                                        |

- **Shift offers it to the page** (`offersToPage`). Without it a drag is the
  layout's everywhere, whatever the page takes; with it the page under the
  pointer is asked, anywhere on it (`PageOver` has the pointer, for a page
  with more than one place), and what it answers is what happens. It may be
  pressed and let go of at any time before the drop. While it is not held, the
  words name what it would do (「Shift を押している間: …」).
- **A pane and a tab** are the layout's drag (`shell/pane/usePaneDrag.ts`),
  which asks the page (`pageOver`, `letGoOnPage`). Where the page answers
  nothing under Shift, the drag is the layout's there too; where it refuses,
  letting go there does nothing.
- **A row** is the browser's drag, heard by the router. It has no place in the
  layout: without Shift, letting go on a page does nothing. Between rows it
  reorders, as ever.
- The phone's page has no groups, so there an Agent's page takes none.
- A page may need main to say whether it takes one (the group's members):
  it answers with a refusal that says so, and asks to be asked `again` once
  it knows, so what is said beside the pointer changes with the pointer at
  rest.

## The mark, and what could not be done

- **The drop mark** (`.drop-mark`, `pageDrops/dragPicture.ts`) is the
  one there is (`--selection-focused` with an accent edge,
  `docs/design-language.md`, "Dragging a pane"), over the element `over`
  named: the input a path is typed into, the Editor window a file opens in.
  The file tree marks its folder with its own rows' drop state.
- **The words** beside the pointer (`.drag-words`, the same module) say what
  letting go does, or why it does nothing. A drag of files says none: words
  are a float of the window's, a float turns every live browser page into a
  still (`shell/window/floats.ts`), and a site must still be able to take
  the file.
- **Never swallowed.** A drop that could not be done — no input on the
  page, a Workspace elsewhere, a copy that failed, a handler that threw —
  is said as the page's notice (`docs/page-notices.md`), under one key
  (`page-drop`), which the person may put away: the last drop's word
  replaces the one before. A handler throws a `Refusal` (or, with a title and
  a detail, what `operationFailed` makes) for words the person should read;
  anything else is a bug, said as
  「ドロップしたものを受け取れませんでした」, its own words logged (never on
  the band).

## Trust

A drop adds no road of its own to open, load or run a file. The Editor's
open is the road every open from outside takes (`openOutside`, as
`:e /abs/path`); the Editor has no trust gate on reading a file as text, and
the drop neither adds one nor goes around one. The copy is the file tree's.
Nothing dropped is executed or loaded as a page: a `file:` load stays the
one grant of the browser's trusted folders (`main/shell/fileInBrowser.ts`),
and the rule that a local file is not opened by a link unless its
folder is trusted (`model/outsideLinks.ts`) is untouched.

## Known edges

- The copies' paths are absolute on this Mac: an Agent that runs in a
  container whose mount puts the worktree at another path reads them there.
- The phone's page (`docs/web-ui.md`) has the same router: a browser's
  `File` carries no path, so a drop there is said to have none.
