/**
 * What a person can do that is not a command, and why: the one list
 * (`docs/keybindings.md` "The command line"). Every other act of a button,
 * a menu, a key or `devhub --tell` is a command of the one table
 * (`model/commands.ts`, the Editor's registry, the extensions' and the
 * person's own), which the command line names and its key, the line and
 * the button run alike.
 *
 * Two parts, each read by a test that fails when something new is not in
 * it (`actsOutsideCommands.test.ts`):
 *
 * - `PRESSES`: the presses of the window's pages (`onClick`, `onSelect`,
 *   an `AskButton`'s `ask`, an `IconButton`'s `onPress`, under `shell/`) and of main's menus (a menu item's `click` under
 *   `main/`) that run no command, counted per file by why. A press that
 *   runs a command calls `runCommandLine` or `commandLineRun` (a page,
 *   `shell/window/runCommandLine.ts`, which says a refusal) or
 *   `runCommand` (a menu), or the file's own function that does (`runs`). A file that is
 *   not listed has no other press: a new button that does not run a
 *   command fails the test until it does, or until it is counted here
 *   with why.
 * - `OTHER_ACTS`: acts that are no press of a page, with why.
 *
 * The pages read are the window's (`shell/`), the Editor's (`editor/page/`),
 * DevHub's other windows (`settings/`, `taskManager/`, `tokenManager/`, a
 * page's overlay `pageOverlay/`) and the phone's own (`web/`): each runs a
 * command as the window's do (Settings through its bridge's
 * `runCommandLine`, the phone through its call, which runs only
 * the phone's commands: `model/phoneCommands.ts`).
 */

/** Why an act is not a command. */
export const WHY = {
  row: "An act on the one row, tab, card, message, task, member, notice or server pressed, not on the selection: where the same act on the selection exists, it is that command (select_entry, rename_selection, close_selection, restart_agent, close_workspace, add_agent, browser_close_tab, …).",
  view: "It changes only how the element pressed is drawn (a fold, a popover or menu opened, a split or the source shown, a filter, a scroll to it): there is nothing to run by name.",
  answer:
    "It answers what is in front of it: a dialog's or a card's question, a form's or composer's send, save or cancel, a picker's row, a field's own controls (dictation, attachments).",
  content:
    "It opens, enlarges or copies one piece of content where it is drawn (a link, a picture, a diagram, a code block, a path, a reference).",
  primitive:
    "A primitive that runs what its caller hands it (`onPress`, `action.run`): the act is its caller's.",
  window:
    "The window's own: closing a window from the menu bar, the Mac's, the same in every app.",
  setting:
    "It edits the Settings form in front of it: a value, an entry of a setting's list added, removed or moved, a key recorded or unbound, a default restored. What it saves is the settings file's, which holds the same values.",
  settings:
    "An act of a Settings section on what the section shows, answered there: an extension's install, allow, retry and the sync of all, a trusted place revoked, one not trusted asked about, the phone's sign-ins ended, a voice model fetched, cancelled or retried, a secret registered or removed, the terminals' socket moved, the runtimes checked again, what could not be read, read again.",
  extension:
    "An extension page's own control, drawn by DevHub for it (a field, a row, a column's sort, a toolbar's button): the act is the extension's, whose commands are its `palette` entries.",
  phone:
    "The phone's own page (`web/`): its sign-in and sign-out, its router's moves (back, to the Orchestrator), a notice of its own put away. The phone's, not DevHub's to run.",
  todo: "Not a command yet: an act of its own that should be one.",
} as const;

export type Why = keyof typeof WHY;

/** The presses of one file that run no command, counted by why. */
export interface PressesOutsideCommands {
  /** The file, from `apps/desktop/src`. */
  readonly source: string;
  /** The file's own functions that run a command: a press calling one is a command's. */
  readonly runs?: readonly string[];
  /** How many of its presses run no command, by why. */
  readonly presses: Readonly<Partial<Record<Why, number>>>;
  /** What the `todo` ones are. */
  readonly todo?: string;
}

