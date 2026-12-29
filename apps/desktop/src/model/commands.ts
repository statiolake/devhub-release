/**
 * Every command a key or the command line can raise, in one list.
 *
 * Command-Q is DevHub's prefix: most commands are a two-stroke chord,
 * Command-Q, then one key. DevHub's surfaces are whole applications — the
 * Editor, a terminal, a web page — and a single key taken from them is a key
 * they lose (see `main/shell/menu.ts`, which deliberately has no
 * accelerators).
 *
 * Keys are written in Vim notation, as every binding is
 * (`model/keybindings.ts`, `model/vimKeys.ts`): `<D-q>N` is Command-Q,
 * then Shift-N; a stroke is the character it produces (`{`, `N`, `<lt>`),
 * never the physical key. The prose below says them as the help does.
 *
 * # Why a registry, and not a table of key→behaviour
 *
 * The dispatcher that runs a chord, the settings file that rebinds one, the
 * command line and the Settings window that list them all have to agree about
 * the same set. So the *command* is the thing with an identity — a
 * snake_case id DevHub owns, the way `agent_actions` ids are owned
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
 * Which key reaches which command by default is each command's `defaultKeys`
 * below; the bare letters and arrows after the prefix are the pane keys
 * (`PANE_DEFAULT_KEYS` in `model/paneCommands.ts`). Both are laid out, as one
 * table, in `docs/keybindings.md`.
 *
 * # The decisions behind the default keys
 *
 * **Scratch is entry 0 and part of the workspace cycle.** It is a row of the
 * sidebar like any other, it is where the global terminal and the folderless
 * Editor live, and a cycle that skipped it would make `Cmd+Q )` and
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
 * so `Return` activates and `Command-Shift-Return` puts an Agent beside its
 * Workspace's Editor — the same two gestures the workspace picker has, because
 * they mean the same two things.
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
 * (its board and its leader) among them. `show_terminal`, `show_browser`,
 * `show_editor` and `show_group` bring one of the Workspace's pages to its
 * pane, with the keys in it.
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
 * back.** The browser's Reopen Closed Tab, under the browser's own stroke: the
 * most recently closed tab, Agent or Workspace comes back — a file, a web page
 * or a new shell in the folder a terminal was in, where its tab was; a Workspace
 * opened again on its folder, the same way it was open (its machine, its dev
 * container), with the Agents that were closed with it; an Agent started
 * again in its Workspace *resuming the session it was in*, never a fresh one
 * under its old name. Each press takes one entry off a bounded stack, so
 * pressing again reaches the one closed before that. With nothing closed
 * the pane's edge answers, as for every chord with nothing to act on. The rules — what an
 * entry remembers, what cannot come back and what is said then — are
 * `model/recentlyClosed.ts`'s. `open_recently_closed` is the same stack as a
 * picker, for the one that is not on top; it has no key, because it is the
 * rarer of the two and the chord is the habit.
 *
 * **Closing a worktree deletes it.** A worktree is a folder git made so that
 * work could happen somewhere; closing the workspace and leaving the folder
 * behind is how a machine fills with directories nobody can account for. So
 * there is one path (`closeWorkspaceOrWorktree`, in
 * `main/shell/closeQuestions.ts`) for the chord, for `X` and for the sidebar's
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
 * The width the pages get back is most of it, and what stays is the column
 * that answers the two questions the Sidebar exists to answer at a glance:
 * what is open, and which Agent wants you. A Sidebar that vanished would take
 * both away — and would leave the window's traffic lights sitting on a page,
 * because the Sidebar is the window's drag handle and the lights' band. So
 * the rail is as narrow as the lights allow and no narrower, and it is the
 * same rows in the same order with the words taken off.
 *
 * **`focus_sidebar` is the way *into* the chrome, and Escape is the way out.**
 * Every other chord here changes what is selected and leaves the keyboard on
 * the surface, because that is where a person types. But the Sidebar is a
 * real tree with arrows, Home/End, a row menu and two resize handles, and Tab
 * does not lead there: the Editor and a terminal take it for themselves. So
 * there is one command that puts the keyboard on the selected row, and from
 * there the tree's own keyboard is live. Escape hands the keyboard back to
 * whatever is on screen, which is the same one answer
 * `ShellWindow.focusSurface` gives everybody else. It is *command line only*
 * (`Cmd+Q :`, "Focus the sidebar"): a click on a row reaches the Sidebar as
 * well, and a person who wants a key for it can bind one in
 * `[[keybindings]]`.
 *
 * **`Cmd+Q U` marks the selected Agent unread.** Reading an Agent is automatic
 * — opening it is reading it — so un-reading it has to be something you can
 * say from the keyboard too. It is the same intent the row menu dispatches,
 * not a second one.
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
 * **`Cmd+Q :` is every command, by name**, and `Cmd+Q ?` every key: the
 * same commands found by what they do or by the key, under headings, and
 * Return runs the one found. The command line is drawn from
 * this registry, so a command cannot be on a key and missing from the command
 * line. A command may also be *command line only* — no default key — when it
 * already has a gesture somewhere else and a chord for it would take a key
 * some other command wants — or is rare enough not to be worth a key, or is
 * what a button or a menu row does (Keep awake, a Workspace's Retry).
 * Each says so itself (`defaultKeys: LINE_ONLY`), so that a command cannot
 * lose its key by accident. Among them, what a person looks for by sight has
 * a row in the menu bar (`main/shell/menu.ts`). `:` is
 * matched as the character, so it is Shift+; on a US layout and the unshifted
 * key beside L on a JIS one, and both are the same stroke here.
 *
 * # The rules
 *
 * - The prefix stays armed until the next key: there is no timeout. A key
 *   that completes nothing cancels it.
 * - **A bare modifier neither completes nor cancels.** Chromium sends a
 *   `keyDown` for Shift before it sends the shifted key, and taking that as a
 *   second stroke would break every shifted chord. See `isModifierEvent`.
 * - **A stroke is the character, so the same binding is right on every
 *   layout.** `{` is `{` whether the key that made it sits where a US keyboard
 *   puts it or where a JIS one does.
 * - **An input method is switched out as the chord arms.** On macOS a key an
 *   input method takes never reaches DevHub, so when the prefix arms an
 *   ASCII-capable input source is selected, and it stays
 *   (`main/shell/chordInputSource.ts`). A second key typed within the few
 *   milliseconds the switch takes still goes to the input method; that is
 *   accepted, and said there.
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

import { HAND_OVER_LABEL } from "./rowOffers.js";
import { PREVIEW_NAME } from "./editorSession.js";
import { BROWSER_OPENER_LABELS } from "./fileOpeners.js";
import { RETRY_CHANGES_NOTHING } from "./refusal.js";
import { isAgentProfileId, type AgentProfileId } from "./ids.js";
import { PRIVACY_PANE_NAMES } from "./privacyPanes.js";
import { RECENTLY_CLOSED_LABEL } from "./recentlyClosed.js";
import { TASK_MANAGER, TOKEN_MANAGER } from "./windowTitles.js";
import { OWNER_PATTERN, REPOSITORY_PATTERN } from "./github.js";
import { lettersOfKeys, OFF_MAC } from "./keyNotation.js";
import type { DefaultKeys, BindingPlace, KeyRegion } from "./keybindings.js";
import {
  NOTIFICATION_HISTORY,
  NOTIFICATION_HISTORY_CLEAR,
} from "./notificationHistory.js";
import { SETTINGS_SECTION_NAMES } from "./settingsSections.js";
import { DIRECT_TALK_MODE } from "./directTalk.js";
import {
  AGENT_GRANT_LIST,
  grantCommand,
  type AgentGrant,
  type AskGrant,
  type BrowserGrant,
  type ProgramGrant,
  type SshGrant,
  grantLabel,
  FULL_SESSION_LABEL,
} from "./grants.js";
import { modeWords } from "./orchestratorModes.js";
import {
  IMPORT_FROM_BROWSER,
  MIGRATE_SECRETS,
  REGISTER_SECRET,
  SECRETS_PAGE,
} from "./secretRef.js";
import {
  ASSIGN_AN_ISSUE,
  RESTART_SESSION_LABEL,
  OPEN_CLI_LABEL,
} from "./noticeWords.js";

/** Where the terminal zoom keys are the Agent panes' (`model/terminalZoom.ts`). */
const TERMINAL_ZOOM_REGIONS: readonly KeyRegion[] = ["agents", "terminal"];

