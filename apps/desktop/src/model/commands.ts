/**
 * Every command a DevHub chord can raise, in one list.
 *
 * Command-Q is DevHub's prefix, the way Ctrl-Q is the prefix in the terminal
 * multiplexer this app is meant to replace. Every DevHub-level command is a
 * two-stroke chord: Command-Q, then one ordinary key. Nothing is a single
 * shortcut, because DevHub's surfaces are whole applications — a VS Code
 * workbench, an xterm — and a single key taken from them is a key their own
 * users lose (see `main/shell/menu.ts`, which deliberately has no
 * accelerators).
 *
 * The bindings are modelled on the person's existing multiplexer environment
 * (`prefix = ctrl+q` there, `Command-Q` here) so the muscle memory carries
 * over unchanged. Keys are written in Vim notation, as every binding is
 * (`model/keybindings.ts`, `model/vimKeys.ts`): `<D-q>N` is Command-Q,
 * then Shift-N; a stroke is the character it produces (`{`, `N`, `<lt>`),
 * never the physical key. The table below says them as the help does.
 *
 * # Why a registry, and not a table of key→behaviour
 *
 * A chord used to be a key with an action inlined beside it, and that shape had
 * exactly one reader. Now three things have to agree about the same set: the
 * dispatcher that runs a chord, the configuration file that rebinds one, and
 * the Settings window that lists them. So the *command* is the thing with an
 * identity — a snake_case id DevHub owns, the way `agent_actions` ids are owned
 * (`model/agentActions.ts`) — and a key is only ever a way to reach one.
 *
 * That is what makes the rest of it decidable:
 *
 * - **Many keys may name one command; one key may never name two.** A stroke
 *   has to do one thing; a command may be reachable from two habits.
 * - The help overlay is rendered from this list, so it cannot be out of date.
 * - A configuration naming an id that is not here is a diagnostic rather than a
 *   silently dead binding.
 *
 * # The default table
 *
 * | Chord                       | Command                   |
 * | --------------------------- | ------------------------- |
 * | `Cmd+Q Cmd+Q`               | `forward_prefix`          |
 * | `Cmd+Q )` / `(`             | `next_workspace` / `previous_workspace` |
 * | `Cmd+Q Cmd+]` / `Cmd+[`     | `next_agent` / `previous_agent` |
 * | `Cmd+Q }` / `{`             | `next_unread_agent` / `previous_unread_agent` |
 * | `Cmd+Q N` / `Cmd+N`         | `next_tab`                |
 * | `Cmd+Q Alt+↑` / `Alt+↓`     | `move_entry_up` / `move_entry_down` |
 * | `Cmd+Q P` / `Cmd+P`         | `previous_tab`            |
 * | `Cmd+Q G`                   | `open_tab_picker`         |
 * | `Cmd+Q 0`…`9`               | `select_entry_0`…`9`      |
 * | `Cmd+Q Cmd+J`               | `toggle_workspace_agent`  |
 * | `Cmd+Q Cmd+Shift+J`         | `toggle_scratch`          |
 * | `Cmd+Q Shift+O`             | `toggle_orchestrator`     |
 * | `Cmd+Q +`                   | `orchestrator_request`    |
 * | (unbound)                   | `show_terminal`           |
 * | `Cmd+Q Cmd+B`               | `show_browser`            |
 * | `Cmd+Q Cmd+E`               | `show_editor`             |
 * | (command line only)         | `toggle_markdown_preview` |
 * | (command line only)         | `open_in_builtin_browser` / `open_in_system_browser` |
 * | `Cmd+Q Cmd+T`               | `browser_take_over`       |
 * | (command line only)         | `toggle_terminal_agents`  |
 * | (command line only)         | `terminal_access_full` / `_text` / `_off` |
 * | (command line only)         | `browser_access_full_session` / `_private` / `_send_files` / `_receive_files` / `_fill_logins` |
 * | (command line only)         | `agent_access_secrets_for_programs` |
 * | `Cmd+Shift+C` over a browser | `browser_pick_element`   |
 * | a browser's keys over a browser pane | `browser_back`, `browser_reload`, … (`BrowserCommandId`) |
 * | (command line only)         | `import_from_browser`  |
 * | (command line only)         | `save_clipboard_as_secret` / `migrate_secrets` |
 * | `Cmd+Q E`                   | `focus_editor`            |
 * | (command line only)         | `focus_sidebar`           |
 * | (command line only)         | `focus_status_bar`        |
 * | `Cmd+Q Cmd+S`               | `resume_picker`           |
 * | `Cmd+Q B`                   | `toggle_sidebar`          |
 * | `Cmd+Q F`                   | `add_workspace`           |
 * | `Cmd+Q Shift+A`             | `add_agent`               |
 * | `Cmd+Q I`                   | `open_issue_picker`       |
 * | `Cmd+Q A`                   | `send_agent_action`       |
 * | `Cmd+Q R`                   | `rename_selection`        |
 * | `Cmd+Q X`                   | `close_selection`         |
 * | `Cmd+Q Shift+R`             | `restart_agent`           |
 * | `Cmd+Q Shift+W`             | `close_workspace`         |
 * | `Cmd+Q Shift+M`             | `toggle_workspace_managed` |
 * | `Cmd+Q Cmd+Shift+T`         | `reopen_closed`           |
 * | (command line only)         | `open_recently_closed`    |
 * | `Cmd+Q Cmd+R`               | `refresh_repositories`    |
 * | `Cmd+Q U`                   | `mark_agent_unread`       |
 * | `Cmd+Q Shift+D`             | `dismiss_alert`           |
 * | `Cmd+Q D`                   | `detach_page`             |
 * | `Cmd+Q Cmd+M`               | `open_notification_history` |
 * | (command line only)         | `clear_notification_history` |
 * | `Cmd+Q Shift+,`             | `open_settings`           |
 * | (command line only)         | `open_log`                |
 * | (command line only)         | `open_files_privacy_settings` / `open_full_disk_access_settings` |
 * | (command line only)         | `preview_color_theme`     |
 * | (command line only)         | `open_task_manager`       |
 * | (command line only)         | `open_token_manager`      |
 * | (command line only)         | `install_cli`             |
 * | (command line only)         | `restart_terminals`       |
 * | (command line only)         | `toggle_broadcast`        |
 * | (command line only)         | `orchestrator_full` / `orchestrator_saving` / `orchestrator_off` / `orchestrator_mode` |
 * | (command line only)         | `orchestrator_start` / `orchestrator_restart` / `orchestrator_clean_restart` |
 * | (command line only)         | `delete_task` / `delete_task_and_worktree` |
 * | `Cmd+Q ?`                   | `show_chord_help`         |
 * | `Cmd+Q :`                   | `open_command_line`       |
 * | `Cmd+Q ,` / `.`             | `navigate_back` / `navigate_forward` |
 * | `Cmd+Q Y` / `Shift+Y`       | `copy_link` / `copy_markdown_link` |
 *
 * The bare letters and arrows not in this table are the pane keys
 * (`PANE_DEFAULT_KEYS` in `model/paneCommands.ts`): every key that acts on
 * DevHub's UI is under the prefix, the whole table in `docs/keybindings.md`.
 *
 * # The decisions behind that table
 *
 * **Scratch is entry 0 and part of the workspace cycle.** It is a row of the
 * sidebar like any other, it is where the global terminal and the folderless
 * workbench live, and a cycle that skipped it would make `Cmd+Q )` and
 * `Cmd+Q 0` disagree about what the list is. `Cmd+Q 1`…`9` are the first
 * nine workspaces, counted without Scratch. One list, one order: Scratch, then
 * the workspaces in sidebar order, wrapping at both ends.
 *
 * **`Alt+↑` and `Alt+↓` move the row instead of moving to it.** The order of
 * the Sidebar is something a person can set (`model/workspaceOrder.ts`), and
 * every act in DevHub has to be reachable from the keyboard — a list that could
 * only be arranged by dragging would be a list some people cannot arrange. The
 * row moves among its siblings and no further: a repository past the other
 * repositories, taking its worktrees; a worktree within its own group; an Agent
 * within its own workspace. That is the same rule the drag obeys, so a move the
 * pointer cannot make is a move this cannot make either, and it is a no-op at
 * either end rather than a wrap — one keystroke that jumped the length of the
 * Sidebar would be a keystroke nobody could aim.
 *
 * The arrows are also live in the Sidebar itself, unmodified by the prefix, so
 * focusing the Sidebar and then `Alt+↑` arranges a whole list without re-arming anything.
 * That is not a second implementation: the Sidebar raises the same intent this
 * command does, computed by the same function.
 *
 * **Three ways of stepping, because there are three lists.** The sidebar is a
 * tree, and "the next thing" means something different depending on which level
 * you are working at: `)`/`(` step the *workspaces*, `Cmd+]`/`Cmd+[` step
 * the *Agents* — every Agent there is, in sidebar order, not only the ones
 * under the workspace you happen to be in, because an Agent is the unit of work
 * and which folder it belongs to is not what you are cycling through — and
 * `N`/`P` step the tabs of the Workspace, or with the keyboard on the
 * Sidebar every row of the tree in order without caring which kind it is. Three commands rather
 * than one that guesses, because a guess would be wrong a third of the time and
 * there would be no way to ask for the other two.
 *
 * **Shift narrows the same cycle to unread Agents.** `{`/`}` walk the same
 * ring, in the same order, from the same place, and stop only on an Agent that
 * is owed a look (`unread`, the rule in `wantsAttention`). It is a filter over
 * one cycle rather than a second cycle: "the next one" and "the next one I have
 * not seen" are the same question with the list narrowed, so they are the same
 * ring with a predicate, and the shifted key is the narrower answer everywhere
 * else in this table too. With nothing unread it is a no-op, like every other
 * chord with nothing to act on.
 *
 * **`Cmd+Q ,` and `Cmd+Q .` are Back and Forward.** The keys under `<` and
 * `>`; `h` and `l` go to the pane that way. They have no key without the
 * prefix: a key of DevHub's that is not the page's own is always after the
 * prefix, so every key without it is the page's (`docs/keybindings.md`,
 * "Only the prefix"; `commands.test.ts` holds the defaults to it).
 *
 * **`Cmd+Q G` is the same list as a picker.** Stepping is for the neighbour;
 * the picker is for the one you can name. It is the ordinary picker component,
 * so `Return` activates and `Command-Return` mounts an Agent beside its
 * workbench — the same two gestures the workspace picker has, because they mean
 * the same two things.
 *
 * **`Cmd+Q Cmd+J` goes between a Workspace and its Agent.** From the
 * Workspace's row it selects the Agent you were last in there, or its first
 * Agent if you have not been in any (`lastAgentId`, kept across a restart);
 * from an Agent it selects its Workspace. Either way what is shown is the
 * Workspace's tree, with the keys at the selected one's place. A Workspace
 * with no Agents has nowhere to go, so it is a no-op there.
 *
 * **Moving between panes is the pane commands' (`model/paneCommands.ts`).**
 * A Workspace's terminals, Agents, browser tabs, pages and Editor are the
 * panes of its one layout tree (`docs/decisions/layout.md`); `pane go` moves
 * the keys by direction (`Cmd+Q H J K L`), the Orchestrator row's two panes
 * (its board and its leader) among them. `show_terminal`, `show_browser`
 * and `show_editor` bring one of the Workspace's pages to its pane, with
 * the keys in it.
 *
 * **`Cmd+Q Cmd+Shift+J` is the way back out of Scratch.** Scratch is where the
 * global terminal is, and what a person does with it is *leave what they were
 * doing, use it, and come back* — which is one gesture, not two, and the second
 * half of it is the half no other chord can do: `Cmd+Q 0` gets you there, and
 * nothing gets you back except remembering which of nine rows you were on.
 * So this chord is the pair of jumps under one key, and the thing it remembers
 * is exactly one selection — where you were *when you jumped*, context and
 * place both.
 *
 * It is written down by this command and by nothing else. "Where you were" is
 * not "the previous selection": a chord that followed every selection change
 * would come back to whatever you last clicked on the way to Scratch, which is
 * not what you left. It is kept in memory only — after a restart there is
 * nothing to come back to, and the chord is a no-op on Scratch, like every
 * other chord with nothing to act on. So is a jump back to a workspace or an
 * Agent that has been closed in the meantime: the way out has gone, and
 * inventing another one would land you somewhere you never were.
 *
 * Two chords about "the other thing" on one physical J — Command steps to
 * the Workspace's Agent, and Shift steps out to Scratch and back.
 *
 * **`Cmd+Q X` closes what is selected, and `Cmd+Q Shift+W` closes the
 * workspace.** They are the same command on a workspace row on purpose: there
 * is one rule for "get rid of this workspace" and two keys that reach it, the
 * way the multiplexer's `kill-pane` and `kill-window` fall together when a
 * window holds one pane. On an Agent, `X` closes the Agent — so the pair reads
 * as "close the small thing" and "close the big thing", and `X` is whichever of
 * the two you happen to be standing on.
 *
 * **`Cmd+Q Cmd+Shift+T` reopens what was closed last, and again goes further
 * back.** The browser's Reopen Closed Tab, under the browser's own stroke: the most recently closed Agent or Workspace comes back — a Workspace
 * opened again on its folder, the same way it was open (its machine, its dev
 * container), with the Agents that were closed with it; an Agent started
 * again in its Workspace *resuming the session it was in*, never a fresh one
 * under its old name. Each press takes one entry off a bounded stack, so
 * pressing again reaches the one closed before that. With nothing closed it
 * is a no-op, like every chord with nothing to act on. The rules — what an
 * entry remembers, what cannot come back and what is said then — are
 * `model/recentlyClosed.ts`'s. `open_recently_closed` is the same stack as a
 * picker, for the one that is not on top; command line only, because it is the
 * rarer of the two and the chord is the habit.
 *
 * **Closing a worktree deletes it.** A worktree is a folder git made so that
 * work could happen somewhere; closing the workspace and leaving the folder
 * behind is how a machine fills with directories nobody can account for. So
 * there is one path (`closeWorkspaceOrWorktree`, in
 * `main/shell/appController.ts`) for the chord, for `X` and for the sidebar's
 * own button, and it asks before destroying anything that cannot be rebuilt —
 * with three answers, because there really are three: keep the worktree and
 * just close the workspace, delete it anyway, or do nothing.
 *
 * **Rename means the selected Agent.** A workspace is named by the folder it is
 * open on, so there is nothing about it to rename; an Agent has a display name
 * a person chose. With a workspace row or Scratch selected the chord is a
 * no-op, like every other chord with nothing to act on.
 *
 * **`Cmd+Q B` collapses the Sidebar to an icon rail, and never to nothing.**
 * The width a workbench gets back is most of it, and what stays is the column
 * that answers the two questions the Sidebar exists to answer at a glance:
 * what is open, and which Agent wants you. A Sidebar that vanished would take
 * both away — and would leave the window's traffic lights sitting on somebody
 * else's application, because the Sidebar is the window's drag handle and the
 * lights' band. So the rail is as narrow as the lights allow and no narrower,
 * and it is the same rows in the same order with the words taken off.
 *
 * **`focus_sidebar` is the way *into* the chrome, and Escape is the way out.**
 * Every other chord here changes what is selected and leaves the keyboard on
 * the surface, because that is where a person types. But the Sidebar is a
 * real tree with arrows, Home/End, a row menu and two resize handles, and none
 * of it could be reached: a workbench is a native view that never gives Tab
 * back, and the Agent pane is an xterm that eats it. So there is one command
 * that puts the keyboard on the selected row, and from there the tree's own
 * keyboard is live. Escape hands the keyboard back to whatever is on screen,
 * which is the same one answer `ShellWindow.focusSurface` gives everybody
 * else. It was `Cmd+Q S`; the command is *command line only* now (`Cmd+Q :`,
 * "Focus the sidebar") — a click on a row reaches the Sidebar as well, and a
 * person who wants a key for it can bind one in `[[keybindings]]`. `S` itself
 * is unbound: it was a terminal split below for a while, which went when
 * DevHub stopped tiling terminals.
 *
 * **`Cmd+Q U` marks the selected Agent unread.** Reading an Agent is automatic
 * — opening it is reading it — so un-reading it has to be something you can
 * say, and until now the only way to say it was a right-click. It is the same
 * intent the row menu dispatches, not a second one.
 *
 * **`Cmd+Q Shift+D` puts the alert away.** A failure is retired by three things and
 * one of them is the person dismissing it (`shell/alertLifetime.ts`); the `×`
 * that does it is a control in the chrome, which is exactly what the keyboard
 * could not reach. It is one command rather than one per window: whichever
 * DevHub window has the keyboard answers it, because "the alert" means the one
 * you are looking at.
 *
 * **`Cmd+Q Cmd+M` opens the notification history.** A notice hides itself after
 * a while (`general.notice_seconds`) into a list of what DevHub said this
 * run; `Cmd+M` drops that list from the title bar's bell, as the bell does. M
 * for messages; `D` puts one away.
 *
 * **`Cmd+Q Shift+,` closes Settings when Settings is in front.** One chord, one
 * command: the key that opens the window is the key that puts it away, the way
 * the command line toggles. There is no second command for closing it, because there
 * is no state in which both would be offered.
 *
 * **Gone, and why.** `Cmd+Q T` and `Cmd+Q Ctrl+J` toggled the workbench's
 * integrated terminal: that is a workbench command with a workbench key, and
 * putting a DevHub chord in front of it was DevHub claiming a key in order to
 * forward a command whose real binding it had to guess. `Cmd+Q O` used to hand
 * the workspace's folder to the Finder, from a picker with one row in it; the
 * key is worth more as the multiplexer's "other pane", and revealing a folder
 * is something the machine already does from everywhere else. `Cmd+Q Shift+C` was a
 * second key onto the workspace picker, carried over from a multiplexer where
 * making a session and finding a project were two commands; DevHub's picker is
 * both, and one key for one command is the rule everywhere else.
 *
 * **Not applicable, deliberately absent.** Splits (`split_vertical`,
 * `split_horizontal`), `focus_pane_*`, `swap_pane_*`, `detach`,
 * `reload_config` and the popup runners have no DevHub concept behind them:
 * DevHub does not tile — the Agent's one terminal is a whole tmux, split
 * inside with tmux's own keys — there is no session to detach from a client,
 * and the config file is re-read when it changes rather than on request.
 * They are left unbound rather than given invented meanings — an unbound
 * chord key cancels, so nothing surprising happens if one is typed out of
 * habit.
 *
 * **`Cmd+Q Y` copies a link to what is selected.** Vim's yank. The
 * selected Agent's `devhub:agent/<id>` (`model/devhubLink.ts`), a
 * Workspace's `devhub:workspace/<id>`, and on the Orchestrator row the task
 * open over its board (`devhub:task/<id>`) or the row itself; Scratch is
 * today's folder and has no link that would last, so the chord is a no-op
 * there. `Shift+Y` is the same link as Markdown, `[name](devhub:…)`, for a
 * body or a note. The row menu has both (Copy Link), so the copy is
 * not a right-click only; the link opens DevHub from Slack, Notes or a
 * browser (`main/shell/openFromUrl.ts`).
 *
 * **`Cmd+Q :` is every command, by name.** The help overlay is a list you
 * read; the command line is the same list you choose from, the way VS
 * Code's `Command-Shift-P` is. It is drawn from this registry, so a command
 * cannot be on a key and missing from the command line. A command may also be
 * *command line only* — no default key — when it already has a gesture somewhere
 * else and a chord for it would take a key some other command wants — or is
 * rare enough not to be worth a key, or is what a button or a menu item
 * does (Keep awake, Developer Tools, Quit, a Workspace's Retry).
 * `LINE_ONLY_COMMANDS` names them so that a command cannot lose its key by
 * accident; among them `focus_sidebar`, whose `S` was taken for a while and is left
 * unbound now (a click on a row is its other gesture), `open_log`, which
 * is for the moment something went wrong, the two macOS privacy panes
 * (`open_files_privacy_settings`, `open_full_disk_access_settings`), which
 * a notice of a refusal offers, `open_recently_closed`, the
 * picker over what `Cmd+Q Cmd+Shift+T` reopens one at a time,
 * `preview_color_theme`, `open_task_manager`, which is for the moment
 * the Mac is slow, `open_token_manager`, which is for the question of who used the
 * tokens, `install_cli`, which is run once per install,
 * `restart_terminals`, which is for terminals that have stopped, and the
 * Orchestrator's three modes, which the board header also sets. (Back and Forward were
 * once command line only too; they are `Cmd+Q ,` / `.` now, see below.)
 * `:` is matched as the
 * character, so it is Shift+; on a US layout and the unshifted key beside L on
 * a JIS one, and both are the same stroke here.
 *
 * # The rules
 *
 * - The prefix stays armed until the next key: there is no timeout. A key
 *   that completes nothing cancels it.
 * - **A bare modifier neither completes nor cancels.** Chromium sends a
 *   `keyDown` for Shift before it sends the shifted key, and treating that as a
 *   second stroke is what broke every shifted chord. See `isModifierKey`.
 * - **A stroke is the character, so the same binding is right on every
 *   layout.** `{` is `{` whether the key that made it sits where a US keyboard
 *   puts it or where a JIS one does.
 * - **An input method is switched out for the length of the chord.** On
 *   macOS a key an input method takes never reaches DevHub, so while the prefix
 *   is armed the input source is an ASCII-capable one, and the one before it is
 *   put back when the chord is over (`main/shell/chordInputSource.ts`). A second
 *   key typed within the few milliseconds the switch takes still goes to the
 *   input method; that is accepted, and said there.
 * - **A second key that is not in the table cancels the chord and is *not*
 *   forwarded.** Once the prefix is armed the keyboard belongs to the chord
 *   layer, so a mistyped chord does nothing at all rather than firing whatever
 *   the surface would have done with that key. Only `forward_prefix` is ever
 *   forwarded, and that is a table entry.
 * - A chord whose command has nothing to act on is a no-op, not an error.
 * - Leaving DevHub for another application disarms. Moving the keyboard
 *   between DevHub's own views does not: the chord is the application's, and
 *   completes wherever its second stroke lands (`KeyRouter.disarm`).
 */

