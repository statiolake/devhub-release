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
 * over unchanged. A stroke is written as the character it produces — `{`, `N`,
 * `<` — and the `Shift+[` spelling that multiplexer uses is accepted as an
 * alias for it. See `model/chordKeys.ts` for why the character is the identity
 * and the physical key is not.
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
 * | `Cmd+Q Shift+N` / `Shift+P` | `next_workspace` / `previous_workspace` |
 * | `Cmd+Q ]` / `[`             | `next_agent` / `previous_agent` |
 * | `Cmd+Q Cmd+]` / `Cmd+[`     | `next_agent` / `previous_agent` |
 * | `Cmd+Q }` / `{`             | `next_unread_agent` / `previous_unread_agent` |
 * | `Cmd+Q Cmd+N` / `N`         | `next_tab`                |
 * | `Cmd+Q Alt+↑` / `Alt+↓`     | `move_entry_up` / `move_entry_down` |
 * | `Cmd+Q Cmd+P` / `P`         | `previous_tab`            |
 * | `Cmd+Q G`                   | `open_tab_picker`         |
 * | `Cmd+Q 0`…`9`               | `select_entry_0`…`9`      |
 * | `Cmd+Q Cmd+J`               | `toggle_workspace_agent`  |
 * | `Cmd+Q Z`                   | `toggle_split`            |
 * | `Cmd+Q Shift+J`             | `toggle_scratch`          |
 * | `Cmd+Q Shift+O`             | `toggle_orchestrator`     |
 * | `Cmd+Q +`                   | `orchestrator_request`    |
 * | `Cmd+Q O`                   | `swap_split_focus` (the Orchestrator's halves too) |
 * | `Cmd+Q V`                   | `toggle_side_area`        |
 * | `Cmd+Q Cmd+V`               | `switch_side_tab`         |
 * | (unbound)                   | `show_terminal` / `show_browser` |
 * | `Cmd+Q Cmd+E`               | `show_editor`             |
 * | (palette only)              | `toggle_markdown_preview` |
 * | (palette only)              | `open_in_builtin_browser` / `open_in_system_browser` |
 * | `Cmd+Q Cmd+T`               | `browser_take_over`       |
 * | (palette only)              | `toggle_browser_agents`   |
 * | (palette only)              | `browser_pick_element`    |
 * | `Cmd+Q E`                   | `focus_editor`            |
 * | (palette only)              | `focus_sidebar`           |
 * | `Cmd+Q B`                   | `toggle_sidebar`          |
 * | `Cmd+Q F`                   | `add_workspace`           |
 * | `Cmd+Q C`                   | `add_agent`               |
 * | `Cmd+Q I`                   | `open_issue_picker`       |
 * | `Cmd+Q A`                   | `send_agent_action`       |
 * | `Cmd+Q ,`                   | `rename_agent`            |
 * | `Cmd+Q X`                   | `close_selection`         |
 * | `Cmd+Q Shift+R`             | `restart_agent`           |
 * | `Cmd+Q Shift+W`             | `close_workspace`         |
 * | `Cmd+Q Shift+M`             | `toggle_workspace_managed` |
 * | `Cmd+Q Shift+T`             | `reopen_closed`           |
 * | (palette only)              | `open_recently_closed`    |
 * | `Cmd+Q R`                   | `refresh_repositories`    |
 * | `Cmd+Q U`                   | `mark_agent_unread`       |
 * | `Cmd+Q D`                   | `dismiss_alert`           |
 * | `Cmd+Q M`                   | `open_notification_history` |
 * | `Cmd+Q Shift+,`             | `open_settings`           |
 * | (palette only)              | `open_log`                |
 * | (palette only)              | `preview_color_theme`     |
 * | (palette only)              | `open_task_manager`       |
 * | (palette only)              | `open_token_manager`      |
 * | (palette only)              | `install_cli`             |
 * | (palette only)              | `restart_terminals`       |
 * | (palette only)              | `orchestrator_full` / `orchestrator_saving` / `orchestrator_off` |
 * | (palette only)              | `orchestrator_restart` / `orchestrator_clean_restart` |
 * | `Cmd+Q ?`                   | `show_chord_help`         |
 * | `Cmd+Q :`                   | `open_command_palette`    |
 * | `Cmd+Q H` / `L`              | `navigate_back` / `navigate_forward` |
 * | `Cmd+Q Y` / `Shift+Y`       | `copy_link` / `copy_markdown_link` |
 *
 * # The decisions behind that table
 *
 * **Scratch is entry 0 and part of the workspace cycle.** It is a row of the
 * sidebar like any other, it is where the global terminal and the folderless
 * workbench live, and a cycle that skipped it would make `Cmd+Q Shift+N` and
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
 * you are working at: `Shift+N`/`Shift+P` step the *workspaces*, `[`/`]` step
 * the *Agents* — every Agent there is, in sidebar order, not only the ones
 * under the workspace you happen to be in, because an Agent is the unit of work
 * and which folder it belongs to is not what you are cycling through — and
 * `Cmd+N`/`Cmd+P` step every row of the tree in order without caring which kind
 * it is, which is what a person means by "the next tab". Three commands rather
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
 * **`Cmd+[` and `Cmd+]` are the same two commands under a second key.** Many
 * keys may name one command; the bracket pair is worth reaching with the hand
 * already on Command after the prefix, and a stroke with Command held is a
 * different stroke from the bare one, so nothing is taken away.
 *
 * **`Cmd+Q H` and `Cmd+Q L` are Back and Forward.** Vim's left and right, the
 * way Vimium's `H` / `L` walk the history. `Cmd+[` and `Cmd+]` still work
 * unprefixed on DevHub's own pages (`main/shell/historyKeys.ts`), but over a
 * workbench the brackets belong to VS Code, so the chords are what reach
 * history from there; being letters after the prefix they take nothing from it.
 *
 * **`Cmd+Q G` is the same list as a picker.** Stepping is for the neighbour;
 * the picker is for the one you can name. It is the ordinary picker component,
 * so `Return` activates and `Command-Return` mounts an Agent beside its
 * workbench — the same two gestures the workspace picker has, because they mean
 * the same two things.
 *
 * **`Cmd+Q Cmd+J` and `Cmd+Q Z` are twins.** Both are about one pair —
 * a workspace and its Agent: the one you were last in *in that workspace*, or
 * its first Agent if you have not been in any (`pairedAgentId`, the single rule
 * both read). The last one is a fact the model keeps and writes down, because
 * "the Agent I was in" is per workspace, survives a restart, and there is no
 * other way back to it. They differ only in *how* they show the pair: `Cmd+J`
 * **switches** — one of the two, full width — and `Z` **splits** — both of
 * them, side by side. A workspace with no Agents has no pair, so both are
 * no-ops there.
 *
 * Side by side, both halves are already on screen, so `Cmd+J` has nothing to
 * select and moves the keyboard between them instead — the same thing
 * `Cmd+Q O` does, so in a split the two keys reach one effect.
 *
 * **`Cmd+Q Z` leaves the split the way it came in.** Entering it from the
 * editor leaves to the editor; entering it from the Agent leaves to the Agent;
 * and if the keyboard was moved to the other half while the split stood, that
 * is the half it leaves to. One rule, because there is one fact: the half in
 * front is *what is selected* — a split is a `beside` presentation, and the
 * selection inside it says which pane holds the keyboard (see
 * `SurfacePresentation`). So leaving is `presentation: "full"` on whatever is
 * selected, with nothing else remembered anywhere.
 *
 * **`Cmd+Q O` is the multiplexer's `prefix o`: the next pane.** What is on
 * screen is the selection's own pane — the workbench, the Agent, or the two
 * side by side — and, when it is open, the Agent's terminal with it: right of
 * a full Agent, under the Agent of a split, never with the workbench alone.
 * `O` walks those (editor → Agent → terminal) and wraps; with only the workbench/Agent
 * split on screen it is exactly what `Cmd+J` does there, and with one pane on
 * screen there is nowhere to go and it is a no-op.
 *
 * **`Cmd+Q V` shows or hides the Agent's own terminal, beside it.** Every
 * Agent has one terminal (`model/agentTerminal.ts`): a tmux session of its own
 * on the Workspace's machine, in the Workspace's folder, with DevHub's tmux
 * config. The first `V` starts it; after that `V` hides and shows the pane
 * while the session runs on, and switching Agents shows each one's own. It is
 * one pane because it is a whole tmux — a person who wants a second shell
 * splits inside it, with tmux's own keys. The terminal is one
 * of the Workspace's pages: right of a full Agent, or filling the
 * Workspace's own view. From a split, `V` shows the pages where
 * `routePage` puts them (beside the paired Agent); a Workspace with no
 * Agent shows them in its own view. `Cmd+Q X` with
 * the terminal in front closes it, session and all, and a terminal whose
 * shell exits closes its pane.
 *
 * **`Cmd+Q Z` is the multiplexer's `zoom`, moved to the noun DevHub has.** A
 * DevHub context is not tiled panes, so there is nothing to zoom in the tmux
 * sense — but an Agent shown beside its workbench and an Agent shown alone are
 * exactly the two arrangements that command toggled between, and DevHub already
 * had both. So it moves the *selection's presentation* rather than adding a
 * second notion of "maximised" the layout would then have to reconcile with the
 * one it has.
 *
 * **`Cmd+Q Shift+J` is the way back out of Scratch.** Scratch is where the
 * global terminal is, and what a person does with it is *leave what they were
 * doing, use it, and come back* — which is one gesture, not two, and the second
 * half of it is the half no other chord can do: `Cmd+Q 0` gets you there, and
 * nothing gets you back except remembering which of nine rows you were on.
 * So this chord is the pair of jumps under one key, and the thing it remembers
 * is exactly one selection — where you were *when you jumped*, context and
 * presentation both, so an Agent left side by side comes back side by side.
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
 * The key is the one `toggle_split` gave up. Three chords about "the other
 * thing" on one physical J — Command steps between the halves of a split, and
 * Shift steps out to Scratch and back — with `Z` left holding the split alone,
 * where the hand that learned it from the multiplexer already reaches for it.
 *
 * **`Cmd+Q X` closes what is selected, and `Cmd+Q Shift+W` closes the
 * workspace.** They are the same command on a workspace row on purpose: there
 * is one rule for "get rid of this workspace" and two keys that reach it, the
 * way the multiplexer's `kill-pane` and `kill-window` fall together when a
 * window holds one pane. On an Agent, `X` closes the Agent — so the pair reads
 * as "close the small thing" and "close the big thing", and `X` is whichever of
 * the two you happen to be standing on.
 *
 * **`Cmd+Q Shift+T` reopens what was closed last, and again goes further
 * back.** The browser's Reopen Closed Tab, under the same letter and the same
 * Shift: the most recently closed Agent or Workspace comes back — a Workspace
 * opened again on its folder, the same way it was open (its machine, its dev
 * container), with the Agents that were closed with it; an Agent started
 * again in its Workspace *resuming the session it was in*, never a fresh one
 * under its old name. Each press takes one entry off a bounded stack, so
 * pressing again reaches the one closed before that. With nothing closed it
 * is a no-op, like every chord with nothing to act on. The rules — what an
 * entry remembers, what cannot come back and what is said then — are
 * `model/recentlyClosed.ts`'s. `open_recently_closed` is the same stack as a
 * picker, for the one that is not on top; palette only, because it is the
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
 * else. It was `Cmd+Q S`; the command is *palette only* now (`Cmd+Q :`,
 * "Focus the sidebar") — a click on a row reaches the Sidebar as well, and a
 * person who wants a key for it can bind one in `[keybindings]`. `S` itself
 * is unbound: it was a terminal split below for a while, which went when
 * DevHub stopped tiling terminals.
 *
 * **`Cmd+Q U` marks the selected Agent unread.** Reading an Agent is automatic
 * — opening it is reading it — so un-reading it has to be something you can
 * say, and until now the only way to say it was a right-click. It is the same
 * intent the row menu dispatches, not a second one.
 *
 * **`Cmd+Q D` puts the alert away.** A failure is retired by three things and
 * one of them is the person dismissing it (`shell/alertLifetime.ts`); the `×`
 * that does it is a control in the chrome, which is exactly what the keyboard
 * could not reach. It is one command rather than one per window: whichever
 * DevHub window has the keyboard answers it, because "the alert" means the one
 * you are looking at.
 *
 * **`Cmd+Q M` opens the notification history.** A notice hides itself after
 * a while (`general.notice_seconds`) into a list of what DevHub said this
 * run; `M` drops that list from the title bar's bell, as the bell does. M for
 * messages: the letter was free, and `D` beside it puts one away.
 *
 * **`Cmd+Q Shift+,` closes Settings when Settings is in front.** One chord, one
 * command: the key that opens the window is the key that puts it away, the way
 * a palette toggles. There is no second command for closing it, because there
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
 * read; the command palette is the same list you choose from, the way VS
 * Code's `Command-Shift-P` is. It is drawn from this registry, so a command
 * cannot be on a key and missing from the palette. A command may also be
 * *palette only* — no default key — when it already has a gesture somewhere
 * else and a chord for it would take a key some other command wants — or is
 * rare enough not to be worth a key. Eleven are today, and
 * `PALETTE_ONLY_COMMANDS` names them so that a command cannot lose its key by
 * accident: `focus_sidebar`, whose `S` was taken for a while and is left
 * unbound now (a click on a row is its other gesture), `open_log`, which
 * is for the moment something went wrong, `open_recently_closed`, the
 * picker over what `Cmd+Q Shift+T` reopens one at a time,
 * `preview_color_theme`, `open_task_manager`, which is for the moment
 * the Mac is slow, `open_token_manager`, which is for the question of who used the
 * tokens, `install_cli`, which is run once per install,
 * `restart_terminals`, which is for terminals that have stopped, and the
 * Orchestrator's three modes, which the board header also sets. (Back and Forward were
 * once palette only too; they are `Cmd+Q H` / `L` now, see below.)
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