export const PRESSES: readonly PressesOutsideCommands[] = [
  { source: "shell/agents/AutomaticMenu.tsx", presses: { view: 1 } },
  { source: "shell/agents/EndedConversation.tsx", presses: { row: 2 } },
  { source: "shell/agents/BackButton.tsx", presses: { view: 1 } },
  { source: "shell/agents/GateDetails.tsx", presses: { view: 1 } },
  { source: "shell/agents/GraphPopover.tsx", presses: { view: 1 } },
  { source: "shell/agents/ItemRow.tsx", presses: { view: 2 } },
  { source: "shell/agents/OrchestratorComposer.tsx", presses: { answer: 2 } },
  { source: "shell/agents/QuickReplies.tsx", presses: { answer: 2 } },
  { source: "shell/agents/OrchestratorGitHub.tsx", presses: { content: 1 } },
  { source: "shell/agents/OrchestratorLinks.tsx", presses: { content: 1 } },
  // What was written is put back to the memory as it is now.
  {
    source: "shell/agents/OrchestratorMemoryEditor.tsx",
    presses: { answer: 1 },
  },
  { source: "shell/agents/OrchestratorOffscreen.tsx", presses: { view: 1 } },
  { source: "shell/agents/OrchestratorSheet.tsx", presses: { answer: 2 } },
  { source: "shell/agents/PlanNode.tsx", presses: { view: 1 } },
  // An action sent to the Agent its row is of.
  { source: "shell/agents/SmartButtons.tsx", presses: { row: 1 } },
  { source: "shell/agents/TaskAgents.tsx", presses: { row: 1 } },
  { source: "shell/agents/TaskEntries.tsx", presses: { row: 1 } },
  { source: "shell/agents/TaskHead.tsx", presses: { row: 2 } },
  // A checked row runs its caller's `toggle`: the auto actions' (the
  // pressed Agent's, a row), an Agent's browser grants (each its command
  // in the window, `browser_access_*`). The last row is its caller's `back`:
  // an Agent's grants put back to the settings (`agent_access_reset`).
  { source: "shell/components/CheckMenu.tsx", presses: { primitive: 2 } },
  // Its press, on either of its faces, is its caller's `ask`, counted there.
  { source: "shell/components/AskButton.tsx", presses: { primitive: 2 } },
  // Its press is its caller's `onPress`, counted there.
  { source: "shell/components/IconButton.tsx", presses: { primitive: 1 } },
  // A row of a list walked from a field takes what its list hands it.
  { source: "shell/components/BackToEnd.tsx", presses: { primitive: 1 } },
  { source: "shell/components/ListRow.tsx", presses: { primitive: 1 } },
  { source: "shell/components/PlaceChip.tsx", presses: { primitive: 1 } },
  { source: "shell/components/Segmented.tsx", presses: { primitive: 1 } },
  // A row marked, a row's fold.
  { source: "shell/components/TreeTable.tsx", presses: { view: 3 } },
  { source: "shell/components/shell/Dialog.tsx", presses: { answer: 1 } },
  {
    source: "shell/components/shell/SurfaceState.tsx",
    presses: { primitive: 1 },
  },
  { source: "shell/components/sidebar/AgentRow.tsx", presses: { row: 1 } },
  {
    source: "shell/components/sidebar/WorkspaceRow.tsx",
    presses: { row: 1, content: 2 },
  },
  { source: "shell/components/sidebar/rowParts.tsx", presses: { row: 2 } },
  {
    source: "shell/components/tabStrip/TabStrip.tsx",
    presses: { primitive: 4 },
  },
  {
    source: "shell/conversation/BackgroundTasks.tsx",
    presses: { view: 1, answer: 1, row: 2 },
  },
  { source: "shell/conversation/Clip.tsx", presses: { view: 1 } },
  { source: "shell/conversation/Composer.tsx", presses: { answer: 1 } },
  { source: "shell/conversation/attachedImages.tsx", presses: { answer: 1 } },
  { source: "shell/conversation/Confirm.tsx", presses: { answer: 2 } },
  {
    source: "shell/conversation/ConversationSurface.tsx",
    presses: { view: 1 },
  },
  { source: "shell/conversation/CopyButton.tsx", presses: { content: 1 } },
  { source: "shell/conversation/CopyDetail.tsx", presses: { content: 1 } },
  {
    source: "shell/conversation/CredentialQuestionCard.tsx",
    presses: { answer: 1 },
  },
  { source: "shell/conversation/Diagram.tsx", presses: { content: 1 } },
  { source: "shell/conversation/EntryParts.tsx", presses: { view: 1 } },
  { source: "shell/conversation/FieldDictation.tsx", presses: { answer: 3 } },
  { source: "shell/conversation/FileEmbed.tsx", presses: { content: 1 } },
  { source: "shell/find/FindBar.tsx", presses: { answer: 5 } },
  { source: "shell/conversation/Lightbox.tsx", presses: { view: 3 } },
  { source: "shell/conversation/Markdown.tsx", presses: { content: 1 } },
  { source: "shell/conversation/MarpPreview.tsx", presses: { view: 4 } },
  // This conversation's side questions cleared; an answer put in the composer.
  {
    source: "shell/conversation/SideQuestions.tsx",
    presses: { row: 1, content: 1 },
  },
  {
    source: "shell/conversation/McpPanel.tsx",
    presses: { view: 1, answer: 3, row: 2 },
  },
  { source: "shell/conversation/MessageBox.tsx", presses: { answer: 2 } },
  { source: "shell/conversation/Picture.tsx", presses: { primitive: 2 } },
  {
    source: "shell/conversation/PreviewFigure.tsx",
    presses: { view: 1, content: 2 },
  },
  {
    source: "shell/conversation/QueuedMessages.tsx",
    presses: { row: 3, answer: 2 },
  },
  { source: "shell/conversation/RasterPreview.tsx", presses: { content: 1 } },
  { source: "shell/conversation/RefLink.tsx", presses: { content: 1 } },
  // A picture of another site's, asked for: nothing is fetched before.
  { source: "shell/conversation/RemotePicture.tsx", presses: { content: 1 } },
  { source: "shell/conversation/RequestCard.tsx", presses: { answer: 2 } },
  {
    source: "shell/conversation/SettingPicker.tsx",
    presses: { view: 1, answer: 1 },
  },
  // Where its work is drawn: beside the conversation or here, over the pane.
  { source: "shell/conversation/SubagentCard.tsx", presses: { view: 2 } },
  // A row's requests about the goal or the loop it shows, each the one its
  // line in the composer makes (`model/goal.ts`, `model/agentLoop.ts`).
  { source: "shell/conversation/StandingBar.tsx", presses: { row: 1 } },
  { source: "shell/conversation/SubagentMessage.tsx", presses: { answer: 1 } },
  // A pane's fold (its header and its twisty), over the whole pane and back,
  // and the side questions' pane put away, which their line opens again.
  { source: "shell/conversation/SubagentPanes.tsx", presses: { view: 5 } },
  { source: "shell/conversation/ToolCall.tsx", presses: { row: 1 } },
  // 続ける under what stopped a turn: the message it sends to this conversation.
  { source: "shell/conversation/TranscriptLines.tsx", presses: { answer: 1 } },
  {
    source: "shell/conversation/UserView.tsx",
    presses: { view: 1, answer: 1 },
  },
  { source: "shell/conversation/pathLinks.tsx", presses: { content: 1 } },
  // A comment's send and its removal.
  {
    source: "shell/pageHost/BrowserComments.tsx",
    runs: ["run"],
    presses: { answer: 2 },
  },
  // Why the person cannot do what an Agent asked, given up.
  { source: "shell/pageHost/BrowserPage.tsx", presses: { answer: 1 } },
  // A site's question, a page's dialog.
  { source: "shell/pageHost/BrowserQuestion.tsx", presses: { answer: 1 } },
  // A tab shown, closed, the overflow's next; a group's fold.
  { source: "shell/pageHost/BrowserTabs.tsx", presses: { row: 3, view: 1 } },
  {
    // Its acts on its page are its commands (`browser_*`, and 引き継ぐ /
    // 返す `browser_take_over`); what is left is the + menu and the field
    // for words with the hand-back.
    source: "shell/pageHost/BrowserToolbar.tsx",
    runs: ["run", "then", "press"],
    presses: { view: 2 },
  },
  { source: "shell/pageHost/GroupPage.tsx", presses: { row: 3, answer: 3 } },
  // A pane's presses are `pane` lines (`act`, `paneCommands.ts`).
  { source: "shell/pane/PaneApp.tsx", runs: ["act"], presses: {} },
  { source: "shell/pane/PaneHandle.tsx", runs: ["act"], presses: {} },
  { source: "shell/picker/TrustReview.tsx", presses: { answer: 2 } },
  // An item's exclusive choices run its `choose`, which is each choice's
  // command (`orchestrator_<mode>`), its checks their `toggle`
  // (`browser_access_*`; a terminal's, its `pane access` line), and its
  // press.
  { source: "shell/statusBar/StatusBar.tsx", presses: { primitive: 1 } },
  { source: "shell/toasts/NoticeParts.tsx", presses: { row: 2 } },
  // Its links and its path's copy; and, beside a meter, the key that line is
  // about registered or read again (`register_secret` opens the page with no
  // key named).
  { source: "shell/tooltip/TooltipApp.tsx", presses: { content: 2, row: 1 } },
  // The Editor's page.
  { source: "editor/page/extensionPage/Form.tsx", presses: { extension: 2 } },
  { source: "editor/page/extensionPage/List.tsx", presses: { extension: 1 } },
  { source: "editor/page/extensionPage/Table.tsx", presses: { extension: 2 } },
  {
    source: "editor/page/extensionPage/Toolbar.tsx",
    presses: { extension: 1 },
  },
  {
    source: "editor/page/extensionPage/viewParts.tsx",
    presses: { extension: 1 },
  },
  // A row's press, and a folder that was not read listed again.
  { source: "editor/page/fileTree/FileTree.tsx", presses: { row: 2 } },
  // A row picked, a payload unfolded, the list emptied or followed again;
  // the rows copied.
  {
    source: "editor/page/lspTrace/TraceView.tsx",
    presses: { row: 2, view: 3, content: 4 },
  },
  // Settings (its Theme: Preview… runs `preview_color_theme`).
  { source: "settings/Collection.tsx", presses: { view: 1, setting: 5 } },
  { source: "settings/ExtensionsGroup.tsx", presses: { settings: 7 } },
  { source: "settings/PhoneGroup.tsx", presses: { view: 2, settings: 1 } },
  // The value typed saved, cleared or given up, or not registered now; the
  // site that makes a key opened; a secret removed.
  {
    source: "settings/SecretsSection.tsx",
    presses: { view: 1, answer: 5, content: 1, settings: 1 },
  },
  { source: "settings/SettingsApp.tsx", presses: { view: 2 } },
  {
    source: "settings/TrustSection.tsx",
    presses: { view: 3, answer: 3, settings: 2 },
  },
  { source: "settings/VoiceGroup.tsx", presses: { view: 1, settings: 3 } },
  // The search's ways to a found row and to a found screen are views.
  {
    source: "settings/controls.tsx",
    presses: { setting: 2, view: 3, settings: 1 },
  },
  { source: "settings/ActionsSection.tsx", presses: { view: 1 } },
  {
    source: "settings/AdvancedSection.tsx",
    presses: { setting: 2, settings: 1, content: 2 },
  },
  { source: "settings/AgentsSection.tsx", presses: { view: 1 } },
  { source: "settings/EditorSection.tsx", presses: { view: 1, setting: 1 } },
  { source: "settings/GeneralSection.tsx", presses: { settings: 2 } },
  { source: "settings/KeyboardSection.tsx", presses: { setting: 3 } },
  { source: "settings/TerminalSection.tsx", presses: { settings: 1 } },
  { source: "settings/WorkspacesSection.tsx", presses: { view: 1 } },
  // The Task Manager's and the Token Manager's rows, sorts and copies; a
  // process's own act on its row.
  {
    source: "taskManager/TaskManagerApp.tsx",
    presses: { row: 1, content: 1 },
  },
  { source: "tokenManager/TokensView.tsx", presses: { content: 1 } },
  // 引き継ぐ over the one page an Agent operates: it takes that page's
  // browser over, as the pane's toolbar does; `browser_take_over` toggles
  // the selected Workspace's, and would hand it back on a second press.
  { source: "pageOverlay/PageOverlayApp.tsx", presses: { row: 1 } },
  // The phone's own page (its shared pages' presses are counted above).
  { source: "web/SignIn.tsx", presses: { phone: 1 } },
  { source: "web/StatusSheet.tsx", presses: { view: 2, primitive: 1 } },
  { source: "web/WebApp.tsx", presses: { phone: 2 } },
  { source: "web/phoneUi.tsx", presses: { phone: 1, answer: 4 } },
  // A link's own menu: the link right-clicked.
  { source: "main/browser/workspaceBrowser.ts", presses: { content: 1 } },
  // A page's context menu: its items are the page's row menus (`row`).
  { source: "main/shell/contextMenu.ts", presses: { row: 1 } },
  { source: "main/shell/menu.ts", presses: { window: 2 } },
];

