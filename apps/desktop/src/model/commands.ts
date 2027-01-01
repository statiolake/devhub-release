/**
 * Every command a key or the command line can raise, in one list. Most of their
 * keys are typed after the prefix (`docs/keybindings.md`, "The prefix"):
 * DevHub's surfaces are whole applications — the Editor, a terminal, a web page
 * — and a single key taken from them is a key they lose.
 *
 * The dispatcher that runs a chord, the settings file that rebinds one, the
 * command line and the Settings window that list them all have to agree about
 * the same set. So the *command* is the thing with an identity, a snake_case id
 * DevHub owns, and a key is only ever a way to reach one: a command may be
 * reachable from two habits, but a stroke does one thing.
 *
 * # The decisions behind the default keys
 *
 * **Scratch is entry 0 and part of the workspace cycle.** It is a row of the
 * sidebar like any other, it is where the global terminal and the folderless
 * Editor live, and a cycle that skipped it would make `Cmd+Q )` and `Cmd+Q 0`
 * disagree about what the list is. One list, one order: Scratch, then the
 * workspaces in sidebar order, wrapping at both ends.
 *
 * **`Alt+↑` and `Alt+↓` move the row instead of moving to it.** Every act in
 * DevHub has to be reachable from the keyboard: a list that could only be
 * arranged by dragging would be a list some people cannot arrange.
 *
 * **Three ways of stepping, because there are three lists.** The sidebar is a
 * tree, and "the next thing" means something different depending on which level
 * you are working at: `)`/`(` step the *workspaces*; `Cmd+]`/`Cmd+[` step every
 * *Agent* there is, not only the ones under the workspace you happen to be in,
 * because an Agent is the unit of work and which folder it belongs to is not
 * what you are cycling through; `n`/`p` step the tabs, or every row of the tree
 * without caring which kind it is. Three commands rather than one that guesses,
 * because a guess would be wrong a third of the time and there would be no way
 * to ask for the other two. `{`/`}` walk the Agents' ring and stop only on an
 * unread one: a filter over one cycle rather than a second cycle.
 *
 * **`Cmd+Q Cmd+Shift+J` is the way back out of Scratch.** What a person does
 * with the global terminal is *leave what they were doing, use it, and come
 * back*, and `Cmd+Q 0` gets you there but nothing else gets you back. What it
 * goes back to is where you were when you jumped, not the previous selection: a
 * chord that followed every selection change would come back to whatever you
 * last clicked on the way to Scratch, which is not what you left.
 *
 * **`Cmd+Q x` and `Cmd+Q W` are the same command on a workspace row on
 * purpose**: there is one rule for "get rid of this workspace" and two keys
 * that reach it. On an Agent the pair reads as "close the small
 * thing" and "close the big thing".
 */

import type { ExtensionKey } from "./extensionKey.js";
import { HAND_OVER_LABEL } from "./rowOffers.js";
import { PREVIEW_NAME } from "./editorSession.js";
import { BROWSER_OPENER_LABELS } from "./fileOpeners.js";
import { RETRY_CHANGES_NOTHING } from "./refusal.js";
import { isAgentProfileId, type AgentProfileId } from "./ids.js";
import { openPrivacyPane } from "./privacyPanes.js";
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

/** A browser's own key for an act, over the page and its chrome. */
function browserKey(key: string): readonly DefaultKeys[] {
  return [
    { keys: `<D-${key}>`, in: BROWSER_PLACES, on: ["mac"] },
    { keys: `<C-${key}>`, in: BROWSER_PLACES, on: OFF_MAC },
  ];
}

export type SelectEntryDigit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type SelectEntryCommandId = `select_entry_${SelectEntryDigit}`;

export type AccessCommandId =
  | `browser_access_${BrowserGrant}`
  | `agent_access_${ProgramGrant | SshGrant | AskGrant}`
  | "agent_access_reset";

export type CommandId = (typeof LISTED)[number]["id"];
/** Whether a command may be run on a page (`isPhoneCommand` on the phone); a page not given one runs every one. */
export type MayRun = (command: CommandId) => boolean;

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
 * How a category is named where a person reads it, in the order of the key
 * help: what is used most first.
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
 * command can forget it, and the key help and Settings show the same words next
 * to the row.
 */