import type { BrowserCommandId } from "./browserCommands.js";
import type { DefaultKeys, Place, Region } from "./keybindings.js";
import type { Platform } from "./keyNotation.js";
import { NOTIFICATION_HISTORY } from "./notificationHistory.js";
import { DIRECT_TALK_MODE } from "./directTalk.js";
import {
  AGENT_GRANT_LIST,
  grantCommand,
  type AgentGrant,
  type BrowserGrant,
  type ProgramGrant,
} from "./browserAccess.js";
import { TERMINAL_ACCESS, type TerminalAccess } from "./terminalModes.js";
import { MIGRATE_SECRETS, SAVE_CLIPBOARD_AS_SECRET } from "./secretRef.js";

/** Where the terminal zoom keys are the Agent panes' (`model/terminalZoom.ts`). */
const TERMINAL_ZOOM_REGIONS: readonly Region[] = [
  "agents",
  "conversations",
  "terminal",
];

/** A browser pane: its tab's page, and its own chrome (the strip, the toolbar). */
const BROWSER_PLACES: readonly Place[] = ["browser", "pageHost"];

/** Windows and Linux: a PC's keyboard, where a browser's keys are Control's. */
const OFF_MAC: readonly Platform[] = ["windows", "linux"];

/**
 * A browser's own key for an act: the platform's command key with `key`
 * (Command on the Mac, Control on Windows and Linux), over the page and
 * its chrome, as every browser has them.
 */