import {
  ChordKeyError,
  chordKeyId,
  parseChordKey,
  type ChordKey,
} from "./chordKeys.js";
import { NOTIFICATION_HISTORY } from "./notificationHistory.js";
import { REVIEW_EXTENSION } from "./sideArea.js";

/**
 * The prefix DevHub arms on, as the config's `keybindings.prefix` default.
 *
 * A key string like any other, read by the same parser, so the one setting that
 * decides what arms a chord cannot be spelled in a way the second strokes are
 * not.
 */
export const DEFAULT_CHORD_PREFIX = "Cmd+q";

/** The ten sidebar rows a digit can name. Scratch is 0, the workspaces 1–9. */
export type SelectEntryDigit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type SelectEntryCommandId = `select_entry_${SelectEntryDigit}`;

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
  | "toggle_split"
  | "toggle_scratch"
  | "toggle_orchestrator"
  | "focus_editor"
  | "focus_sidebar"
  | "toggle_sidebar"
  | "add_workspace"
  | "add_agent"
  | "rename_agent"
  | "mark_agent_unread"
  | "close_selection"
  | "restart_agent"
  | "close_workspace"
  | "toggle_workspace_managed"
  | "reopen_closed"
  | "open_recently_closed"
  | "attach_container"
  | "detach_container"
  | "reopen_in_container"
  | "open_container_terminal"
  | "open_issue_picker"
  | "send_agent_action"
  | "swap_split_focus"
  | "toggle_side_area"
  | "switch_side_tab"
  | "show_terminal"
  | "show_browser"
  | "show_editor"
  | "toggle_markdown_preview"
  | "open_in_builtin_browser"
  | "open_in_system_browser"
  | "browser_take_over"
  | "toggle_browser_agents"
  | "browser_pick_element"
  | "refresh_repositories"
  | "dismiss_alert"
  | "open_notification_history"
  | "open_settings"
  | "open_log"
  | "preview_color_theme"
  | "open_task_manager"
  | "open_token_manager"
  | "install_cli"
  | "restart_terminals"
  | "orchestrator_request"
  | "orchestrator_full"
  | "orchestrator_saving"
  | "orchestrator_off"
  | "orchestrator_restart"
  | "orchestrator_clean_restart"
  | "show_chord_help"
  | "open_command_palette"
  | "navigate_back"
  | "navigate_forward"
  | "copy_link"
  | "copy_markdown_link";

