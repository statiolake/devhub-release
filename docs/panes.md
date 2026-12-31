# Panes: a Workspace's one layout

A Workspace's pages are **panes of its one layout tree**: its terminals, its
Agents, its browser ([browser.md](browser.md)), its Editor's windows
([editor.md](editor.md)), its file tree, its group chat and extensions' pages
(レビュー is the Review extension's, [review.md](review.md)). DevHub owns the
tree; what runs in a terminal is kept by a PTY server that has no say in where
anything is drawn ([terminal-mode.md](terminal-mode.md)). There is one strip of
tabs and one set of pane commands for every kind of page. Selecting the
Workspace shows its tree; nothing needs an Agent to show a page.

Why it is so: [decisions/layout.md](decisions/layout.md). What a pane, its edge,
its handle and a drag look like: [design-language.md](design-language.md), "Panes,
the gap, focus, the handle". How panes move: [pane-motion.md](pane-motion.md).
The keys: [keybindings.md](keybindings.md), "The prefix".

## The words

| Layer     | 日本語         | What it is                                                                                                                                   |
| --------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| workspace | ワークスペース | A folder on a machine, with its tabs.                                                                                                        |
| tab       | タブ           | One arrangement of panes.                                                                                                                    |
| pane      | ペーン         | A rectangle of a tab. It holds pages as a stack and shows the top one.                                                                       |
| page      | ページ         | What a pane shows: a terminal, an Agent, an Editor window, a browser view, an extension page, a group chat, a board, a file tree (its kind). |

- A page is **owned** (固有ページ: a terminal, an Agent, an Editor window): made
  for its pane, ended with it, never shown twice.
- Or it is **shared** (共有ページ: a browser tab, an extension's page, the group
  chat, a board): it lives in its Workspace, and panes show it. Closing its last
  pane leaves it alive, and the picker still lists it; closing the thing itself
  takes its panes.

## The tree

`model/layoutTree.ts`, pure: per Workspace, tabs (one on screen), each a split
tree of panes with weights, the pane with the keys and the zoomed pane if any.
It is in the app model, written with the state, and carried on the snapshot. A
layout that does not read is dropped: what was running comes back as a tab each
(`takeIn`), and the person is told once, with where the file is kept (`Mend`).

**The tree and the pages agree on every reading** (`main/pane/treeLayout.ts`): a
pane whose page is gone leaves, and an owned page the tree does not hold comes
in as a tab of its own. An Agent's pane is worked out from the Agents there are
instead (`seated`, `model/workspacePages.ts`): the arrangement kept is what was last arranged
(`AppModel.arrange`), and reading it leaves out the panes of Agents gone or
shown elsewhere and gives an Agent with no pane a tab of its own.

**A Workspace starts with nothing.** Opening a folder, making an empty Workspace
and closing its last pane start no terminal. It stays empty until the person, an
Agent or a file opened in it puts something there.

**A pane is named** by an id of its own, which it keeps whatever it shows and
wherever it goes ([domain.md](domain.md), "Pages and panes"); or by a selector: `focused`, `self` (the pane the asking `devhub` runs in), or where it
is in the tab on screen (`left`, `bottom-right`, `whole`, as `pane list` says it;
`t2/right` for another tab), read from the layout without its zoom.

**What the pointer does is a pane command**, so the keys, the `:` line and
`devhub --tell pane …` do the same (`model/paneCommands.ts`).

## Opening a page

**A new page is made one way**: the new-page picker (`--choose`;
[keybindings.md](keybindings.md), "Three ways to open"), a row for each thing a
kind can make (`PageKindPort.variants`), then the Workspace's pages a pane may
show again. Once something is typed the Workspace's files are in the list too,
beneath those rows: the Editor's file list, listed at the first letter and ranked
as there (`QuickPickRequestWire.files`), and one taken opens in an Editor window.

**Where a page goes** is the tree's one rule (`TreeLayout.show`): where it is
shown already, its rendering taken if that pane was a placeholder; else a new
pane right of the one with the keys, or a new tab when nothing is laid out. The
group chat takes a tab of its own instead (`ownTab`): it is a conversation of the
whole Workspace, not something opened beside the page at work. Every way of
showing one asks it (`PagesShown.showWorkspacePage`: `devhub <file>`, a link, an
extension's `editor.open` or `pages.show`, `show_terminal`, `show_browser`,
`show_editor`, `show_group`, `show_page:<owner/repo>`).

**A pane's page is never replaced.** A page mounted in a pane stays that pane's
page until the pane closes. Nothing puts another in its place: not a drop, an
open from another page, main, the CLI, an Agent, an extension or a language
server. The one operation that shows another page in a pane, `turnTo`
(`model/workspacePages.ts`), is refused for every kind but the browser's, whose
web tabs are in its strip (`inStrip`, `PAGE_KIND`). An Editor window showing another buffer is
that page's own doing (`docs/editor.md`, "Where a file opened from outside
goes"), and a page opened over it is not a replacement either: it stays mounted
under what covers it.

## A stack: a page over a pane's

A pane holds a stack of pages and shows the top one (`cover`,
`uncover`; the leaf's `coveredIds`). "Open over this pane" is one mechanism with
several entries:

- **Alt added to what opens** (the glance): a file link opens an Editor window
  over the pane it was pressed in, a web link a browser view. An Agent showing
  something by itself never opens over its own pane.
- **`devhub <file>` typed in one of DevHub's terminals** opens an Editor window
  over that terminal, whose program runs on under it, and the command waits in
  the foreground as an editor run there does, so `EDITOR=devhub` works for `git
commit` and for a terminal Agent's `$EDITOR`. The terminal is found by the
  command's controlling tty (`TreeLayout.holder`), and the wait ends when the
  window has left the tree (`main/pane/pageWaits.ts`;
  [devhub-cli.md](devhub-cli.md)). A bare `devhub` there opens an empty buffer
  the same way. A terminal in a container has a tty of another namespace, so
  there it opens the ordinary way.

- **Back is closing the top** (`pane close --top`, which `x` and the Editor's
  `:q` are): only what the pane shows ends, what it was opened over is shown
  again with the keys, and the pane goes with the last thing it holds. A page
  that ends by itself leaves the same way.
- **Closing the pane** (`pane close`) ends everything it holds, all or none. A
  window split from the top is an ordinary sibling and stays.
- **Detach** (`pane detach`): the top becomes a pane of its own to the right,
  with the keys. A command that waits on it keeps waiting: it waits for the
  page, wherever that is shown.

## One page, one live rendering

A shared page shown in several panes is drawn in one (`drawnElsewhere`,
`model/layoutRenderings.ts`). **Only the panes of the tab on screen compete**:
with one pane of the page there it is live, whichever tab drew it before, so
changing tab never shows a placeholder. With two or more, the one that took it
last draws it and each other is a placeholder; pressing or focusing one takes
it, and closing the live one gives it back to the most recent that remains.

**Each page is a region of its own, at its live pane** (`PageApp.tsx`,
`pageRegions`, `windowRegions`), mounted for as long as it lives, so a tab
change, a split, a zoom or a move never attaches again
([window-and-pages.md](window-and-pages.md), "Pages of Workspaces not shown
recently", has when it is discarded). The tree's own region
(`shell/pane/PaneApp.tsx`) draws only the tree's UI — its strip, its seams, the
placeholders, the mark on the pane with the keys — and paints nothing under its
panes. A browser view's region is the pane's, not a tab's (`regionKey`): its
strip and toolbar stay as it shows another web tab, and main lays the web page
over the slot it leaves empty.

## How a split is shared

Panes share by weights (`model/layoutShares.ts`), one rule for both placements
(`layOut` in cells, `layOutPixels` in pixels).

**A seam is a divider** (`PaneSeam.tsx`): the whole gap between two panes.
Dragging it says the sizes the pointer asks for (`previewLayout({ dividing })`),
laid by the rule that lays the committed tree, and letting go tells main the
sizes as they were drawn (`paneDivide`). The preview stays until the frame
main's own arrangement is drawn in (`previewUntil`), so no frame shows the size
from before the drag. Only the pointer ends a drag, never the window losing the
focus (`shell/window/pointerDrag.ts`). A double click evens the sizes out.

**A row is evened as panes come and go** (`cameIn`, `wentOut`; Vim's
'equalalways', in the split's direction only): the panes of the row share its
width evenly whenever one comes in or goes out, whatever brought it, a column its
heights. Nothing the other way changes.

- **A split inside the row counts as one**, and its own inside does not change. A
  bound pair laid along the row counts as the two panes it is seen as.
- **Open, then close: the sizes are as before.** Where the row was not even, each
  pane keeps the weight it had (`LayoutChild.had`, kept over a restart) and gets
  it back once every pane that came since is gone, in whatever order.
- **Sizes the person dragged are evened** by a pane that comes to stay. A drag,
  `pane resize` or an evening since the pane came, or one of the row's own panes
  closed, leaves nothing to give back.
- **A size asked for** (`pane split --size`, `:10split`) is taken from the pane it
  is beside and leaves the others as they were.
- **The least width** (`PANE_LEAST_WIDTH`): a split or an open to the left or
  right that would leave a pane of the row, or one inside it, narrower is stacked
  under its pane instead (`leavesRoom`). A pane moved is put where it was
  dropped, however narrow.
- **Swap and rotate** bring nothing in: the places keep their sizes.

**A fixed pane** (`pane fix`; Vim's 'winfixwidth' and 'winfixheight') keeps its
size whatever becomes of the others: made, closed, resized, the tab evened, the
window resized. Only a resize of the pane itself changes it. The size is the
pane's (`PaneFixed`, in CSS pixels: its width in a row, its height in a column); a
fixed child takes its size and the others share the rest by their weights
(`splitShares`). When the others would be left under the least width, the fixed
ones give way in proportion until they are not, and come back with the room; a
split whose children are all fixed, or that cannot give the others even that, is
shared by the weights alone. `pane resize` of a pane that is not fixed trades with
its siblings that are not, and is refused when every one is. Only a pane directly
in a split holds its size. Fixing and freeing move nothing.

## Closing

**A kind may refuse to end its page, and says why**: the Editor for the last
window on a modified buffer, a terminal for a program running in it
([window-and-pages.md](window-and-pages.md), "What runs in a terminal"), an Agent
for a turn in progress. `!` (`--force`) overrides. A close of several is all or
nothing and names every refuser. Asked on another's behalf (the CLI, an Agent, an
extension) the refusal is an error that gives the forced form; by the person's own
hand it is the question ([window-and-pages.md](window-and-pages.md), "A close asks
once, then acts"). Closing a Workspace ends its terminals and nothing else of the
machine's.

## A locked tab, bound panes

Each is one fact on a node of the tree, asked in one place by every operation
(`allowed`, `landingPane`, `unitOf` in `model/layoutTree.ts`), not by the callers.

**A locked tab** (`locked`): its panes and their arrangement do not change and it
is never closed or moved. No close, move, swap, rotate or detach, and no pane
moved in. What still moves: the keyboard, the shares, the zoom, every key inside a
page.

- **A refusal is answered where it was asked** (`LockedRefusal`): a key or a press
  gets no sentence, the tab's lock mark is emphasised for a moment; a typed command
  and the CLI get one sentence.
- **A pane the person asks for in it by their own hand** (`PaneCaller.own`) is
  refused before anything is asked: landing in another tab would surprise.
- **One asked for on another's behalf** (the leader's `term run`, the CLI, an
  extension, a page shown) is made in the nearest ordinary tab, beside its pane
  with the keys, or in a tab of its own when there is none (`landingPane`).
- **The person's press on a file link in it** opens over the pane (`orOver`), and
  that cannot be detached.

Its one use is the Orchestrator's row ([orchestrator.md](orchestrator.md), "The
screen: the board and the leader"): the first tab, [board | leader]
(`withLockedTab`). The leader's page shows whoever leads, and with nobody leading
it offers Start, so its pane stays through a change of leader.

**Bound panes** (`bound` on a split of exactly two; `pane split --bound`) are one
unit: closing either closes both, all or none, each page's refusal counted; move,
swap, rotate and a move to a tab take the pair as it is; a split asked from a
member lands beside the pair. The share between the two resizes, each zooms by
itself, a page opens over either. When one member's page ends by itself the
partner closes too; if its kind refuses it stays, an ordinary pane, and the person
is told why. `pane close --alone` closes one and leaves the other an ordinary
pane. Its one use is the Markdown preview (`docs/editor.md`).

## The keyboard

`LayoutState.keyboard` is the Sidebar, the focused page or the picker
(`KeyboardHalf`); `keyboardChild` gives the keys to the region of the pane with
them ([window-and-pages.md](window-and-pages.md), "The keyboard"). A key that acts
on what has the keyboard, the Sidebar's row or the pane, is
[keybindings.md](keybindings.md)'s.

## For an Agent

`devhub --tell pane …` and `devhub --tell term …` act in the asker's Workspace
(another with `--workspace`), through the same commands. `pane list` gives every
pane of every tab with its id, where it is in its tab — so "the
bottom-right pane" is a lookup, and a selector itself — what runs in it and whose
it is. `pane show terminal [--focus]` brings the Workspace's terminal to its pane.
`term run -- CMD` runs a command in a tab of the Agent's own, waits, and answers
its output and exit status; the tab closes after unless `--keep`, and `--detach`
answers with the pane's id at once. `term type|keys|paste|capture|wait|signal` act
on one pane. Nothing in an answer names the backend: no socket, session or tmux
pane id, and a tmux name for a pane (`%7`) is refused as a selector. What an Agent
may do in which pane, and when the person is asked:
[terminal-permission.md](terminal-permission.md). The bundled `/devhub-terminal`
skill says when and how.