function browserKey(key: string): readonly DefaultKeys[] {
  return [
    { keys: `<D-${key}>`, in: BROWSER_PLACES, on: ["mac"] },
    { keys: `<C-${key}>`, in: BROWSER_PLACES, on: OFF_MAC },
  ];
}

/** The ten sidebar rows a digit can name. Scratch is 0, the workspaces 1–9. */
export type SelectEntryDigit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type SelectEntryCommandId = `select_entry_${SelectEntryDigit}`;

/**
 * One choice of what the current Workspace's Agents may do with its
 * terminals, or one browser grant of the selected Agent, checked or not.
 */
export type AccessCommandId =
  | `terminal_access_${TerminalAccess}`
  | `browser_access_${BrowserGrant}`
  | `agent_access_${ProgramGrant}`;

export type CommandId =
  | SelectEntryCommandId
  | "forward_prefix"
  | "previous_workspace"
  | "next_workspace"
  | "previous_agent"
  | "next_agent"
  | "previous_unread_agent"
  | "next_unread_agent"
  | "previous_tab"
  | "next_tab"
  | "move_entry_up"
  | "move_entry_down"
  | "open_tab_picker"
  | "toggle_workspace_agent"
  | "toggle_scratch"
  | "toggle_orchestrator"
  | "focus_editor"
  | "focus_sidebar"
  | "focus_status_bar"
  | "resume_picker"
  | "toggle_sidebar"
  | "add_workspace"
  | "add_agent"
  | "rename_selection"
  | "mark_agent_unread"
  | "close_selection"
  | "restart_agent"
  | "continue_in_terminal"
  | "continue_in_gui"
  | "toggle_direct_talk"
  | "close_workspace"
  | "retry_workspace"
  | "locate_workspace"
  | "toggle_workspace_managed"
  | "reopen_closed"
  | "open_recently_closed"
  | "attach_container"
  | "detach_container"
  | "reopen_in_container"
  | "open_container_terminal"
  | "terminal_scroll_mode"
  | "toggle_broadcast"
  | "detach_page"
  | "open_issue_picker"
  | "send_agent_action"
  | "show_terminal"
  | "show_browser"
  | "show_editor"
  | "toggle_markdown_preview"
  | "open_in_builtin_browser"
  | "open_in_system_browser"
  | "browser_take_over"
  | "toggle_terminal_agents"
  | AccessCommandId
  | BrowserCommandId
  | "import_from_browser"
  | "save_clipboard_as_secret"
  | "migrate_secrets"
  | "refresh_repositories"
  | "dismiss_alert"
  | "open_notification_history"
  | "clear_notification_history"
  | "open_settings"
  | "open_log"
  | "open_files_privacy_settings"
  | "open_full_disk_access_settings"
  | "preview_color_theme"
  | "open_task_manager"
  | "open_token_manager"
  | "install_cli"
  | "restart_terminals"
  | "toggle_keep_awake"
  | "open_developer_tools"
  | "open_help"
  | "quit"
  | "orchestrator_request"
  | "orchestrator_memory"
  | "orchestrator_full"
  | "orchestrator_saving"
  | "orchestrator_off"
  | "orchestrator_mode"
  | "orchestrator_restart"
  | "orchestrator_clean_restart"
  | "orchestrator_start"
  | "orchestrator_recheck"
  | "delete_task"
  | "delete_task_and_worktree"
  | "show_chord_help"
  | "open_command_line"
  | "navigate_back"
  | "navigate_forward"
  | "terminal_zoom_in"
  | "terminal_zoom_out"
  | "terminal_zoom_reset"
  | "copy_link"
  | "copy_markdown_link";