/** A browser pane: its tab's page, and its own chrome (the strip, the toolbar). */
const BROWSER_PLACES: readonly BindingPlace[] = ["browser", "pageHost"];

/** The pages one reads back through that the one find bar searches, by their region. */
const FOUND_IN: readonly BindingPlace[] = [
  "terminal",
  "agents",
  "preview",
  ...BROWSER_PLACES,
];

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
 * One grant of the selected Agent, checked or not, or all of them put back to
 * the settings. (A terminal's grants
 * are its `pane access` line, `model/paneCommands.ts`.)
 */
export type AccessCommandId =
  | `browser_access_${BrowserGrant}`
  | `agent_access_${ProgramGrant | SshGrant | AskGrant}`
  | "agent_access_reset";

/** Every command there is: the ids of the list below. */
export type CommandId = (typeof LISTED)[number]["id"];
/** Whether a command may be run on a page (`isPhoneCommand` on the phone); a page not given one runs every one. */
export type MayRun = (command: CommandId) => boolean;

/**
 * Which heading a command sits under in the command line — the prefix of
 * its row, `Agent: Rename this Agent…`, the way VS Code writes its own.
 */
export type CommandCategory =
  | "Pane"
  | "Tab"
  | "Workspace"
  | "Navigate"
  | "Agent"
  | "Terminal"
  | "Browser"
  | "View"
  | "Orchestrator"
  | "DevHub";

/**
 * How a category is named where a person reads it (the command line's
 * titles, the key help's headings), in the order of the key help: what is
 * used most first.
 */