/**
 * Which heading a command sits under in the command palette — the prefix of
 * its row, `Agent: Rename this Agent…`, the way VS Code writes its own.
 */
export type CommandCategory =
  | "Navigate"
  | "View"
  | "Workspace"
  | "Agent"
  | "Terminal"
  | "Orchestrator"
  | "DevHub";

/** How a category is named where a person reads it (the palette's titles). */
export const CATEGORY_LABELS: Readonly<Record<CommandCategory, string>> = {
  Navigate: "移動",
  View: "表示",
  Workspace: "ワークスペース",
  Agent: "エージェント",
  Terminal: "ターミナル",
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
export type CommandNeeds = "nothing" | "workspace" | "agent" | "split";

export interface CommandDefinition {
  readonly id: CommandId;
  /** What it is called, in the help overlay and in Settings. */
  readonly label: string;
  readonly needs: CommandNeeds;
  /** Its heading in the command palette. */
  readonly category: CommandCategory;
  /** The second strokes DevHub ships, as key strings. */
  readonly defaultKeys: readonly string[];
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
      needs: "nothing",
      category: "Navigate",
      defaultKeys: [String(ordinal)],
      ordinal,
    };
  },
);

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
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [DEFAULT_CHORD_PREFIX],
  },

  {
    id: "next_workspace",
    label: "次のワークスペース",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["N"],
  },
  {
    id: "previous_workspace",
    label: "前のワークスペース",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["P"],
  },
  {
    id: "next_agent",
    label: "次のエージェント",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["]", "Cmd+]"],
  },
  {
    id: "previous_agent",
    label: "前のエージェント",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["[", "Cmd+["],
  },
  {
    // The same ring as `next_agent`, stopping only where there is something to
    // come back to. Shift narrows; it does not walk a different list.
    id: "next_unread_agent",
    label: "次の未読エージェント",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["}"],
  },
  {
    id: "previous_unread_agent",
    label: "前の未読エージェント",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["{"],
  },
  {
    id: "next_tab",
    label: "サイドバーの次の行",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["Cmd+n", "n"],
  },
  {
    id: "previous_tab",
    label: "サイドバーの前の行",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["Cmd+p", "p"],
  },
  {
    // Not a way of getting somewhere, like everything above it, but the one
    // way of changing where things *are* — and it is here because the row it
    // moves is the row those cycles are standing on.
    id: "move_entry_up",
    label: "この行を上に移動",
    needs: "nothing",
    category: "View",
    // Lower case because that is the canonical spelling of a *named* key —
    // there is no character for Shift to fold into, so the name is the
    // identity and it is compared without regard to case. `Alt+ArrowUp` in a
    // configuration file is the same stroke and parses to this.
    defaultKeys: ["Alt+arrowup"],
  },
  {
    id: "move_entry_down",
    label: "この行を下に移動",
    needs: "nothing",
    category: "View",
    defaultKeys: ["Alt+arrowdown"],
  },
  {
    id: "open_tab_picker",
    label: "ワークスペースまたはエージェントに移動…",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["g"],
  },
  ...SELECT_ENTRY_COMMANDS,

  {
    id: "toggle_workspace_agent",
    label: "ワークスペースとそのエージェントを切り替える",
    needs: "workspace",
    category: "View",
    defaultKeys: ["Cmd+j"],
  },
  {
    id: "toggle_split",
    label: "エージェントをエディタの横に表示、または単独で表示",
    needs: "workspace",
    category: "View",
    defaultKeys: ["z"],
  },
  {
    // The jump out and the jump back, under one key. The selection it comes
    // back to is remembered by this command and by nothing else.
    id: "toggle_scratch",
    label: "Scratch と直前の場所を切り替える",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["J"],
  },
  {
    // The same toggle as `toggle_scratch`, to the Orchestrator row's screen
    // (`docs/orchestrator.md`), with its own way back. Shift, like the jump to
    // Scratch; the bare `o` is the pane step. Going there is on purpose, so
    // both directions enter Back and Forward's history, as a click on the row
    // does. With no orchestrator assigned the screen offers Start.
    id: "toggle_orchestrator",
    label: "Orchestrator",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["O"],
  },
  {
    // Every pane on screen, left to right: the editor and the Agent of a
    // split, and the Agent's terminal when it is open. On the Orchestrator
    // row, its two halves: the conversation and the board (or the board's
    // Terminal tab while that is shown). tmux's `prefix o`.
    id: "swap_split_focus",
    label: "次のペインにフォーカス（Orchestrator では会話とボード）",
    needs: "nothing",
    category: "View",
    defaultKeys: ["o"],
  },
  {
    // Vim's `:vsplit`, read as where the pane goes: the right area beside
    // the Agent, its Workspace's terminal and browser. See
    // `model/sideArea.ts`.
    id: "toggle_side_area",
    label: "右エリア（ターミナルとブラウザ）の表示切替",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["v"],
  },
  {
    // The right area's other tab, ブラウザ and ターミナル in turn: `V` with
    // Command, as `Cmd+J` is `J`'s other half. Unshifted `w` stays unbound
    // (a workspace is not closed by missing Shift).
    id: "switch_side_tab",
    label: "右エリアのブラウザとターミナルを切り替える",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["Cmd+v"],
  },
  {
    // The right area's ターミナル and ブラウザ tabs: shown if the area is
    // hidden, never hides it (`toggle_side_area` does). Unbound, the way
    // an extension's `show_page:` is until the person binds it (palette only).
    id: "show_terminal",
    label: "右エリアのターミナルタブを表示",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: [],
  },
  {
    id: "show_browser",
    label: "右エリアのブラウザタブを表示",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: [],
  },
  {
    // The right area's エディタ tab (`docs/editor.md`), shown if the area
    // is hidden; never hides: `E` with Command.
    // `E` (Focus Editor) keeps its own.
    id: "show_editor",
    label: "右エリアのエディタタブを表示",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["Cmd+e"],
  },
  {
    // The Editor's Markdown preview beside its Markdown buffer, or closed
    // (`docs/editor.md` "Markdown preview"). Palette only: the free
    // letters are kept for DevHub-wide moves; bind one in `[keybindings]`.
    id: "toggle_markdown_preview",
    label: "エディタの Markdown プレビューを切り替える",
    needs: "workspace",
    category: "View",
    defaultKeys: [],
  },
  {
    // The Editor's current file, an HTML one, in the Workspace's built-in
    // browser or the system browser (`model/fileOpeners.ts`, the same two a
    // link to one offers on its menu). Palette only, as the preview.
    id: "open_in_builtin_browser",
    label: "エディタの HTML ファイルを内蔵ブラウザで開く",
    needs: "workspace",
    category: "View",
    defaultKeys: [],
  },
  {
    id: "open_in_system_browser",
    label: "エディタの HTML ファイルをシステムブラウザで開く",
    needs: "workspace",
    category: "View",
    defaultKeys: [],
  },
  {
    // Take the browser from an Agent, or hand it back (docs/browser.md).
    // With Command: `T` (Shift) is Reopen Closed, and `t` stays unbound.
    id: "browser_take_over",
    label: "ブラウザをエージェントから引き継ぐ、または返す",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["Cmd+t"],
  },
  {
    // The on/off switch for every Agent's access to DevHub's browser: off
    // stops them at once and leaves every tab as it is. Palette only, and
    // the switch at the right end of the right area's tab row.
    id: "toggle_browser_agents",
    label: "エージェントのブラウザ操作のオン/オフを切り替える",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // Comments on a page (docs/browser.md): pick an element of the page
    // in front, or stop. Palette only; over the page and the browser's
    // toolbar it is `Cmd+Shift+C`, as a browser's element picker.
    id: "browser_pick_element",
    label: "ブラウザのページの要素にコメント（要素を選択）",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: [],
  },
  {
    id: "focus_editor",
    label: "エディタを表示",
    needs: "nothing",
    category: "View",
    defaultKeys: ["e"],
  },

  {
    // The one command that hands the keyboard to DevHub's own chrome. Every
    // other chord acts on the model and leaves focus where the surface is.
    // Palette only: see `PALETTE_ONLY_COMMANDS`. `S` is left unbound.
    id: "focus_sidebar",
    label: "サイドバーにフォーカス",
    needs: "nothing",
    category: "View",
    defaultKeys: [],
  },
  {
    id: "toggle_sidebar",
    label: "サイドバーをレールに折りたたむ、または展開する",
    needs: "nothing",
    category: "View",
    defaultKeys: ["b"],
  },

  {
    id: "add_workspace",
    label: "ワークスペースを追加…",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["f"],
  },
  {
    id: "add_agent",
    label: "このワークスペースに新規エージェント",
    needs: "workspace",
    category: "Agent",
    defaultKeys: ["c"],
  },
  {
    id: "open_issue_picker",
    label: "Issue をアサイン…",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["i"],
  },
  {
    id: "send_agent_action",
    label: "Agent Action を送る…",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["a"],
  },
  {
    id: "rename_agent",
    label: "このエージェントの名前を変更…",
    needs: "agent",
    category: "Agent",
    defaultKeys: [","],
  },
  {
    // The one row-menu item that is not also a control on the row, and so the
    // one act in the Sidebar that had no key at all.
    id: "mark_agent_unread",
    label: "このエージェントを未読にする",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["u"],
  },
  {
    id: "close_selection",
    label: "選択中のものを閉じる",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["x"],
  },
  {
    // Beside Stop (`close_selection`): the other act that stops the Agent's
    // CLI where it stands, asked about on the same rule.
    id: "restart_agent",
    label: "このエージェントのセッションを再起動",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["R"],
  },
  {
    id: "close_workspace",
    label: "このワークスペースを閉じる",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: ["W"],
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
    needs: "workspace",
    category: "Workspace",
    defaultKeys: ["M"],
  },
  {
    // The browser's Cmd+Shift+T: the newest entry of what was closed, and the
    // one before it on the next press. See `model/recentlyClosed.ts`.
    id: "reopen_closed",
    label: "閉じたエージェントまたはワークスペースを開き直す",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["T"],
  },
  {
    // The same stack as a list to choose from. Palette only: see
    // `PALETTE_ONLY_COMMANDS`.
    id: "open_recently_closed",
    label: "最近閉じた項目…",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: [],
  },

  {
    id: "refresh_repositories",
    label: "ブランチ、プルリクエスト、Issue の情報を更新",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["r"],
  },

  {
    // Whichever failure is on screen, put away. `needs` cannot ask "is there
    // an alert" — that is a fact about a page, not about the selection — so
    // this is a `nothing` command that is a no-op when nothing is showing,
    // like every other chord with nothing to act on.
    id: "dismiss_alert",
    label: "アラートを閉じる",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["d"],
  },
  {
    // The toasts this run, newest first, so one that hid before it was read
    // can be found again (`model/notificationHistory.ts`). Also the title
    // bar's bell, from which it drops as a popover.
    id: "open_notification_history",
    label: `${NOTIFICATION_HISTORY}…`,
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["m"],
  },

  {
    id: "open_settings",
    label: "DevHub の設定…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<"],
  },
  {
    // `devhub-main.log`, main's console (`main/diagnostics/mainLog.ts`), in
    // the Mac's own viewer for it. Palette only: see `PALETTE_ONLY_COMMANDS`.
    id: "open_log",
    label: "ログを開く",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The Workspace's toolchain in a running container on its machine
    // (`docs/container-workspaces.md`): the containers that mount its
    // folder, to choose from. The row menu's Attach Container…. Palette
    // only: see `PALETTE_ONLY_COMMANDS`.
    id: "attach_container",
    label: "コンテナをアタッチ…",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The row menu's Detach Container: the toolchain is the machine again.
    // Offered only on a Workspace that has one. Palette only.
    id: "detach_container",
    label: "コンテナをデタッチ",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The Workspace's dev container from its `devcontainer.json`
    // (`docs/container-workspaces.md`, "Attaching and creating"): found by
    // its labels and started, or built after asking. Palette only: the row
    // cannot tell whether the folder has a definition.
    id: "reopen_in_container",
    label: "コンテナで開き直す",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // A window in the Workspace's terminal running the attached
    // container's shell (`docs/container-workspaces.md`, "Both shells").
    // Offered only on a Workspace that has a container. Palette only.
    id: "open_container_terminal",
    label: "コンテナのターミナルを開く",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // Every colour theme, worn while the cursor is on it; the one chosen is
    // kept for the session only. Palette only: see `PALETTE_ONLY_COMMANDS`.
    id: "preview_color_theme",
    label: "テーマ: プレビュー…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // What each Workspace, workbench and Agent costs, in a window of its
    // own (`docs/task-manager.md`). Palette only: see
    // `PALETTE_ONLY_COMMANDS`.
    id: "open_task_manager",
    label: "Task Manager",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // Who used how many tokens, in a window of its own
    // (`docs/token-manager.md`). Palette only: see `PALETTE_ONLY_COMMANDS`.
    id: "open_token_manager",
    label: "Token Manager",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // Puts the `devhub` launcher on the PATH (`main/cli/install.ts`), the
    // way VS Code's "Shell Command: Install 'code' command in PATH" does.
    // DevHub's and not a workbench's, so it is there whichever editor a
    // Workspace has. Palette only: see `PALETTE_ONLY_COMMANDS`.
    id: "install_cli",
    label: "'devhub' コマンドを PATH にインストール",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [],
  },
  {
    // The pty host started afresh and every terminal attached again
    // (`TerminalService.restart`); the tmux sessions are untouched. For
    // terminals that stopped (the host kept ending and was given up on),
    // where it is also the failure's own action. Palette only: see
    // `PALETTE_ONLY_COMMANDS`.
    id: "restart_terminals",
    label: "ターミナルを再起動",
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
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: ["+"],
  },
  {
    // The Orchestrator's mode (`main/orchestrator/mode.ts`), the board
    // header's three-way control by name. Palette only: see
    // `PALETTE_ONLY_COMMANDS`.
    id: "orchestrator_full",
    label: "Full",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    id: "orchestrator_saving",
    label: "Saving",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    id: "orchestrator_off",
    label: "Off",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    // The Orchestrator row menu's two restarts (`main/orchestrator/restart.ts`).
    // Palette only: see `PALETTE_ONLY_COMMANDS`.
    id: "orchestrator_restart",
    label: "Orchestrator を再起動",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    id: "orchestrator_clean_restart",
    label: "Orchestrator をクリーン再起動…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: [],
  },
  {
    id: "show_chord_help",
    label: "キーボードショートカット",
    needs: "nothing",
    category: "DevHub",
    // `?` is Shift and the slash key, which is what the physical name says.
    defaultKeys: ["?"],
  },
  {
    // The registry as a list to choose from. Matched as the character `:`,
    // so US (Shift+;) and JIS (the key beside L) both reach it.
    id: "open_command_palette",
    label: "すべてのコマンドを表示…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: [":"],
  },
  {
    // `H` / `L` are Vim's left and right, the way Vimium's H / L walk the
    // history. On DevHub's own pages Back is also `Cmd+[` unprefixed
    // (`main/shell/historyKeys.ts`), but over a workbench the brackets are
    // VS Code's, so the chord is the way to reach it from there.
    id: "navigate_back",
    label: "戻る",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["h"],
  },
  {
    id: "navigate_forward",
    label: "進む",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["l"],
  },
  {
    // Vim's yank: the selection's `devhub:` link, on the clipboard. What it
    // names is `chords.ts`'s (`copyLinkOf`); the row menu has the same two.
    id: "copy_link",
    label: "リンクをコピー",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["y"],
  },
  {
    id: "copy_markdown_link",
    label: "Markdown リンクをコピー",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["Y"],
  },
];