/**
 * Which heading a command sits under in the command line — the prefix of
 * its row, `Agent: Rename this Agent…`, the way VS Code writes its own.
 */
export type CommandCategory =
  | "Navigate"
  | "View"
  | "Workspace"
  | "Agent"
  | "Terminal"
  | "Browser"
  | "Orchestrator"
  | "DevHub";

/** How a category is named where a person reads it (the command line's titles). */
export const CATEGORY_LABELS: Readonly<Record<CommandCategory, string>> = {
  Navigate: "移動",
  View: "表示",
  Workspace: "ワークスペース",
  Agent: "エージェント",
  Terminal: "ターミナル",
  Browser: "ブラウザ",
  Orchestrator: "Orchestrator",
  DevHub: "DevHub",
};

/**
 * What has to be selected for a command to have anything to do.
 *
 * The single gate. `resolveChord` reads it once and answers "no-op" for
 * everything that fails it, so no command re-states the check and no new
 * command can forget it — and the Settings window shows the same words next to
 * the row, so "why does this key do nothing here" has an answer on screen.
 */
export type CommandNeeds = "nothing" | "workspace" | "agent";

export interface CommandDefinition {
  readonly id: CommandId;
  /** What it is called, in the help overlay and in Settings. */
  readonly label: string;
  /**
   * Its English name: the second line wherever it is a row, and matched
   * as the label is (`docs/design-language.md` "The row").
   */
  readonly english: string;
  readonly needs: CommandNeeds;
  /** Its heading in the command line. */
  readonly category: CommandCategory;
  /**
   * The keys DevHub binds it to (`model/keybindings.ts`): a sequence in
   * Vim notation in `global`, or keys in the places named.
   */
  readonly defaultKeys: readonly DefaultKeys[];
  /** Which sidebar row it selects, for the digit commands only. */
  readonly ordinal?: SelectEntryDigit;
}

/**
 * `Cmd+Q 0` … `Cmd+Q 9`.
 *
 * Ten definitions written by a loop rather than by hand: they differ only in
 * the digit, and ten hand-written rows are ten chances to mistype one.
 */
const SELECT_ENTRY_COMMANDS: readonly CommandDefinition[] = Array.from(
  { length: 10 },
  (_unused, index): CommandDefinition => {
    const ordinal = index as SelectEntryDigit;
    return {
      id: `select_entry_${ordinal}`,
      label:
        ordinal === 0
          ? "Scratch を選択"
          : `ワークスペース ${String(ordinal)} を選択`,
      english:
        ordinal === 0
          ? "Select Scratch"
          : `Select Workspace ${String(ordinal)}`,
      needs: "nothing",
      category: "Navigate",
      defaultKeys: [`<D-q>${String(ordinal)}`],
      ordinal,
    };
  },
);

/**
 * Each choice of the current Workspace's terminal access
 * (`model/terminalModes.ts`), and each browser grant of the selected Agent,
 * checked or unchecked (`model/browserAccess.ts`): one command each, from
 * the lists, which the status bar's items run as the line does. Command
 * line only.
 */
const GRANT_ENGLISH: Readonly<Record<AgentGrant, string>> = {
  full_session: "Full Session",
  private: "Private",
  send_files: "Send Files Without Confirming",
  receive_files: "Receive Files Without Confirming",
  fill_logins: "Fill Logins",
  secrets_for_programs: "Pass Secrets to Commands and SSH",
};

const ACCESS_COMMANDS: readonly CommandDefinition[] = [
  ...TERMINAL_ACCESS.map(
    (one): CommandDefinition => ({
      id: `terminal_access_${one.access}`,
      label: `エージェントのターミナル操作: ${one.label}`,
      english: `Agent Terminal Access: ${one.label}`,
      needs: "nothing",
      category: "DevHub",
      defaultKeys: [],
    }),
  ),
  ...AGENT_GRANT_LIST.map(
    (one): CommandDefinition => ({
      id: grantCommand(one.grant) as CommandId,
      label:
        one.group === "browser"
          ? `このエージェントのブラウザの許可「${one.label}」を切り替える`
          : `このエージェントの許可「${one.label}」を切り替える`,
      english:
        one.group === "browser"
          ? `Toggle This Agent's Browser Access: ${GRANT_ENGLISH[one.grant]}`
          : `Toggle This Agent's Access: ${GRANT_ENGLISH[one.grant]}`,
      needs: "agent",
      category: "DevHub",
      defaultKeys: [],
    }),
  ),
];

/**
 * Every command, in the order the help overlay lists them.
 *
 * Grouped the way a person meets them: moving around, then the toggles that
 * change what the content area holds, then the things that make and unmake
 * work, then what reaches outside DevHub, and help last.
 */
