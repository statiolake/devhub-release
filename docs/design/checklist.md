# The redesign's checklist

One line per requirement of `docs/design-language.md` and of each step of
`docs/design/implementation-plan.md`, read against the app's source as it
stands. The implementation works through the open lines; a line is closed
by changing the app, never by changing the line.

**408 lines: 347 conform `[x]`, 25 differ or are missing `[ ]`, 36 need the simulated use `[?]`.** Counted on 2026-12-15; recount when lines change.

- `[x]` conforms: the source is cited.
- `[ ]` differs or is missing: what the app does instead, and where.
- `[?]` cannot be told from source: what to look at in the simulated use.

Paths are under `apps/desktop/src/` unless they start with `docs/`. "L" is
the language, "P n.m" a step of the plan. `faults` is the list the guard
still tolerates per sheet (`shell/styles/designLanguage.test.ts`: `LINES`,
`HEIGHTS`, `STATES`); a seed above zero is an open line here.

## 0. Tokens and the guard

- [x] The grounds, inks, lines, washes, fills, fields, radii, type scale, heights, motion and `--bond`, `--pinned`, `--group-1..6`, `--ground`, `--level-edge` are declared with the language's values (`shell/styles/tokens.css:210,495-523`).
- [x] No literal colour in any sheet but `tokens.css` (grep of every `.css`: 0 hex or `rgb()` outside it).
- [x] Guard "the frame is a step from the surface", AA for the text tokens, "lines have roles", "a height is a token's", "a migrated sheet states no state" exist (`shell/styles/designLanguage.test.ts`).
- [ ] P 12: the Sidebar's layout tokens are still declared (`--sidebar-row-inset`, `-text-inset`, `-agent-*`, `-glyph-*`, `-row-gap`, `-scroll-inset`) with both density blocks (`shell/styles/tokens.css`). `--row-pad-block` is deleted. The rest wait on two decisions that are not a sheet's: the `appearance.sidebar_density` setting, which the blocks are (its comfortable half is an 18 glyph, off the language's one 16), and the collapsed rail, whose width main computes from the same glyph width (`model/windowLayout.ts`) and which the language replaces by a float under 880 (section 2).
- [ ] P 12: `--line-height-ui` is still declared (`shell/styles/tokens.css:79`).
- [ ] P 12: `--inset-toolbar-height` is still declared beside `--titlebar-height` (`shell/styles/tokens.css:398`).
- [ ] L 4 "about 80 declarations": `tokens.css` declares 158 custom properties; the guard's bound is 158.
- [ ] Guard "lines have roles" still tolerates 8 lines: `extensionPage/page.css` 5, `pageHost.css` 2, `editor.css` 1.
- [ ] Guard "a height is a token's" still tolerates 40 heights: `shell.css` 14, `extensionPage/page.css` 10, `macos.css` 6, `sidebarPage.css` 5, `web.css` 2, `editor.css` 1, `reorder.css` 1, `document.css` 1. The Sidebar's are its marks' sizes (14, 11, 9: off the language's 16 and 12) and go with its glyph tokens (the P 12 line above).
- [ ] Guard "states no state" still tolerates 18 rules: `extensionPage/page.css` 7, `shell.css` 4 (the title bar's two lit controls, the Sidebar's resize handle, a discarded surface's scrim), `web.css` 4, `pageHost.css` 3.
- [ ] L 3 "no upper-casing": `text-transform: uppercase` at `settings/settings.css:205,658`, `editor/page/editor.css:564`, `editor/page/extensionPage/page.css:224`, `shell/conversation/conversation.css:1626`.
- [ ] L 3 "no letter-spacing": set at `shell/styles/shell.css:1820`, `shell/styles/macos.css:35`, `shell/conversation/conversation.css:529,835`, `tokenManager/tokenManager.css:81`.
- [ ] L 3 "three weights": numeric `font-weight` instead of a weight token in `orchestrator.css` (16), `conversation.css` (17), `pageHost.css` (7), `editor.css` (5), `tooltipPage.css` (4), `smartButtons.css` (2).
- [ ] L 3 "one scale": `conversation.css` sets 95 font sizes in `em` or `px` instead of a text token (the guard does not see `em`); `orchestrator.css` 3, `editor/monaco/view.css` 1.
- [x] L 5 Busy "the spinner", one: `.mac-spinner` (`shell/styles/macos.css`) is the only thing that turns; a status mark that works is the same class and a mark left going the same keyframes at a walk. No sheet has a spinner of its own (`.row-issue-spinner`, `.devhub-editor-spin`, `.conversation-dictation-spinner` are deleted).
- [x] P 2.6 guard: every Japanese string and component text in the code that draws the UI or raises a notice is read for a `devhub <subcommand>` or a bracketed snake_case code; the four sentences that still hold one are counted by file (`shell/content.test.ts`).

## 1. Window and title bar

- [x] The title bar is `--titlebar-height` on the chrome with no line under it (`shell/styles/shell.css:60`).
- [x] L "padded by the inset": the bar is padded by `--inset` at its trailing end; its leading end is the traffic lights' room (`shell/styles/shell.css`, `.title-bar`).
- [x] L "icon buttons `--space-1` apart" (`shell/styles/shell.css`, `.title-bar-leading`, `.title-bar-trailing`).
- [x] A control is 24 with `--radius-medium` and `--secondary` (`shell/styles/shell.css:177`).
- [x] L 5 "states once": the title bar's buttons are the one hit target (`.mac-hit`, `shell/components/shell/TitleBar.tsx`); the sheet states no hover or pressed.
- [x] A control that is on is lit: `--selection-focused` under the accent (`shell/styles/shell.css:213,252`).
- [x] The bell's count is `--text-caption` semibold and pops in (`shell/styles/shell.css:222-290`).
- [x] L 6 "Japanese UI": Keep awake's accessible name is `スリープ防止` (`shell/components/shell/TitleBar.tsx`).
- [x] The title is centred in the room between, semibold, cut at its head first: look at a long Workspace name at 900 wide. Seen in the simulated use: centred, semibold, a long name cut with an ellipsis.
- [x] A control with a word loses its word, not its glyph, when the bar is short: Keep awake gives its word up, whole, before the name is cut, down to the icon button (24), and its word is `--text-caption` semibold, "Awake on" and "Awake off" (`shell/styles/shell.css`, `.title-bar-trailing`, `.title-bar-keep-awake`, `.title-bar-name`; laid out at 900, 620, 560 and 420 in `shell/titleBarLayout.test.ts`). The name's tail is whole while any of its head shows.
- [x] There is no structural line in the window: no `border` on the Sidebar, the strip or the body (`shell/styles/shell.css:292`, `shell/components/tabStrip/tabStrip.css`, `shell/window/document.css`).

## 2. Sidebar

- [x] It is the chrome at `--sidebar-width` with no line on any edge (`shell/styles/shell.css:292`).
- [x] A row is `--radius-medium` with the wash under the pointer (`shell/styles/shell.css:395,480`).
- [x] The selection is `--selection`, and `--selection-focused` while the keys are in the Sidebar (`shell/styles/shell.css:476,496`).
- [x] P 6.3: the Sidebar's rows are `.mac-list-row` (`shell/components/sidebar/Sidebar.tsx`); the sheet lays the row as a column (its first line, a second under it) and restates no state. The selection is the row primitive's, from `aria-selected` on the row's tree item, and the current one from `data-current` on it while the keys are in the Sidebar (`shell/styles/macos.css`, "States, once"); `.is-selected` and the rules on it are deleted. A Workspace's, an Agent's and the Orchestrator's row are all `--row-height`: the row's actions are the small icon button (20). Seen in the layout harness at 2x, light and dark: every row 28, the selected row on `--selection`.
- [x] L "no connector lines and no tree guides", P 6.3: an Agent's row is indented and draws no guide; the guide's two pseudo-elements, their `sidebar-tree-guide-in` / `sidebar-tree-elbow-in` motions and the `--sidebar-tree-line` / `--sidebar-tree-gap` tokens are deleted. Only the indent travels when the Sidebar grows out of the rail (`shell/styles/shell.css` "The tree growing in", `sidebar-tree-indent-in`).
- [x] A section's actions are on its heading's row (`shell/styles/shell.css:344,364`).
- [x] With nothing open, one sentence (`shell/components/sidebar/Sidebar.tsx:2180`, `shell/styles/shell.css:1403`).
- [x] Usage is pinned at the foot: a 3px track on `--wash` filled in `--secondary` (`shell/styles/shell.css:2221,2230`).
- [x] L "filled in `--secondary`" until near the limit: the fill, the share and the caption take `--usage-ink` — the warning's colour from 75%, the danger's from 90% (`usageLevel.ts`), the one ink rule every usage meter keeps (`shell/styles/shell.css`, `[data-level]`); the tooltip's bars and the context meter use the same rule.
- [ ] L 8 "under 880 wide the Sidebar is hidden and shown as a float": the app has a collapsed rail instead (`shell/styles/shell.css:2105,2120`; `tokens.css:785`), and no rule at 880.
- [ ] A Workspace's second line is its branch or host, and one mark stands at the row's end. Seen in the simulated use: every Sidebar row is one line at `--row-height` (the later decision above) and a Workspace's branch stands beside its name; the book's row is two lines at `--row-height-double`. Left as it is: it turns on the Sidebar's density, which is open with the owner.
- [ ] L "The row": the glyph (what the thing is) leads and the one status mark is at the row's end. An Agent's row leads with its status mark and has no glyph (`shell/components/sidebar/Sidebar.tsx`, `.row-glyph` holding `StatusMark`): the collapsed rail is built on that leading mark, so it changes with the rail (the 880 line above), not before it.
- [?] The foot gains a `--line-soft` divider only when the list scrolls under it: fill the Sidebar past its height.
- [?] The Orchestrator's work is one column under its row with no headings: open the Orchestrator with two managed Workspaces.

## 3. Tab strip

- [x] The strip is `--strip-height` on the chrome, padded by the inset, tabs 2px apart, no line (`shell/components/tabStrip/tabStrip.css`, all rules).
- [x] A tab is `--row-height`, `--radius-medium`, 96 to 220 wide, padded 8 before and 4 after (`tabStrip.css`).
- [x] The current tab is `--selection` with `--primary` ink and the weight it has at rest: a tab is as wide, and a cut title cut at the same letter, current or not and unread or not (`tabStrip.css`; `tabStripLayout.test.ts`; the guard "no state changes what an item measures" in `designLanguage.test.ts`).
- [x] The close shows on the current tab and under the pointer; unsaved is a dot (8) in its place (`tabStrip.css`; `TabStrip.tsx` `modified`). A Workspace's tab has a close unless it is locked, and it runs the prefix's `X` on that tab (`shell/pane/PaneApp.tsx`, `close`, `onClose`); before this no Workspace tab had one, so the current tab showed none at rest.
- [x] A locked tab shows a lock (12) where the close would be, and a refused key points at it for 480ms (`tabStrip.css` `devhub-tab-lock-*`).
- [x] Reordering: 60% opacity in place, a 2px accent bar where it lands; a pane dragged onto a tab gives it the drop mark (`tabStrip.css`).
- [x] L "Busy: the spinner in place of the icon", P 4.4: a tab that shows an Agent at work (`TabStrip.tsx`, `busy`; `shell/pane/PaneApp.tsx`, `tabMarks`).
- [x] L "Unread: an accent dot before the close", P 4.4: a tab not on screen that shows an unread Agent (`TabStrip.tsx`, `unread`; `tabStrip.css`, `.devhub-tab-unread`).
- [x] L "Overflow … a count at the strip's end that opens the picker", P 4.4 (`TabStrip.tsx`, `kept` and `.devhub-tabs-more`; pressed: `pane focus --choose`).
- [x] The broadcast glyph (12, the warning's colour) is before the close on a tab that broadcasts (`shell/components/tabStrip/TabStrip.tsx:269-276`; `tabStrip.css:186-198`).
- [x] L 5 "states once": a tab is the one hit target (`.mac-hit`); the strip's sheet states none (no entry in the guard's baseline).
- [x] The strip is there with one tab: open a Workspace with one tab and add a second; no pane may move. Seen: with one tab the strip is drawn at 36; a second tab added, both cards kept their rectangles (256,68 to 840,868 and 848,68 to 1432,868).
- [x] New tab is directly after the last tab, and nothing in the strip says zoom: zoom a pane and look at the strip. Seen: the icon button (24) stands 2 after the last tab (`TabStrip.tsx`, `.devhub-tabs-new`); zoomed, the strip's children are unchanged. It is centred on the tabs' line (the strip centres its children in the row above the inset; laid out: tab 28 and button 24, one centre, `tabStripLayout.test.ts`), and pressed it runs the prefix's `c` (`paneKeyWords("c")`, `shell/pane/PaneApp.tsx`): the picker on what opens in the new tab.

## 4. Panes, the gap, focus, the handle, drag

- [x] A pane is a card: `--surface`, `--radius-large`, no border, the body inset by `--inset` (`shell/pane/panePage.css`, `shell/window/document.css`).
- [x] The focused pane's edge is 1px `--focus-ring` outside the card, turning over `--motion-fast` (`shell/pane/panePage.css:106-158`).
- [x] Increase Contrast gives a card `--level-edge` (`shell/pane/panePage.css:106-158`, `shell/styles/tokens.css:820`).
- [x] The gap shows a 4 × 32 accent grip under the pointer and while dragged (`shell/pane/panePage.css:161-204`).
- [x] The bond is `--bond`, the gap's width across and 24 along, fading in and out (`shell/pane/panePage.css:214-243`).
- [x] The handle: 20 high, `--radius-small`, `--raised` at 70% at rest, `--elevation-float` open, width and opacity over `--motion-fast`, none under reduced motion (`shell/pane/panePage.css:256-362`).
- [x] The handle opens within 48 down and 96 across (`shell/pane/PaneApp.tsx:84`).
- [x] The drop mark is `--selection-focused` with a 1px accent edge (`shell/pane/panePage.css:129-133`).
- [x] An empty slot is a 1px `--line` outline at `--radius-large`, not a card (`shell/pane/panePage.css:82`).
- [x] A terminal that receives a broadcast has the warning's colour on its card's edge, 1px, where the focus edge is, and not while it is focused (`shell/pane/panePage.css:119-124,152-155`; `shell/pane/PaneApp.tsx:494-503`).
- [x] The broadcast is one of the handle's rest marks (`shell/pane/PaneHandle.tsx:132-195`; `shell/pane/PaneApp.tsx:518`).
- [x] Guard: `panePage.css` tolerates nothing. The handle says that it is open once (`data-open`: near the pointer, under it, the keys in it, or its pane dragged; `shell/pane/PaneHandle.tsx`) and the sheet draws the two forms from that attribute; no rule there names `:hover`.
- [x] A lone pane shows no focus edge and a zoomed one does: one pane, then two, then zoom. Seen: one pane: the edge is transparent; two: the focused one's is `--focus-ring`; zoomed: it stays.
- [x] The focus edge goes while a picker or a dialog has the keys: open the palette over two panes. Seen: with Go to open, and with the command line open, the focused edge is transparent; closed, it is back.
- [x] A browser's web content is clipped to the card's lower corners (`shell/window/document.css:151` rounds the page): look at a white page in the dark theme. Seen: a white page in the dark theme is clipped to both lower corners.
- [?] Dragging a bound pair: both dim, one ghost, one drop mark.
- [?] The handle in a locked tab holds zoom only: the Orchestrator's first tab.
- [ ] L 8 "a split that would leave a pane under 240 wide stacks instead": split repeatedly in a narrow window. Seen in the simulated use: five splits to the right at 1440 wide leave panes 128, 56 and 19 wide side by side; nothing stacks.

## 5. Status bar (P 27)

Re-read after the bar was built (`shell/statusBar/`).

- [x] P 27.1: one registry; an item is `{ id, side, order, icon?, text or count, tone?, tooltip, press? }` (`shell/statusBar/registry.ts:29-47`).
- [x] P 27.2: the bar is under the body in the window's layout, `--statusline-height` reserved (`model/windowLayout.ts:271`; `shell/window/ShellDocument.tsx:416`).
- [x] On the chrome with no ground and no line, padded by the inset, `--text-small` in `--secondary`, items `--space-1` apart (`shell/statusBar/statusBar.css:4-22`).
- [x] P 27.3: ステータスバーへ移動 puts the keys on its first item (`model/commands.ts:815`; `shell/window/ShellDocument.tsx:287-289`).
- [x] A toolbar: Left and Right move, Escape gives the keys back (`shell/statusBar/StatusBar.tsx:121-141`).
- [x] The mode is `--primary` medium (`shell/statusBar/statusBar.css:50`).
- [x] The tone colours the icon alone (`shell/statusBar/statusBar.css:33-45`).
- [x] A count's figures are `--primary` semibold, tabular, cross-fading in their box (`shell/statusBar/statusBar.css:28,60`; `StatusBar.tsx:212`).
- [x] A toggle is a switch, lit when on: `--selection-focused` under the accent (`shell/statusBar/statusBar.css:66`; `StatusBar.tsx:237`).
- [x] The tooltip is required and is the item's name (`shell/statusBar/registry.ts:40`; `StatusBar.tsx:218-219`).
- [x] An item's card hangs `--space-2` above the bar (`shell/statusBar/statusBar.css:77`).
- [x] The page's items fade in over `--motion-fast` (`shell/statusBar/statusBar.css:15`).
- [x] P 27.4: the Editor registers its items and has no status line of its own (`editor/page/Chrome.tsx:153-220`; `editor/page/editor.css`: no `.devhub-editor-statusbar`).
- [x] P 27.5, L "switches on the right": the conversation's direct talk is a `side: "right"` toggle (`shell/agents/ConversationPane.tsx`, `conversation.direct`).
- [x] P 27.6: the plan's counts are left items; the run mode and GitHub are right items (`shell/agents/OrchestratorSummary.tsx:170`; `shell/agents/OrchestratorDelivery.tsx:71-72`; `shell/agents/OrchestratorGitHub.tsx:78-79`); the plan's header is gone (`shell/agents/orchestrator.css`: no `.orchestrator-board-header`).
- [x] P 27.8: a terminal registers its mode in the app's words: ノーマル, スクロールバック, スクロールバック · ビジュアル, スクロールバック · ビジュアル 行 (`shell/terminal/control/ControlTerminalSurface.tsx:174-187,947-952`).
- [x] P 27.8: a terminal registers its mode first (`shell/terminal/control/ControlTerminalSurface.tsx`, `terminal-mode`) and then its title with the terminal glyph (`shell/pane/PageApp.tsx`, `TerminalStatus`, `terminal.title`).
- [x] L Terminal "the broadcast item ends the focused terminal's left items; pressing it ends the broadcast" (`shell/pane/PageApp.tsx`, `TerminalStatus`, `terminal.broadcast`: `pane broadcast off`).
- [x] L 5 "one focus mark, 2px inward": an item states no focus of its own; the global `:focus-visible` rule draws it (`shell/statusBar/statusBar.css`, `.status-bar-item`).
- [x] L "short of room, an item leaves whole, alternately; the first of the left never leaves" (`shell/statusBar/StatusBar.tsx`, `fitted` and the layout effect that measures the row; `overflow: hidden` is what it measures against).
- [x] L 11 "the old page's items fade out as the new page's fade in" (`StatusBar.tsx`, `was`; `statusBar.css`, `.status-bar-items[data-leaving]`).
- [x] P 27.7: the item is the bar's own (`shell/statusBar/statusBar.css`, `.status-bar-item`, on `.mac-hit` where it is pressed); `.mac-count` stays a primitive because the title bar draws a `Count` too (`shell/components/shell/TitleBar.tsx`).
- [x] L 9 guard "one status bar" (`shell/styles/designLanguage.test.ts`, "one status bar").
- [x] L "the hint": where the link under the pointer (or the keys) leads, in the room between the two sides, cut in its middle, moving no item (`shell/statusBar/registry.ts` `setStatusHint`; `StatusBar.tsx` `Hint`; `statusBar.css` `.status-bar-hint`; `linkHint.ts` `hintParts`).
- [x] The hint says the address the link carries, never its words; scheme and host first (`shell/statusBar/linkHint.ts` `linkDestination`; `statusBar.test.tsx`, "is the address a link carries").
- [x] Every link sets it by one mechanism: the document's links (`linkHint.ts` `installLinkHint`, `shell/main.tsx`; a file link says its path in `data-destination`, `shell/conversation/pathLinks.tsx`), a terminal's (`ControlTerminalSurface.tsx` `setHover`), a browser page's (`shell/pageHost/webviewLayer.ts`, `update-target-url`).
- [x] A session's settings (model, effort, permission mode, context) are the composer's, all of them, and none is a status item; a conversation registers only its view and routing switches (`shell/conversation/SettingPickers.tsx`; `shell/agents/ConversationPane.tsx` `useStatusItems`; `statusBar.test.tsx`, "a session's settings").
- [ ] L 10 "an extension's page registers its own items" (extension API 5): not built.
- [x] 32 from the lowest card's bottom to the window's edge, the bar centred in it; an item's box 2 inside the bar; the first item's box on the cards' left edge. Seen: cards end at 868 in a 900 window; the first item's left is the cards' 256. The bar is centred in the band (872 to 896; `model/windowLayout.ts` `statusBarRect`), an item's box 2 inside it.
- [?] "Which page": the bar keeps the pane's items while the Sidebar, a picker, a dialog or the bar has the keys; a window that is not key shows them undimmed; a window with no pane shows none.
- [x] The bar is there at one height whatever has the keys: move the keys between an Editor, a terminal and a browser and watch that no pane changes size. Seen: 876 to 900 with a terminal, an Editor and the file tree in turn; no card changed size.
- [x] A switch is quiet at rest (no ground, `--secondary`) and lit only when on: the conversation's two.
- [x] The Editor's items: mode and branch from the left; problems, position, language and servers from the right (`editor/page/Chrome.tsx:153-220` has several `side: "left"`; read what each is). Seen: mode and the buffer's name from the left; position, indent, encoding, line ending and language from the right (no repository in the sim: no branch).
- [x] A count pressed goes to the next node in that state; the run mode is the three choices side by side, one press to change (`shell/agents/OrchestratorDelivery.tsx` `useModeStatus`; `shell/statusBar/StatusBar.tsx` choices); GitHub opens its card. Seen: 回答待ち pressed focuses a node in that state, Saving and Full change the mode in one press, GitHub opens its card.
- [?] Contrast: item text on the chrome's wash and pressed in both themes (5.0, 4.7, 4.5 light).

## 6. Terminal

- [x] The grid starts at the inset from every edge, on the surface (`shell/terminal/terminal.css:7,23`).
- [x] No header: the title is for a screen reader only (`shell/terminal/terminal.css:37`).
- [x] A terminal that ended is the empty state on its pane (`shell/terminal/terminal.css:48`).
- [x] Scrollback mode exists under the app's names (`model/commands.ts:831`, `shell/terminal/control/scrollMode.ts`).
- [x] Broadcast is said on the tab, on each receiving card's edge and on its handle (`shell/components/tabStrip/TabStrip.tsx:269`, `shell/pane/panePage.css:123`, `shell/pane/PaneHandle.tsx:132`); the third place, the status item, is section 5.
- [x] L 6 "what failed, in the person's terms": `さかのぼって読めるのは、ターミナルのペーンです。` (`main/shell/appController.ts`).
- [x] L 6 "Japanese UI": `キー ${name} はターミナルに送れません。` (`main/ptyHost/ptyView.ts`).
- [x] Guard: no height off the tokens: the title for a screen reader is the shared `.mac-sr-only` (`shell/styles/macos.css`; `shell/terminal/control/ControlTerminalSurface.tsx`), and the sheet has no baseline block.
- [ ] No scrollbar track, an overlay thumb while scrolling. Seen in the simulated use and in the source: no track (right), and no thumb either. The grid is painted cells and the wheel is sent on as lines (`shell/terminal/control/ControlTerminalSurface.tsx`, `onWheel`); the page is told how far a frame moved (`frame.scrolled`) but neither how long the history is nor where the view is in it, so there is nothing to size or place a thumb by. It needs those two numbers on the frame from the terminal's server first.
- [?] What is left after whole cells goes to the right and the foot: resize by a pixel at a time.
- [x] The hollow caret is all an unfocused terminal says: two terminals side by side. Seen: the unfocused terminal's caret is an outline and nothing else differs, dark and light.

## 7. Editor

- [x] L "path line: the window's first line, `--row-height`": each Editor window draws it over its editor: the folders in `--secondary`, the name in `--primary`, a 12 chevron between, from the gutter, no line under it, cut at its head (`editor/page/controller.ts` `writePath`; `editor/page/editor.css`, `.devhub-editor-path`). The editor is laid out in the room left.
- [x] There is no message line (P 9.2): no `.devhub-editor-messageline` and no `--message-linger` (`editor/page/`).
- [x] Inline diagnostic: the severity's colour on its wash, `--radius-small`, UI role at `--text-small`, 32 clear of the code, one row (`editor/page/editor.css:1668-1690`).
- [x] The completion menu's selected row keeps its kind's colour, and the guard holds the two lists equal (`editor/page/editor.css:503-870`; `designLanguage.test.ts`).
- [x] L 1 "no 3px rules": the sheet draws no scrollbar. Monaco's slider is named in the one rule that draws every thumb (`shell/styles/tokens.css`, "Every scrollbar"), whose transparent border is the thumb's inset, not a rule.
- [x] L 5 "states once": the sheet states none. The thumb under the pointer is the shared scrollbar rule's (`shell/styles/tokens.css`); the outline taken off inside Monaco is said for `:focus` alone, which covers the keys' focus (`editor/page/editor.css`, "Focus is the status line's"). The file tree's rows are `.mac-list-row` and state nothing.
- [x] L 2 "heights": the command line's body has no preview height any more (it is the list alone, `--picker-width`; a command's meaning is the completion menu's details, project-items #297). The Markdown preview reads `--leading` as the conversation's Markdown does (its headings set their own leading from the tokens); the others read `--leading` or `--leading-tight`; the file tree's rows are `--row-height`.
- [x] L 1 "one ground inside a float": the Editor's question (`:s///c`) is the shared float (`.mac-float`) with the shared keycap (`.mac-keycap`); `.devhub-editor-notification` and the page's bare `kbd` rule are deleted, and the sheet says only where it stands (`editor/page/Question.tsx`; `editor/page/editor.css`, `.devhub-editor-question`).
- [?] Gutter: numbers `--tertiary`, right-aligned, 16 before the text, the current line's in `--primary`, the severity's sign in the 16 before the number (`editor/monaco/options.ts:134` turns the glyph margin off): look at a file with an error.
- [?] The current line is the wash across the pane, rounded only at the card's corner (`editor/monaco/options.ts:228`).
- [?] Squiggles: wavy for error and warning, three dots for a hint, faded `Unnecessary`, struck `Deprecated`.
- [x] Completion: the menu `--radius-medium` padded 4 (its edge, `monaco/load.ts` `padMenu`; rows inset 4), rows `--radius-small` at `--row-height` (`monaco/options.ts`), the kind a 16 square clear of the row, the details a second float 4 beside it (`fitDetails`), 240 to 440 wide. Seen in the command line, dark and light (project-items #298).
- [?] Hover and signature help: `--radius-medium`, soft dividers, at most 500 × 250.
- [?] Markdown preview bound to its window: the tie in the gap, a link opens in that window.
- [?] The diff: the same grounds and lines (no second set of colours).
- [x] L 6 "no transport prefix": a server's words are the sentence, whose they are is the detail (`editor/page/languageServers.ts`, `message` and `ask`).
- [x] L 6 "no key path": `エディタのキーバインドのうち N 件を使えません。` (`editor/page/controller.ts`).

## 8. Agent conversation

- [x] The column is at most `--measure` with the gutter either side (`shell/conversation/conversation.css`, `.conversation-transcript`, `.conversation-composer`).
- [x] The person's message is a well: `--sunken`, `--radius-large`, padded 8 by 12, no border (`.conversation-user-text`).
- [x] Tool output is a well at `--radius-medium` (`.conversation-tool-body`).
- [x] The composer is the field at panel size: `--field`, a `--line` ring, `--radius-large` (`.conversation-composer-box`).
- [x] No dashed border and no left rule in a severity's or a state's colour (`border-left` only `--line-soft`: the subagent column's edge and a split diff's middle).
- [x] P 10.3: a tool row is the one row: `.conversation-tool-summary` is a `mac-list-row` (a 12 twisty, the name, the argument in the code role, the state at the end) hung `--space-2` into the gutter, with no state of its own (`shell/conversation/EntryView.tsx`, `ToolSummary`).
- [x] L "the spinner": a call's state is the shared status mark (`shell/components/StatusMark.tsx`, `workStatus`), whose running shape is `.mac-spinner`; so are the dictation button's and the working line's.
- [x] L 1 "no line in a status's colour": the sandbox chip is a `mac-flag` in the warning's tone, with no border.
- [x] L "code in prose … on the wash": a code block is a well (`--sunken`, `--radius-medium`, no border); code in prose is the code role at `--text-small` on the wash.
- [x] L "controls: one button": a request's answers, the confirmations, a queued message's buttons and the notice's action are `mac-button`; every icon-only control is `mac-icon-button`.
- [x] L "controls: one field": the find field, the request's text, the form's inputs, the queued message's and the subagent's fields are `mac-field`.
- [x] L "controls": no checkbox is drawn by hand: a plan's step has the state's mark, a question's option is the one row with a check at its end where it is chosen, a form's boolean is `.mac-checkbox`; an answer's key is `.mac-keycap`, a question's header `.mac-badge`, a field's note `.mac-field-note`.
- [x] L "no tinted bands": a conversation notice is a line on the page's ground, with its severity's mark where it warns or fails (`.conversation-notice`).
- [x] L "nothing lies over the conversation's text": the "latest" and "waiting" chips are rows in the flow under the transcript, and the composer's dock no longer runs over its last lines.
- [x] L 1 "box-shadow only the two elevations": the dictation button records in the error's colour on its wash, with no shadow.
- [x] L 5 "states once": no stated state (guard: no `states` for `conversation.css`).
- [x] L 2 "heights": every height is a token's (guard: no `heights` for `conversation.css`).
- [x] L 3 "type": every size is a `--text-*` and every weight a `--weight-*`; the conversation has no size of its own (`--conversation-font-size` is gone), no capitals and no tracking.
- [x] A question or a permission is a card with a `--line` ring, `--radius-large`, padded 12, one primary for Return: raise a permission.
- [x] Send is on the accent only while there is something to send: look at an empty composer.
- [x] `--space-3` between parts of a turn, `--space-6` before the person's next message.
- [x] Working is the spinner and one phrase at `--text-small`.
- [x] The pickers in the composer (model, effort, permission) are the menu under their control.

## 9. Orchestrator

- [x] A node is a card: `--raised`, a `--line` hairline, `--radius-large`, 60 high (`shell/agents/orchestrator.css:1064-1089`).
- [x] The one flag is the flag pill, and the Workspace, the Agent and a node's main Agent are the place chip (`shell/agents/OrchestratorScreen.tsx:1186,1200,1420,2133,2338,3030`; `shell/components/PlaceChip.tsx`).
- [x] The ripple runs at 2400ms on `--ease-standard` (`shell/agents/orchestrator.css:1306,1312`).
- [x] A pinned node has a 1.5px `--pinned` edge (`shell/agents/orchestrator.css:1186-1190`).
- [x] P 19.6: the estimate, the step, the requester, the deadline rows, the risk words and `data-risk`, `data-stalled` are gone from `OrchestratorScreen.tsx` (grep: none).
- [x] The page has no bar: no header over the plan (`shell/agents/orchestrator.css`: no `.orchestrator-board-header`; section 5).
- [x] A new request is a command in the palette with its key on its row, and no button on the page.
- [x] The run mode is one status item of three choices, drawn as the segmented control (`shell/agents/OrchestratorDelivery.tsx` `useModeStatus`; `shell/statusBar/statusBar.css` `.status-bar-choices`).
- [x] L "stands on the pane's ground": the board paints `--chrome` inside its card (`shell/agents/orchestrator.css:21`).
- [x] L "the pin: `--radius-small`": the pin is `--radius-medium` (`shell/agents/orchestrator.css:1219`).
- [x] L 5 "states once": 22 stated states (guard seed).
- [x] L 2 "heights": 27 heights off the tokens (`shell/agents/orchestrator.css`, guard seed).
- [x] L "three weights": 16 numeric weights (`shell/agents/orchestrator.css`).
- [x] P 18.1 "one `StatusMark`": `shell/components/StatusMark.tsx` is the only one; `shell/components/sidebar/StatusMark.tsx` and `shell/conversation/StatusMark.tsx` are gone, and the Sidebar and the tab picker import the shared one.
- [x] L "status: a triangle mark for neglected": the task page writes `△` as text before the words (`shell/agents/OrchestratorScreen.tsx:2685`).
- [x] L 6 "no ids": the task page shows `%{task.id}` (`shell/agents/OrchestratorScreen.tsx:2047,2678`).
- [x] P 19.6 "`要対応` goes": the task page still shows it (`shell/agents/OrchestratorScreen.tsx:2681-2686`).
- [x] Guard: 7 tolerated lines (`shell/agents/orchestrator.css:1028,1083,1174,1366,1372` and the rest of the seed). The plan's named lines (L "Every line there is": pinned, asking, ripple, unread, gate, dependency) stay and the guard should name them instead of counting them.
- [x] L "the plan's lines are these and no others": the app draws three more: an open bug report's 1.5px error edge with a glow (`shell/agents/orchestrator.css:1268`), the open node's 2px `--status-waiting` edge (`:1289`), and hover or focus as a 1.5px accent edge instead of the focus mark (`:1192`).
- [x] Details: a float at `--radius-large`, 600 at most, never over its node, one wrapping line of chips and links, one composer.
- [x] The lines of the node under the pointer are 2px accent and the others fall to 35%.
- [x] The gate's node: no fill, the hairline and its diamond.
- [x] The Smart Buttons float (`shell/agents/smartButtons.css:45,53`: an inset ring over the elevation, twice) is one float with one ring; its name is `Smart Buttons` in English (`shell/agents/SmartButtons.tsx:408`).
- [x] The details are reachable whole (statiolake/project-items#215): placed inside what the pane shows, at most its height less the insets, placed again when what they hold grows; the head and the composer stay and the body between them scrolls (`OrchestratorScreen.tsx` `GraphPopover`, `orchestrator.css` `.orchestrator-task-head`, `.orchestrator-popover-foot`).
- [x] The step of its workflow a task is at is said (statiolake/project-items#214): quiet after the state on the node's head, the first to give way, and under the title in the details and on the task's page (`workflowStep`).
- [x] A pull request's item link says where it is to merge after its title (`→ develop`, led by `owner/repo:` only for one from a fork) and in its tooltip (「マージ先: …」), and its row in a list says the same in its line of facts (statiolake/project-items#245); one definition of the words (`ItemRow.tsx` `pullBase`), read for every pull request with its other details (`githubItems.ts` `pullDetails`). Verified by tests, not looked at rendered.
- [x] An Agent's pill says what it runs on after its name — its model and effort in the words its conversation's pickers show (`settingSaid`, `sessionRuns` in `model/conversation.ts`), kept on the task's record once it stops (statiolake/project-items#258): whole on the task's page and in the details, each fact whole or not at all when narrow, the effort going first, then the model, then the name cut (`.mac-place-chip-facts`), in the tooltip alone on a plan node's small pill. Laid out and captured light and dark (`agentPillLayout.test.tsx`); not looked at in the running app.
- [x] An item link's underline marks its label alone — the title, or the reference as written while no title is known; the glyph, the number beside a title and the facts after it (lane, assignees, `→ develop`) are never underlined (statiolake/project-items#262). One rule in the primitive (`.mac-item-link`, `.mac-item-link-label`), guarded by `linkLabel.test.ts`; captured light and dark (`itemLinkLayout.test.tsx`), not looked at in the running app.
- [x] An Issue's item link says its Project lane as a quiet badge and its assignees, 「未割り当て」 when none (statiolake/project-items#214), in the details and on the task's page (`ItemRow.tsx` `IssueItemLink`); the node carries no item link, so there it is not said.
- [x] A task stopped on a 困りごと raised on it says so (statiolake/project-items#227): the failed mark and 「困りごとで停止中」 from the one vocabulary (`taskStatus(state, troubleStopped)`, `TROUBLE_STOPPED_WORD`), on its node and on its page; no edge of its own.

## 10. Browser

- [x] The toolbar is `--strip-height`, padded by the inset, controls 4 apart (`shell/pageHost/pageHost.css:288`).
- [x] A `--line` hairline under the browser's chrome (foreign content) (`shell/pageHost/pageHost.css:300`).
- [x] The address is the one field (`shell/pageHost/BrowserPage.tsx:684`). Its key is in its tooltip, as a button's is; its accessible name is `アドレス` alone.
- [x] Tabs inside a page: a `--row-height` row, tabs 20 high, 2 apart, `--radius-small`, 64 to 160 wide, the close only on the current tab and under the pointer, the handle's span kept clear (`shell/styles/macos.css:1827-1886`).
- [x] A tab group: the chip on the group's colour with square bottom corners and a 2px line under its tabs; folded by the person or for want of room (`shell/styles/macos.css:1902,1941`; `shell/pageHost/BrowserPage.tsx:305-440`).
- [x] The overflow count is after the row's tabs at `--text-caption` (`shell/styles/macos.css:1966`).
- [x] L "the chip is padded 6": half of `--space-3`, a term of the scale, for the chip, the group's margin and the strip's end (`shell/styles/macos.css`, `.mac-inner-tabs-chip`).
- [x] L 2 "heights": every height reads a token. The text only a screen reader gets is the shared `.mac-sr-only` (`shell/styles/macos.css`); `.visually-hidden` is deleted (`shell/pageHost/BrowserPage.tsx`).
- [x] L "three weights": every weight in `shell/pageHost/pageHost.css` is a weight token.
- [?] What DevHub draws over the page keeps the `--over-page-*` set (`shell/pageHost/pageHost.css:147,211` are the two tolerated shadows there).
- [?] A container's name is never a raw id, and its colour does not change while it lives: open two private containers and an Agent's.
- [?] The toolbar's last slot names the current tab's container in full.

## 11. Picker

The app's numbers against the language's ("Picker and command line",
`docs/design/book/pickers.html`). The spec was tight and is changed in this
commit: the picker keeps the frame's two lines (boxes 8, ink 16, labels 40)
instead of a menu's (4 and 12).

- [x] One list control, one key table (`shell/components/shell/Picker.tsx`); the Editor's pickers mount it (`editor/page/picker/Picker.tsx:1-20`).
- [x] The panel: `--raised`, `--radius-large`, hung `--space-2` under the title bar, one width (`--picker-width`, 960) with a preview or without, set aside from the start so a preview that comes later widens nothing; whether a preview column stands beside the list is the source's declaration (`PickerProps.preview`), there from the first frame or never (statiolake/project-items#320), never wider than the window less a gutter each side, no scrim (`shell/styles/macos.css:858-890`).
- [x] Parts are parted by `--line-soft` (`shell/styles/macos.css:921`).
- [x] The input is `--row-height-double` at `--text-title` with no edge (`shell/styles/macos.css:1014,1034`).
- [x] Matched characters are semibold in the accent (`shell/styles/macos.css:1345`).
- [x] The preview cross-fades over `--motion-fast`, and not while keys arrive faster (`shell/styles/macos.css:1319,1323`).
- [x] Input, inline padding: the gutter, 16 (`shell/styles/macos.css`, `.picker-search`).
- [x] Input, glyph: in the 16 column (`shell/styles/macos.css`, `.picker-search-glyph`, `--icon-size`).
- [x] Input, where the query starts: 16 + 16 + 8 = 40, the rows' label line.
- [x] List, padding: the inset, 8 (`shell/styles/macos.css`, `.picker-results`).
- [x] Row, where its box starts: 8; its glyph: 16.
- [x] Row, where its label starts: 8 + 8 + 16 + 8 = 40, as the query above it. A row with no glyph keeps the glyph's column (`shell/components/shell/PickerParts.tsx`, `PickerRowText`): seen in the simulated use, the tab picker's rows, which have none, began at 16 under a query at 40.
- [x] Row, height and padding: 28, or 44 with a second line, padded 0 by 8, parts 8 apart (`shell/styles/macos.css:440,463`); rows 2 apart (`:1070`).
- [x] Question (header), padding: `--space-3` above and below and the gutter at each side (`shell/styles/macos.css`, `.picker-header`).
- [x] Preview, padding: the gutter on every side (`shell/styles/macos.css`, `.picker-aside`).
- [x] Preview, its body's height: 400 whatever the list holds, wherever the picker is hung (its layer, or a dialog's scrim as the MCP servers': statiolake/project-items#265) (`shell/styles/macos.css`, `.picker.has-preview > .picker-body`).
- [x] Preview, the list's width beside it: 400, the preview the rest and never under 320, the picker `--picker-width` whatever hangs it (a dialog's 440 left the MCP servers' detail 40: statiolake/project-items#265); under 720 a dialog's sheet keeps its detail under the list (`shell/styles/macos.css`, `.picker.has-preview`, `.picker.has-preview > .picker-body > .picker-list`).
- [x] Foot, padding: `--space-2` by the gutter (`shell/styles/macos.css`, `.picker-footer`).
- [x] Toolbar, padding: its controls from the inset, their ink on the gutter (`shell/styles/macos.css`, `.picker-toolbar`).
- [x] Empty, padding: the sentence on the gutter (`shell/styles/macos.css`, `.picker-empty`).
- [x] One left edge: the question, the input's glyph, a row's glyph, the preview and the foot start at 16; boxes (a row, a toolbar's control) at 8.
- [x] One right edge: 16 for the count, the foot, a row's accessory (8 + the row's 8) and the preview.
- [x] L "height: at most 10 rows, 8 two-line rows" (`shell/styles/macos.css`, `.picker-layer .picker:not(.has-preview) .picker-results`).
- [x] L "the picker is `--elevation-modal`" (`shell/styles/macos.css`, `.picker-layer > .picker`).
- [?] L "nothing under a question says how a script would answer": read each question a picker asks (the note is printed with `white-space: pre-line`, `shell/styles/macos.css:1006`) for a `devhub …` form.
- [x] P 7.2 names: no source in `shell/picker/` is named a sheet: each file and its component is named for what it is (`TabPicker.tsx`, `QuickPick.tsx`, `ThemePicker.tsx`, `IssueAssignmentPicker.tsx`, `CloseConfirmation.tsx`, `TrustReview.tsx`, `ChordHelp.tsx` and the rest).
- [x] Rows are two lines by default (the title and its English title): open the palette. Seen: Go to's rows are 44 with the path as the second line (`Picker.tsx`, `data-lines`); before this they were 31.5, off both heights.
- [x] A press outside closes it; while it is open the pane shows no focus edge. Seen: a press on the pane closed Go to and the focus edge came back.
- [x] Resume reopens the last picker of any source as it was closed (`shell/picker/resume.ts`; `resume_picker`, `<D-q><D-s>`; seen in the sim: Go to closed on "al" came back on "al" with its row).
- [x] Under 720 of room the preview is left out (`shell/styles/macos.css`, the `width < 752px` rule).
- [?] Preview kinds: file, conversation, page, tabs, issue, text each draw.
- [ ] L "The row": a row's accessory may be its keys, and the foot says what the keys do here (optional). Seen in the simulated use: no source gives a row its keys or a glyph of its kind across the bridge (`QuickPickRequestWire` rows carry a label, an English title and a detail), and the foot is drawn only for a note. The line above the input is the language's question line, where a source says what is being chosen ("alpha のタブとペーン"); the book's palette asks nothing and has none.

## 12. Command line (P 7.6, P 28)

- [x] L "the command line is this picker": it is its own box, 600 wide, padded 4 (`editor/page/editor.css:279`).
- [x] L "no second box, no border inside the float": the field is on `--surface` with a 1px accent border (`editor/page/editor.css:296`).
- [x] P 7.6: the note under it has a border in the error's colour (`editor/page/editor.css:345-361`).
- [x] L 2 "heights": the note's `line-height: 17px` (`editor/page/editor.css:353`).
- [x] P 28.2: the list is not the history (no history source; `editor/page/CommandLine.tsx`).
- [x] P 28.3: completion is not the Editor's completion menu at the caret over the list.
- [x] P 28.4: no preview kind "command".
- [x] P 28.5: the keys (menu first; Ctrl-E closes it; then the history; Tab puts a row in the field) are not in the binding table.
- [x] One key for one thing: `:` and the prefix's `:` open the same line (`docs/keybindings.md`; `editor/page/lineLayer.ts`).

## 13. Dialogs

- [x] A dialog is 440 wide, `--radius-large`, padded `--space-5`, hung under the title bar over `--scrim`, arriving as a float (`shell/styles/macos.css:559-593`).
- [x] The title is `--text-title` semibold and the body `--secondary` (`shell/styles/macos.css:597,604`).
- [x] Buttons end at the right, `--space-2` apart (`shell/styles/macos.css:643`).
- [x] Rename, closing with work unsaved and removing a worktree are dialogs (`shell/picker/AgentRename.tsx`, `CloseConfirmation.tsx`, `WorktreeClose.tsx`: `<Dialog`).
- [x] L 2 "heights": the body's `line-height: 1.5` (`shell/styles/macos.css:604,611`).
- [x] L "at most two answers and a cancel; more is a list": a dialog has a list of answers in it (`shell/styles/macos.css:611` `.mac-dialog-answers`).
- [x] Trust review, injection review, the Agent picker's steps, the Issue assignment and the chords each mount the dialog, the picker or the keys float and nothing of their own (`shell/picker/TrustReview.tsx`, `InjectionReview.tsx`, `AgentPicker.tsx`, `IssueAssignmentPicker.tsx`, `ChordHelp.tsx` mount neither `<Dialog` nor `<Picker` directly).
- [x] A destructive answer is the error's fill and never Return's default: close a Workspace with an Agent working.
- [x] The body says the one consequence and no id, no CLI form.
- [x] L "The order of answers": a dialog takes its answers by role and the row orders them (destructive, alternative, Cancel, default; a column at the dialog's width when they do not fit, default on top, Cancel last), so no caller orders buttons (`shell/components/shell/Answers.tsx`, `Dialog.tsx`; guarded by `dialog.test.tsx` "the order of a dialog's answers, by role"). Closing a worktree with changes put three long buttons in a row wider than the dialog (#236, #237).
- [x] L "The order of answers": every other surface that asks draws its row with `Answers` by role: the request card's written answer, the details composer's quick replies (recommended = default), a request to the Orchestrator, a notice's actions, an empty state's buttons, the browser's question, Settings' trust form (`shell/components/shell/answersEverywhere.test.tsx`). A permission card's numbered choices stay a list.

## 14. Notices

### The stack and a notice

- [x] The stack is at the body's top right, the gutter in, 360 wide, notices `--space-2` apart (`shell/styles/toast.css:21-32`).
- [x] A notice is the float: `--raised`, `--radius-large`, `--elevation-float`, no border (`shell/styles/toast.css:50-70`).
- [x] The mark is the severity's icon on its wash, a 20 square, `--radius-small` (`shell/styles/toast.css:86-95`; `shell/toasts/ToastStack.tsx:145`).
- [x] The summary is `--text-body` medium on the mark's line (`shell/styles/toast.css:97-110`).
- [x] Severity is the mark only: no tinted border or ground (`shell/styles/toast.css:72`).
- [x] It arrives by a fade and a rise over `--motion-base` (`shell/styles/toast.css:39-48`).
- [x] L "padded `--space-3`": the right padding is `--space-2` (`shell/styles/toast.css:63`).
- [x] L "the detail at `--text-small`": it is `--text-caption` with `line-height: 1.4` (`shell/styles/toast.css:120-121`).
- [x] L "the notice's own answer last": the app puts it first and calls it primary (`main/shell/noticeBoard.ts:84`; `main/shell/appController.ts:8525-8529`: retry, then the rest).
- [x] L "its parts: mark, summary, close, detail, actions": every error also gets a copy button, named only for a screen reader (`shell/toasts/ToastStack.tsx:186-190`).
- [x] L "an info notice is one line, as narrow as its text, the icon with no wash box, the summary regular": an info is drawn as the same grid with the mark's box (`shell/toasts/ToastStack.tsx:95-170`; `toast.css` has no rule for the level).
- [x] Every notice leaves by itself after the notice time, an error too; one bound to a condition (progress among them) is on screen exactly while it holds (`main/shell/noticeBoard.ts`, rule 8, `conditions`).
- [x] The levels are the app's two, error and info (`main/shell/noticeBoard.ts:62-65`).
- [x] L 8 "never more than three; older ones go to the history": the stack has no limit (`shell/toasts/ToastStack.tsx:242`).
- [x] L 5 "states once": the notice states its own focus (`shell/styles/toast.css`, guard seed `STATES` 1) and one height (`HEIGHTS` 1).
- [x] No notice plays a sound; an unseen one, an info too, counts on the bell.
- [x] It leaves by a fade with half a rise over `--motion-exit`, the same by time and by the close; the stack closes up by a glide.

### The history and the bell

- [x] The bell is lit with its count while there is something unseen (`shell/styles/shell.css:213-290`).
- [x] L "the history is the bell's float, not a list of rows": it is the picker's control with a search field and a text preview (`shell/picker/NotificationHistory.tsx:66-80`).
- [x] L "a heading row with clear all as a quiet button": there is none (`shell/picker/NotificationHistory.tsx`).
- [x] L "each with the same content as the notice had": an entry is a row with no mark; the detail and the time share its second line (`shell/picker/NotificationHistory.tsx:44-60`).
- [x] L "and the same actions": only the first action is kept, as a label at the row's end chosen with Return (`main/shell/noticeBoard.ts:99-102`; `shell/picker/NotificationHistory.tsx:60`).
- [x] L "a float under the bell (no arrow)": it has an arrow with a `--line` border (`shell/styles/macos.css:928-940`).
- [x] L "every notice raised … an info is in it as an error is": an info is not kept (`main/shell/noticeBoard.ts:64`, `kept: false`).
- [x] An unseen notice's summary is medium.

### Every notice the app raises

The board is `main/shell/noticeBoard.ts`; "AC" is
`main/shell/appController.ts`. Level is `error` unless said. Rules: what
failed, why in the person's terms, the one thing to do; no internal code,
no transport prefix, no CLI form, nothing twice; an answer or a result is
`info`.

Failures by code (`ipc/appShell.ts:596-660`, raised through `noticeOf`):

- [x] `persistence_degraded` "DevHub の状態ファイルを保存できませんでした。" (AC:1741, 2019, 2215-2268, 2363, 2384, 2605, 2616, 2690, 4453, 5680, 18293): the detail is the operating system's own words; the action 設定を開く does not fix a file that cannot be written (`model/wire.ts:820-828`).
- [x] `unexpected_failure` "DevHub は処理を完了できませんでした。" (catch-all): says nothing the person can act on, and offers 設定を開く for every one (`model/wire.ts:820-828`).
- [x] `settings_refused` "DevHub の設定ファイルを使用できませんでした。": the detail prints the refusal's code (`retired_key` and the like) and the key path (`model/wire.ts:867-869`).
- [x] `file_not_found` "ファイルが見つかりません。" with the path (`shell/failure.ts:54`).
- [x] `editor_unavailable` "エディタを起動できませんでした。" with 設定を開く.
- [x] `editor_restart_exhausted` "ワークベンチが停止を繰り返したため、これ以上再起動しません。": "ワークベンチ" is not a word of the app (Editor); no thing to do.
- [x] `color_theme_unavailable`: says what is applied instead.
- [x] `agent_not_connected` "エージェントの画面が接続されていません。", `agent_attach_timed_out`: no thing to do.
- [x] `agent_exited` "エージェントが終了しました。" (AC:2876): which Agent is in the detail only; a state of a row, said as a notice as well.
- [x] `agent_runtime_unavailable`, `tmux_command_failed`, `tmux_command_timed_out`, `tmux_session_conflict`, `terminal_socket_path_too_long`, `terminal_socket_unusable`: "ランタイム", "ソケット" are the system's words, not the person's; no thing to do.
- [x] `terminal_launcher_unavailable` (AC:11179): the detail is `${runtime.id}: ${reason}`, an id.
- [x] `agent_profile_unavailable`, `conversation_not_resumable`, `conversation_refused`, `conversation_stopped`, `sessions_unreadable`: one sentence, the person's terms.
- [x] `machine_unavailable`, `machine_timed_out`, `machine_command_failed`: one sentence; the machine is named in the detail.
- [x] `machine_sign_in_failed` "マシンへの再サインインを待っています。": a state said as a failure; it is the sign-in notice bound to its waiting (`main/shell/tailscaleSignInNotice.ts`), a notice that shows progress worded as a failure; it is an info on screen while it waits.
- [x] `github_unavailable`, `git_fetch_failed`, `file_unreadable`, `extension_refused`, `link_unavailable`, `file_not_opened`, `container_unavailable` (AC:6720).
- [x] `api_billing_switched` "Claude エージェントの課金方法が変わりました。" (AC:2641, 2736): raised as an error; it is a fact to know, an info.
- [x] `state_migrated` "このバージョン向けに保存済みのワークスペースを更新しました。" (AC:7961, 10002): raised as an error; it is an info, or not said.
- [x] `usage_unreadable` "…次の取得時に再試行します。": nothing for the person to do, raised as an error; an info at most.
- [x] `closed_not_reopened` (AC:6804-6831): the detail names the key `Cmd+Q Shift+T` in a sentence instead of offering 再試行 as the button.
- [x] `workspace_sessions_left_running` (AC:10930): no thing to do is said.
- [x] `workspace_unavailable` (AC:3300, 18303), `workspace_close_failed`, `operation_timed_out`, `operation_cancelled`.
- [x] `invalid_intent` "要求された操作は使用できません。", `unknown_context`, `operation_pending`, `workspace_closing`: a refused key said as an error notice kept in the history; an info at most.
- [x] `input_source_unavailable`: the fact twice in one summary ("切り替えられません: …変更できませんでした").

Failures named by the operation (`errorWire(failure, what)`: "`<what>`に失敗しました。" with the raw cause as detail and 設定を開く):

- [x] All of these give the cause in the program's words (an exception's message, often English) and an action that does not fit: ブラウザのタブを表示 (AC:1658, 1669), ブラウザのペーン (AC:1684), システムのブラウザでページを開く処理 (AC:1697), エディタのウィンドウ (AC:1838), 拡張機能の処理 (AC:2200), ターミナルのペーン (AC:2565, 4360), キーボードのコード操作 (AC:3490, 4606, 4627), Markdown プレビューの処理 (AC:3535), 要素へのコメント (AC:3558), キー操作 (AC:3632, 4087), ターミナルの見張り (AC:4323), コマンドライン (AC:4573, 5175, 5227, 5287), `<url>` を開く処理 (AC:4644), 通知履歴の処理 (AC:4655), CLI の使用量上限の読み取り (AC:9134), DevHub のバックグラウンド処理 (AC:9476), DevHub に渡されたものを開く処理 (AC:11500), エディタを待つコマンドの終了 (AC:12010), Orchestrator のタスクの読み込み (AC:13772), Orchestrator のフォルダ `<root>` を開く処理 (AC:9023).
- [x] "ペーンに失敗しました", "ウィンドウに失敗しました": a noun where an operation is needed, so the sentence is not Japanese (AC:1684, 1838, 2565, 4360).
- [x] An internal name in the summary: `DevHub 自身の ${intent.type}` (AC:9595), `${effect.kind} の実行` (AC:9842), `${firing.actionId} の自動アクション ${firing.agentId}` (AC:10220).
- [x] With 再試行 where a second run is safe: the Agent skills' writing (AC:3164, 3187), the log (AC:3393 "ログを開けませんでした。"), the CLI's install (AC:3423), a link (AC:4644), saving the state (AC:5680).

Written where they are raised:

- [x] AC:2077 `${name}: ${text}` (an extension's `ui.notify`): a prefix and the extension's raw text.
- [x] AC:2277: a message that may not have arrived, with what to do ("届いていなければもう一度送ってください").
- [x] AC:3091 the strays of an earlier build: two sentences in the summary and CLI commands in the detail (`personCommand attach-session …`, "Ctrl+B D").
- [x] AC:3105 the sweep that could not close sessions: the reason in parentheses mid-sentence, no thing to do.
- [x] AC:4695 a page whose extension is missing: what, and the button 拡張機能を開く.
- [x] AC:6392 "`<folder>` の Dev Container をビルド中…": `info`, keyed, one line.
- [x] AC:11538 "コピーしました: `<text>`": `info`, one line.
- [x] AC:13841 the Orchestrator saving: `info`, keyed.
- [x] AC:4563 a command's output: `info`.
- [x] AC:4570 a command's failure: the raw `failure.message` as the whole summary.
- [x] AC:18059 a command's answer: `info` with a detail, where an info is one line.
- [x] AC:9344 "DevHub の画面が止まったため読み込み直しました。": the detail is `${page}: ${what}`, internal names; it is a result, an info.
- [x] AC:1548, 1970, 2207, 2521, 4365, 4473, 7966, 8591, 8896, 9250, 9291, 9302: a sentence from another module raised as an error with no detail and no action; each needs reading for the three parts (what, why, what to do).
- [x] `main/shell/noticeBoard.ts:344` "「`<label>`」を完了できませんでした。": the button's label quoted back, the cause as detail.
- [x] `main/shell/agentFailureNotices.ts:130` "「`<agent>`」: `<summary>`": a name as a prefix; the Agent should be a place the person can go to (an action), not a prefix.
- [x] `main/shell/agentFailureNotices.ts:155`: what happened and what DevHub will do.
- [x] `main/terminal/surfaces.ts:48` "ターミナルへのリクエストに失敗しました: …", `main/ptyHost/client.ts:262` "ターミナルのクライアントを接続できませんでした: …": the raw cause in the summary, the system's words.
- [x] `main/ptyHost/ptyView.ts:186` "The key … cannot be sent to a terminal": English.
- [x] `editor/page/controller.ts:865` "LSP トレースを読めませんでした: …", `:2646,2651,3257`, `editor/page/languageServers.ts:60,85,116`: `server: raw text`.
- [x] `editor/page/controller.ts:3249`: a prefix and two colons in one summary.
- [x] `editor/page/controller.ts:3136` "`<name>` は既にあります", `:4080` "`<name>` はありません", `editor/page/signature.ts:67` "シグネチャヘルプはありません", `:757,761,836,2692`: answers to what the person just asked, raised at the default level (`error`), so kept in the history and given a copy button; they are `info`.
- [x] `editor/page/controller.ts:1397` "`<names>` に保存していない変更があります".
- [x] `editor/page/controller.ts:3170`: a key path (`settings.toml の [[keybindings]]`).
- [x] `editor/page/controller.ts:4810` "エディタの設定の一部を適用できませんでした", `editor/page/picker/pickers.ts:447` "検索できませんでした", `editor/page/drops.ts:95`.
- [x] `editor/page/fileTree/tree.ts:398,424` "作成しませんでした: …", "名前を変更しませんでした: …": the reason after a colon; a refusal is a field in error in the dialog that asked, not a notice.
- [x] `main/orchestrator/events.ts:783-835` (`devhub --tell board で現状を確認してください`, and the like): these are written for the leader Agent; confirm none reaches the person's screen as a notice.
- [x] The page's own failures (`reportFailure` in `shell/agents/ConversationPane.tsx:308-476`, `shell/conversation/useDictation.ts:290-583`, `shell/conversation/pathLinks.tsx:179-378`, `shell/picker/PickerContext.tsx:550`): each goes through `shell/failure.ts:37` ("DevHub は処理を完了できませんでした。"); raise each and read it.

## 15. Settings

- [x] The toolbar is on `--chrome` with the sections as a centred row of tabs, a glyph over a caption, `--radius-medium` (`settings/settings.css:60-84`).
- [x] The page is one column of at most `--measure` (`settings/settings.css:196`).
- [x] Lines are parted by soft dividers (`settings/settings.css:239`).
- [x] L 3: group headings are upper-cased and letter-spaced (`settings/settings.css:200-207`).
- [x] L "a setting is a line: its name, a sentence under it, its control at the line's end": it is a two-column grid with the label right-aligned in the first column (`settings/settings.css:230-273`).
- [x] P 11.2 "the toolbar loses its bottom line": `--line` borders remain (`settings/settings.css:136,586,596,922`).
- [x] L 5 "states once": 10 stated states; L 2: 10 heights off the tokens (`settings/settings.css:346,409,729,1119`).
- [x] L 6 "Japanese UI", "the label": labels in English (`settings/sections.tsx:393` `Auto-compact`, `:1789` `Advisor`, `:2340` `Agent Action`).
- [x] No box around a group (`settings/settings.css:211` `.sf-box` only clips): look at a section.
- [x] A value the file has wrong is the field in error; a problem with the whole file is a strip on its severity's wash.
- [x] A row says no key path, type or default.
- [x] A select's menu is the menu under its control.

## 16. Task manager, token manager

- [x] L 5, L 2: the Task Manager states 4 of its own states and 7 heights off the tokens (`taskManager/taskManager.css`, guard seeds).
- [x] L 5, L 2: the token manager states 1 state and 1 height (`tokenManager/tokenManager.css`); letter-spacing at `:81`.
- [x] Their rows are the one row, their headings `--text-caption` semibold, their tables parted by `--line-soft`: open each.

## 17. Extension pages and their frames (P 13)

- [ ] P 13.1-13.2: there is no public sheet: no `--dh-` variable and no `dh-` class anywhere in the app (grep of `apps/desktop/src`: none).
- [ ] P 13.3: `ui.theme()` does not return roles from a public token list (no list exists).
- [ ] P 13.4: no contract version and no snapshot guard of the public names.
- [ ] P 13.5: an unknown `--dh-` name is not reported to the extension's problems.
- [ ] L 1 "`--line-strong` belongs to the control primitives": DevHub's own extension page uses it five times (`editor/page/extensionPage/page.css:123,316,542,572,789`).
- [ ] L 3: upper-casing (`editor/page/extensionPage/page.css:224`); L 2: 10 heights off the tokens (`:205,321,349,417,575,712`); L 5: 7 stated states.
- [?] The toolbar over an extension's frame ends in a `--line` hairline in both themes.

## 18. Empty, error and loading states

- [x] One empty state: a glyph in `--tertiary`, a title at `--text-body` medium, a sentence at `--text-small` in `--secondary` at most 320 wide, its buttons (`shell/styles/macos.css:704-744`).
- [x] L "an empty state says what this is, one fact, the action": it also has a "technical" block with a bordered well and a copy button (`shell/styles/macos.css:771-807`), a second form inside the one shape.
- [ ] L "at most one button": `.mac-empty-actions` is a row of several (`shell/styles/macos.css:744`).
- [x] In a list too small for it, the sentence alone on the label line (the Sidebar does: section 2).
- [x] Loading is the spinner in place of the glyph and nothing else: open a slow remote Workspace.

## 19. Tooltips, menus, scrollbars, focus

- [x] A tooltip is at most 480 wide, padded `--space-1` by `--space-2` (`shell/tooltip/tooltipPage.css:43-59`).
- [x] The tooltip is the float at the small corner and has no border (`shell/tooltip/TooltipApp.tsx` `mac-float`, `data-shape="code"`; `shell/tooltip/tooltipPage.css` `.tooltip-box`).
- [x] The tooltip uses no `--line-strong`: a link's underline is `--tertiary`, and its Copy is the small button (`shell/tooltip/tooltipPage.css`; `shell/tooltip/TooltipApp.tsx` `mac-button`).
- [x] The tooltip's marks, copy button and meter are sized from tokens, and its weights are the weight tokens (`shell/tooltip/tooltipPage.css`; the guard's baseline holds nothing for it).
- [x] A context menu is the system's own (`main/shell/contextMenu.ts`, `main/shell/menu.ts`).
- [x] One scrollbar for every sheet (`shell/styles/tokens.css:1035-1083`).
- [x] No focus mark at an offset anywhere (grep: no `outline-offset` above 0 in any sheet).
- [ ] L 5 "one focus mark": 18 rules still restate a state (section 0); each is a place the mark can differ.
- [x] A menu DevHub draws is the float (`--radius-medium`) padded `--space-1`, rows `--radius-small`, keys at the row's end, groups parted by a soft divider (`shell/styles/macos.css` `.mac-menu`, `.mac-menu-keys`; verified from source).
- [x] The focus mark shows on a primary and a destructive button: the 2px edge and a 1px gap of `--ground` inside it, 3px a side (`shell/styles/macos.css` `.mac-button:is([data-kind="primary"], [data-kind="destructive"]):focus-visible`; the gap was 2px and is now 1; verified from source).

## 20. Controls

- [x] One hit target (`shell/styles/macos.css:69-90` `.mac-hit`).
- [x] Button: 24, padded 12, `--radius-medium`, `--fill`, a reserved `--level-edge` border; primary, quiet and destructive as `data-kind`; hover and pressed by the fill's strength; disabled on `--wash` in `--tertiary` (`shell/styles/macos.css:120-197`).
- [x] A chip is the button a size down: 20, `--radius-small`, `--text-small` (`shell/styles/macos.css:197`).
- [x] Icon button: 24 with `--radius-medium`, or 20 with `--radius-small`, `--secondary` (`shell/styles/macos.css:256,274`).
- [x] Switch: 32 by 20, thumb 16, no border, the accent when on, the thumb travelling over `--motion-fast` (`shell/styles/macos.css:390-417`).
- [x] The row: `--row-height` or `--row-height-double`, padded 0 by 8, `--radius-medium`, parts 8 apart (`shell/styles/macos.css:440-463`).
- [x] The float: `--raised`, an elevation, no border, `--ground` set (`shell/styles/macos.css:1658-1688`).
- [x] The no-fill kind is `quiet` (`shell/styles/macos.css:169`).
- [x] Press changes the fill's strength and nothing scales (`shell/styles/macos.css` `.mac-button:active`).
- [x] A number field's width is from the scale (`shell/styles/macos.css` `.mac-field[type="number"]`).
- [x] Field: the well `--field` with a `--line` edge; hover `--field-hover` and `--line-strong`; in error the error's edge and a note; disabled `--field-disabled` (`shell/styles/macos.css` `.mac-field`, `.mac-field-note`; verified from source).
- [x] Badge: a pill 16 tall on `--wash-strong`; keycap 20 on `--wash` (`shell/styles/macos.css` `.mac-badge`, `.mac-keycap`).
- [x] A button's face carries no key: the answers' digits, the Orchestrator's task entries, the browser's take-over/hand-back/Esc and an extension page's buttons tell theirs in the tooltip (`designLanguage.test.ts`, "no button shows a key on its face").
- [x] Every key told is written one way, by `displayKeys` (`model/keyNotation.ts`), whatever notation it came in (a binding, an extension's `<C-d>`, a browser stroke); a DevHub control's tooltip reads its keys from the bindings in effect, main's table handed with the snapshot (`keysByLine`, `nameWithKeys`, `model/keybindings.ts`), never a literal nor the defaults, so a rebind changes every hint (statiolake/project-items#242).
- [x] Segmented control: quiet buttons with the chosen one filled (`shell/styles/macos.css` `.mac-segmented`; verified from source).

## 21. Status, flag, place chip, item link (P 18)

- [x] The flag is one pill (`.mac-flag`, used at `shell/agents/OrchestratorScreen.tsx:1186,1420,2731`).
- [x] The place chip is one component (`shell/components/PlaceChip.tsx`).
- [x] P 18.1: one status mark (section 9).
- [x] A count is drawn only in the status bar (`shell/statusBar/StatusBar.tsx:212`).
- [x] Every `AgentStatus`, every `TaskStateKind`, a gate and every `WorkState` has a mark with a shape no other has; the guard for it exists (`shell/components/StatusMark.tsx`, `shell/components/statusMark.test.tsx`).
- [x] An item link: the state's glyph (14) in its colour, the number in `--secondary`, 20 high, no ground until the pointer (`shell/styles/macos.css` `.mac-item-link`; `shell/agents/ItemRow.tsx` `ItemLink`; verified from source).
- [x] A place that has closed is the chip in `--tertiary` with no fill (`shell/styles/macos.css` `.mac-place-chip[data-closed]`; `shell/components/PlaceChip.tsx`; verified from source).

## 22. Motion (L 11, P 20-26)

- [x] The focus edge turns over `--motion-fast` (`shell/pane/panePage.css:106-158`).
- [x] The handle's width, opacity and elevation over `--motion-fast`; none under reduced motion (`shell/pane/panePage.css:256-362`).
- [x] The bond mark fades (`shell/pane/panePage.css:214-243`).
- [x] A notice arrives over `--motion-base` (`shell/styles/toast.css:47`).
- [x] The bell's count pops over `--motion-slower` with `--ease-pop` (`shell/styles/shell.css:222-290`).
- [x] A dialog's scrim fades over `--motion-fast` (`shell/styles/macos.css:559`).
- [x] A picker arrives over `--motion-base` with `--ease-enter` (`shell/styles/macos.css:880`).
- [x] The preview's cross-fade (`shell/styles/macos.css:1319`).
- [x] A switch, a row's ground, a button's fill under the press use `--motion-fast` (`shell/styles/macos.css:144,390,454`).
- [x] The lock's refusal (`shell/components/tabStrip/tabStrip.css` `devhub-tab-lock-*`).
- [x] The ripple (`shell/agents/orchestrator.css:1306`).
- [ ] L "only the tokens": durations are still written as literals in `conversation.css` (7) and `orchestrator.css` (5; e.g. `--nav-duration: 220ms` at `shell/agents/orchestrator.css:24`). In the shared sheets, the terminal's and the browser's every duration is a token or a multiple of one: the spinner turns in six `--motion-fast` and a mark left going in twenty-five `--motion-base` (`shell/styles/macos.css`, `mac-spin`), and the Sidebar's closing row breathes over ten `--motion-base` on `--ease-standard` (`shell/styles/shell.css`, `row-closing-breathe`).
- [x] L "the status bar's page changes": the old page's items fade out under the new (section 5).
- [x] L "the pane is dropped": the drag says where its ghost stood as it ends in a drop (`shell/pane/PaneApp.tsx`; `shell/window/paneDropOrigin.ts`), and the motion that draws the layout the drop made takes that rectangle, once, as where the pane is seen (`shell/window/paneGlide.ts`), so it travels from there at the pane curve while the others move as in any move. Read from source and held by `paneDropOrigin.test.ts`; not looked at in the simulated use. (The drop mark's cross-fade: `shell/pane/panePage.css`, `.pane-drop[data-leaving]`.)
- [?] Split, close, move, swap, rotate, equalize, resize by key, zoom: each plays at the pane curve (167; zoom 250; a key 83) and at once under reduced motion.
- [?] A glance arrives and leaves inside the card; detached, it is a split.
- [?] A tab opens, closes, is reordered; the current tab's ground cross-fades.
- [?] A tab group folds and unfolds ("not seen on screen" in the table).
- [?] A float leaves over `--motion-exit`; a tooltip that follows another within 300ms has no fade.
- [?] The stack closes up by a glide after a notice has gone.
- [?] The selection's old row fades; a Sidebar row arrives and leaves; nodes glide when the plan changes; the plan's lines cross-fade over `--motion-slow`.
- [?] A status mark's change cross-fades in its box; to done, the check pops.
- [?] A button becomes busy without changing width.
- [?] A message rises in and the transcript follows; a tool row's block grows from the row; the composer grows at once.
- [?] Input never waits: type, press and scroll during each of the above.

## 23. Light, dark, Increase Contrast, reduced motion

- [x] Every colour is `light-dark()` or derived from the anchors (`shell/styles/tokens.css`).
- [x] Increase Contrast changes one token, `--level-edge` (`shell/styles/tokens.css:820`).
- [x] Reduced motion zeroes the distance and scale tokens (`shell/styles/tokens.css:1100-1102`), and the sheets with loops have a block for it.
- [?] Both built-in themes: every surface in sections 1 to 21 in light and in dark (the guard holds the step and AA for the two inks; it does not see a state's colour used as text).
- [?] A theme from a terminal palette with a near-black background: the chrome is lifted to a visible step.
- [?] Under reduced motion a loop stands still in its resting look (the spinners in section 0 are six rules to check).