export const CATEGORY_LABELS: Readonly<Record<CommandCategory, string>> = {
  Pane: "ペーン",
  Tab: "タブ",
  Workspace: "ワークスペース",
  Navigate: "移動",
  Agent: "エージェント",
  Terminal: "ターミナル",
  Browser: "ブラウザ",
  View: "表示",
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

/** When a command that waits for something can run, in the person's words. */
export const NEEDS_PHRASE: Readonly<
  Record<Exclude<CommandNeeds, "nothing">, string>
> = {
  workspace: "ワークスペースを選択しているとき",
  agent: "エージェントを選択しているとき",
};

/** The `defaultKeys` of a command with no key, which it has to say it means. */
const LINE_ONLY: readonly DefaultKeys[] = [];

/** A command from a command line: `run` runs it, or refuses it, saying what to do `instead`. */
export type FromTell =
  /** It changes neither the selection, nor what the window shows, nor the keyboard, nor which window is in front. */
  | { readonly does: "runs" }
  | {
      readonly does: /** It acts on DevHub's secret store: the person's, run from the window. */
      | "persons"
        /** It puts a picker or a question up in the window, where nobody asked for one. */
        | "asks";
      readonly instead: string;
    };

export interface CommandDefinition<Id extends string = CommandId> {
  readonly id: Id;
  /** What it is called, in the help overlay and in Settings. */
  readonly title: string;
  /**
   * Its English name: the second line wherever it is a row, and matched
   * as the label is (`docs/design-language.md` "The row").
   */
  readonly english: string;
  /**
   * What a control of it is called, where that is shorter than the title: a
   * button or a menu's item stands where it acts, which the title has to say
   * (`commandLabel`).
   */
  readonly label?: string;
  readonly needs: CommandNeeds;
  /** Its heading in the command line. */
  readonly category: CommandCategory;
  /**
   * What `devhub --tell run` does with it. Absent: it moves what the window
   * shows, the selection or the keyboard, which only `focus` may do from a
   * command line, so it is refused.
   */
  readonly fromTell?: FromTell;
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
export const SELECT_ENTRY_COMMANDS: readonly CommandDefinition<SelectEntryCommandId>[] =
  Array.from(
    { length: 10 },
    (_unused, index): CommandDefinition<SelectEntryCommandId> => {
      const ordinal = index as SelectEntryDigit;
      return {
        id: `select_entry_${ordinal}`,
        title:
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
 * Each grant of the selected Agent, checked or unchecked
 * (`model/grants.ts`): one command each, from the list, which the
 * status bar's item runs as the line does. Command line only.
 */
const ACCESS_COMMANDS: readonly CommandDefinition<AccessCommandId>[] = [
  ...AGENT_GRANT_LIST.map(
    (one): CommandDefinition<AccessCommandId> => ({
      id: grantCommand(one.grant) as AccessCommandId,
      title:
        one.group === "browser"
          ? `このエージェントのブラウザの許可「${one.label}」を切り替える`
          : `このエージェントの許可「${one.label}」を切り替える`,
      english:
        one.group === "browser"
          ? `Toggle This Agent's Browser Access: ${one.english}`
          : `Toggle This Agent's Access: ${one.english}`,
      needs: "agent",
      category: "DevHub",
      defaultKeys: LINE_ONLY,
    }),
  ),
  {
    id: "agent_access_reset",
    title: "このエージェントの許可をすべて設定に戻す",
    english: "Reset This Agent's Access to the Settings",
    needs: "agent",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
];

/**
 * Every command, in the order the help overlay lists them.
 *
 * Grouped the way a person meets them: moving around, then the toggles that
 * change what the content area holds, then the things that make and unmake
 * work, then what reaches outside DevHub, and help last.
 */
const LISTED = [
  {
    // The prefix pressed twice: the second is the surface's own. Named without
    // the key, which is another one off a Mac, or where it was rebound.
    id: "forward_prefix",
    title: "プレフィックスのキーを表示中の画面に送る",
    english: "Send the Prefix Key to the Surface",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q><D-q>"],
  },

  {
    id: "next_workspace",
    title: "次のワークスペース",
    english: "Next Workspace",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>)"],
  },
  {
    id: "previous_workspace",
    title: "前のワークスペース",
    english: "Previous Workspace",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>("],
  },
  {
    id: "next_agent",
    title: "次のエージェント",
    english: "Next Agent",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q><D-]>"],
  },
  {
    id: "previous_agent",
    title: "前のエージェント",
    english: "Previous Agent",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q><D-[>"],
  },
  {
    // The same ring as `next_agent`, stopping only where there is something to
    // come back to. Shift narrows; it does not walk a different list.
    id: "next_unread_agent",
    title: "次の未読エージェント",
    english: "Next Unread Agent",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>}"],
  },
  {
    id: "previous_unread_agent",
    title: "前の未読エージェント",
    english: "Previous Unread Agent",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>{"],
  },
  {
    // What has the focus: the next tab in a Workspace's panes, else the
    // Sidebar's next row.
    id: "next_tab",
    title: "次のタブ、またはサイドバーの次の行",
    english: "Next Tab, or Next Sidebar Row",
    needs: "nothing",
    category: "Tab",
    defaultKeys: ["<D-q>n", "<D-q><D-n>"],
  },
  {
    id: "previous_tab",
    title: "前のタブ、またはサイドバーの前の行",
    english: "Previous Tab, or Previous Sidebar Row",
    needs: "nothing",
    category: "Tab",
    defaultKeys: ["<D-q>p", "<D-q><D-p>"],
  },
  {
    // Not a way of getting somewhere, like everything above it, but the one
    // way of changing where things *are* — and it is here because the row it
    // moves is the row those cycles are standing on.
    id: "move_entry_up",
    title: "この行を上に移動",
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
    title: "この行を下に移動",
    english: "Move Row Down",
    needs: "nothing",
    category: "View",
    defaultKeys: ["<D-q><M-Down>"],
  },
  {
    id: "open_tab_picker",
    fromTell: {
      does: "asks",
      instead: "focus <agent|workspace> を使ってください。",
    },
    title: "ワークスペース、タブ、エージェント、タスクに移動…",
    english: "Go to Workspace, Tab, Agent, or Task…",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>g"],
  },
  ...SELECT_ENTRY_COMMANDS,

  {
    id: "toggle_workspace_agent",
    title: "ワークスペースとそのエージェントを切り替える",
    english: "Toggle Between Workspace and Its Agent",
    needs: "workspace",
    category: "View",
    defaultKeys: ["<D-q><D-j>"],
  },
  {
    // The jump out and the jump back, under one key. The selection it comes
    // back to is remembered by this command and by nothing else.
    id: "toggle_scratch",
    title: "Scratch と直前の場所を切り替える",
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
    title: "Orchestrator",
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
    title: "ワークスペースのペーンを表示",
    english: "Show Workspace Pane",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: LINE_ONLY,
  },
  {
    // The Workspace's browser tab in front, at its pane (a new one when it
    // has none), with the keys.
    id: "show_browser",
    title: "ワークスペースのブラウザを表示",
    english: "Show Workspace Browser",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["<D-q><D-b>"],
  },
  {
    // The Workspace's Editor at its pane (`docs/editor.md`), with the
    // keys: `E` with Command. `E` (Focus Editor) keeps its own.
    id: "show_editor",
    title: "ワークスペースのエディタを表示",
    english: "Show Workspace Editor",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["<D-q><D-e>"],
  },
  {
    // The Workspace's group chat (`docs/group-chat.md`) at its pane, else
    // in a tab of its own, with the keys. The Workspace's row menu has the
    // same. Command line only, as the preview.
    id: "show_group",
    title: "グループを開く",
    english: "Open Group Chat",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: LINE_ONLY,
  },
  {
    // The Agent put into the group chat with another, which is asked: what
    // dragging its pane onto the other's does (`main/group/grouping.ts`).
    // The Agent's row menu and its pane's have the same.
    id: "group_agent",
    title: "エージェントをグループにする…",
    english: "Group Agent With…",
    label: "グループにする…",
    needs: "agent",
    category: "Agent",
    defaultKeys: LINE_ONLY,
  },
  {
    // The Editor's Markdown preview beside its Markdown buffer, or closed
    // (`docs/editor.md` "Markdown preview"). Command line only: the free
    // letters are kept for DevHub-wide moves; bind one in `[[keybindings]]`.
    id: "toggle_markdown_preview",
    title: `エディタの ${PREVIEW_NAME}を切り替える`,
    english: "Toggle Markdown Preview",
    needs: "workspace",
    category: "View",
    defaultKeys: LINE_ONLY,
  },
  {
    // The Editor's current file, an HTML one, in the Workspace's built-in
    // browser or the system browser (`model/fileOpeners.ts`, the same two a
    // link to one offers on its menu). Command line only, as the preview.
    id: "open_in_builtin_browser",
    title: `エディタの HTML ファイルを${BROWSER_OPENER_LABELS.builtin}`,
    english: "Open HTML File in Built-in Browser",
    needs: "workspace",
    category: "View",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "open_in_system_browser",
    title: `エディタの HTML ファイルを${BROWSER_OPENER_LABELS.system}`,
    english: "Open HTML File in System Browser",
    needs: "workspace",
    category: "View",
    defaultKeys: LINE_ONLY,
  },
  {
    // Take the browser from an Agent, or hand it back (docs/browser.md).
    // With Command: `T` (Shift) is Reopen Closed, and `t` stays unbound.
    id: "browser_take_over",
    title: "ブラウザをエージェントから引き継ぐ、または返す",
    english: "Take Over Browser from Agent, or Hand It Back",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["<D-q><D-t>"],
  },
  ...ACCESS_COMMANDS,
  {
    // Comments on a page (docs/browser.md): pick an element of the page
    // in front, or stop: `Cmd+Shift+C` over the page and its chrome, as a
    // browser's element picker.
    id: "browser_pick_element",
    title: "ブラウザのページの要素にコメント（要素を選択）",
    english: "Comment on a Page Element (Pick Element)",
    label: "要素にコメント",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("S-c"),
  },
  // A browser pane's acts (`BrowserCommandId`): its toolbar's buttons and a
  // browser's keys for them, over the tab's page and its pane's chrome.
  {
    id: "browser_back",
    title: "ブラウザで前のページに戻る",
    english: "Browser: Go Back",
    label: "戻る",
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
    title: "ブラウザで次のページに進む",
    english: "Browser: Go Forward",
    label: "進む",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [
      { keys: "<D-]>", in: BROWSER_PLACES },
      { keys: "<M-Right>", in: ["browser"], on: OFF_MAC },
    ],
  },
  {
    id: "browser_reload",
    title: "ブラウザのページを再読み込み",
    english: "Browser: Reload Page",
    label: "再読み込み",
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
    title: "ブラウザの読み込み（要素の選択）を中止",
    english: "Browser: Stop Loading (or Picking)",
    label: "中止",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [{ keys: "<Esc>", in: ["browser"] }],
  },
  {
    id: "browser_focus_address",
    title: "ブラウザのアドレスへ移動",
    english: "Browser: Focus Address",
    label: "アドレス",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("l"),
  },
  {
    // In the front tab's container.
    id: "browser_new_tab",
    title: "ブラウザで新しいタブを開く",
    english: "Browser: New Tab",
    label: "新しいタブ",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("t"),
  },
  {
    // The next free secret container, this tab its first.
    id: "browser_new_secret_tab",
    title: "ブラウザで新しいプライベートタブを開く",
    english: "Browser: New Private Tab",
    label: "新しいプライベートタブ",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("S-n"),
  },
  {
    // The full-session container, whatever the front tab's is: the new-tab
    // button's menu. Command line only.
    id: "browser_new_full_session_tab",
    title: `ブラウザで新しい ${FULL_SESSION_LABEL} タブを開く`,
    english: "Browser: New Full Session Tab",
    label: `新しい ${FULL_SESSION_LABEL} タブ`,
    needs: "workspace",
    category: "Browser",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "browser_close_tab",
    title: "ブラウザのタブを閉じる",
    english: "Browser: Close Tab",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("w"),
  },
  {
    id: "browser_next_tab",
    title: "ブラウザの次のタブへ",
    english: "Browser: Next Tab",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [{ keys: "<C-Tab>", in: BROWSER_PLACES }],
  },
  {
    id: "browser_previous_tab",
    title: "ブラウザの前のタブへ",
    english: "Browser: Previous Tab",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [{ keys: "<C-S-Tab>", in: BROWSER_PLACES }],
  },
  {
    // The tab's page; `open_in_system_browser` is the Editor's file.
    id: "browser_open_in_system_browser",
    title: `ブラウザのページを${BROWSER_OPENER_LABELS.system}`,
    english: "Browser: Open Page in System Browser",
    label: BROWSER_OPENER_LABELS.system,
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("S-o"),
  },
  {
    // What the page's site keeps in the tab's profile, once the person has
    // said yes (`main/browser/siteData.ts`).
    id: "browser_clear_site_data",
    title: "ブラウザのページのサイトのデータを消す",
    english: "Browser: Clear Data of This Site",
    label: "このサイトのデータを消す",
    needs: "workspace",
    category: "Browser",
    defaultKeys: LINE_ONLY,
  },
  {
    // Per Workspace and site (`main/browser/zoom.ts`). Keys by the
    // character, as the terminal zoom's: `Cmd+Shift+-` is `_` on a US
    // keyboard and `=` on a JIS one, in on both.
    id: "browser_zoom_in",
    title: "ブラウザのページを拡大",
    english: "Browser: Zoom In",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [...browserKey("="), ...browserKey("+"), ...browserKey("_")],
  },
  {
    id: "browser_zoom_out",
    title: "ブラウザのページを縮小",
    english: "Browser: Zoom Out",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("-"),
  },
  {
    id: "browser_zoom_reset",
    title: "ブラウザのページを元の大きさに",
    english: "Browser: Reset Zoom",
    needs: "workspace",
    category: "Browser",
    defaultKeys: [...browserKey("0"), ...browserKey(")")],
  },
  {
    // The person's Chrome or Edge cookies into DevHub's kept profile, and
    // its saved passwords into DevHub's login entries (`devhub://web`), each
    // for the sites the person picks it for (`main/browser/cookieImport.ts`).
    // No key, since it is run once in a while: the menu bar's ファイル menu
    // and the Settings window's シークレット page run it, as the command line
    // does. The `devhub` CLI refuses it, so no Agent does.
    id: "import_from_browser",
    fromTell: {
      does: "asks",
      instead: `Cookie とパスワードの取り込みは、マスター本人が DevHub でプロファイルとサイトを選び、macOS ではキーチェーンの許可に答えて行うもので、エージェントからはできません。必要なら、マスターに頼んでください (そのまま伝えられる文: 「Chrome / Edge から Cookie とパスワードを DevHub に取り込んでください。DevHub の設定の『${SETTINGS_SECTION_NAMES.Secrets}』か、コマンドラインの『${IMPORT_FROM_BROWSER}』です」)。${RETRY_CHANGES_NOTHING}。`,
    },
    title: IMPORT_FROM_BROWSER,
    english: "Import Cookies and Passwords from Chrome or Edge…",
    needs: "nothing",
    category: "Browser",
    defaultKeys: LINE_ONLY,
  },
  {
    // The Settings window's シークレット page at its form for a new secret
    // (`main/secrets/secretDesk.ts`): what it is for, and its value in a
    // masked field. Command line only; the `devhub` CLI's `run` refuses it,
    // so no Agent puts a field for a secret on the person's screen.
    id: "register_secret",
    fromTell: {
      does: "persons",
      instead: `ターミナルからなら、値を secrets set <参照> にパイプで渡してください。エージェントは、どの参照に何のキーが要るかをマスターに伝えて、${SECRETS_PAGE}での登録を頼んでください。`,
    },
    title: REGISTER_SECRET,
    english: "Register a Secret…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // `devhub --tell secrets migrate` from the window
    // (`main/secrets/migrate.ts`): the store's and the settings file's old
    // forms moved to references, said in a notice. Command line only; the
    // `devhub` CLI's `run` refuses it, so no Agent runs it.
    id: "migrate_secrets",
    fromTell: {
      does: "persons",
      instead:
        "ターミナルからなら secrets migrate を実行してください。エージェントは、マスターに実行を頼んでください。",
    },
    title: MIGRATE_SECRETS,
    english: "Move Secrets to References",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "focus_editor",
    title: "エディタを表示",
    english: "Show Editor",
    needs: "nothing",
    category: "View",
    defaultKeys: ["<D-q>e"],
  },

  {
    // The one command that hands the keyboard to DevHub's own chrome. Every
    // other chord acts on the model and leaves focus where the surface is.
    // Command line only. `S` is left unbound.
    id: "focus_sidebar",
    title: "サイドバーにフォーカス",
    english: "Focus Sidebar",
    needs: "nothing",
    category: "View",
    defaultKeys: LINE_ONLY,
  },
  {
    // What waits for an answer in the pane with the keys: a card of the
    // conversation. It never takes them by itself while the composer has
    // them, so it names this key.
    id: "focus_question",
    title: "回答を待っている質問へ移動",
    english: "Go to the Question Waiting in This Pane",
    needs: "nothing",
    category: "View",
    defaultKeys: ["<D-q><CR>"],
  },
  {
    // The keys on the window's status bar (`shell/statusBar/StatusBar.tsx`):
    // Left and Right move between its items, Escape gives them back.
    // Command line only.
    id: "focus_status_bar",
    title: "ステータスバーへ移動",
    english: "Focus Status Bar",
    needs: "nothing",
    category: "View",
    defaultKeys: LINE_ONLY,
  },
  {
    // The last picker closed, of any source (the palette's lists, Go to,
    // the Editor's files and grep), opened with the query and the row it
    // was closed on (`shell/picker/resume.ts`). The Editor's `<D-s>` is
    // the same for its own.
    id: "resume_picker",
    title: "最後のピッカーを開き直す",
    english: "Resume Last Picker",
    needs: "nothing",
    category: "View",
    defaultKeys: ["<D-q><D-s>"],
  },
  {
    id: "toggle_sidebar",
    title: "サイドバーをレールに折りたたむ、または展開する",
    english: "Collapse or Expand Sidebar",
    label: "サイドバーの表示切替",
    needs: "nothing",
    category: "View",
    defaultKeys: ["<D-q>b"],
  },

  {
    // The focused terminal's scrollback mode: a cursor over what it shows
    // and its history, Vim's keys, `v` selects, `y` copies, `q` leaves
    // (`shell/terminal/control/scrollMode.ts`).
    id: "terminal_scroll_mode",
    title: "ターミナルをさかのぼって読む・選んでコピーする",
    english: "Terminal Scrollback and Copy Mode",
    needs: "workspace",
    category: "View",
    defaultKeys: ["<D-q>["],
  },
  {
    // The one find bar (`shell/find/FindBar.tsx`) on the page with the
    // keyboard: a terminal, a conversation, a Markdown preview, a browser
    // tab's page. The platform's find key; off the Mac Control+F is the program's in a
    // terminal, so it is with Shift there, as in every terminal on Linux.
    // An Editor finds by its own `/`, which in its Markdown preview opens
    // the bar as well (`editor/page/markdownPreview/preview.ts`).
    id: "find_in_page",
    title: "表示中のペーンの中を検索",
    english: "Find in Page",
    needs: "nothing",
    category: "View",
    defaultKeys: [
      { keys: "<D-f>", in: FOUND_IN },
      {
        keys: "<C-f>",
        in: ["agents", "preview", ...BROWSER_PLACES],
        on: OFF_MAC,
      },
      { keys: "<C-S-f>", in: ["terminal"], on: OFF_MAC },
    ],
  },
  {
    // Only while the bar is open: else the key is the page's.
    id: "find_in_page_next",
    title: "検索の次の一致へ",
    english: "Find Next",
    needs: "nothing",
    category: "View",
    defaultKeys: [{ keys: "<F3>", in: FOUND_IN }],
  },
  {
    id: "find_in_page_previous",
    title: "検索の前の一致へ",
    english: "Find Previous",
    needs: "nothing",
    category: "View",
    defaultKeys: [{ keys: "<S-F3>", in: FOUND_IN }],
  },
  {
    // What is typed in one terminal of the tab on screen goes to every
    // terminal of it, until toggled off (`pane broadcast toggle`, tmux's
    // synchronize-panes). No default key, on purpose: typing into several
    // shells at once is asked for by name, or by a key the person binds.
    id: "toggle_broadcast",
    title: "タブの全ターミナルへの同時入力（ブロードキャスト）を切り替える",
    english: "Toggle Broadcast: Type into Every Terminal of the Tab",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: LINE_ONLY,
  },

  {
    // What the focused pane shows over another thing (a file opened over a
    // terminal) becomes a pane of its own, to the right (`pane detach`).
    id: "detach_page",
    title: "重ねて開いたものを隣のペーンに出す",
    english: "Move Stacked Page to a Pane Beside",
    needs: "workspace",
    category: "View",
    defaultKeys: ["<D-q>d"],
  },

  {
    id: "add_workspace",
    fromTell: {
      does: "asks",
      instead: "workspace open <path> を使ってください。",
    },
    title: "ワークスペースを追加…",
    english: "Add Workspace…",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q>f"],
  },
  {
    id: "add_agent",
    fromTell: {
      does: "asks",
      instead:
        "agent new --workspace <w> --profile <p> --name <n> … を使ってください (プロファイルは profile list)。",
    },
    title: "このワークスペースに新しいエージェント",
    english: "New Agent in This Workspace",
    needs: "workspace",
    category: "Agent",
    defaultKeys: ["<D-q>A"],
  },
  {
    id: "open_issue_picker",
    fromTell: {
      does: "asks",
      instead:
        "issue assign <url> … を使ってください (アクションは issue actions)。",
    },
    title: `${ASSIGN_AN_ISSUE}…`,
    english: "Assign Issue…",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q>i"],
  },
  {
    id: "send_agent_action",
    fromTell: {
      does: "asks",
      instead: "agent send <a> --text <t> を使ってください。",
    },
    title: "Agent Action を送る…",
    english: "Send Agent Action…",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["<D-q>a"],
  },
  {
    // What has the focus: the tab on screen in a Workspace's panes, else
    // the selected Agent.
    id: "rename_selection",
    fromTell: {
      does: "asks",
      instead:
        "エージェントなら agent rename <a> <name>、画面のタブなら pane tab rename <name> を使ってください。",
    },
    title: "選択中のものの名前を変更…",
    english: "Rename Selection…",
    label: "名前を変更…",
    needs: "nothing",
    category: "Agent",
    defaultKeys: ["<D-q>r"],
  },
  {
    // The one row-menu item that is not also a control on the row, and so the
    // one act in the Sidebar that had no key at all.
    id: "mark_agent_unread",
    fromTell: { does: "runs" },
    title: "このエージェントを未読にする",
    english: "Mark Agent as Unread",
    label: "未読にする",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["<D-q>u"],
  },
  {
    id: "close_selection",
    fromTell: {
      does: "asks",
      instead:
        "エージェントなら agent stop <a>、自分のターミナルのペーンなら pane close <pane> を使ってください。",
    },
    title: "選択中のものを閉じる",
    english: "Close Selection",
    label: "閉じる",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q>x"],
  },
  {
    // Beside Stop (`close_selection`): the other act that stops the Agent's
    // CLI where it stands, asked about on the same rule.
    id: "restart_agent",
    fromTell: { does: "asks", instead: "agent restart <a> を使ってください。" },
    title: `このエージェントの${RESTART_SESSION_LABEL}`,
    english: "Restart Agent Session",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["<D-q>R"],
  },
  {
    // The Agent row menu's: the CLI's own command for going on with the
    // conversation, typed into a plain terminal and left for the person to
    // run (`main/shell/agentCliTerminal.ts`). Command line only.
    id: "open_cli_in_terminal",
    title: `このエージェントの ${OPEN_CLI_LABEL}`,
    english: "Open Agent CLI in Terminal",
    needs: "agent",
    category: "Agent",
    defaultKeys: LINE_ONLY,
  },
  {
    // The conversation's status bar switch (`DIRECT_TALK_MODE`), on an
    // Agent the Orchestrator answers for. The switch names its own Agent
    // and is the phone's page too, whose Agent is not the window's
    // selection, so it calls the service this command calls
    // (`DirectTalk.setDirectTalk`). Command line only.
    id: "toggle_direct_talk",
    title: `${DIRECT_TALK_MODE}を切り替える`,
    english: "Toggle Direct Talk",
    needs: "agent",
    category: "Agent",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "close_workspace",
    fromTell: {
      does: "asks",
      instead: "ワークスペースは DevHub で閉じてください。",
    },
    title: "このワークスペースを閉じる",
    english: "Close Workspace",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: ["<D-q>W"],
  },
  {
    // The two answers of a Workspace that is not available (its folder
    // gone): look again, or say where it is now. The first is also the
    // answer of one whose machine does not answer: reach it now, asking
    // the person what that needs. Command line only.
    id: "retry_workspace",
    title: "このワークスペースを再試行",
    english: "Retry Workspace",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "locate_workspace",
    title: "このワークスペースの場所を探す…",
    english: "Locate Workspace…",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: LINE_ONLY,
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
    title: `選択中のエージェントまたはワークスペースを ${HAND_OVER_LABEL}`,
    english: "Manage Selected Agent or Workspace with Orchestrator",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: ["<D-q>M"],
  },
  {
    // The browser's Cmd+Shift+T: the newest entry of what was closed, and the
    // one before it on the next press. See `model/recentlyClosed.ts`.
    id: "reopen_closed",
    title: "閉じたタブ、エージェント、ワークスペースを開き直す",
    english: "Reopen Closed Tab, Agent or Workspace",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q><D-S-t>"],
  },
  {
    // The same stack as a list to choose from. A row of the menu bar's
    // ファイル menu, with no key.
    id: "open_recently_closed",
    fromTell: {
      does: "asks",
      instead: "最新のものなら run reopen_closed を使ってください。",
    },
    title: `${RECENTLY_CLOSED_LABEL}…`,
    english: "Recently Closed…",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: LINE_ONLY,
  },

  {
    id: "refresh_repositories",
    fromTell: { does: "runs" },
    title: "ブランチ、プルリクエスト、Issue の情報を更新",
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
    title: "お知らせを閉じる",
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
    title: `${NOTIFICATION_HISTORY}…`,
    english: "Notification History…",
    label: NOTIFICATION_HISTORY,
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q><D-m>"],
  },
  {
    // The history's すべて消す runs it. Command line only.
    id: "clear_notification_history",
    title: `${NOTIFICATION_HISTORY}を${NOTIFICATION_HISTORY_CLEAR}`,
    english: "Clear Notification History",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },

  {
    id: "open_settings",
    title: "DevHub の設定…",
    english: "DevHub Settings…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q><lt>"],
  },
  {
    // `devhub-main.log`, main's console (`main/diagnostics/mainLog.ts`), in
    // the Mac's own viewer for it. Command line only.
    id: "open_log",
    title: "ログを開く",
    english: "Open Log",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // macOS's System Settings at Privacy & Security ▸ Files and Folders,
    // where DevHub's access to Desktop, Documents, Downloads, iCloud Drive
    // and volumes is switched (`model/macPrivacy.ts`): the button of the
    // notice of a refusal. Command line only.
    id: "open_files_privacy_settings",
    title: `macOS の「${PRIVACY_PANE_NAMES.files_and_folders}」設定を開く`,
    english: "Open Files and Folders Privacy Settings",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // The same at Full Disk Access, for the places only it opens.
    id: "open_full_disk_access_settings",
    title: `macOS の「${PRIVACY_PANE_NAMES.full_disk_access}」設定を開く`,
    english: "Open Full Disk Access Settings",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // The Workspace's toolchain in a running container on its machine
    // (`docs/container-workspaces.md`): the containers that mount its
    // folder, to choose from. The row menu's Attach Container…. Command
    // line only.
    id: "attach_container",
    fromTell: { does: "asks", instead: "コンテナは DevHub で選んでください。" },
    title: "コンテナをアタッチ…",
    english: "Attach Container…",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // The row menu's Detach Container: the toolchain is the machine again.
    // Offered only on a Workspace that has one. Command line only.
    id: "detach_container",
    fromTell: {
      does: "asks",
      instead: "コンテナは DevHub で切り離してください。",
    },
    title: "コンテナをデタッチ",
    english: "Detach Container",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // The Workspace's dev container from its `devcontainer.json`
    // (`docs/container-workspaces.md`, "Attaching and creating"): found by
    // its labels and started, or built after asking. Command line only: the row
    // cannot tell whether the folder has a definition.
    id: "reopen_in_container",
    fromTell: {
      does: "asks",
      instead: "dev container での開き直しは DevHub でしてください。",
    },
    title: "コンテナで開き直す",
    english: "Reopen in Container",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // A window in the Workspace's terminal running the attached
    // container's shell (`docs/container-workspaces.md`, "Both shells").
    // Offered only on a Workspace that has a container. Command line only.
    id: "open_container_terminal",
    fromTell: {
      does: "asks",
      instead: "コンテナのターミナルは DevHub で開いてください。",
    },
    title: "コンテナのターミナルを開く",
    english: "Open Container Terminal",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // Every colour theme, worn while the cursor is on it; the one chosen is
    // kept for the session only. Command line only.
    id: "preview_color_theme",
    fromTell: { does: "asks", instead: "テーマは DevHub で選んでください。" },
    title: "テーマ: プレビュー…",
    english: "Theme: Preview…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // What each Workspace, workbench and Agent costs, in a window of its
    // own (`docs/task-manager.md`). A row of the menu bar's ウインドウ menu,
    // with no key.
    id: "open_task_manager",
    title: TASK_MANAGER,
    english: TASK_MANAGER,
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // Who used how many tokens, in a window of its own
    // (`docs/token-manager.md`). A row of the menu bar's ウインドウ menu,
    // with no key.
    id: "open_token_manager",
    title: TOKEN_MANAGER,
    english: TOKEN_MANAGER,
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // Puts the `devhub` launcher on the PATH (`main/cli/install.ts`), the
    // way VS Code's "Shell Command: Install 'code' command in PATH" does.
    // DevHub's and not a workbench's, so it is there whichever editor a
    // Workspace has. A row of the menu bar's DevHub menu, with no key.
    id: "install_cli",
    title: "'devhub' コマンドを PATH にインストール",
    english: "Install 'devhub' Command in PATH",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // The pty host started afresh and every terminal attached again
    // (`TerminalService.restart`); the tmux sessions are untouched. For
    // terminals that stopped (the host kept ending and was given up on),
    // where it is also the failure's own action. Command line only.
    id: "restart_terminals",
    title: "ターミナルを再起動",
    english: "Restart Terminals",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // The title bar's switch that keeps the Mac awake while Agents work
    // (`main/shell/keepAwake.ts`). Command line only.
    id: "toggle_keep_awake",
    title: "スリープ防止を切り替える",
    english: "Toggle Keep Awake",
    label: "スリープ防止",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // The menu bar's DevHub ▸ 開発者ツール, ヘルプ ▸ DevHub ヘルプ and
    // DevHub ▸ 終了 (`menu.ts`, which runs these), with no key.
    id: "open_developer_tools",
    title: "開発者ツール",
    english: "Developer Tools",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "open_help",
    title: "DevHub ヘルプ",
    english: "DevHub Help",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "quit",
    title: "DevHub を終了",
    english: "Quit DevHub",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // The board's +: a request to the orchestrator, in a small composer on
    // the Orchestrator screen (the request is kept on its task until sent). `+`, the
    // button's own mark; it goes to the screen first.
    id: "orchestrator_request",
    title: "新しいリクエスト…",
    english: "New Request…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: ["<D-q>+"],
  },
  {
    // The leader's memory (`model/leaderMemory.ts`), as Claude Code's
    // `/memory` shows it: plain text on the Orchestrator screen, one lesson
    // a line, edited and saved there. Command line only.
    id: "orchestrator_memory",
    title: "リーダーの記憶…",
    english: "Leader Memory…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    // The Orchestrator's mode (`main/orchestrator/mode.ts`), the board
    // header's three-way control by name. Command line only.
    id: "orchestrator_full",
    title: modeWords("full").label,
    english: modeWords("full").label,
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "orchestrator_saving",
    title: modeWords("saving").label,
    english: modeWords("saving").label,
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "orchestrator_off",
    title: modeWords("off").label,
    english: modeWords("off").label,
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    // The status bar's mode item: the picker on the three modes.
    id: "orchestrator_mode",
    title: "モードを選ぶ…",
    english: "Choose Mode…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    // The Orchestrator row menu's two restarts (`main/orchestrator/restart.ts`).
    // Command line only.
    id: "orchestrator_restart",
    title: "Orchestrator を再起動",
    english: "Restart Orchestrator",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "orchestrator_clean_restart",
    title: "Orchestrator をクリーン再起動…",
    english: "Clean Restart Orchestrator…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    // The board's Orchestrator を開始, before there is one, which runs it
    // and waits for the start (on the phone too: `model/phoneCommands.ts`).
    // Command line only.
    id: "orchestrator_start",
    title: "Orchestrator を開始",
    english: "Start Orchestrator",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    // The board's status item 一括再確認 (`Escalations.recheck`,
    // which the item calls itself: the board is the phone's page too, which
    // has no command line). Command line only.
    id: "orchestrator_recheck",
    title: "一括再確認",
    english: "Recheck All",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    // The task open over the board (its popover or its page): the same
    // acts as its node's right-click menu (`main/orchestrator/taskDeletion.ts`),
    // asked first. Command line only.
    id: "delete_task",
    title: "タスクを削除…",
    english: "Delete Task…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "delete_task_and_worktree",
    title: "タスクとワークツリーを削除…",
    english: "Delete Task and Worktree…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "show_chord_help",
    fromTell: { does: "asks", instead: "一覧は command list で見てください。" },
    title: "キーボードショートカット",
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
    fromTell: {
      does: "asks",
      instead: "command list と run <command-id> を使ってください。",
    },
    title: "コマンドライン…",
    english: "Command Line…",
    label: "コマンドライン",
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
    title: "戻る",
    english: "Back",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>,"],
  },
  {
    id: "navigate_forward",
    title: "進む",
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
    title: "ターミナルの文字を大きく",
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
    title: "ターミナルの文字を小さく",
    english: "Decrease Terminal Font Size",
    needs: "nothing",
    category: "Terminal",
    defaultKeys: [{ keys: "<D-->", in: TERMINAL_ZOOM_REGIONS }],
  },
  {
    id: "terminal_zoom_reset",
    title: "ターミナルの文字を元の大きさに",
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
    title: "リンクをコピー",
    english: "Copy Link",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>y"],
  },
  {
    id: "copy_markdown_link",
    title: "Markdown リンクをコピー",
    english: "Copy Markdown Link",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>Y"],
  },
] as const satisfies readonly CommandDefinition<string>[];

export const COMMANDS: readonly CommandDefinition[] = LISTED;

/** The commands `devhub --tell run` runs. */
export const RUN_FROM_TELL: readonly CommandId[] = COMMANDS.filter(
  (one) => one.fromTell?.does === "runs",
).map((one) => one.id);

/**
 * The commands DevHub ships with no key at all, reached from the command
 * line (`Cmd+Q :`), a binding the person adds and, for some, a row of the
 * menu bar or a button (above, under `Cmd+Q :`, which of these and why).
 *
 * Named by `LINE_ONLY` rather than inferred from an empty `defaultKeys`, so
 * that a command losing its key is a decision somebody wrote down and not an
 * edit that slipped through: `commands.test.ts` holds every other command to
 * at least one key.
 */
export const LINE_ONLY_COMMANDS: ReadonlySet<CommandId> = new Set(
  COMMANDS.filter((command) => command.defaultKeys === LINE_ONLY).map(
    (command) => command.id,
  ),
);

const BY_ID = new Map<string, CommandDefinition>(
  COMMANDS.map((command) => [command.id, command]),
);

/** What the person turns an Agent's `grant` on with, by the name the command palette has it by. */
export function grantToggleName(grant: AgentGrant): string {
  return commandById(grantCommand(grant))?.title ?? grantLabel(grant);
}

/**
 * A command's English name where it says more than its title does: a title
 * already in English says it once.
 */
export function englishBeside({
  title,
  english,
}: {
  readonly title?: string;
  readonly english?: string;
}): string | undefined {
  return english === title ? undefined : english;
}

/** The definition, or nothing when the id is not one DevHub has. */
export function commandById(id: string): CommandDefinition | undefined {
  return BY_ID.get(id);
}

/**
 * What a command is called, wherever it is offered: its line, a menu's item,
 * a button, a key's hint.
 */
export function commandTitle(id: CommandId): string {
  const command = BY_ID.get(id);
  if (command === undefined) throw new Error(`no command ${id}`);
  return command.title;
}

/** The keys a command has by default, as the text of the `devhub` command says them (`Cmd+Q f`). */
export function defaultKeysSaid(id: CommandId): string {
  const [first] = BY_ID.get(id)?.defaultKeys ?? [];
  if (first === undefined) throw new Error(`${id} has no default keys`);
  return lettersOfKeys(typeof first === "string" ? first : first.keys);
}

/** What a button or a menu's item of a command is called: its `label`, else its title. */
export function commandLabel(id: CommandId): string {
  return BY_ID.get(id)?.label ?? commandTitle(id);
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

/** An id as a command names it (an extension's own command, a task's entry, a profile), and an extension's `owner/repo`: the sources of the patterns below and the bindings'. */
export const ID_IN_COMMAND = "[A-Za-z0-9_.-]+";
export const REPOSITORY_IN_COMMAND = `${OWNER_PATTERN}/${REPOSITORY_PATTERN}`;

const PAGE_COMMAND = new RegExp(`^show_page:(${REPOSITORY_IN_COMMAND})$`);

export function isPageCommandId(id: string): id is PageCommandId {
  return PAGE_COMMAND.test(id);
}

/** The command that shows `repository`'s page. */
export function showPageCommand(repository: string): PageCommandId {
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
 * it can be switched to (`AgentProfiles.choicesFor`). The same act
 * as the agent page's profile picker and `devhub --tell agent restart
 * --profile`. Not a command a key is bound to: the profiles are the
 * person's settings, so only the line names them.
 */
export type AgentProfileCommandId = `agent_profile:${string}`;

const AGENT_PROFILE_COMMAND = new RegExp(`^agent_profile:(${ID_IN_COMMAND})$`);

export function agentProfileCommandId(
  profile: AgentProfileId,
): AgentProfileCommandId {
  return `agent_profile:${profile}`;
}

/** The profile an `agent_profile:` entry switches to, or undefined for any other name. */
export function agentProfileOf(id: string): AgentProfileId | undefined {
  const named = AGENT_PROFILE_COMMAND.exec(id)?.[1];
  return named !== undefined && isAgentProfileId(named) ? named : undefined;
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

const EXTENSION_ROW = new RegExp(
  `^(?:extension_(info|log|forget):(${REPOSITORY_IN_COMMAND})|task:(${REPOSITORY_IN_COMMAND}):(${ID_IN_COMMAND}))$`,
);

export function extensionRowId(
  repository: string,
  action: ExtensionRowAction,
): ExtensionRowId {
  return action.kind === "task"
    ? `task:${repository}:${action.id}`
    : `extension_${action.kind}:${repository}`;
}

/**
 * The row that lets an extension's approval go, by its repository: what was
 * approved, running or not.
 */
export function forgetApprovalTitle(repository: string): string {
  return `${repository} の承認を取り消す`;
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

/** What a chord can reach: DevHub's commands and the extensions' pages. */
export type BoundCommandId = CommandId | PageCommandId;

/** Whether a string is a command a chord can be bound to. */
export function isBoundCommandId(id: string): id is BoundCommandId {
  return isCommandId(id) || isPageCommandId(id);
}

/** What is said of an id that is none (`isBoundCommandId`). */
export function notACommand(id: string): string {
  return `${id} は DevHub のコマンドではありません`;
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