export type CommandNeeds = "nothing" | "workspace" | "agent";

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
  | { readonly kind: "runs" }
  | {
      readonly kind: /** It acts on DevHub's secret store: the person's, run from the window. */
      | "persons"
        /** It puts a picker or a question up in the window, where nobody asked for one. */
        | "asks";
      readonly instead: string;
    };

export interface CommandDefinition<Id extends string = CommandId> {
  readonly id: Id;
  readonly title: string;
  /** `Candidate.english`. */
  readonly english: string;
  /**
   * What a control of it is called, where that is shorter than the title: a
   * button or a menu's item stands where it acts, which the title has to say
   * (`commandLabel`).
   */
  readonly label?: string;
  readonly needs: CommandNeeds;
  readonly category: CommandCategory;
  /**
   * What `devhub --tell run` does with it. Absent: it moves what the window
   * shows, the selection or the keyboard, which only `focus` may do from a
   * command line, so it is refused.
   */
  readonly fromTell?: FromTell;
  readonly defaultKeys: readonly DefaultKeys[];
  readonly ordinal?: SelectEntryDigit;
}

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

/** Every command, in the order the key help lists them within a heading. */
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
    id: "move_entry_up",
    title: "この行を上に移動",
    english: "Move Row Up",
    needs: "nothing",
    category: "View",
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
      kind: "asks",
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
    id: "toggle_scratch",
    title: "Scratch と直前の場所を切り替える",
    english: "Toggle Between Scratch and the Last Place",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q><D-S-j>"],
  },
  {
    // The same toggle as `toggle_scratch`, with its own way back. Going there
    // is on purpose, so both directions enter Back and Forward's history, as a
    // click on the row does.
    id: "toggle_orchestrator",
    title: "Orchestrator",
    english: "Orchestrator",
    needs: "nothing",
    category: "Navigate",
    defaultKeys: ["<D-q>O"],
  },
  {
    id: "show_terminal",
    title: "ワークスペースのペーンを表示",
    english: "Show Workspace Pane",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: LINE_ONLY,
  },
  {
    // A new tab when the Workspace has none.
    id: "show_browser",
    title: "ワークスペースのブラウザを表示",
    english: "Show Workspace Browser",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["<D-q><D-b>"],
  },
  {
    id: "show_editor",
    title: "ワークスペースのエディタを表示",
    english: "Show Workspace Editor",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["<D-q><D-e>"],
  },
  {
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
    id: "group_agent",
    title: "エージェントをグループにする…",
    english: "Group Agent With…",
    label: "グループにする…",
    needs: "agent",
    category: "Agent",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "toggle_markdown_preview",
    title: `エディタの ${PREVIEW_NAME}を切り替える`,
    english: "Toggle Markdown Preview",
    needs: "workspace",
    category: "View",
    defaultKeys: LINE_ONLY,
  },
  {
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
    id: "browser_take_over",
    title: "ブラウザをエージェントから引き継ぐ、または返す",
    english: "Take Over Browser from Agent, or Hand It Back",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: ["<D-q><D-t>"],
  },
  ...ACCESS_COMMANDS,
  {
    id: "browser_pick_element",
    title: "ブラウザのページの要素にコメント（要素を選択）",
    english: "Comment on a Page Element (Pick Element)",
    label: "要素にコメント",
    needs: "workspace",
    category: "Browser",
    defaultKeys: browserKey("S-c"),
  },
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
    // The full-session container, whatever the front tab's is.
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
    id: "browser_toggle_mute",
    title: "ブラウザのタブのミュートを切り替え",
    english: "Browser: Toggle Mute Tab",
    label: "タブをミュート",
    needs: "workspace",
    category: "Browser",
    defaultKeys: LINE_ONLY,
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
    // Each for the sites the person picks it for
    // (`main/browser/cookieImport.ts`). No key, since it is run once in a
    // while.
    id: "import_from_browser",
    fromTell: {
      kind: "asks",
      instead: `Cookie とパスワードの取り込みは、マスター本人が DevHub でプロファイルとサイトを選び、macOS ではキーチェーンの許可に答えて行うもので、エージェントからはできません。必要なら、マスターに頼んでください (そのまま伝えられる文: 「Chrome / Edge から Cookie とパスワードを DevHub に取り込んでください。DevHub の設定の『${SETTINGS_SECTION_NAMES.Secrets}』か、コマンドラインの『${IMPORT_FROM_BROWSER}』です」)。${RETRY_CHANGES_NOTHING}。`,
    },
    title: IMPORT_FROM_BROWSER,
    english: "Import Cookies and Passwords from Chrome or Edge…",
    needs: "nothing",
    category: "Browser",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "register_secret",
    fromTell: {
      kind: "persons",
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
    // (`main/secrets/migrate.ts`).
    id: "migrate_secrets",
    fromTell: {
      kind: "persons",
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
    // The one command that hands the keyboard to DevHub's own chrome: Tab does
    // not lead there, since the Editor and a terminal take it for themselves.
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
    id: "focus_status_bar",
    title: "ステータスバーへ移動",
    english: "Focus Status Bar",
    needs: "nothing",
    category: "View",
    defaultKeys: LINE_ONLY,
  },
  {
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
    id: "terminal_scroll_mode",
    title: "ターミナルをさかのぼって読む・選んでコピーする",
    english: "Terminal Scrollback and Copy Mode",
    needs: "workspace",
    category: "View",
    defaultKeys: ["<D-q>["],
  },
  {
    // Off the Mac Control+F is the program's in a terminal, so it is with Shift
    // there, as in every terminal on Linux.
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
    id: "toggle_broadcast",
    title: "タブの全ターミナルへの同時入力（ブロードキャスト）を切り替える",
    english: "Toggle Broadcast: Type into Every Terminal of the Tab",
    needs: "workspace",
    category: "Terminal",
    defaultKeys: LINE_ONLY,
  },

  {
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
      kind: "asks",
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
      kind: "asks",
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
      kind: "asks",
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
      kind: "asks",
      instead: "agent send <a> --text <t> を使ってください。",
    },
    title: "Agent Action を送る…",
    english: "Send Agent Action…",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["<D-q>a"],
  },
  {
    id: "rename_selection",
    fromTell: {
      kind: "asks",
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
    // Reading an Agent is automatic (opening it is reading it), so un-reading
    // it has to be something one can say from the keyboard too.
    id: "mark_agent_unread",
    fromTell: { kind: "runs" },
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
      kind: "asks",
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
    id: "restart_agent",
    fromTell: { kind: "asks", instead: "agent restart <a> を使ってください。" },
    title: `このエージェントの${RESTART_SESSION_LABEL}`,
    english: "Restart Agent Session",
    needs: "agent",
    category: "Agent",
    defaultKeys: ["<D-q>R"],
  },
  {
    id: "open_cli_in_terminal",
    title: `このエージェントの ${OPEN_CLI_LABEL}`,
    english: "Open Agent CLI in Terminal",
    needs: "agent",
    category: "Agent",
    defaultKeys: LINE_ONLY,
  },
  {
    // The conversation's switch names its own Agent and is the phone's page
    // too, whose Agent is not the window's selection, so it calls the service
    // this command calls (`DirectTalk.setDirectTalk`).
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
      kind: "asks",
      instead: "ワークスペースは DevHub で閉じてください。",
    },
    title: "このワークスペースを閉じる",
    english: "Close Workspace",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: ["<D-q>W"],
  },
  {
    // Also the answer of a Workspace whose machine does not answer: reach it
    // now, asking the person what that needs.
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
    // Hands over only, whatever its id says: the person never takes one out
    // (`docs/orchestrator.md`, "Managed agents and Workspaces").
    id: "toggle_workspace_managed",
    title: `選択中のエージェントまたはワークスペースを ${HAND_OVER_LABEL}`,
    english: "Manage Selected Agent or Workspace with Orchestrator",
    needs: "workspace",
    category: "Workspace",
    defaultKeys: ["<D-q>M"],
  },
  {
    id: "reopen_closed",
    title: "閉じたタブ、エージェント、ワークスペースを開き直す",
    english: "Reopen Closed Tab, Agent or Workspace",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q><D-S-t>"],
  },
  {
    id: "open_recently_closed",
    fromTell: {
      kind: "asks",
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
    fromTell: { kind: "runs" },
    title: "ブランチ、プルリクエスト、Issue の情報を更新",
    english: "Refresh Branches, Pull Requests and Issues",
    needs: "nothing",
    category: "Workspace",
    defaultKeys: ["<D-q><D-r>"],
  },

  {
    // Whichever failure is on screen, put away. `needs` cannot ask "is there
    // an alert" — that is a fact about a page, not about the selection — so
    // this is a `nothing` command that is a no-op when nothing is showing.
    id: "dismiss_alert",
    title: "お知らせを閉じる",
    english: "Dismiss Alert",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q>D"],
  },
  {
    id: "open_notification_history",
    title: `${NOTIFICATION_HISTORY}…`,
    english: "Notification History…",
    label: NOTIFICATION_HISTORY,
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q><D-m>"],
  },
  {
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
    // `devhub-main.log`, main's console (`main/diagnostics/mainLog.ts`), in the
    // Mac's own viewer for it.
    id: "open_log",
    title: "ログを開く",
    english: "Open Log",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "open_files_privacy_settings",
    title: openPrivacyPane("files_and_folders"),
    english: "Open Files and Folders Privacy Settings",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "open_full_disk_access_settings",
    title: openPrivacyPane("full_disk_access"),
    english: "Open Full Disk Access Settings",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "attach_container",
    fromTell: { kind: "asks", instead: "コンテナは DevHub で選んでください。" },
    title: "コンテナをアタッチ…",
    english: "Attach Container…",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "detach_container",
    fromTell: {
      kind: "asks",
      instead: "コンテナは DevHub で切り離してください。",
    },
    title: "コンテナをデタッチ",
    english: "Detach Container",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    // On the command line only: the row cannot tell whether the folder has a
    // definition (`devcontainer.json`).
    id: "reopen_in_container",
    fromTell: {
      kind: "asks",
      instead: "dev container での開き直しは DevHub でしてください。",
    },
    title: "コンテナで開き直す",
    english: "Reopen in Container",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "open_container_terminal",
    fromTell: {
      kind: "asks",
      instead: "コンテナのターミナルは DevHub で開いてください。",
    },
    title: "コンテナのターミナルを開く",
    english: "Open Container Terminal",
    needs: "workspace",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "preview_color_theme",
    fromTell: { kind: "asks", instead: "テーマは DevHub で選んでください。" },
    title: "テーマ: プレビュー…",
    english: "Theme: Preview…",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "open_task_manager",
    title: TASK_MANAGER,
    english: TASK_MANAGER,
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "open_token_manager",
    title: TOKEN_MANAGER,
    english: TOKEN_MANAGER,
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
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
    // terminals that stopped: the host kept ending and was given up on.
    id: "restart_terminals",
    title: "ターミナルを再起動",
    english: "Restart Terminals",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
    id: "toggle_keep_awake",
    title: "スリープ防止を切り替える",
    english: "Toggle Keep Awake",
    label: "スリープ防止",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: LINE_ONLY,
  },
  {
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
    id: "orchestrator_request",
    title: "新しいリクエスト…",
    english: "New Request…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: ["<D-q>+"],
  },
  {
    id: "orchestrator_memory",
    title: "リーダーの記憶…",
    english: "Leader Memory…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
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
    id: "orchestrator_mode",
    title: "モードを選ぶ…",
    english: "Choose Mode…",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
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
    id: "orchestrator_start",
    title: "Orchestrator を開始",
    english: "Start Orchestrator",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    // The board's item calls `Escalations.recheck` itself: the board is the
    // phone's page too, which has no command line.
    id: "orchestrator_recheck",
    title: "一括再確認",
    english: "Recheck All",
    needs: "nothing",
    category: "Orchestrator",
    defaultKeys: LINE_ONLY,
  },
  {
    // The task open over the board, in its popover or its page.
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
    fromTell: { kind: "asks", instead: "一覧は command list で見てください。" },
    title: "キーボードショートカット",
    english: "Keyboard Shortcuts",
    needs: "nothing",
    category: "DevHub",
    defaultKeys: ["<D-q>?"],
  },
  {
    id: "open_command_line",
    fromTell: {
      kind: "asks",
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

export const RUN_FROM_TELL: readonly CommandId[] = COMMANDS.filter(
  (one) => one.fromTell?.kind === "runs",
).map((one) => one.id);

/**
 * The commands DevHub ships with no key at all.
 *
 * Named by `LINE_ONLY` rather than inferred from an empty `defaultKeys`, so
 * that a command losing its key is a decision somebody wrote down and not an
 * edit that slipped through: `commands.test.ts` holds every other command to at
 * least one key.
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

export function commandById(id: string): CommandDefinition | undefined {
  return BY_ID.get(id);
}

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

export function commandLabel(id: CommandId): string {
  return BY_ID.get(id)?.label ?? commandTitle(id);
}

export function isCommandId(id: string): id is CommandId {
  return BY_ID.has(id);
}

/**
 * An extension's page as a command (`docs/panes.md`, "Where a page goes"). Not
 * in `COMMANDS` (a person's installs make them), so a binding can name one
 * before the extension is there, and a chord whose extension has no such page
 * does nothing and says so when it is pressed.
 */
export type PageCommandId = `show_page:${string}`;

/** An id as a command names it (an extension's own command, a task's entry, a profile), and an extension's `owner/repo`: the sources of the patterns below and the bindings'. */
export const ID_IN_COMMAND = "[A-Za-z0-9_.-]+";
export const REPOSITORY_IN_COMMAND = `${OWNER_PATTERN}/${REPOSITORY_PATTERN}`;

const PAGE_COMMAND = new RegExp(`^show_page:(${REPOSITORY_IN_COMMAND})$`);

export function isPageCommandId(id: string): id is PageCommandId {
  return PAGE_COMMAND.test(id);
}

export function showPageCommand(repository: ExtensionKey): PageCommandId {
  return `show_page:${repository}`;
}

export function pageCommandRepository(id: PageCommandId): ExtensionKey {
  const match = PAGE_COMMAND.exec(id);
  if (match === null) throw new Error(`${id} is not a page command`);
  return match[1] as ExtensionKey;
}

/**
 * A switch of the selected Agent to another profile of its CLI, as the command
 * line names it. Not a command a key is bound to: the profiles are the person's
 * settings, so only the line names them.
 */
export type AgentProfileCommandId = `agent_profile:${string}`;

const AGENT_PROFILE_COMMAND = new RegExp(`^agent_profile:(${ID_IN_COMMAND})$`);

export function agentProfileCommandId(
  profileId: AgentProfileId,
): AgentProfileCommandId {
  return `agent_profile:${profileId}`;
}

export function agentProfileOf(id: string): AgentProfileId | undefined {
  const named = AGENT_PROFILE_COMMAND.exec(id)?.[1];
  return named !== undefined && isAgentProfileId(named) ? named : undefined;
}

/**
 * What the command line offers of an extension beside its commands. Not a
 * command a key can be bound to: only the command line names them.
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
  repository: ExtensionKey,
  action: ExtensionRowAction,
): ExtensionRowId {
  return action.kind === "task"
    ? `task:${repository}:${action.id}`
    : `extension_${action.kind}:${repository}`;
}

export function forgetApprovalTitle(repository: ExtensionKey): string {
  return `${repository} の承認を取り消す`;
}

export function isExtensionRowId(id: string): id is ExtensionRowId {
  return EXTENSION_ROW.test(id);
}

export function parseExtensionRowId(id: ExtensionRowId): {
  readonly repository: ExtensionKey;
  readonly action: ExtensionRowAction;
} {
  const match = EXTENSION_ROW.exec(id);
  if (match === null) throw new Error(`${id} is not an extension's row`);
  const [, what, managed, tasked, entry] = match;
  return what !== undefined
    ? {
        repository: managed as ExtensionKey,
        action: { kind: what as "info" | "log" | "forget" },
      }
    : {
        repository: tasked as ExtensionKey,
        action: { kind: "task", id: entry },
      };
}

export type BoundCommandId = CommandId | PageCommandId;

export function isBoundCommandId(id: string): id is BoundCommandId {
  return isCommandId(id) || isPageCommandId(id);
}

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