export const COMMANDS: readonly CommandDefinition[] = [
  {
    // The chord DevHub started with: the second Command-Q is the real one.
    id: "forward_prefix",
    label: "表示中の画面に本来の Command-Q を送る",
    english: "Send the Real Command-Q to the Surface",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q><D-q>"],
  },

  {
    id: "next_workspace",
    label: "次のワークスペース",
    english: "Next Workspace",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>)"],
  },
  {
    id: "previous_workspace",
    label: "前のワークスペース",
    english: "Previous Workspace",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>("],
  },
  {
    id: "next_agent",
    label: "次のエージェント",
    english: "Next Agent",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q><D-]>"],
  },
  {
    id: "previous_agent",
    label: "前のエージェント",
    english: "Previous Agent",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q><D-[>"],
  },
  {
    // The same ring as `next_agent`, stopping only where there is something to
    // come back to. Shift narrows; it does not walk a different list.
    id: "next_unread_agent",
    label: "次の未読エージェント",
    english: "Next Unread Agent",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>}"],
  },
  {
    id: "previous_unread_agent",
    label: "前の未読エージェント",
    english: "Previous Unread Agent",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>{"],
  },
  {
    // What has the focus: the next tab in a Workspace's panes, else the
    // Sidebar's next row.
    id: "next_tab",
    label: "次のタブ、またはサイドバーの次の行",
    english: "Next Tab, or Next Sidebar Row",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>n", "<D-q><D-n>"],
  },
  {
    id: "previous_tab",
    label: "前のタブ、またはサイドバーの前の行",
    english: "Previous Tab, or Previous Sidebar Row",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>p", "<D-q><D-p>"],
  },
  {
    // Not a way of getting somewhere, like everything above it, but the one
    // way of changing where things *are* — and it is here because the row it
    // moves is the row those cycles are standing on.
    id: "move_entry_up",
    label: "この行を上に移動",
    english: "Move Row Up",
    needs: "nothing",
    category: "View",
    // Lower case because that is the canonical spelling of a *named* key —
    // there is no character for Shift to fold into, so the name is the
    // identity and it is compared without regard to case. `Alt+ArrowUp` in a
    // configuration file is the same stroke and parses to this.
    defaultKeys: ["<D-q><M-Up>"],
  },
  {
    id: "move_entry_down",
    label: "この行を下に移動",
    english: "Move Row Down",
    needs: "nothing",
    category: "View",
    defaultKeys: ["<D-q><M-Down>"],
  },
  {
    id: "open_tab_picker",
    label: "ワークスペースまたはエージェントに移動…",
    english: "Go to Workspace or Agent…",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>g"],
  },
  ...SELECT_ENTRY_COMMANDS,

  {
    id: "toggle_workspace_agent",
    label: "ワークスペースとそのエージェントを切り替える",
    english: "Toggle Between Workspace and Its Agent",
    needs: "workspace",
    category: "View",
    defaultKeys: ["<D-q><D-j>"],
  },
  {
    // The jump out and the jump back, under one key. The selection it comes
    // back to is remembered by this command and by nothing else.
    id: "toggle_scratch",
    label: "Scratch と直前の場所を切り替える",
    english: "Toggle Between Scratch and the Last Place",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q><D-S-j>"],
  },
  {
    // The same toggle as `toggle_scratch`, to the Orchestrator row's screen
    // (`docs/orchestrator.md`), with its own way back. Shift, like the jump to
    // Scratch; the bare `o` is the pane step. Going there is on purpose, so
    // both directions enter Back and Forward's history, as a click on the row
    // does. With no orchestrator assigned the screen offers Start.
    id: "toggle_orchestrator",
    label: "Orchestrator",
    english: "Orchestrator",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>O"],
  },
  {
    // The Workspace's terminal: its layout tree on screen, the keys in it.
    // Unbound, the way an extension's `show_page:` is until the person
    // binds it (command line only).
    id: "show_terminal",
    label: "ワークスペースのペーンを表示",
    english: "Show Workspace Pane",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: [],
  },
  {
    // The Workspace's browser tab in front, at its pane (a new one when it
    // has none), with the keys.
    id: "show_browser",
    label: "ワークスペースのブラウザを表示",
    english: "Show Workspace Browser",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["<D-q><D-b>"],
  },
  {
    // The Workspace's Editor at its pane (`docs/editor.md`), with the
    // keys: `E` with Command. `E` (Focus Editor) keeps its own.
    id: "show_editor",
    label: "ワークスペースのエディタを表示",
    english: "Show Workspace Editor",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["<D-q><D-e>"],
  },
  {
    // The Editor's Markdown preview beside its Markdown buffer, or closed
    // (`docs/editor.md` "Markdown preview"). Command line only: the free
    // letters are kept for DevHub-wide moves; bind one in `[[keybindings]]`.
    id: "toggle_markdown_preview",
    label: "エディタの Markdown プレビューを切り替える",
    english: "Toggle Markdown Preview",
    needs: "workspace",
    category: "View",
    defaultKeys: [],
  },
  {
    // The Editor's current file, an HTML one, in the Workspace's built-in
    // browser or the system browser (`model/fileOpeners.ts`, the same two a
    // link to one offers on its menu). Command line only, as the preview.
    id: "open_in_builtin_browser",
    label: "エディタの HTML ファイルを内蔵ブラウザで開く",
    english: "Open HTML File in Built-in Browser",
    needs: "workspace",
    category: "View",
    defaultKeys: [],
  },
  {
    id: "open_in_system_browser",
    label: "エディタの HTML ファイルをシステムブラウザで開く",
    english: "Open HTML File in System Browser",
    needs: "workspace",
    category: "View",
    defaultKeys: [],
  },
  {
    // Take the browser from an Agent, or hand it back (docs/browser.md).
    // With Command: `T` (Shift) is Reopen Closed, and `t` stays unbound.
    id: "browser_take_over",
    label: "ブラウザをエージェントから引き継ぐ、または返す",
    english: "Take Over Browser from Agent, or Hand It Back",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["<D-q><D-t>"],
  },
  {
    // The current Workspace's terminal access (`model/terminalModes.ts`),
    // Off or on (`[terminal] agent_access`, else Text only). Command line
    // only; the status bar's Full access ·
    // Text only · Off run `terminal_access_*` (`ACCESS_COMMANDS`).
    id: "toggle_terminal_agents",
    label: "エージェントのターミナル操作のオン/オフを切り替える",
    english: "Toggle Agent Terminal Access",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  ...ACCESS_COMMANDS,
  {
    // Comments on a page (docs/browser.md): pick an element of the page
    // in front, or stop: `Cmd+Shift+C` over the page and its chrome, as a
    // browser's element picker.
    id: "browser_pick_element",
    label: "ブラウザのページの要素にコメント（要素を選択）",
    english: "Comment on a Page Element (Pick Element)",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("S-c"),
  },
  // A browser pane's acts (`BrowserCommandId`): its toolbar's buttons and a
  // browser's keys for them, over the tab's page and its pane's chrome.
  {
    id: "browser_back",
    label: "ブラウザで前のページに戻る",
    english: "Browser: Go Back",
    needs: "workspace",
    category: "Browser",
    // Alt+← off the Mac is the page's only: in the address it is its word
    // motion, and in the strip it moves the tab.
    defaultKeys: [
      { keys: "<D-[>", in: BROWSER_PLACES },
      { keys: "<M-Left>", in: ["browser"], on: OFF_MAC },
    ],
  },
  {
    id: "browser_forward",
    label: "ブラウザで次のページに進む",
    english: "Browser: Go Forward",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [
      { keys: "<D-]>", in: BROWSER_PLACES },
      { keys: "<M-Right>", in: ["browser"], on: OFF_MAC },
    ],
  },
  {
    id: "browser_reload",
    label: "ブラウザのページを再読み込み",
    english: "Browser: Reload Page",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [...browserKey("r"), ...browserKey("S-r")],
  },
  {
    // What is under way on the page stops: the element picking, else the
    // load. With neither the key is the page's own (`Esc` over a page is
    // a page's), so it is over the page only: in the chrome `Esc` is its
    // fields' and menus'.
    id: "browser_stop",
    label: "ブラウザの読み込み（要素の選択）を中止",
    english: "Browser: Stop Loading (or Picking)",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [{ keys: "<Esc>", in: ["browser"] }],
  },
  {
    id: "browser_focus_address",
    label: "ブラウザのアドレスへ移動",
    english: "Browser: Focus Address",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("l"),
  },
  {
    // In the front tab's container.
    id: "browser_new_tab",
    label: "ブラウザで新しいタブを開く",
    english: "Browser: New Tab",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("t"),
  },
  {
    // The next free secret container, this tab its first.
    id: "browser_new_secret_tab",
    label: "ブラウザで新しいシークレットタブを開く",
    english: "Browser: New Incognito Tab",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("S-n"),
  },
  {
    // The full-session container, whatever the front tab's is: the new-tab
    // button's menu. Command line only.
    id: "browser_new_full_session_tab",
    label: "ブラウザで新しい Full Session タブを開く",
    english: "Browser: New Full Session Tab",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [],
  },
  {
    id: "browser_close_tab",
    label: "ブラウザのタブを閉じる",
    english: "Browser: Close Tab",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("w"),
  },
  {
    id: "browser_next_tab",
    label: "ブラウザの次のタブへ",
    english: "Browser: Next Tab",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [{ keys: "<C-Tab>", in: BROWSER_PLACES }],
  },
  {
    id: "browser_previous_tab",
    label: "ブラウザの前のタブへ",
    english: "Browser: Previous Tab",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [{ keys: "<C-S-Tab>", in: BROWSER_PLACES }],
  },
  {
    // The tab's page; `open_in_system_browser` is the Editor's file.
    id: "browser_open_in_system_browser",
    label: "ブラウザのページをシステムブラウザで開く",
    english: "Browser: Open Page in System Browser",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("S-o"),
  },
  {
    // Per Workspace and site (`main/browser/zoom.ts`). Keys by the
    // character, as the terminal zoom's: `Cmd+Shift+-` is `_` on a US
    // keyboard and `=` on a JIS one, in on both.
    id: "browser_zoom_in",
    label: "ブラウザのページを拡大",
    english: "Browser: Zoom In",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [...browserKey("="), ...browserKey("+"), ...browserKey("_")],
  },
  {
    id: "browser_zoom_out",
    label: "ブラウザのページを縮小",
    english: "Browser: Zoom Out",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("-"),
  },
  {
    id: "browser_zoom_reset",
    label: "ブラウザのページを元の大きさに",
    english: "Browser: Reset Zoom",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [...browserKey("0"), ...browserKey(")")],
  },
  {
    // The person's Chrome or Edge cookies into DevHub's kept profile, and
    // its saved passwords into DevHub's login entries (`devhub://web`), each
    // for the sites the person picks it for (`main/browser/cookieImport.ts`). Command line
    // only, run once in a while; the `devhub` CLI refuses it, so no Agent
    // runs it.
    id: "import_from_browser",
    label: "Chrome / Edge から Cookie とパスワードを取り込む…",
    english: "Import Cookies and Passwords from Chrome or Edge…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // What `pbpaste | devhub --tell secrets set <reference>` does, from the
    // window: asks the reference (`devhub://…`) and stores the clipboard's
    // text there (`main/secrets/secretStore.ts`, `storeSecret`). The value
    // is never typed into or shown by DevHub. Command line only; the
    // `devhub` CLI's `run` refuses it, so no Agent runs it.
    id: "save_clipboard_as_secret",
    label: SAVE_CLIPBOARD_AS_SECRET,
    english: "Save Clipboard as Secret…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // `devhub --tell secrets migrate` from the window
    // (`main/secrets/migrate.ts`): the store's and the settings file's old
    // forms moved to references, said in a notice. Command line only; the
    // `devhub` CLI's `run` refuses it, so no Agent runs it.
    id: "migrate_secrets",
    label: MIGRATE_SECRETS,
    english: "Move Secrets to References",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    id: "focus_editor",
    label: "エディタを表示",
    english: "Show Editor",
    needs: "nothing",
    category: "View",
    defaultKeys: ["<D-q>e"],
  },

  {
    // The one command that hands the keyboard to DevHub's own chrome. Every
    // other chord acts on the model and leaves focus where the surface is.
    // Command line only: see `LINE_ONLY_COMMANDS`. `S` is left unbound.
    id: "focus_sidebar",
    label: "サイドバーにフォーカス",
    english: "Focus Sidebar",
    needs: "nothing",
    category: "View",
    defaultKeys: [],
  },
  {
    // The keys on the window's status bar (`shell/statusBar/StatusBar.tsx`):
    // Left and Right move between its items, Escape gives them back.
    // Command line only: see `LINE_ONLY_COMMANDS`.
    id: "focus_status_bar",
    label: "ステータスバーへ移動",
    english: "Focus Status Bar",
    needs: "nothing",
    category: "View",
    defaultKeys: [],
  },
  {
    // The last picker closed, of any source (the palette's lists, Go to,
    // the Editor's files and grep), opened with the query and the row it
    // was closed on (`shell/picker/resume.ts`). The Editor's `<D-s>` is
    // the same for its own.
    id: "resume_picker",
    label: "最後のピッカーを開き直す",
    english: "Resume Last Picker",
    needs: "nothing",
    category: "View",
    defaultKeys: ["<D-q><D-s>"],
  },
  {
    id: "toggle_sidebar",
    label: "サイドバーをレールに折りたたむ、または展開する",
    english: "Collapse or Expand Sidebar",
    needs: "nothing",
    category: "View",
    defaultKeys: ["<D-q>b"],
  },

  {
    // The focused terminal's scrollback mode: a cursor over what it shows
    // and its history, Vim's keys, `v` selects, `y` copies, `q` leaves
    // (`shell/terminal/control/scrollMode.ts`).
    id: "terminal_scroll_mode",
    label: "ターミナルをさかのぼって読む・選んでコピーする",
    english: "Terminal Scrollback and Copy Mode",
    needs: "workspace",
    category: "View",
    defaultKeys: ["<D-q>["],
  },
  {
    // What is typed in one terminal of the tab on screen goes to every
    // terminal of it, until toggled off (`pane broadcast toggle`, tmux's
    // synchronize-panes). No default key, on purpose: typing into several
    // shells at once is asked for by name, or by a key the person binds.
    id: "toggle_broadcast",
    label: "タブの全ターミナルへの同時入力（ブロードキャスト）を切り替える",
    english: "Toggle Broadcast: Type into Every Terminal of the Tab",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: [],
  },

  {
    // What the focused pane shows over another thing (a file opened over a
    // terminal) becomes a pane of its own, to the right (`pane detach`).
    id: "detach_page",
    label: "重ねて開いたものを隣のペーンに出す",
    english: "Move Stacked Page to a Pane Beside",
    needs: "workspace",
    category: "View",
    defaultKeys: ["<D-q>d"],
  },

  {
    id: "add_workspace",
    label: "ワークスペースを追加…",
    english: "Add Workspace…",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q>f"],
  },
  {
    id: "add_agent",
    label: "このワークスペースに新規エージェント",
    english: "New Agent in This Workspace",
    needs: "workspace",
    category: "Agent",
    defaultKeys: ["<D-q>A"],
  },
  {
    id: "open_issue_picker",
    label: "Issue をアサイン…",
    english: "Assign Issue…",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q>i"],
  },
  {
    id: "send_agent_action",
    label: "Agent Action を送る…",
    english: "Send Agent Action…",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["<D-q>a"],
  },
  {
    // What has the focus: the tab on screen in a Workspace's panes, else
    // the selected Agent.
    id: "rename_selection",
    label: "選択中のものの名前を変更…",
    english: "Rename Selection…",
    needs: "nothing",
    category: "Agent",
    defaultKeys: ["<D-q>r"],
  },
  {
    // The one row-menu item that is not also a control on the row, and so the
    // one act in the Sidebar that had no key at all.
    id: "mark_agent_unread",
    label: "このエージェントを未読にする",
    english: "Mark Agent as Unread",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["<D-q>u"],
  },
  {
    id: "close_selection",
    label: "選択中のものを閉じる",
    english: "Close Selection",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q>x"],
  },
  {
    // Beside Stop (`close_selection`): the other act that stops the Agent's
    // CLI where it stands, asked about on the same rule.
    id: "restart_agent",
    label: "このエージェントのセッションを再起動",
    english: "Restart Agent Session",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["<D-q>R"],
  },
  {
    // The Agent row menu's Continue in Terminal / Continue in GUI
    // (`agentContinuation` says which an Agent has): the same session in
    // the other presentation. Command line only: see `LINE_ONLY_COMMANDS`.
    id: "continue_in_terminal",
    label: "ターミナルで続ける",
    english: "Continue in Terminal",
    needs: "agent",
    category: "Agent",
    defaultKeys: [],
  },
  {
    id: "continue_in_gui",
    label: "GUI で続ける",
    english: "Continue in GUI",
    needs: "agent",
    category: "Agent",
    defaultKeys: [],
  },
  {
    // The conversation's status bar switch (`DIRECT_TALK_MODE`), on an
    // Agent the Orchestrator answers for. The switch names its own Agent
    // and is the phone's page too, whose Agent is not the window's
    // selection, so it calls the service this command calls
    // (`OrchestratorService.setDirectTalk`). Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "toggle_direct_talk",
    label: `${DIRECT_TALK_MODE}を切り替える`,
    english: "Toggle Direct Talk",
    needs: "agent",
    category: "Agent",
    defaultKeys: [],
  },
  {
    id: "close_workspace",
    label: "このワークスペースを閉じる",
    english: "Close Workspace",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: ["<D-q>W"],
  },
  {
    // The two answers of a Workspace that is not available (its folder
    // gone): look again, or say where it is now. Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "retry_workspace",
    label: "このワークスペースを再試行",
    english: "Retry Workspace",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: [],
  },
  {
    id: "locate_workspace",
    label: "このワークスペースの場所を探す…",
    english: "Locate Workspace…",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: [],
  },
  {
    // The row menu's Manage with Orchestrator: the managed flag, set — the
    // selected Agent's (`Agent.managed`: handed to the Orchestrator, which
    // is told; never the Orchestrator itself), the small thing if you are
    // standing on one, as `close_selection` is; else the Workspace's
    // (`Workspace.managed`; never Scratch or the Orchestrator row's own).
    // Nothing on one managed already: the person never takes one out. The
    // id is the one it always had, so a binding made for it keeps working.
    id: "toggle_workspace_managed",
    label: "選択中のエージェントまたはワークスペースを Orchestrator で管理",
    english: "Manage Selected Agent or Workspace with Orchestrator",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: ["<D-q>M"],
  },
  {
    // The browser's Cmd+Shift+T: the newest entry of what was closed, and the
    // one before it on the next press. See `model/recentlyClosed.ts`.
    id: "reopen_closed",
    label: "閉じたエージェントまたはワークスペースを開き直す",
    english: "Reopen Closed Agent or Workspace",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q><D-S-t>"],
  },
  {
    // The same stack as a list to choose from. Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "open_recently_closed",
    label: "最近閉じた項目…",
    english: "Recently Closed…",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: [],
  },

  {
    id: "refresh_repositories",
    label: "ブランチ、プルリクエスト、Issue の情報を更新",
    english: "Refresh Branches, Pull Requests and Issues",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q><D-r>"],
  },

  {
    // Whichever failure is on screen, put away. `needs` cannot ask "is there
    // an alert" — that is a fact about a page, not about the selection — so
    // this is a `nothing` command that is a no-op when nothing is showing,
    // like every other chord with nothing to act on.
    id: "dismiss_alert",
    label: "アラートを閉じる",
    english: "Dismiss Alert",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q>D"],
  },
  {
    // The toasts this run, newest first, so one that hid before it was read
    // can be found again (`model/notificationHistory.ts`). Also the title
    // bar's bell, from which it drops as a popover.
    id: "open_notification_history",
    label: `${NOTIFICATION_HISTORY}…`,
    english: "Notification History…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q><D-m>"],
  },
  {
    // The history's すべて消す runs it. Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "clear_notification_history",
    label: "通知履歴をすべて消す",
    english: "Clear Notification History",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },

  {
    id: "open_settings",
    label: "DevHub の設定…",
    english: "DevHub Settings…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q><lt>"],
  },
  {
    // `devhub-main.log`, main's console (`main/diagnostics/mainLog.ts`), in
    // the Mac's own viewer for it. Command line only: see `LINE_ONLY_COMMANDS`.
    id: "open_log",
    label: "ログを開く",
    english: "Open Log",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // macOS's System Settings at Privacy & Security ▸ Files and Folders,
    // where DevHub's access to Desktop, Documents, Downloads, iCloud Drive
    // and volumes is switched (`model/macPrivacy.ts`): the button of the
    // notice of a refusal. Command line only: see `LINE_ONLY_COMMANDS`.
    id: "open_files_privacy_settings",
    label: "macOS の「ファイルとフォルダ」設定を開く",
    english: "Open Files and Folders Privacy Settings",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The same at Full Disk Access, for the places only it opens.
    id: "open_full_disk_access_settings",
    label: "macOS の「フルディスクアクセス」設定を開く",
    english: "Open Full Disk Access Settings",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The Workspace's toolchain in a running container on its machine
    // (`docs/container-workspaces.md`): the containers that mount its
    // folder, to choose from. The row menu's Attach Container…. Command
    // line only: see `LINE_ONLY_COMMANDS`.
    id: "attach_container",
    label: "コンテナをアタッチ…",
    english: "Attach Container…",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The row menu's Detach Container: the toolchain is the machine again.
    // Offered only on a Workspace that has one. Command line only.
    id: "detach_container",
    label: "コンテナをデタッチ",
    english: "Detach Container",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The Workspace's dev container from its `devcontainer.json`
    // (`docs/container-workspaces.md`, "Attaching and creating"): found by
    // its labels and started, or built after asking. Command line only: the row
    // cannot tell whether the folder has a definition.
    id: "reopen_in_container",
    label: "コンテナで開き直す",
    english: "Reopen in Container",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // A window in the Workspace's terminal running the attached
    // container's shell (`docs/container-workspaces.md`, "Both shells").
    // Offered only on a Workspace that has a container. Command line only.
    id: "open_container_terminal",
    label: "コンテナのターミナルを開く",
    english: "Open Container Terminal",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // Every colour theme, worn while the cursor is on it; the one chosen is
    // kept for the session only. Command line only: see `LINE_ONLY_COMMANDS`.
    id: "preview_color_theme",
    label: "テーマ: プレビュー…",
    english: "Theme: Preview…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // What each Workspace, workbench and Agent costs, in a window of its
    // own (`docs/task-manager.md`). Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "open_task_manager",
    label: "Task Manager",
    english: "Task Manager",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // Who used how many tokens, in a window of its own
    // (`docs/token-manager.md`). Command line only: see `LINE_ONLY_COMMANDS`.
    id: "open_token_manager",
    label: "Token Manager",
    english: "Token Manager",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // Puts the `devhub` launcher on the PATH (`main/cli/install.ts`), the
    // way VS Code's "Shell Command: Install 'code' command in PATH" does.
    // DevHub's and not a workbench's, so it is there whichever editor a
    // Workspace has. Command line only: see `LINE_ONLY_COMMANDS`.
    id: "install_cli",
    label: "'devhub' コマンドを PATH にインストール",
    english: "Install 'devhub' Command in PATH",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The pty host started afresh and every terminal attached again
    // (`TerminalService.restart`); the tmux sessions are untouched. For
    // terminals that stopped (the host kept ending and was given up on),
    // where it is also the failure's own action. Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "restart_terminals",
    label: "ターミナルを再起動",
    english: "Restart Terminals",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The title bar's switch that keeps the Mac awake while Agents work
    // (`main/shell/keepAwake.ts`). Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "toggle_keep_awake",
    label: "スリープ防止を切り替える",
    english: "Toggle Keep Awake",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The menu bar's DevHub ▸ 開発者ツール, ヘルプ ▸ DevHub ヘルプ and
    // DevHub ▸ 終了 (`menu.ts`, which runs these). Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "open_developer_tools",
    label: "開発者ツール",
    english: "Developer Tools",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    id: "open_help",
    label: "DevHub ヘルプ",
    english: "DevHub Help",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    id: "quit",
    label: "DevHub を終了",
    english: "Quit DevHub",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The board's +: a request to the orchestrator, in a small composer on
    // the Orchestrator screen (the request is kept on its task until sent). `+`, the
    // button's own mark; it goes to the screen first.
    id: "orchestrator_request",
    label: "新規リクエスト…",
    english: "New Request…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: ["<D-q>+"],
  },
  {
    // The leader's memory (`model/leaderMemory.ts`), as Claude Code's
    // `/memory` shows it: plain text on the Orchestrator screen, one lesson
    // a line, edited and saved there. Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "orchestrator_memory",
    label: "リーダーの記憶…",
    english: "Leader Memory…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    // The Orchestrator's mode (`main/orchestrator/mode.ts`), the board
    // header's three-way control by name. Command line only: see
    // `LINE_ONLY_COMMANDS`.
    id: "orchestrator_full",
    label: "Full",
    english: "Full",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    id: "orchestrator_saving",
    label: "Saving",
    english: "Saving",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    id: "orchestrator_off",
    label: "Off",
    english: "Off",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    // The status bar's mode item: the picker on the three modes.
    id: "orchestrator_mode",
    label: "モードを選ぶ…",
    english: "Choose Mode…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    // The Orchestrator row menu's two restarts (`main/orchestrator/restart.ts`).
    // Command line only: see `LINE_ONLY_COMMANDS`.
    id: "orchestrator_restart",
    label: "Orchestrator を再起動",
    english: "Restart Orchestrator",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    id: "orchestrator_clean_restart",
    label: "Orchestrator をクリーン再起動…",
    english: "Clean Restart Orchestrator…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    // The board's Orchestrator を開始, before there is one, which runs it
    // and waits for the start (on the phone too: `model/phoneCommands.ts`).
    // Command line only: see `LINE_ONLY_COMMANDS`.
    id: "orchestrator_start",
    label: "Orchestrator を開始",
    english: "Start Orchestrator",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    // The board's status item 一括再確認 (`OrchestratorService.recheck`,
    // which the item calls itself: the board is the phone's page too, which
    // has no command line). Command line only: see `LINE_ONLY_COMMANDS`.
    id: "orchestrator_recheck",
    label: "一括再確認",
    english: "Recheck All",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    // The task open over the board (its popover or its page): the same
    // acts as its node's right-click menu (`main/shell/taskDeletion.ts`),
    // asked first. Command line only: see `LINE_ONLY_COMMANDS`.
    id: "delete_task",
    label: "タスクを削除…",
    english: "Delete Task…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    id: "delete_task_and_worktree",
    label: "タスクとワークツリーを削除…",
    english: "Delete Task and Worktree…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    id: "show_chord_help",
    label: "キーボードショートカット",
    english: "Keyboard Shortcuts",
    needs: "nothing",
    category: "DevHub",
    // `?` is Shift and the slash key, which is what the physical name says.
    defaultKeys: ["<D-q>?"],
  },
  {
    // The command line (`docs/keybindings.md` "The command line"). Matched
    // as the character `:`, so US (Shift+;) and JIS (the key beside L) both
    // reach it.
    id: "open_command_line",
    label: "コマンドライン…",
    english: "Command Line…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q>:"],
  },
  {
    // The window's history, from anywhere: `,` and `.` are the keys under
    // `<` and `>`. Only after the prefix: Back is DevHub-wide, not the
    // page's, so it takes no key a page could want (`Cmd+[` is a terminal
    // program's, an editor's, a browser tab's own Back; `Alt+Left` a
    // shell's word motion). See "Only the prefix" in `docs/keybindings.md`.
    id: "navigate_back",
    label: "戻る",
    english: "Back",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>,"],
  },
  {
    id: "navigate_forward",
    label: "進む",
    english: "Forward",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>."],
  },
  {
    // The Agent panes' zoom: the one terminal size their text is drawn at
    // (a conversation's is that size, scaled). Cmd+- smaller; Cmd+Shift+-
    // (`_` on a US keyboard, `=` on a JIS one) and Cmd+= larger; Cmd+0
    // (or Cmd+Shift+0) back. The keys are the characters typed, as every
    // binding's are.
    id: "terminal_zoom_in",
    label: "ターミナルの文字を大きく",
    english: "Increase Terminal Font Size",
    needs: "nothing",
    category: "Terminal",
    defaultKeys: [
      { keys: "<D-_>", in: TERMINAL_ZOOM_REGIONS },
      { keys: "<D-=>", in: TERMINAL_ZOOM_REGIONS },
      { keys: "<D-+>", in: TERMINAL_ZOOM_REGIONS },
    ],
  },
  {
    id: "terminal_zoom_out",
    label: "ターミナルの文字を小さく",
    english: "Decrease Terminal Font Size",
    needs: "nothing",
    category: "Terminal",
    defaultKeys: [{ keys: "<D-->", in: TERMINAL_ZOOM_REGIONS }],
  },
  {
    id: "terminal_zoom_reset",
    label: "ターミナルの文字を元の大きさに",
    english: "Reset Terminal Font Size",
    needs: "nothing",
    category: "Terminal",
    defaultKeys: [
      { keys: "<D-0>", in: TERMINAL_ZOOM_REGIONS },
      { keys: "<D-)>", in: TERMINAL_ZOOM_REGIONS },
    ],
  },
  {
    // Vim's yank: the selection's `devhub:` link, on the clipboard. What it
    // names is `chords.ts`'s (`copyLinkOf`); the row menu has the same two.
    id: "copy_link",
    label: "リンクをコピー",
    english: "Copy Link",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>y"],
  },
  {
    id: "copy_markdown_link",
    label: "Markdown リンクをコピー",
    english: "Copy Markdown Link",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>Y"],
  },
];