/** What is not a command and is no press of a page or a menu item, and why. */
export const OTHER_ACTS: readonly {
  readonly what: string;
  readonly why: string;
  /** It should be a command of the line, and is not yet. */
  readonly todo?: true;
}[] = [
  {
    what: "`forward_prefix`, `open_command_line` and the Editor's `:` (`action:exCommandLine`) on the command line",
    why: "Commands, left off the line only (`NOT_ON_THE_LINE`): a key to pass on, which a line has none of, and the line itself, which naming would only open again.",
  },
  {
    what: "The menu bar's window roles (About, Services, Hide, Minimize, Zoom, Enter Full Screen, Bring All to Front) and the Edit menu",
    why: "The Mac's own, the same in every app, answered by the window and by each surface's editing keys (`editingCommands.ts`).",
  },
  {
    what: "An extension page's own actions (a row's menu, a toolbar's button, a key in its view)",
    why: "The page's, in its own frame, as an Editor's keys are the Editor's; the extension's commands are its `palette` entries, which are commands.",
  },
  {
    what: "The Editor's motions, text objects and operators, and insert mode's actions",
    why: "The key grammar's parts (a target, or what waits for one), and acts on what is being typed where no line is open; the Editor's actions and aliases are commands (`action:<id>`, `alias:<id>`).",
  },
  {
    what: "The picker's and a text field's commands (`picker:*`, `field:*`, `model/pagePlaces.ts`)",
    why: "Keys of the picker or field in front, bound in its place: while a command line is open it has the keys, and there is no picker or field for them to act on.",
  },
  {
    what: "The status bar items' presses that run no command: the Orchestrator summary's state count (a jump to its next node), the Editor's 未信頼 item, the terminal's ブロードキャスト item, a managed Agent's 直接対話 item",
    why: "Status items are not presses the count reads (`press:` of `useStatusItems`); the rest run their commands (`orchestrator_recheck`, `lsp info`). The jump is a view's. 未信頼 puts the question of trust for the folder of the Workspace it is drawn in, which the person alone answers, on its sheet. ブロードキャスト stops the broadcast of the tab it is drawn for, and `toggle_broadcast` toggles the selected Workspace's; 直接対話 first sends what is in that conversation's composer, then turns its own Agent's direct talk, and `toggle_direct_talk` turns the selected Agent's: each is an act on the one place the item is drawn for (`row`).",
  },
  {
    what: "`devhub --tell secrets set|list|delete …`, and what the Settings window's page of secrets does with one row",
    why: "A secret's value is typed in the page's masked field or read from stdin, never from a line that is kept or shown; `register_secret` opens the page.",
  },
  {
    what: "`devhub --tell debug keys`, `perf`, `debug cpu-profile`",
    why: "Diagnostics whose answer is a report for a terminal or a bug report.",
  },
];