/**
 * The commands DevHub ships with no key at all, reached from the command
 * palette (`Cmd+Q :`) or a binding the person adds.
 *
 * Named rather than inferred from an empty `defaultKeys`, so that a command
 * losing its key is a decision somebody wrote down here and not an edit that
 * slipped through: `commands.test.ts` holds every other command to at least
 * one key.
 */
export const PALETTE_ONLY_COMMANDS: ReadonlySet<CommandId> = new Set([
  "focus_sidebar",
  "show_terminal",
  "show_browser",
  "open_log",
  "open_recently_closed",
  "preview_color_theme",
  "open_task_manager",
  "open_token_manager",
  "install_cli",
  "restart_terminals",
  "orchestrator_full",
  "orchestrator_saving",
  "orchestrator_off",
  "orchestrator_restart",
  "orchestrator_clean_restart",
  "toggle_browser_agents",
  "browser_pick_element",
  "attach_container",
  "detach_container",
  "reopen_in_container",
  "open_container_terminal",
  "toggle_markdown_preview",
  "open_in_builtin_browser",
  "open_in_system_browser",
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
 * An extension's page as a command: `show_page:` and the
 * extension's `owner/repo`, and for an `on_demand` page `close_page:`. Not
 * in `COMMANDS` (a person's installs make them), so a chord is bound to one
 * in `[keybindings.chords]` by its text: the table can say it before the
 * extension is there, and a chord whose extension has no such page does
 * nothing and says so when it is pressed.
 */
export type PageCommandId = `show_page:${string}` | `close_page:${string}`;

/** What a page command does to its page. */
export type PageCommandAction = "show" | "close";

const PAGE_COMMAND = /^(show|close)_page:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/;

export function isPageCommandId(id: string): id is PageCommandId {
  return PAGE_COMMAND.test(id);
}

/** The command that shows (or closes) `repository`'s page. */
export function pageCommandId(
  repository: string,
  action: PageCommandAction = "show",
): PageCommandId {
  return `${action}_page:${repository}`;
}

/** The extension a page command is about, and what it does. */
export function pageCommand(id: PageCommandId): {
  readonly action: PageCommandAction;
  readonly repository: string;
} {
  const match = PAGE_COMMAND.exec(id);
  if (match === null) throw new Error(`${id} is not a page command`);
  return { action: match[1] as PageCommandAction, repository: match[2] };
}

/**
 * An extension's palette row: one of its commands, or its
 * management (`info`, `log`). Not a command a chord can be bound to: only
 * the palette lists them, each as `ext:<owner/repo>:<what>`.
 */
export type ExtensionRowId = `ext:${string}`;

export type ExtensionRowAction =
  | { readonly kind: "run"; readonly id: string }
  /** A `command.task` entry, on the task the palette was opened on. */
  | { readonly kind: "task"; readonly id: string }
  | { readonly kind: "info" }
  | { readonly kind: "log" };

const EXTENSION_ROW =
  /^ext:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+):(info|log|(run|task):(.+))$/;

export function extensionRowId(
  repository: string,
  action: ExtensionRowAction,
): ExtensionRowId {
  return `ext:${repository}:${action.kind === "run" || action.kind === "task" ? `${action.kind}:${action.id}` : action.kind}`;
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
  const [, repository, what, kind, subcommand] = match;
  return {
    repository,
    action:
      subcommand !== undefined
        ? { kind: kind as "run" | "task", id: subcommand }
        : { kind: what as "info" | "log" },
  };
}

/** What the palette lists: what a chord can reach, and the extensions' rows. */
export type PaletteCommandId = BoundCommandId | ExtensionRowId;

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

/** One binding, flattened: a key, and the command it reaches. */
export interface KeyBinding {
  readonly key: ChordKey;
  readonly commandId: BoundCommandId;
}

/**
 * The shipped table, parsed.
 *
 * Parsed rather than written as structures, so the strings in `COMMANDS` are
 * the same strings the configuration file writes and the Settings window shows.
 * A default that does not parse throws here — `commands.test.ts` is the thing
 * that catches DevHub's own typo before anybody runs the app.
 */
export function defaultBindings(): readonly KeyBinding[] {
  return COMMANDS.flatMap((command) =>
    command.defaultKeys.map((text) => ({
      key: parseChordKey(text),
      commandId: command.id,
    })),
  );
}

/**
 * What `[keybindings]` says, before it means anything.
 *
 * `chords` is the file's own table: the second stroke as a key string, and the
 * command id it should reach. An entry whose value is the empty string unbinds
 * that key — which is the only way to take a shipped chord away, because a
 * table states what somebody wrote and silence has to keep meaning "the
 * default", or a file written today would delete every command DevHub adds
 * tomorrow.
 */
export interface KeybindingsSpec {
  readonly prefix: string;
  readonly chords: Readonly<Record<string, string>>;
}

export function defaultKeybindings(): KeybindingsSpec {
  return { prefix: DEFAULT_CHORD_PREFIX, chords: {} };
}

/** What is wrong with one entry of `[keybindings]`, and where. */
export interface KeybindingProblem {
  readonly code: "invalid_key" | "unknown_command" | "duplicate_key";
  /** The config path, so the diagnostic names the line to go and fix. */
  readonly path: string;
  /** For a command DevHub no longer has: what to bind instead. */
  readonly hint?: string;
}

/**
 * Commands DevHub no longer has, and what took their place: a binding of
 * one is refused naming it (no alias).
 */
const RETIRED_COMMANDS: Readonly<Record<string, string>> = {
  show_review: `show_review went with DevHub's own レビュー tab: the Review extension's page is ${pageCommandId(REVIEW_EXTENSION)} (bind that instead, e.g. "Cmd+r" = "${pageCommandId(REVIEW_EXTENSION)}")`,
};

/**
 * Everything wrong with a `[keybindings]` table, rather than the first thing.
 *
 * All of them, because a person who mistyped two keys should be told about two
 * keys — and because the Settings window shows conflicts before a save, which
 * means asking this question about a table nobody has written yet.
 *
 * Silence is not an option for any of these. An unknown command id and an
 * unparsable key both produce a binding that does nothing, and a chord that
 * does nothing is indistinguishable from a chord layer that is broken.
 */
export function checkKeybindings(
  spec: KeybindingsSpec,
): readonly KeybindingProblem[] {
  const problems: KeybindingProblem[] = [];
  try {
    parseChordKey(spec.prefix);
  } catch (error) {
    if (!(error instanceof ChordKeyError)) throw error;
    problems.push({ code: "invalid_key", path: "keybindings.prefix" });
  }
  const seen = new Map<string, string>();
  for (const [text, commandId] of Object.entries(spec.chords)) {
    const path = `keybindings.chords.${text}`;
    let key: ChordKey;
    try {
      key = parseChordKey(text);
    } catch (error) {
      if (!(error instanceof ChordKeyError)) throw error;
      problems.push({ code: "invalid_key", path });
      continue;
    }
    const id = chordKeyId(key);
    const previous = seen.get(id);
    if (previous !== undefined) {
      // Two spellings of one stroke — `Shift+n` and `shift+N` — are one key,
      // and a key can only ever reach one command. Last-one-wins would make
      // which of the two lines matters depend on TOML key order, which TOML
      // does not promise.
      problems.push({
        code: "duplicate_key",
        path: `${path} (also ${previous})`,
      });
      continue;
    }
    seen.set(id, path);
    // The empty string is how a key is taken away, so it is not an id and is
    // not checked against the registry.
    if (commandId.length === 0) continue;
    if (!isBoundCommandId(commandId)) {
      const hint = RETIRED_COMMANDS[commandId];
      problems.push({
        code: "unknown_command",
        path,
        ...(hint === undefined ? {} : { hint }),
      });
    }
  }
  return problems;
}

/**
 * The table actually in effect: what DevHub ships, with the file's word over it.
 *
 * Keyed by the stroke, because that is what a keypress is looked up by and
 * because it is what makes "one key, one command" true rather than hoped for.
 * A key the file names replaces whatever default stood on it; a key set to the
 * empty string is removed; every key the file does not mention keeps the
 * command DevHub gave it — including one added in a later version, which is why
 * the file holds overrides and not the whole table.
 *
 * Entries `checkKeybindings` would refuse are skipped here rather than throwing:
 * the caller has already turned them into diagnostics the person can see, and a
 * chord layer that refused to exist because one line was mistyped would take
 * every other chord away with it.
 */
export function resolveBindings(spec: KeybindingsSpec): {
  readonly prefix: ChordKey;
  readonly bindings: readonly KeyBinding[];
} {
  const table = new Map<string, KeyBinding>(
    defaultBindings().map((binding) => [chordKeyId(binding.key), binding]),
  );
  for (const [text, commandId] of Object.entries(spec.chords)) {
    let key: ChordKey;
    try {
      key = parseChordKey(text);
    } catch (error) {
      if (!(error instanceof ChordKeyError)) throw error;
      continue;
    }
    const id = chordKeyId(key);
    if (commandId.length === 0) {
      table.delete(id);
      continue;
    }
    if (!isBoundCommandId(commandId)) continue;
    table.set(id, { key, commandId });
  }
  let prefix: ChordKey;
  try {
    prefix = parseChordKey(spec.prefix);
  } catch (error) {
    if (!(error instanceof ChordKeyError)) throw error;
    prefix = parseChordKey(DEFAULT_CHORD_PREFIX);
  }
  return { prefix, bindings: [...table.values()] };
}

/**
 * Every key that reaches one command under a given table, written out.
 *
 * What the help overlay and the Settings window both list, so neither of them
 * has to walk the table itself and come to a different answer about which keys
 * a command has.
 */
export function keysForCommand(
  bindings: readonly KeyBinding[],
  commandId: BoundCommandId,
): readonly ChordKey[] {
  return bindings
    .filter((binding) => binding.commandId === commandId)
    .map((binding) => binding.key);
}