/**
 * The commands DevHub ships with no key at all, reached from the command
 * command line (`Cmd+Q :`) or a binding the person adds.
 *
 * Named rather than inferred from an empty `defaultKeys`, so that a command
 * losing its key is a decision somebody wrote down here and not an edit that
 * slipped through: `commands.test.ts` holds every other command to at least
 * one key.
 */
export const LINE_ONLY_COMMANDS: ReadonlySet<CommandId> = new Set([
  "focus_sidebar",
  "focus_status_bar",
  "show_terminal",
  "open_log",
  "open_files_privacy_settings",
  "open_full_disk_access_settings",
  "open_recently_closed",
  "preview_color_theme",
  "open_task_manager",
  "open_token_manager",
  "install_cli",
  "restart_terminals",
  "toggle_broadcast",
  "orchestrator_full",
  "orchestrator_saving",
  "orchestrator_off",
  "orchestrator_mode",
  "orchestrator_restart",
  "orchestrator_clean_restart",
  "toggle_terminal_agents",
  ...ACCESS_COMMANDS.map((one) => one.id),
  "browser_new_full_session_tab",
  "import_from_browser",
  "save_clipboard_as_secret",
  "migrate_secrets",
  "attach_container",
  "detach_container",
  "reopen_in_container",
  "open_container_terminal",
  "toggle_markdown_preview",
  "open_in_builtin_browser",
  "open_in_system_browser",
  "continue_in_terminal",
  "continue_in_gui",
  "toggle_direct_talk",
  "retry_workspace",
  "locate_workspace",
  "toggle_keep_awake",
  "open_developer_tools",
  "open_help",
  "quit",
  "clear_notification_history",
  "orchestrator_start",
  "orchestrator_recheck",
  "orchestrator_memory",
  "delete_task",
  "delete_task_and_worktree",
]);

const BY_ID = new Map<string, CommandDefinition>(
  COMMANDS.map((command) => [command.id, command]),
);

/** The definition, or nothing when the id is not one DevHub has. */
export function commandById(id: string): CommandDefinition | undefined {
  return BY_ID.get(id);
}

/** Whether a string is an id DevHub owns. The config's whole check. */
export function isCommandId(id: string): id is CommandId {
  return BY_ID.has(id);
}

/**
 * An extension's page as a command: `show_page:` and the extension's
 * `owner/repo`, which opens the page as a pane right of the focused one (or
 * focuses the pane it is in). It is closed as its pane is. Not in
 * `COMMANDS` (a person's installs make them), so a chord is bound to one in
 * `[[keybindings]]` by its text: the table can say it before the extension
 * is there, and a chord whose extension has no such page does nothing and
 * says so when it is pressed.
 */
export type PageCommandId = `show_page:${string}`;

const PAGE_COMMAND = /^show_page:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/;

export function isPageCommandId(id: string): id is PageCommandId {
  return PAGE_COMMAND.test(id);
}

/** The command that shows `repository`'s page. */
export function pageCommandId(repository: string): PageCommandId {
  return `show_page:${repository}`;
}

/** The extension a page command shows. */
export function pageCommandRepository(id: PageCommandId): string {
  const match = PAGE_COMMAND.exec(id);
  if (match === null) throw new Error(`${id} is not a page command`);
  return match[1] as string;
}

/**
 * A switch of the selected Agent to another profile of its CLI, as the
 * command line names it: `agent_profile:<profile id>`, one entry per profile
 * it can be switched to (`AppController.agentProfileChoices`). The same act
 * as the agent page's profile picker and `devhub --tell agent restart
 * --profile`. Not a command a key is bound to: the profiles are the
 * person's settings, so only the line names them.
 */
export type AgentProfileCommandId = `agent_profile:${string}`;

const AGENT_PROFILE_COMMAND = /^agent_profile:([A-Za-z0-9_.-]+)$/;

export function agentProfileCommandId(profile: string): AgentProfileCommandId {
  return `agent_profile:${profile}`;
}

/** The profile an `agent_profile:` entry switches to, or undefined for any other name. */
export function agentProfileOf(id: string): string | undefined {
  return AGENT_PROFILE_COMMAND.exec(id)?.[1];
}

/**
 * What the command line offers of an extension beside its commands (which
 * are `ext:<owner/repo>:<id>`, as a binding names them): its info and log,
 * the forgetting of its approval and pinned bytes (`devhub --tell
 * extensions forget`'s, the person's), and a `command.task` entry on the
 * task in view. Not a command a key can be bound to: only the command line
 * names them, as `extension_info:<owner/repo>`, `extension_log:<owner/repo>`,
 * `extension_forget:<owner/repo>` and `task:<owner/repo>:<id>`.
 */
export type ExtensionRowId =
  | `extension_info:${string}`
  | `extension_log:${string}`
  | `extension_forget:${string}`
  | `task:${string}`;

export type ExtensionRowAction =
  /** A `command.task` entry, on the task the command line was opened on. */
  | { readonly kind: "task"; readonly id: string }
  | { readonly kind: "info" }
  | { readonly kind: "log" }
  | { readonly kind: "forget" };

const REPOSITORY = "[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+";
const EXTENSION_ROW = new RegExp(
  `^(?:extension_(info|log|forget):(${REPOSITORY})|task:(${REPOSITORY}):([A-Za-z0-9_.-]+))$`,
);

export function extensionRowId(
  repository: string,
  action: ExtensionRowAction,
): ExtensionRowId {
  return action.kind === "task"
    ? `task:${repository}:${action.id}`
    : `extension_${action.kind}:${repository}`;
}

export function isExtensionRowId(id: string): id is ExtensionRowId {
  return EXTENSION_ROW.test(id);
}

export function parseExtensionRowId(id: ExtensionRowId): {
  readonly repository: string;
  readonly action: ExtensionRowAction;
} {
  const match = EXTENSION_ROW.exec(id);
  if (match === null) throw new Error(`${id} is not an extension's row`);
  const [, what, managed, tasked, entry] = match;
  return what !== undefined
    ? {
        repository: managed,
        action: { kind: what as "info" | "log" | "forget" },
      }
    : { repository: tasked, action: { kind: "task", id: entry } };
}

/** What the command line names: what a key can reach, and the extensions' rows. */
export type LineCommandId = BoundCommandId | ExtensionRowId;

/** What a chord can reach: DevHub's commands and the extensions' pages. */
export type BoundCommandId = CommandId | PageCommandId;

/** Whether a string is a command a chord can be bound to. */
export function isBoundCommandId(id: string): id is BoundCommandId {
  return isCommandId(id) || isPageCommandId(id);
}

/**
 * Whether this command selects a numbered sidebar row.
 *
 * A type guard rather than a lookup on `ordinal`, so that resolving a chord can
 * deal with the ten of them once and then switch exhaustively over what is
 * left — which is what makes a new command a compile error until it is handled.
 */
export function isSelectEntryCommand(
  id: CommandId,
): id is SelectEntryCommandId {
  return BY_ID.get(id)?.ordinal !== undefined;
}
