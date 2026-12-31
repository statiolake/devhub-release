/**
 * The verbs of `devhub --tell`, each declared once, by its card: what is said
 * or decided of a verb by its name reads it.
 *
 * What a verb's arguments must be together, and what it does, are functions
 * beside the service (`main/cli/tell/`).
 */

import type { ExtensionKey } from "./extensionKey.js";
import { SSH_ORIGIN, SSH_IS_SET_UP, PASSWORD_NOT_KEPT } from "./sshWords.js";
import { GOAL_PAUSES } from "./goal.js";
import { NO_VISUAL_FLAG, pictureReference } from "./escalationVisuals.js";
import { ORCHESTRATOR_SKILL_NAME, CONFIG_SKILL_NAME } from "./skillFile.js";
import { PARENT_IS } from "./ownSessions.js";
import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import { LOGINS_NAMESPACE } from "./configTables/credentials.js";
import { AGENT_CALLERS } from "./agentCallers.js";
import { ON_A_QUESTION } from "./paneCommands.js";
import { LEADER_MEMORY_IS } from "./injectedTexts.js";
import { TUI_BY_KIND, PROFILE_CHOSEN_BY } from "./agentProfile.js";
import { formatInterval } from "./interval.js";
import {
  parseRepositoryName,
  notRepositoryName,
  REPOSITORY_URL_FORM,
} from "./github.js";
import {
  AGENT_GRANT_LIST,
  AGENT_GRANTS,
  isAgentGrant,
  type AgentGrantSetting,
  AGENT_GRANTS_ITEM,
  ITS_OWN_WINS,
} from "./grants.js";
import { BROWSER_VERB_CARDS, type BrowserTaken } from "./browserVerbCards.js";
import {
  ORCHESTRATOR_MODES,
  SAVING_FORK_CAP,
  SAVING_MAX_RUNNING,
  LAUNCH_MODE,
  turnsUntilReset,
} from "./orchestratorModes.js";
import { PENDING_STATES } from "./escalations.js";
import type { DevhubLinkKind } from "./devhubLink.js";
import { TOKEN_GROUPINGS, TOKEN_VIEWS } from "./tokenGroupings.js";
import {
  SESSION_META_LIMIT,
  SESSION_META_MAX_AGE_DAYS,
} from "./sessionMeta.js";
import { OPEN_STATES_WORDS } from "./taskState.js";
import {
  CLOSES_UNASKED,
  DONE_YES,
  ESCALATION_KINDS,
  DONE_CLOSES,
} from "./escalationKinds.js";
import { PICTURE_PLACED, VISUAL_RULE } from "./figureGuide.js";
import {
  askHow,
  ESCALATION_IS,
  helpEntry,
  RAISE_NEW,
  table,
  TROUBLE_IS,
  TROUBLE_CASES,
  RECHECK_DOES,
  DRAFT_UNTIL,
  REPLY_IS_THE_SCREENERS,
  MEMBERS_SCREENED,
  READ_AS_IT_IS,
  LEADERS_SCREENED,
  BACK_TO_LEADER,
  RAISED_BY_NO_AGENT,
  NOT_YOURS_ONLY,
  FORMER_PICTURE,
  MASTER_MENDS_MEMORY,
} from "./ruleCards.js";
import { fromAnywhere, type PersonGives } from "./personGives.js";
import {
  DEVHUB_FORM,
  isSecretName,
  storedRef,
  SECRET_NAME_WORDS,
  STORE_KEPT_IN,
  DEFAULT_API_KEY,
  DEFAULT_REF_FORM,
  devhubSource,
} from "./secretRef.js";
import {
  attachments,
  count,
  typedEscalation,
  expectation,
  flag,
  gateTerms,
  typedGate,
  isoTime,
  links,
  list,
  memoryLine,
  metaPairs,
  typedAgentName,
  typedEffort,
  typedModelName,
  typedNodes,
  oneOf,
  positional,
  priorityValue,
  typedTask,
  type TellSignature,
  toggle,
  typedTrouble,
} from "./tellArguments.js";
import {
  again,
  all,
  arg,
  as,
  below,
  either,
  lineOf,
  maybe,
  next,
  once,
  oneNeeded,
  oneWord,
  orVerb,
  synopsisOf,
  turn,
  typed,
  typedFlag,
  words,
  type VerbForm,
  type FormedVerb,
} from "./verbForms.js";
import { Refusal } from "./refusal.js";
import { timeLength, grouped } from "./amounts.js";
import { defaultKeysSaid, RUN_FROM_TELL } from "./commands.js";
import { checkEstimate, checkIssueUrl } from "./tasks.js";
import { ASIDE_TIMEOUT_MS } from "./aside.js";
import {
  FIRST_AGENT_INTERVAL_MS,
  MAX_AGENT_INTERVAL_MS,
  MIN_LOOP_INTERVAL_MS,
  LOOP_CONTROLS,
} from "./agentLoop.js";
import {
  META_KEY_CHARACTERS,
  META_KEY_LIMIT,
  META_VALUE_LIMIT,
} from "./agentMeta.js";
import {
  GATE_CHECK_EVERY_MS,
  GATEABLE,
  EXTERNAL_ASKED_EVERY,
} from "./gateTerms.js";
import { ESTIMATE_SIZES, ESTIMATES, UNIT_WORDS } from "./plan.js";
import { TROUBLE_SCREENING_MS } from "./troubles.js";
import { FIVE_HOUR_MINUTES } from "./usage.js";
import { LOOSE_COMMITS, UNCOMMITTED } from "./workAtRisk.js";
import { NO_ACTION, DEFAULT_ACTION_ID, ACTION_SENT } from "./agentActions.js";
import { PERMISSION_ASKED } from "./requestChoices.js";
import { ONE_AGENT_PER_TASK } from "./taskAgents.js";

const TELL_LEADER_OR_PERSON = "要ることはリーダーかマスターに伝えてください。";

/**
 * By the text they are given: the leader (its charter), the gate checker (its
 * brief), a member (`/devhub-member`), anyone DevHub starts (`/devhub`,
 * `/devhub-terminal`, `/devhub-browser`), or nobody but who asks for `--help`.
 * Not who may run it: that is `by`.
 */
const VERB_READERS = ["leader", "gate", "member", "anyone", "help"] as const;
export type VerbReader = (typeof VERB_READERS)[number];

/**
 * What a verb does, for what each role's acts lead to
 * (`main/cli/tell/mayRun.ts`):
 * - `read`: changes nothing — anyone's, on any subject;
 * - `transcript`: reads what is an Agent's own — its conversation (or waits on
 *   it), its state, what is noted on it — never a screening leader turn's,
 *   which judges a report from what it says;
 * - `upkeep`: the orchestrator's — the plan, the escalations' screening and
 *   withdrawal, its controls, a task's edits — never a member's;
 * - `gate`: upkeep a gate-check turn may do on its own gate;
 * - `discard`: ends a task's work, its Agents and worktrees with it — a
 *   member's is asked of the leader, not run;
 * - `act`: work on a task — a member's on its own task only.
 */
export type VerbClass =
  | "read"
  | "transcript"
  | "upkeep"
  | "gate"
  | "discard"
  | "act";

export const isUpkeep = (card: Pick<VerbCard, "class">): boolean =>
  card.class === "upkeep" || card.class === "gate";

/** As DevHub tells its callers apart: the person is a caller that is no Agent. */
const EVERYONE = ["person", ...AGENT_CALLERS] as const;
export type VerbCaller = (typeof EVERYONE)[number];

const LEADERS = ["leader", "person"] as const;

const NOT_MEMBERS = ["person", "leader", "agent"] as const;

export interface HelpEntry {
  /** Where it is more than each of its arguments in turn. */
  readonly form?: VerbForm;
  /** Left out where the entry above says it. */
  readonly text?: string;
  /** The verb whose entries it stands after, where that is not its own place. */
  readonly after?: string;
}

export type VerbCard = {
  /** The command line's own words, matched with the words typed there. */
  readonly spelled: string;
  /**
   * Its entries in `--help`, or the head of what tells of it there: another
   * verb's entry, or a part written from another declaration (`pane`,
   * `term`).
   */
  readonly help: readonly HelpEntry[] | { readonly in: string };
  readonly for: readonly VerbReader[];
  /**
   * Who may run it: judged by `main/cli/tell/mayRun.ts` and nothing else. One
   * that is the person's alone is no Agent's, whatever its role.
   */
  readonly by: readonly VerbCaller[];
  /**
   * Set where the leader runs it without asking the person each time, unless
   * they say otherwise: the default of `[orchestrator] permissions`
   * (`orchestratorPermissions.ts`). A string: the words it is granted by,
   * where they are not its own.
   */
  readonly unasked?: true | string;
  /** Where that is not to ask one of `by`. */
  readonly instead?: string;
  readonly class: VerbClass;
  /**
   * Set on one that changes something and yet only says or plans it: it
   * starts, answers and ends nothing by itself and runs no program. One that
   * ends or answers what another raised, or ends or changes a gate or who
   * works on a task, is never one; an order taken away (`--remove`,
   * `task deps set`), or one that makes another's task wait, is asked about
   * for all that. What comes from an ssh host is let do these about anything;
   * one not set is asked of the person where it reaches past that host
   * (`main/cli/tell/beyondHost.ts`).
   */
  readonly onlySays?: true;
  /**
   * Set when it gives a permission or answers for the person
   * (`personGives.ts`). `pane`'s are its requests' (`PANE_GIVES`).
   */
  readonly gives?: PersonGives;
  /**
   * Set on one that is held to the asking Agent's grants, or to what a
   * terminal lets one do: what carries it out asks (`main/browser/policy.ts`,
   * `main/pane/paneRights.ts`, …), an ssh host's caller too.
   */
  readonly held?: true;
  /**
   * Set on a verb of `browser` that only watches: it goes on while the person
   * has the browser, where another is refused until they hand it back. A key
   * of what it takes: only where that is given.
   */
  readonly watches?: true | "handedBack";
  /**
   * Set on a verb of `browser` that is about the Agent and not its pages: an
   * Agent that may use no browser runs it too, and it shows the person none.
   */
  readonly aboutItself?: true;
  /**
   * What a verb of `browser` acts on, as the log says it: an element, a URL, a
   * key. Never typed text.
   */
  readonly target?: (taken: BrowserTaken) => string | undefined;
  /**
   * What the pane says an Agent is doing while a verb of `browser` runs,
   * `target` what it acts on. Absent: the verb's name.
   */
  readonly doing?: (target: string) => string;
  /** Set on one that starts an Agent: what may be chosen for it is its asker's (`TellCall.asker`). */
  readonly starts?: true;
  /**
   * Set on one that cuts in on the Agent it names: refused to the
   * leader's side while the person talks with that Agent (direct talk).
   */
  readonly cutsIn?: true;
  /**
   * Set on one that says to the person, or to the leader where it names it,
   * what an Agent the person is talking with says to them there: refused to
   * that Agent until the direct talk ends.
   */
  readonly inDirectTalk?: "person" | "leader";
  /** Set on one that, naming no Agent and no Workspace, is about where it is typed. */
  readonly here?: true;
} & (
  | {
      readonly kind: "declared";
      /** After the words it is spelled as. */
      readonly takes: TellSignature;
    }
  | {
      readonly kind: "line-of";
      /** The verb whose line it is typed as: what the line asks makes it this one. */
      readonly lineOf: string;
    }
);

export const NEEDS_TASK_TEXT = "--text に頼むことを付けてください";
export const NEEDS_QUESTION = "--text に質問を付けてください";

export const AGENT_WAIT_UNTIL = ["idle", "waiting", "any"] as const;
export type AgentWaitUntil = (typeof AGENT_WAIT_UNTIL)[number];

/** A request stays open no longer. */
export const MAX_AGENT_WAIT_SECONDS = 600;
export const DEFAULT_AGENT_WAIT_SECONDS = 300;
export const DEFAULT_READ_LAST = 20;
export const DEFAULT_SESSIONS_LIMIT = 20;
export const MAX_SESSIONS_LIMIT = 200;
/** Of each CLI, the newest. */
export const SESSIONS_READ = 50;
export const CPU_PROFILE_DEFAULT_SECONDS = 10;
export const CPU_PROFILE_MAX_SECONDS = 120;

const W = { shown: "<w>" } as const;

const AGENT = { brief: "<a>" } as const;

const TEXT_MISSING = (synopsis: string): string =>
  `--text を付けてください: ${typed(synopsis)}`;

const MODES = ORCHESTRATOR_MODES.map(({ mode }) => mode);

/** What a new Agent runs on, over its profile's own. */
const RUNS_ON_FLAGS = [
  flag("model", { shown: "<m>", reads: typedModelName }),
  flag("effort", { shown: "<e>", reads: typedEffort }),
] as const;

/** In the place of a goal. */
export const GOAL_ACTIONS = [...GOAL_PAUSES, "clear"] as const;

/** In the place of an Agent's name, for the asker's own. */
export const LOOP_ACTIONS = [...LOOP_CONTROLS, "next"] as const;

export const LINK_TARGETS: Readonly<Record<DevhubLinkKind, string>> = {
  agent: "<a>",
  workspace: "<w>",
  file: "<path>[:line[:col]]",
  task: "<t>",
  escalation: "<id>",
  orchestrator: "",
  session: "<session>",
};
/** Four of them on its first line. */
const LINK_FORMS = Object.entries(LINK_TARGETS).flatMap(
  ([kind, target], at) => [
    ...(at === 4 ? [turn(5)] : []),
    words(`${kind} ${target}`.trimEnd()),
  ],
);

const TASK = { shown: "<task>", brief: "<t>", reads: typedTask } as const;
const ESCALATION = { reads: typedEscalation } as const;
const GATE = { shown: "<gate>", brief: "<g>", reads: typedGate } as const;

export const EVENT_LOG_SIZE = 200;
const DEFAULT_EVENTS_LAST = 20;

/** In `agent read`'s text: a tool's output is a summary. */
export const READ_ITEM_CHARS = 2_000;

export const EXEC_TIMEOUT_MS = 10 * 60_000;
/** Whom `agent wait` waits on when it names nobody. */
const NONE_NAMED = "<a> なしなら自分以外のすべての GUI エージェント";

export const EXEC_EXAMPLE =
  "例: devhub --tell secrets exec --stdin devhub://local/api-header -- curl -sS -H @- https://api.example.com/";

export const switchedTo = (p: string): string =>
  `CLI は ${p} の環境変数・シークレット・アカウントで起動し直し、モデルと effort は ${p} のもの (${p} の引数、なければ既定) で、前に --model と --effort で選んだものは引き継がない`;

/** Checked here so a bad one is a usage error. */
const storedRefUri = (text: string): string => storedRef(text).uri;

const REF = { shown: "<reference>", reads: storedRefUri } as const;

function secretNamespace(text: string): string {
  if (!isSecretName(text))
    throw new Refusal(
      `${JSON.stringify(text)} は名前空間に使えません: ${SECRET_NAME_WORDS}です。`,
    );
  return text;
}

function grantWord(text: string): AgentGrantSetting {
  const at = text.indexOf("=");
  const grant = at < 0 ? text : text.slice(0, at);
  const value = at < 0 ? undefined : text.slice(at + 1);
  if (!isAgentGrant(grant) || (value !== "on" && value !== "off"))
    throw new Refusal(
      `agent-access の ${JSON.stringify(text)} は <grant>=on か <grant>=off にしてください (<grant> は ${AGENT_GRANTS.join("、")})。`,
    );
  return { grant, on: value === "on" };
}

function ownerRepo(text: string): ExtensionKey {
  if (parseRepositoryName(text) === undefined)
    throw new Refusal(`${notRepositoryName(text)}。`);
  return text as ExtensionKey;
}

/** `agent new` and `issue start` alike. */
const NEW_AGENT = [
  flag("workspace", { shown: "<w>" }),
  flag("profile", { shown: "<p>" }),
  flag("name", { shown: "<n>", reads: typedAgentName }),
  flag("prompt", { shown: "<text>", stdin: true }),
  flag("meta", { shown: "KEY=VALUE", gathers: metaPairs }),
  toggle("managed"),
  toggle("unmanaged"),
  flag("task", { shown: "<t>", reads: typedTask }),
  ...RUNS_ON_FLAGS,
  flag("branch", { shown: "<b>" }),
  flag("worktree-name", { shown: "<folder>" }),
] as const;

/** `task after` and `task before`. */
const EDGE_FORM = "<task> <node>[,<node>]... [--remove]";
const LEADERS_SIDE = "リーダーの側 (リーダー、fork、管理下のエージェント)";
const ANSWERED_AGENT = "--agent: 報告元で答えの届くタスクのエージェント";
const BESIDE_THE_CLONE = "クローンの隣のフォルダ <folder> にそのまま置";
export const GONE_WITH_THE_TASK = "エージェントは止まり、worktree は消える";
const AGENT_NAMED = "(id、id の先頭、名前)";
const UNOPENED = "開いていないフォルダのパス";
const FOLDER_NOT_OPEN = `<w> は${UNOPENED}でもよい`;
const META_KEEPS = "--meta は与えたすべての組を持つ";
export const CLEANUP_SHOWS = "待機: 後片付け待ち、通知 cleanup_leftovers";
export const BRANCH_STAYS = "ブランチとそのコミットは残る";
export const PASSED_OVER = "答えがないとエージェントに伝わる";
/** The verb is the sentence's. */
export const SELECTS_AS_BY_HAND = "手で閉じたときと同じく次の行を";

export const SAME_CLI_ONLY = "同じ CLI の別のプロファイルに切り替える";
export const NOT_TAKEN_TO = "選択もフォーカスもせずに";

export const MANAGED_OR_NOT =
  "--managed は Orchestrator の管理下に置き (状態をリーダーが整える)、--unmanaged は外す (ウインドウの New Agent と同じ)";
export const MEMBERS_OWN_TASK = "(メンバーなら自分のタスク)";
export const ISSUES_TASK_BY_ASSIGN =
  "リーダーの側からは、Issue をリンクするタスクはここで断る";
export const CLOSES_AT_ONCE = "使い捨てや追跡のタスクはすぐ閉じる";
export const TROUBLE_REWRITTEN =
  "状態も番号もそのままで、マスターには新しい文面が見え、前の文面は書き直した者と時刻とともに残る";
const GO_ON_MEANWHILE = "待たずに進められる作業を続けてください。";
export const BACK_TO_SHOWN_NAME = "DevHub の表示名に戻す";
export const EVERY_OPEN_TASK = "開いているすべてのタスク";
export const ANSWER_GOES_THERE = "答えはそのエージェントに届く";
export const ASKED_AT_NEXT_INSTALL = "次のインストールでまた確認する";
export const BEFORE_ITS_ISSUE = "Issue より前の作業";
export const WORDS_DROPPED_ONLY =
  "マスターの言葉はキーと --words を付けたときだけ";
const NODE_EXAMPLE = "(タスク 12、ゲート g3)";
export const CALLERS_MACHINE = "devhub が動くマシン";
export const THEN_TOUCH_ID = "そのあと Touch ID を求める";
export const ROOT_BRANCH = "--branch もあればそれに切り替え、なければそのまま";

export const CHILD_IS_USED = "CLI のサブエージェントと同じに使う";
export const CHILD_ON_ANOTHER =
  "別のモデルや別の CLI に頼むときだけ --profile を付け、そのプロファイルの値を変えるなら --model、--effort も付ける";

/** An edge's two ends, whichever is first. */
const EDGES = {
  positionals: [
    positional("id", TASK),
    positional("refs", { brief: "<node>,...", many: true }),
  ],
  flags: [toggle("remove")],
} as const;

const BODY = [
  flag("body", { shown: "<text>", stdin: true }),
  flag("attach", { shown: "<file>[=<caption>]", gathers: attachments }),
  toggle("no-visual-appropriate"),
] as const;

/** A decoy is no verb of its own: it is chosen by its trigger (`DECOYS`). */
export const VERB_CARDS = {
  help: {
    kind: "declared",
    spelled: "help",
    help: { in: "usage: devhub --tell" },
    for: ["leader", "gate", "anyone"],
    by: EVERYONE,
    class: "read",
    takes: {},
  },
  skill: {
    kind: "declared",
    spelled: "skill",
    help: [
      {
        form: [],
        text: "この DevHub の devhub コマンドの /devhub スキル (SKILL.md)。DevHub が起動していないエージェント (Claude Desktop、ほかのツール) はこれで CLI を学べる",
      },
      {
        form: [all(arg("orchestrator"))],
        text: `DevHub がリーダーにだけ渡す /${ORCHESTRATOR_SKILL_NAME} スキル (SKILL.md): チームのスキル (領域の知識だけ) の書き方 (DevHub が起動していないリーダー向け)`,
      },
      {
        form: [all(arg("config"))],
        text: `/${CONFIG_SKILL_NAME} スキル (SKILL.md): ${SETTINGS_FILE_NAME} のすべてのキー、名前で断るキー、編集の確かめ方`,
      },
      {
        form: [either(arg("member"), arg("terminal"), arg("browser"))],
        text: "/devhub の隣の、必要なときに読むスキル: メンバーの仕事 (エスカレーション、完了の報告)、自分のターミナルのペーン (pane、term)、DevHub のブラウザ",
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "read",
    takes: {
      flags: [
        toggle("orchestrator"),
        toggle("config"),
        toggle("member"),
        toggle("terminal"),
        toggle("browser"),
      ],
    },
  },
  "settings-check": {
    kind: "declared",
    spelled: "settings check",
    help: [
      {
        form: [
          maybe(either(all(arg("file"), maybe(arg("as"))), arg("workspace"))),
        ],
        text: `DevHub の ${SETTINGS_FILE_NAME} と、その隣の設定ツリーのファイル (と W 自身のツリーのファイル) を DevHub と同じに読む。PATH だけなら、このコマンドが動くマシンのそのファイルを、名前か NAME の示すファイル (例: --as ${SETTINGS_FILE_NAME}) として読む。OK か、断られるもの (コード、キー、行) と取り込まれないものを言う。断られる・取り込まれないものがあれば 0 以外で終わる`,
      },
    ],
    for: ["help"],
    by: EVERYONE,
    class: "read",
    takes: {
      flags: [
        flag("file", { shown: "PATH" }),
        flag("workspace", { shown: "W" }),
        flag("as", { shown: "NAME" }),
      ],
    },
  },
  "workspace-list": {
    kind: "declared",
    spelled: "workspace list",
    help: [
      {
        text: '開いているワークスペースの一覧: id、名前、パス、マシン、ブランチ、worktree、Issue、pull request、未解決のレビューの会話、CI (--json: 行のツールチップの事実を "github" の下に (分からなければ null) と fetchedAt)',
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "read",
    takes: {},
  },
  "workspace-show": {
    kind: "declared",
    spelled: "workspace show",
    help: [
      {
        text: "1 つのワークスペースの詳細: ブランチ、worktree、Issue (番号、題、状態、url、Projects のレーン)、pull request (draft、レビューの判定)、未解決の会話、CI の件数、いつの時点か",
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "read",
    takes: { positionals: [positional("workspace", W)] },
  },
  "workspace-open": {
    kind: "declared",
    spelled: "workspace open",
    help: [
      {
        form: [
          arg("path"),
          maybe(arg("worktree"), maybe(arg("worktree-name"))),
        ],
        text: `フォルダをワークスペースとして開く (${defaultKeysSaid("add_workspace")})。--worktree なら、<path> のクローンの <branch> の worktree を (なければ作って) 開く。どこにもないブランチは origin の既定から始める。Issue を示すブランチ (feature/123-x) は Issue のフォルダ <repo>_123 に、示さないブランチ (investigate-api-500s: まだ Issue のない作業) は <repo>_<branch> に置く。--worktree-name は${BESIDE_THE_CLONE}き、${LEADERS_SIDE} からは必須 (そこでは何も導かない)。--worktree なしなら <path> そのもの。ここでは設定を読まない。開いているワークスペースの id を <path> に渡すと、そのマシン上のフォルダ (SSH ワークスペースならホスト上、git もそこで動く)`,
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    here: true,
    takes: {
      positionals: [positional("path")],
      flags: [
        flag("worktree", { shown: "<branch>" }),
        flag("worktree-name", { shown: "<folder>" }),
      ],
    },
  },
  "workspace-manage": {
    kind: "declared",
    spelled: "workspace manage",
    help: [
      {
        text: "ワークスペースを Orchestrator の管理下に置く (Sidebar で Orchestrator 行の下に出る)。リーダーが作業のために開くフォルダと、エージェントを管理下に置いたフォルダは、もう管理下",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "upkeep",
    takes: { positionals: [positional("workspace", W)] },
  },
  "workspace-close": {
    kind: "declared",
    spelled: "workspace close",
    help: [
      {
        form: [
          arg("workspace"),
          arg("worktree"),
          arg("agents"),
          turn(20),
          arg("terminals"),
          arg("discard-unsaved"),
        ],
        text: `ウインドウと同じにワークスペースを閉じる。シートが聞くことはそれぞれフラグで、当てはまるときは必須: worktree のワークスペースなら --worktree (remove はフォルダを消す。${LOOSE_COMMITS}があれば断る)、動いているエージェントがあれば --agents stop、動いているターミナルがあれば --terminals close、保存していないエディタがあれば --discard-unsaved (名前を出す)。足りなければ何も閉じず、要るものを並べる。Scratch、リーダーのもの、自分のワークスペースは閉じられない。選択中なら、${SELECTS_AS_BY_HAND}選ぶ。ほかは何も動かない`,
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    class: "act",
    takes: {
      positionals: [positional("workspace", W)],
      flags: [
        flag("worktree", { reads: oneOf(["keep", "remove"]) }),
        flag("agents", { reads: oneOf(["stop"]) }),
        flag("terminals", { reads: oneOf(["close"]) }),
        toggle("discard-unsaved", { absent: false }),
      ],
    },
  },
  "profile-list": {
    kind: "declared",
    spelled: "profile list",
    help: [
      {
        text: `エージェントのプロファイルを、エージェントの選択と同じに: id、名前、種類、GUI か TUI か (種類で決まる: ${TUI_BY_KIND})、ここで始められるか (と、なぜ無理か)。その下にプランの残り (usage が最後に読んだ、窓ごとの割合とリセット) といまセッションを始められない理由、いまメンバーを動かせるか (と、なぜ無理か: bare、GUI なし、上限)、説明 (得手不得手)。リーダーの側は、始めるたびにこの 2 つでメンバーのプロファイルを選ぶ`,
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    class: "read",
    takes: {},
  },
  "agent-list": {
    kind: "declared",
    spelled: "agent list",
    help: [
      {
        text: `エージェントの一覧: id、名前、種類、状態 (とその長さ)、未読の項目、開いている依頼、コンテキスト、活動、メタデータ。--json は各エージェントの agent show の全体を state に持つ。${META_KEEPS}エージェントだけ残す`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "read",
    takes: {
      flags: [
        flag("workspace", { shown: "<w>" }),
        flag("meta", { shown: "KEY=VALUE", gathers: metaPairs }),
      ],
    },
  },
  "agent-show": {
    kind: "declared",
    spelled: "agent show",
    help: [
      {
        text: `1 体の詳細: 種類、プロファイル、モデル、ワークスペース、状態といつからか、番、最後の活動、開いている質問と${PERMISSION_ASKED}、未読の項目と cursor、コンテキストの使用量、プロンプトのキャッシュ、止まった・壊れた理由、管理下か、不変条件に対してどうか (タスクと、それかタスクが満たさない条項)。状態の全体は status <a>`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "transcript",
    takes: { positionals: [positional("agent", AGENT)] },
  },
  "agent-new": {
    kind: "declared",
    spelled: "agent new",
    help: [
      {
        form: [
          all(
            arg("workspace"),
            arg("profile"),
            oneWord(arg("managed"), arg("unmanaged")),
          ),
          turn(10),
          arg("name"),
          arg("prompt"),
          arg("meta"),
          turn(10),
          arg("task"),
          turn(10),
          arg("model"),
          arg("effort"),
          turn(10),
          maybe(arg("branch"), arg("worktree-name")),
        ],
        text: `エージェントを始め (Cmd+Q c)、--prompt があれば起動後に伝える (なければ待機)。${MANAGED_OR_NOT}。--unmanaged はマスター自身のターミナルからだけ: ${LEADERS_SIDE} からは管理下になり --unmanaged は断る。GUI か TUI かは選ばない: DevHub がプロファイルの種類で決め、GUI のある種類は GUI で始める (${TUI_BY_KIND})。リーダーの側では GUI のないプロファイル (custom) は断る (issue assign と DevHub の待ちの開始も同じ。agent resume は GUI で続ける)。--task は最初からそのタスクに付け、--managed を取る (--unmanaged --task は断る: タスクのエージェントは Orchestrator のもの)。${ONE_AGENT_PER_TASK}: 開いているエージェントがいれば断る (そのエージェントに頼むか、止めてから替える)。--profile はいつも指定する: リーダーの側 (agent new、issue assign) は、${PROFILE_CHOSEN_BY} (profile list) で毎回選ぶ。bare・GUI なし・いま上限のものは断り、指定なしも断って、いまメンバーを動かせるプロファイルを示す。${ISSUES_TASK_BY_ASSIGN} (issue assign <url> --task T … を使う: メンバーを付けて worktree を作る)。--name は必須。クローンのメインのチェックアウトを --workspace にすると、クローンの隣の --worktree-name のフォルダの --branch の worktree に置き換える (そこでは両方必須、ほかのワークスペースでは断る。DevHub は名前を決めない)。マスターはメインのチェックアウトにも両方を付けられる。${FOLDER_NOT_OPEN}: クローンのメインのチェックアウトなら同じく --branch と --worktree-name を取り (クローンではなく worktree を作って開く)、ほかのフォルダはワークスペースとして${NOT_TAKEN_TO}開いて、そこで始める。答えは何を開いたかを言う。フォルダの信頼はいつもどおり始めるときにマスターに聞く。モデルと effort は --profile のもの (profile list に出る) で始まり、--model と --effort を付けるとそれぞれ置き換わる (Claude と Codex のプロファイル。--model は Claude なら haiku・sonnet・opus・fable か完全な id、Codex なら完全なモデル名)。再起動・再開をまたいで残り、agent list に出る`,
      },
    ],
    for: ["leader", "member", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    starts: true,
    here: true,
    takes: {
      flags: NEW_AGENT,
    },
  },
  "agent-child": {
    kind: "declared",
    spelled: "agent child",
    help: [
      {
        form: [
          all(arg("text")),
          arg("name"),
          arg("profile"),
          arg("model"),
          arg("effort"),
          arg("resume"),
          arg("background"),
        ],
        text: `子エージェントを始めて、自分の作業の一部を頼む (${CHILD_IS_USED})。要るのは --text だけ: フォルダ・プロファイル・モデル・effort は自分と同じになり、${CHILD_ON_ANOTHER}。子は自分の会話の中に出て、番を終えてバックグラウンドの作業もなくなると閉じる。その最後の返答がこのコマンドの出力になる。${timeLength(MAX_AGENT_WAIT_SECONDS * 1000)}たっても終わらないか、待つのをやめたら、答えは終わりしだいメッセージで届く (--background は初めからそうする)。--resume は閉じた子の続き (答えの末尾に出る <session>)。子は会話の途中を知らないので、要ることは --text に書く。何体でも同時に頼めるが、同じファイルを同時に編集させない。子は子を始められない`,
      },
    ],
    for: ["leader", "member", "anyone"],
    by: AGENT_CALLERS,
    instead: "エージェントを始めるのは agent new です。",
    unasked: true,
    class: "act",
    starts: true,
    here: true,
    takes: {
      flags: [
        flag("text", {
          shown: "<t>",
          stdin: true,
          required: (synopsis: string) =>
            `${NEEDS_TASK_TEXT}: ${typed(synopsis)}`,
        }),
        flag("name", { shown: "<n>", reads: typedAgentName }),
        flag("profile", { shown: "<p>" }),
        ...RUNS_ON_FLAGS,
        flag("resume", { shown: "<session>" }),
        toggle("background"),
      ],
      text: true,
    },
  },
  "agent-manage": {
    kind: "declared",
    spelled: "agent manage",
    help: [
      {
        text: "エージェントを Orchestrator の管理下に置く (再起動・再開をまたいで残る。agent list、agent show、行に出る)。GUI エージェントだけ: ターミナルは断る",
      },
    ],
    for: ["help"],
    by: NOT_MEMBERS,
    class: "upkeep",
    takes: { positionals: [positional("agent", AGENT)] },
  },
  "agent-rename": {
    kind: "declared",
    spelled: "agent rename",
    help: [
      {
        form: [
          arg("agent"),
          all(once("name")),
          next(arg("agent"), all(arg("clear"))),
        ],
        text: `行のメニューの Rename...: Sidebar、ペーン、再開の一覧に出る名前 (--clear: ${BACK_TO_SHOWN_NAME})`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    cutsIn: true,
    onlySays: true,
    takes: {
      positionals: [
        positional("agent", AGENT),
        positional("name", { optional: true, many: true }),
      ],
      flags: [toggle("clear")],
    },
  },
  "agent-meta": {
    kind: "declared",
    spelled: "agent meta",
    help: [
      {
        form: [
          arg("agent"),
          next(arg("agent"), words("set"), all(arg("key"), once("value"))),
          next(arg("agent"), words("unset"), all(arg("key"))),
        ],
        text: `エージェント自身の KEY=VALUE のメタデータ (自分のものもほかのものも: role=reviewer、…。parent は${PARENT_IS})。再起動をまたいで残り、行のツールチップに出る。キーは英字 1 つに ${META_KEY_CHARACTERS} が ${String(META_KEY_LIMIT - 1)} 個まで、値は ${String(META_VALUE_LIMIT)} 文字までの 1 行`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    onlySays: true,
    takes: {
      positionals: [
        positional("agent", AGENT),
        positional("op", { optional: true }),
        positional("key", { optional: true }),
        positional("value", { optional: true, many: true }),
      ],
    },
  },
  // Of `agent meta`'s line, what only says them.
  "agent-meta-show": {
    kind: "line-of",
    spelled: "agent meta",
    help: { in: "agent meta <a>" },
    for: ["anyone"],
    by: EVERYONE,
    class: "transcript",
    lineOf: "agent-meta",
  },
  "agent-read": {
    kind: "declared",
    spelled: "agent read",
    help: [
      {
        form: [arg("agent"), arg("last"), arg("since"), arg("full")],
        text: `GUI エージェントの記録をテキストで。--since に渡す cursor を出す。長い項目は ${grouped(READ_ITEM_CHARS)} 文字で切り (ツールの出力は省く)、そう言って長さと全体を読む --entry を添える。--full は何も切らない (--json: 全文。それ以外は truncated と length)`,
      },
      {
        form: [arg("agent"), all(arg("entry"))],
        text: "1 つの項目の全体。cursor は動かさない (agent wait --any の未読は変わらない)",
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "transcript",
    takes: {
      positionals: [positional("agent", AGENT)],
      flags: [
        flag("last", { shown: "<n>", reads: count(1, 1000) }),
        flag("since", { shown: "<cursor>" }),
        flag("entry", { shown: "<id>" }),
        toggle("full"),
      ],
    },
  },
  "agent-send": {
    kind: "declared",
    spelled: "agent send",
    help: [
      {
        text: "エージェントに話す。忙しい間はコンポーザーと同じに並べる",
      },
    ],
    for: ["leader", "gate", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    inDirectTalk: "leader",
    cutsIn: true,
    onlySays: true,
    takes: {
      positionals: [positional("agent", AGENT)],
      flags: [
        flag("text", {
          shown: "<t>",
          stdin: true,
          required: TEXT_MISSING,
        }),
      ],
      text: true,
    },
  },
  "agent-interrupt": {
    kind: "declared",
    spelled: "agent interrupt",
    help: [
      {
        text: "エージェントのいまの番を止める",
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    cutsIn: true,
    takes: { positionals: [positional("agent", AGENT)] },
  },
  "agent-ask": {
    kind: "declared",
    spelled: "agent ask",
    help: [
      {
        text: `GUI エージェントの会話について横で聞く (コンポーザーの /btw と同じ)。相手の番を止めず、会話にも残さず、答えを出す (最長 ${timeLength(ASIDE_TIMEOUT_MS)})。ツールは使わせない (Codex は読むだけ)。リーダーは自分のメンバーに聞ける。ほかのエージェントには許可が要る (ask_agents)`,
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "transcript",
    held: true,
    takes: {
      positionals: [positional("agent", AGENT)],
      flags: [
        flag("text", {
          shown: "<q>",
          stdin: true,
          required: (synopsis: string) =>
            `${NEEDS_QUESTION}: ${typed(synopsis)}`,
        }),
      ],
      text: true,
    },
  },
  // Neither this nor `agent loop` is `unasked`: a goal keeps another Agent
  // working until it is met, a loop until it is stopped, and whether the
  // default carries them is the person's to decide.
  "agent-goal": {
    kind: "declared",
    spelled: "agent goal",
    help: [
      {
        form: [
          all(arg("agent"), arg("text")),
          arg("budget"),
          next(all(arg("agent"), once("action"))),
        ],
        text: "GUI エージェントの目標 (コンポーザーの /goal と同じ): 決めると達成までエージェントが自分で続ける。番の最中でもすぐ伝わる。--budget はトークンの上限、pause・resume・--budget は Claude Code の目標にはない",
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    class: "act",
    cutsIn: true,
    takes: {
      positionals: [
        positional("agent", { ...AGENT, optional: true }),
        positional("action", {
          values: GOAL_ACTIONS,
          optional: true,
          many: true,
        }),
      ],
      flags: [
        flag("text", { shown: "<t>", stdin: true }),
        flag("budget", {
          shown: "<n>",
          reads: count(1, Number.MAX_SAFE_INTEGER),
        }),
      ],
    },
  },
  "agent-loop": {
    kind: "declared",
    spelled: "agent loop",
    help: [
      {
        form: [
          arg("agent"),
          arg("every"),
          arg("times"),
          all(arg("text")),
          next(arg("agent"), all(once("action"))),
        ],
        text: `GUI エージェントの繰り返し (コンポーザーの /loop と同じ): 同じ指示を <d> (5m、2h、1d。${formatInterval(MIN_LOOP_INTERVAL_MS)} 以上) ごとに送る。番の最中なら終わってから、止まっていれば起こして送る。--every を省くと送られた側が毎回 next ${formatInterval(MIN_LOOP_INTERVAL_MS)}〜${formatInterval(MAX_AGENT_INTERVAL_MS)} で次を決める (初めは ${formatInterval(FIRST_AGENT_INTERVAL_MS)})。--times は送る回数で、--every 45m --times 1 なら 45 分後に 1 回だけ。<a> を省くと自分。1 つのエージェントに 1 つ`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    cutsIn: true,
    here: true,
    takes: {
      positionals: [
        positional("agent", { ...AGENT, optional: true }),
        positional("action", {
          brief: LOOP_ACTIONS.map((one) =>
            one === "next" ? "next <d>" : one,
          ).join("|"),
          optional: true,
          many: true,
        }),
      ],
      flags: [
        flag("text", { shown: "<t>", stdin: true }),
        flag("every", { shown: "<d>" }),
        flag("times", { shown: "<n>", reads: count(1, 1_000_000) }),
      ],
    },
  },
  "agent-requests": {
    kind: "declared",
    spelled: "agent requests",
    help: [
      {
        text: `エージェントが待っている質問と${PERMISSION_ASKED}を、id と番号つきの選択肢で`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    unasked: true,
    class: "transcript",
    takes: { positionals: [positional("agent", AGENT)] },
  },
  "agent-answer": {
    kind: "declared",
    spelled: "agent answer",
    help: [
      {
        form: [arg("agent"), arg("request"), arg("option"), as("text", "<t>")],
        text: `AskUserQuestion 型の質問に答える。${PERMISSION_ASKED}は、DevHub が上げたエスカレーションへのマスターの答えをリーダーが渡す (--option を 1 つ、理由を取る選択肢には --text)`,
      },
      {
        form: [
          arg("agent"),
          arg("request"),
          all(once("q")),
          arg("option"),
          as("text", "<t>"),
          turn(25),
          again(maybe(all(as("q", "<question> ...")))),
        ],
        text: `複数の質問のある依頼に 1 回で答える: --q で各質問を指し (agent requests の番号、id、見出し)、その選択肢 (質問ごとの番号。multi-select なら複数) と自分の言葉 (--text、Other を取るとき) を続ける。--q で指さない質問は、${PASSED_OVER}`,
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    cutsIn: true,
    gives: {
      what: "エージェントの質問にマスターとして答える",
      where: "そのエージェントの会話に出ている質問",
    },
    takes: {
      positionals: [positional("agent", AGENT), positional("request")],
      flags: [
        flag("q", { shown: "<question>", gathers: list }),
        flag("option", { shown: "<n>", gathers: list }),
        flag("text", { stdin: true }),
      ],
    },
  },
  "agent-forward": {
    kind: "declared",
    spelled: "agent forward",
    help: [
      {
        form: [arg("agent"), arg("request"), as("note", "<why>")],
        text: "リーダーが管理下のメンバーの質問を、そのタスクのエスカレーションとしてマスターに上げる (マスターにしか決められないことだけ)。答えはリーダーに戻り、リーダーが質問に答える",
      },
    ],
    for: ["leader", "anyone"],
    by: ["leader", "member"],
    unasked: true,
    instead:
      "マスターに聞くことは escalation new --task <タスク> … で上げてください。",
    class: "upkeep",
    takes: {
      positionals: [positional("agent", AGENT), positional("request")],
      flags: [flag("note", { shown: "<text>", stdin: true })],
    },
  },
  "agent-wait": {
    kind: "declared",
    spelled: "agent wait",
    help: [
      {
        form: [all(once("agents")), arg("until"), arg("timeout")],
        text: "エージェントが待機・誰か待ち・そのどちらか (既定: any) になったら戻る",
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    unasked: true,
    class: "transcript",
    takes: {
      positionals: [
        positional("agents", { brief: "<a>", optional: true, many: true }),
      ],
      flags: [
        flag("until", { reads: oneOf(AGENT_WAIT_UNTIL) }),
        flag("timeout", {
          shown: "<seconds>",
          reads: count(1, MAX_AGENT_WAIT_SECONDS),
        }),
        toggle("any"),
        toggle("all"),
        flag("workspace", { shown: "<w>" }),
      ],
    },
  },
  "agent-wait-many": {
    kind: "line-of",
    spelled: "agent wait --any",
    help: [
      {
        form: [
          all(arg("any")),
          arg("agents"),
          arg("workspace"),
          as("until", "..."),
          as("timeout", "..."),
        ],
        text: `GUI エージェントのどれかに知らせが出たらすぐ戻る: 未読の項目を持って待機しているか、まだ見ていない依頼がある。どれが、なぜかと、読み始める --since を出す。${NONE_NAMED}。未読は agent read (依頼なら agent requests) まで知らせのままなので、2 回の待ちの間のものも逃さない`,
      },
      {
        form: [
          all(arg("all")),
          arg("agents"),
          arg("workspace"),
          as("until", "..."),
          as("timeout", "..."),
        ],
        text: `すべて (${NONE_NAMED}) がその状態になったら戻る`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    unasked: true,
    class: "transcript",
    lineOf: "agent-wait",
  },
  "agent-stop": {
    kind: "declared",
    spelled: "agent stop",
    help: [
      {
        text: "行と同じに閉じる。自分が始めたエージェント (リーダーなら管理下のもの) は聞かずに閉じ、ほかはそのペーンの pane close と同じくマスターに確かめてから閉じる。ほかのエージェントへの agent restart・manage・interrupt・goal・loop・answer、task bind、それがいるワークスペースの workspace close も同じ (agent send は聞かない)。忙しいエージェントの番も止まり、ターミナルはエディタに移る",
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    cutsIn: true,
    takes: { positionals: [positional("agent", AGENT)] },
  },
  "agent-restart": {
    kind: "declared",
    spelled: "agent restart",
    help: [
      {
        text: `行のメニューと同じにセッションを再起動する (エージェントは自分を閉じたり再起動したりできない)。--profile なしは同じプロファイルのまま。--profile は${SAME_CLI_ONLY} (profile list): 同じセッションを <p> で続け、エージェントとペーンは残る。${switchedTo("<p>")}。答えは会話を引き継いだか (引き継げない CLI ではそう言う) とモデルと effort を言う。忙しければ agent stop と同じく番も止まる。別の CLI のプロファイルは断る (それは新しいエージェント)。止めたタスクのエージェントは <p> と <p> のモデルで再開する (agent resume)`,
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    class: "act",
    cutsIn: true,
    takes: {
      positionals: [positional("agent", AGENT)],
      flags: [flag("profile", { shown: "<p>" })],
    },
  },
  "session-list": {
    kind: "declared",
    spelled: "session list",
    help: [
      {
        form: [
          maybe(either(arg("workspace"), arg("all"))),
          arg("profile"),
          turn(9),
          arg("limit"),
          arg("meta"),
        ],
        text: `再開できる以前の Claude/Codex のセッションを、エージェントの選択と同じに: id、プロファイル、いつ、題かエージェント名、ブランチか worktree、再開するフォルダとそれを開いているワークスペース、いま動かしているエージェント、動かしたエージェントのメタデータ (停止・終了後も残る) (既定: 自分のワークスペース、${String(DEFAULT_SESSIONS_LIMIT)} 件)。${FOLDER_NOT_OPEN} (下の <w>)。--all: このマシンのすべてのフォルダのものを新しい順に (各 CLI の最新 ${String(SESSIONS_READ)} 件を読む)。${META_KEEPS}セッションだけ残す`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "transcript",
    here: true,
    takes: {
      flags: [
        flag("workspace", { shown: "<w>" }),
        toggle("all"),
        flag("limit", {
          shown: "<n>",
          reads: count(1, MAX_SESSIONS_LIMIT),
          absent: DEFAULT_SESSIONS_LIMIT,
        }),
        flag("profile", { shown: "<p>" }),
        flag("meta", { shown: "KEY=VALUE", gathers: metaPairs }),
      ],
    },
  },
  "session-meta": {
    kind: "declared",
    spelled: "session meta",
    help: [
      {
        form: [
          arg("session"),
          arg("workspace"),
          arg("profile"),
          turn(13),
          words("[set <key> <value> | unset <key>]"),
        ],
        text: `止まったセッションのメタデータ (agent meta と同じキーと値)。エージェントが動かしているセッションは、そのエージェントのもの。最近変えた ${String(SESSION_META_LIMIT)} セッションまで、それぞれ ${String(SESSION_META_MAX_AGE_DAYS)} 日残る`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    onlySays: true,
    takes: {
      positionals: [positional("session")],
      flags: [
        flag("workspace", { shown: "<w>" }),
        flag("profile", { shown: "<p>" }),
      ],
    },
  },
  "agent-resume": {
    kind: "declared",
    spelled: "agent resume",
    help: [
      {
        form: [
          arg("session"),
          arg("workspace"),
          arg("profile"),
          turn(13),
          arg("name"),
          arg("prompt"),
          arg("model"),
          arg("effort"),
          next(
            as("session", "%<t>|<agent>"),
            arg("profile"),
            arg("prompt"),
            arg("model"),
            arg("effort"),
            turn(13),
            as("workspace", "<clone>"),
          ),
        ],
        text: `タスク (%12) に付いた最新のエージェント、またはタスクの止まったエージェントを id か名前で、最新のセッション・そのフォルダ (SSH ホストでも)・名前・メタデータ・管理のまま戻し、またタスクに付ける。--prompt は最初のメッセージ。--profile: 動いていたものではなくそのプロファイルで、そのプロファイルのモデルと effort (その引数、なければ既定) で続ける (--model、--effort で置き換えられる)。セッションが動いていたものは引き継がず、答えがそう言う (知らない名前と、セッションと別の CLI (Claude <-> Codex) は断る)。作業したエージェントがない・セッションを再開できないときは、そう言って断る (そのときは新しいエージェントを始める)。いま開いているものは再開しない: agent restart --profile でその場でプロファイルを切り替え、モデルを替えるなら先に agent stop。開いているが壊れているもの (CLI が終わった、停止に失敗した) は止めてセッションを始め直す。CLI がセッションを持っているかは id で聞く。フォルダがなければ、DevHub が見つけたクローン (か --workspace のもの) から worktree を作り直す。セッションの形: そのセッションを新しい GUI エージェントで続ける (選択と同じ)。開く場所はセッションのもの: そのフォルダか worktree (開くか、チェックアウトし直す)。開いていないフォルダは${NOT_TAKEN_TO}ワークスペースとして開く。--workspace は探す場所: ワークスペースか、${UNOPENED} (既定: 自分のもの、次に session list --all と同じにすべてのフォルダのもの。設定ではなく、どこで動いているかで決まる)。そこになくフォルダもないセッションはどこでも探し、そのクローンから worktree を作り直す。取れるフォルダが複数あれば何も開かずに並べるので、--workspace <path> を付ける。--profile が要るのは、セッションの CLI を動かすプロファイルが 2 つあるときだけ。いつも GUI で続ける。新しいエージェントはセッションのメタデータと付けた名前を取り戻す (--name: その名前)。どちらの形も、--profile がなければセッションのモデルで続ける。--model: そのモデルで (安いものが失敗したら強いものへ)`,
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    cutsIn: true,
    starts: true,
    here: true,
    takes: {
      positionals: [
        positional("session", {
          brief: "<session>",
          shown: "<session|agent|subject>",
        }),
      ],
      flags: [
        flag("workspace", { shown: "<w>" }),
        flag("profile", { shown: "<p>" }),
        flag("name", { shown: "<n>", reads: typedAgentName }),
        flag("prompt", { shown: "<text>", stdin: true }),
        ...RUNS_ON_FLAGS,
      ],
    },
  },
  "group-ask": {
    kind: "declared",
    spelled: "group ask",
    help: [
      {
        text: "自分のグループの番の間に、発言をこのメンバーたちに渡す: 自分の番が終わったあと、名指した順に、この回の予算が続く限り話す (越えればマスターのために保留)。すぐ答える: 並べた (と残りの予算)、もう予定にある、保留。読まれるのは自分の番の最後の文で、コマンドは文を取らない。発言に @handle と書いても同じ。自分のグループの番の外、自分自身、メンバーでない handle は断る",
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    onlySays: true,
    takes: {
      positionals: [positional("handles", { shown: "<handle>", many: true })],
      wants: (synopsis: string) => `<handle> を付けてください: ${synopsis}`,
    },
  },
  "group-show": {
    kind: "declared",
    spelled: "group show",
    help: [
      {
        text: "ワークスペースのグループ (既定: 自分のもの): メンバーと handle、いま答える者、予定の者、保留の指名、残りの予算、記録 (--json: すべて)",
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "read",
    takes: { positionals: [positional("workspace", { ...W, optional: true })] },
  },
  "issue-actions": {
    kind: "declared",
    spelled: "issue actions",
    help: [
      {
        text: "Assign Issue が出す Issue のアクション: id、ラベル、文面",
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: {},
  },
  "issue-assign": {
    kind: "declared",
    spelled: "issue assign",
    help: [
      {
        form: [
          arg("url"),
          oneWord(as("branch", "<name>"), arg("root")),
          arg("worktree"),
          arg("worktree-name"),
          turn(13),
          all(arg("profile"), arg("action")),
          turn(13),
          oneWord(arg("managed"), arg("unmanaged")),
          arg("repo"),
          arg("workspace"),
          turn(13),
          arg("name"),
          arg("prompt"),
          arg("meta"),
          turn(13),
          arg("task"),
          arg("offline"),
          arg("model"),
          arg("effort"),
          turn(13),
          words("([] 以外は必須)"),
          next(
            arg("url"),
            oneWord(as("branch", "<name>"), arg("root")),
            all(arg("editor-only")),
            turn(13),
            arg("repo"),
            arg("workspace"),
            arg("offline"),
          ),
        ],
        text: `Issue か pull request を新しいエージェントに渡す (${defaultKeysSaid("open_issue_picker")}): コードのリポジトリのクローンで、--branch の worktree で (なければ作る。pull request ならそのブランチ。--worktree と書いても同じ)、または --root でクローンそのもので (${ROOT_BRANCH})。コードのリポジトリは --repo (${REPOSITORY_URL_FORM})、なければ --task の (か自分のタスクの) ワークスペースのリポジトリ、なければ Issue のもの。クローンは、ワークスペースとしてもう開いているもの (このマシンでも SSH ホストでも)。開いていなければこのマシンのもの、なければ SSH ホストのもの。複数またはなしなら、各クローンとそれを開いているワークスペースを示して断る。--workspace <w> は使うクローンの開いているワークスペースを指す (どのマシンでも。コードのリポジトリのものであること)。--action は必須: issue actions のどれか (${DEFAULT_ACTION_ID}: Issue を読んで実装する) で、${ACTION_SENT} (レビューのシートなし)。${NO_ACTION} は何も伝えない。--managed / --unmanaged、--model、--effort は agent new と同じ。--worktree-name は worktree を${BESIDE_THE_CLONE}く (なければ Issue から <repo>_<N>)。管理下の開始には --branch、--worktree-name (worktree のとき)、--name、--task が必須。--task は項目のタスク: その Issue (task new --issue) か、その Issue の pull request のもの。管理下でない開始は DevHub の表示名を使える。エージェントの meta issue=<URL> が項目を指す。コードのリポジトリが Issue と別 (トラッカーの Issue) なら、PR はコードのリポジトリに置き owner/repo#n で参照するようエージェントに伝える。--editor-only はエディタを開くだけでエージェントを始めない。--name は最初からエージェントの名前を付ける (agent new --name と同じ。既定: DevHub の表示名)。--branch なら、ブランチを探したり始めたりする前に一度 origin を fetch する。fetch に失敗すると git の理由で止まる。--offline ならこのマシンのものを使い、答えでそう言う`,
      },
    ],
    for: ["leader", "member", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    starts: true,
    takes: {
      positionals: [positional("url")],
      flags: [
        ...NEW_AGENT,
        toggle("root"),
        toggle("worktree"),
        flag("repo", { shown: "<github-url>" }),
        flag("action", { shown: `<id>|${NO_ACTION}` }),
        toggle("editor-only"),
        toggle("offline"),
      ],
    },
  },
  ...BROWSER_VERB_CARDS,
  pane: {
    kind: "declared",
    spelled: "pane",
    help: { in: "pane split" },
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    held: true,
    takes: { own: true },
  },
  "pane-read": {
    kind: "line-of",
    spelled: "pane list",
    help: { in: "pane list" },
    for: ["anyone"],
    by: EVERYONE,
    class: "read",
    held: true,
    lineOf: "pane",
  },
  term: {
    kind: "declared",
    spelled: "term",
    help: { in: "term type" },
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    held: true,
    takes: { own: true },
  },
  "term-read": {
    kind: "line-of",
    spelled: "term capture",
    help: { in: "term capture" },
    for: ["anyone"],
    by: EVERYONE,
    class: "read",
    held: true,
    lineOf: "term",
  },
  usage: {
    kind: "declared",
    spelled: "usage",
    help: [
      {
        form: [arg("json")],
        text: "各 CLI のプランの上限を Sidebar と同じに: 窓 (5-hour、7-day、…) ごとの使用率とリセットの時刻、またはプランの上限なし。DevHub が最後に読んだ時刻と、それ以降読めなかった理由。自分では読まず、分かっている最新のものとその古さを出す (--json: 決まったスキーマ、分からないものは null)",
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    class: "read",
    takes: {
      flags: [
        flag("by", { values: TOKEN_GROUPINGS }),
        flag("since", { shown: "<when>" }),
        flag("until", { shown: "<when>" }),
        flag("cache", { values: TOKEN_VIEWS }),
        toggle("tokens"),
        toggle("json"),
      ],
    },
  },
  "usage-tokens": {
    kind: "line-of",
    spelled: "usage --by",
    help: [
      {
        form: [
          either(arg("by"), arg("tokens")),
          arg("since"),
          turn(6),
          arg("until"),
          arg("cache"),
          arg("json"),
        ],
        text: `誰がどれだけトークンを使ったかを、エージェントの記録から (サブエージェントはそのエージェントに含め、各リクエストは 1 回): 入力、キャッシュ読み、キャッシュ書き、出力、合計 (raw)、または価格で重み付けした入力、ヒット率、API の定価での推定費用 (プランはこの額では課金されない) (weighted)。--by がなければエージェント別で、--tokens はそれだけを頼む。--since: window (Claude の ${timeLength(FIVE_HOUR_MINUTES * 60_000)}の窓、既定)、today、week (週の窓)、7d、90m/12h/3d、または date[Thh:mm]。--json: 報告の全体`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "transcript",
    onlySays: true,
    lineOf: "usage",
  },
  "secrets-set": {
    kind: "declared",
    spelled: "secrets set",
    help: [
      {
        text: `パイプで渡したシークレット (API キー) を DevHub の保存先に、参照 ${DEVHUB_FORM} で保存する: ${STORE_KEPT_IN}。読むのは標準入力だけでコマンドラインからは読まず、表示もしない: devhub --tell secrets set ${DEFAULT_API_KEY} < key.txt`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    takes: { positionals: [positional("ref", REF)] },
  },
  "secrets-list": {
    kind: "declared",
    spelled: "secrets list",
    help: [
      {
        text: "保存先にある参照 (値は出さない)。名前空間を付ければその中だけ",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "read",
    takes: {
      positionals: [
        positional("namespace", { optional: true, reads: secretNamespace }),
      ],
    },
  },
  "secrets-refs": {
    kind: "declared",
    spelled: "secrets refs",
    help: [
      {
        text: "設定が名指すシークレットの参照と、それを書いた設定の場所 (値は読まない)",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "read",
    takes: {},
  },
  "secrets-logins-add": {
    kind: "declared",
    spelled: "secrets logins add",
    help: [
      {
        form: [
          arg("ref"),
          all(once("origin")),
          maybe(once("origin", "…")),
          all(arg("user")),
          turn(6),
          arg("hint"),
        ],
        text: `ブラウザのログイン情報を 1 つ登録する: パスワードはパイプで渡したものを <reference> (${devhubSource(LOGINS_NAMESPACE)}/<名前> など) に保存し、オリジン・ユーザー ID・ヒント (エージェントが ID を選ぶ手がかり。秘密ではない) を記録する。エージェントはヒントと ID だけを見て、パスワードは DevHub が欄に入れる`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    takes: {
      positionals: [positional("ref", REF)],
      flags: [
        flag("origin", { gathers: list }),
        flag("user", { shown: "<id>" }),
        flag("hint", { shown: "<text>", gathers: list }),
      ],
    },
  },
  "secrets-logins-edit": {
    kind: "declared",
    spelled: "secrets logins edit",
    help: [
      {
        form: [
          arg("ref"),
          as("origin", "…"),
          arg("user"),
          as("hint", "…"),
          turn(6),
          arg("no-hints"),
          arg("password"),
        ],
        text: "登録を変える: 付けたものだけを置き換える。--password はパイプで渡した新しいパスワードを保存する",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    takes: {
      positionals: [positional("ref", REF)],
      flags: [
        flag("origin", { gathers: list }),
        flag("user", { shown: "<id>" }),
        flag("hint", { shown: "<text>", gathers: list }),
        toggle("no-hints"),
        toggle("password"),
      ],
    },
  },
  "secrets-logins-remove": {
    kind: "declared",
    spelled: "secrets logins remove",
    help: [
      {
        text: "登録とそのパスワードを消す",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    takes: { positionals: [positional("ref", REF)] },
  },
  "secrets-logins-list": {
    kind: "declared",
    spelled: "secrets logins list",
    help: [
      {
        text: "登録の一覧: 参照、オリジン、ユーザー ID、ヒント (パスワードは出さない)。--origin でそのページに合うものだけ",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "read",
    takes: { flags: [flag("origin")] },
  },
  "secrets-exec": {
    kind: "declared",
    spelled: "secrets exec",
    help: [
      {
        form: [
          arg("env"),
          arg("stdin"),
          turn(6),
          words("--"),
          all(arg("argv")),
        ],
        text: `プログラムを、[secrets] for_agents のシークレットを環境変数 (--env) か標準入力 (--stdin) に入れて実行し、標準出力と標準エラーをマスクして返す。シークレットはコマンドラインには入れない (引数に参照を書いても展開しない)。実行のたびにマスターが承認する (Touch ID か DevHub のウインドウのボタン)。エージェントには「コマンドと SSH にシークレットを渡す」の許可が要る。TTY なしで、devhub を実行したディレクトリで動く。${EXEC_EXAMPLE}`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    held: true,
    takes: {
      positionals: [
        positional("argv", {
          brief: "<program> [<arg>...]",
          optional: true,
          many: true,
        }),
      ],
      flags: [
        flag("env", { shown: "<VAR>=<reference>", gathers: list }),
        flag("stdin", { shown: "<reference>" }),
      ],
    },
  },
  "secrets-askpass": {
    kind: "declared",
    spelled: "secrets askpass",
    help: [
      {
        form: [words("[--]"), all(once("prompt"))],
        text: `ssh の SSH_ASKPASS: ssh が聞いたパスワード (ログイン情報のオリジン ${SSH_ORIGIN} とユーザーで探す) を、尋ねてきたプログラムの標準出力に答える (読むのは ssh)。OpenSSH のパスワードの問いだけに答え、鍵のパスフレーズの問い (パスフレーズのある [[ssh.keys]] の鍵は DevHub のエージェントが持って署名する)、ホスト鍵の問い、ほかの問いは断る。${SSH_IS_SET_UP} (SSH_ASKPASS、SSH_ASKPASS_REQUIRE=force、SSH_AUTH_SOCK) で、自分で実行するものではない。エージェントには「コマンドと SSH にシークレットを渡す」の許可と、そのたびのマスターの承認が要る (${PASSWORD_NOT_KEPT})`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    held: true,
    takes: {
      positionals: [positional("prompt", { optional: true, many: true })],
    },
  },
  "secrets-approve": {
    kind: "declared",
    spelled: "secrets approve",
    help: [
      {
        form: [maybe(arg("request"), maybe(arg("user")))],
        text: `エージェントのログイン情報の入力やシークレットを渡すコマンドの実行を、ターミナルから承認する (${THEN_TOUCH_ID}。Touch ID のない環境では断られ、ウインドウのボタンで答える)。<request> なしなら待っているものの一覧`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    gives: {
      what: "シークレットを使うことを承認する",
      where: ON_A_QUESTION,
    },
    takes: {
      positionals: [positional("request", { optional: true })],
      flags: [flag("user", { shown: "<id>" })],
    },
  },
  // Of `secrets approve`'s line, what only says what waits.
  "secrets-approve-waiting": {
    kind: "line-of",
    spelled: "secrets approve",
    help: { in: "secrets approve" },
    for: ["help"],
    by: ["person"],
    class: "read",
    lineOf: "secrets-approve",
  },
  "secrets-log": {
    kind: "declared",
    spelled: "secrets log",
    help: [
      {
        text: "ログイン情報とシークレットの入力、シークレットを渡したコマンドの記録 (誰が、どのページやディレクトリで、どの項目を、承認の仕方、断った理由。値は出さない)",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "read",
    takes: {},
  },
  "secrets-migrate": {
    kind: "declared",
    spelled: "secrets migrate",
    help: [
      {
        text: `参照より前の形を移す: 保存先の項目 devhub.<名前> を ${DEFAULT_REF_FORM} に、設定の api_key_secret、api_keys のラベル、プロファイルの secrets、拡張機能のシークレットを参照に書き換える。何度実行しても同じ`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    takes: {},
  },
  "agent-access": {
    kind: "declared",
    spelled: "agent-access",
    help: [
      {
        form: [arg("agent"), arg("settings"), again(maybe(all(once("set"))))],
        text: `マスターだけ: そのエージェントに許可していること (設定の [browser]、[secrets]、[ssh]、[agents] の agent_access の今の値。どれも既定はなし。<grant>=on|off で変えたもの${ITS_OWN_WINS}。--settings はそれをすべて設定に戻す)。<grant> は ${AGENT_GRANT_LIST.map((one) => `${one.grant} (${one.label})`).join("、")}。full_session か private がなければブラウザを使えない。語なしならいまの値を言う`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    gives: {
      what: "エージェントに許可を与える",
      where: `そのエージェントのペーンを選んだときの、ステータスバー右の${AGENT_GRANTS_ITEM}`,
      anyone: fromAnywhere("許可を外す (<grant>=off だけを付ける) の"),
    },
    takes: {
      positionals: [
        positional("agent", { brief: "<agent>" }),
        positional("set", {
          brief: "<grant>=on|off",
          optional: true,
          many: true,
          reads: grantWord,
          absent: [],
        }),
      ],
      flags: [toggle("settings")],
      wants: `agent-access には <agent> を付けてください: 許可を見る・変えるエージェント ${AGENT_NAMED}。`,
    },
  },
  // Of `agent-access`'s line, what only says the grants, and what only takes
  // some away: neither gives anything.
  "agent-access-show": {
    kind: "line-of",
    spelled: "agent-access",
    help: { in: "agent-access" },
    for: ["help"],
    by: ["person"],
    class: "read",
    lineOf: "agent-access",
  },
  "agent-access-take": {
    kind: "line-of",
    spelled: "agent-access",
    help: { in: "agent-access" },
    for: ["help"],
    by: ["person"],
    class: "act",
    lineOf: "agent-access",
  },
  "secrets-delete": {
    kind: "declared",
    spelled: "secrets delete",
    help: [{ text: "保存先から 1 つ消す" }],
    for: ["help"],
    by: ["person"],
    class: "act",
    takes: { positionals: [positional("ref", REF)] },
  },
  "extensions-list": {
    kind: "declared",
    spelled: "extensions list",
    help: [
      {
        text: "インストールした拡張機能: バージョン、状態、有効か、問題",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "read",
    takes: {},
  },
  "extensions-update": {
    kind: "declared",
    spelled: "extensions update",
    help: [
      {
        text: "list と同じで、それぞれ新しいバージョンがあるかも確かめる",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    takes: {},
  },
  "extensions-forget": {
    kind: "declared",
    spelled: "extensions forget",
    help: [
      {
        text: `マスターだけ: 拡張機能の承認と固定した中身を捨てる (${ASKED_AT_NEXT_INSTALL})`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    takes: {
      positionals: [
        positional("repository", { shown: "<owner/repo>", reads: ownerRepo }),
      ],
    },
  },
  "command-list": {
    kind: "declared",
    spelled: "command list",
    help: [{ text: "コマンドラインのコマンドの一覧" }],
    for: ["anyone"],
    by: EVERYONE,
    class: "read",
    takes: {},
  },
  run: {
    kind: "declared",
    spelled: "run",
    help: [
      {
        text: `その 1 つをコマンドラインと同じに実行する — ウインドウで何も動かさないもの (${RUN_FROM_TELL.join("、")}) だけ。何かを聞く・どこかへ移るものは、代わりに使う --tell のコマンドを示して断る`,
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    takes: { positionals: [positional("command", { shown: "<command-id>" })] },
  },
  focus: {
    kind: "declared",
    spelled: "focus",
    help: [
      {
        text: "DevHub でそれを選ぶ (orchestrator: Orchestrator の画面)",
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    class: "act",
    onlySays: true,
    takes: {
      positionals: [
        positional("target", {
          brief: "<agent|workspace|orchestrator>",
          shown: "<agent|workspace>",
        }),
      ],
    },
  },
  "debug-keys": {
    kind: "declared",
    spelled: "debug keys",
    help: [
      {
        text: "最近入力したキーと、それぞれの行き先 (ページ、pty ホスト、ターミナルの返答、main) — キーがターミナルに届かなくなったら実行する。キーは名前で記録し、文は残さない",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "read",
    takes: {},
  },
  perf: {
    kind: "declared",
    spelled: "perf",
    help: [
      {
        text: "最近の遅いクリックとキー、入力から次の描画までと、時間の行き先 (待ち、ハンドラ、描画、長いフレーム、main への依頼、main の遅れ) — DevHub が遅いと感じたらすぐ実行する",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "read",
    takes: {},
  },
  "debug-cpu-profile": {
    kind: "declared",
    spelled: "debug cpu-profile",
    help: [
      {
        text: `main の CPU を seconds 秒 (${String(CPU_PROFILE_DEFAULT_SECONDS)}。1-${String(CPU_PROFILE_MAX_SECONDS)}) 記録し、.cpuprofile のパス (ログのフォルダ。マシンの外には出ない) を出す — DevHub が遅い間に実行して送る`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "act",
    takes: {
      positionals: [
        positional("seconds", { brief: "seconds", optional: true }),
      ],
    },
  },
  notify: {
    kind: "declared",
    spelled: "notify",
    help: [{ text: "DevHub に通知を出す" }],
    for: ["anyone"],
    by: EVERYONE,
    class: "act",
    onlySays: true,
    takes: {
      flags: [
        flag("text", {
          shown: "<t>",
          stdin: true,
          required: TEXT_MISSING,
        }),
      ],
      text: true,
    },
  },
  link: {
    kind: "declared",
    spelled: "link",
    help: [
      {
        form: [either(...LINK_FORMS)],
        text: "それへの正規の devhub: リンクを出す (確かめる: 開いていること)。エスカレーションの --link や、本文やチャットの答えの Markdown のリンク [text](devhub:...) に使う。DevHub はそこへ移るチップとして描く",
      },
    ],
    for: ["leader", "member"],
    by: EVERYONE,
    unasked: "link agent",
    class: "read",
    takes: {
      positionals: [
        positional("kind", { optional: true }),
        positional("target", { optional: true }),
      ],
    },
  },
  board: {
    kind: "declared",
    spelled: "board",
    help: [
      {
        text: `ボードをデータで: 開いているタスクを状態ごとに (${OPEN_STATES_WORDS}。1 つもない状態は出さず、完了したものはすぐ外れる)、計画のゲートと実行の待ち行列、モード、fork、いま成り立つ状態 (--json の needsAction: 対象とその条項)。編集する計画は --json task plan`,
      },
    ],
    for: ["member", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: {},
  },
  status: {
    kind: "declared",
    spelled: "status",
    help: [
      {
        text: "1 つの対象の状態の全体を 1 回で: タスク (%12) — 状態、リンク (DevHub が読んだとおり: 状態、PR、レビュー、チェック)、エージェントとそれぞれの状態、質問。項目 (URL か owner/repo#N) — 状態、自分に割り当てられ対象に入っているか、レーン、pull request、リンクしているタスク。エージェント (id、先頭、名前) — そのタスクと満たさない条項",
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: { positionals: [positional("ref", { shown: "<task|item|agent>" })] },
  },
  "task-new": {
    kind: "declared",
    spelled: "task new",
    help: [
      {
        form: [
          all(arg("title")),
          arg("issue"),
          turn(9),
          arg("after"),
          arg("before"),
          arg("deadline"),
          turn(9),
          arg("estimate"),
          arg("scope"),
          turn(9),
          maybe(
            either(
              arg("priority"),
              arg("priority-before"),
              arg("priority-after"),
            ),
          ),
          turn(9),
          arg("ephemeral"),
        ],
        text: `タスク: 1 つの作業で、計画のノード。--issue: それを決める Issue で、いま渡すか、渡さないか (なし: ${BEFORE_ITS_ISSUE}で、カードもない)。--after: これらを待つ ${NODE_EXAMPLE}。--before: これらがこれを待つ。状態は導かれ、設定しない (task plan で見る)。--deadline: 本当の、はっきりした期限 (マスターか Issue のもの) だけ。仮の期限は付けない。既定はなし。前のタスクには最遅完了が付く。--estimate: S、M (既定)、L — ${ESTIMATE_SIZES} (${UNIT_WORDS})。--scope: 変えるパスや領域。順序のない 2 つのタスクが同じパスなら断るので、辺で順序を付ける。マージ衝突の修正は 2 つの間の普通のタスク (--after A --before B) で、エージェントが受け持つ。循環は断る。--priority…: 優先度 (task priority を参照)。なしなら開いているタスクの最下位。--ephemeral: マスターのタイマーの配信を扱っている間だけ (その fork か、タイマーを受けた番のメインのリーダー) — ボードに出ず、ワークフローなし、task done ですぐ閉じる。リーダーの番が作ったタスクは、そのパスが終わるまでその番のもの (確認中で、放置にならない): そのパスで担当を付ける (agent new --task / task bind)`,
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: "task",
    class: "act",
    onlySays: true,
    takes: {
      flags: [
        flag("title", { shown: "<t>" }),
        flag("issue", { shown: "<url>", reads: checkIssueUrl }),
        flag("after", { shown: "<node>,...", gathers: typedNodes }),
        flag("before", { shown: "<node>,...", gathers: typedNodes }),
        flag("deadline", { shown: "<datetime>", reads: isoTime }),
        flag("estimate", { values: ESTIMATES, reads: checkEstimate }),
        flag("scope", { shown: "<path>", gathers: list }),
        flag("priority", { shown: "<v>", reads: priorityValue }),
        flag("priority-before", { shown: "<t>", reads: typedTask }),
        flag("priority-after", { shown: "<t>", reads: typedTask }),
        toggle("ephemeral"),
        flag("link", { unsaid: "gone" }),
      ],
    },
  },
  "task-edit": {
    kind: "declared",
    spelled: "task edit",
    help: [
      {
        form: [
          arg("id"),
          arg("title"),
          arg("estimate"),
          arg("scope"),
          turn(14),
          arg("no-scope"),
        ],
        text: "題、見積もり、スコープを変える",
      },
    ],
    for: ["leader", "member"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    onlySays: true,
    takes: {
      positionals: [positional("id", TASK)],
      flags: [
        flag("title", { shown: "<t>" }),
        flag("estimate", { values: ESTIMATES, reads: checkEstimate }),
        flag("scope", { shown: "<path>", gathers: list }),
        toggle("no-scope"),
      ],
    },
  },
  "task-deadline": {
    kind: "declared",
    spelled: "task deadline",
    help: [
      {
        form: [arg("id"), either(arg("at"), arg("clear"))],
        text: "タスク自身の期限: 残りの作業の割合と残りの時間の割合をいま固め、計算した時点で遅れを促し、過ぎた期限はマスターに聞く",
      },
    ],
    for: ["leader"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    onlySays: true,
    takes: {
      positionals: [
        positional("id", TASK),
        positional("at", {
          shown: "<datetime>",
          optional: true,
          reads: isoTime,
        }),
      ],
      flags: [toggle("clear")],
      wants:
        "task deadline には <task> <datetime> か <task> --clear を付けてください。",
    },
  },
  "task-after": {
    kind: "declared",
    spelled: "task after",
    help: [
      {
        form: [
          either(
            all(arg("id"), arg("refs"), maybe(arg("remove"))),
            lineOf("task-before"),
          ),
        ],
        text: "辺: <t> を各ノードの後に (after)、または各ノードを <t> の後に (before)。循環は断る",
      },
    ],
    for: ["leader"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    onlySays: true,
    takes: {
      ...EDGES,
      wants: `task after には ${EDGE_FORM} を付けてください: タスクが各ノード ${NODE_EXAMPLE} の後に来ます。`,
    },
  },
  "task-before": {
    kind: "declared",
    spelled: "task before",
    help: { in: "task after" },
    for: ["leader"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    onlySays: true,
    takes: {
      ...EDGES,
      wants: `task before には ${EDGE_FORM} を付けてください: 各ノードがタスクの後に来ます。`,
    },
  },
  "task-deps-set": {
    kind: "declared",
    spelled: "task deps set",
    help: [
      {
        text: "並べたタスクの依存を 1 つの変更で置き換える。ゲートはそのまま",
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    onlySays: true,
    takes: {
      positionals: [
        positional("sets", { brief: "<t>=[<t2>,...]...", many: true }),
      ],
      wants:
        "task deps set には <task>=[<task>,...] を 1 つ以上付けてください (12=7,9 や %12=7。12= は 12 の前のタスクをすべて外します)。",
    },
  },
  "task-priority": {
    kind: "declared",
    spelled: "task priority",
    help: [
      {
        form: [words("set"), all(arg("order"))],
        text: `${EVERY_OPEN_TASK}を優先度の高い順に。全体の順を 1 つの変更で更新する。誰も付いていない動かせるタスクはこの順で待ち、同時に動くのは [orchestrator] max_running まで (saving と off は ${String(SAVING_MAX_RUNNING)})。マスターの答え待ちのタスクは枠を使わない。空き枠を越えたタスクへの agent new / issue assign / agent resume %<t> は断らず、開始を取っておき、枠が空いてそのタスクの番になったら DevHub が指定どおり行う。そこからタスクは処理中 (枠が空いているときと同じ)。タスクごとに 1 つで、新しい開始が置き換える`,
      },
    ],
    for: ["leader", "anyone"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    onlySays: true,
    takes: {
      positionals: [
        positional("order", {
          brief: "<t> <t2> ...",
          optional: true,
          many: true,
          reads: typedTask,
        }),
      ],
    },
  },
  "task-plan": {
    kind: "declared",
    spelled: "task plan",
    help: [
      {
        text: `計画をテキストで: 実行枠 n/m · 枠待ちの起動 k · 配信待ち j と実行の待ち行列、DAG の木ごとに各タスクの状態 (${OPEN_STATES_WORDS})、ゲート (◇) と満たす者、期限とその危うさ (--all: 完了も)。--json (サブコマンドの前): タスクの state (状態)、plan (after、before、deadline、risk)、agents、開いている質問。run (running、accepted、limit、checks、order)。ゲート`,
      },
    ],
    for: ["leader", "gate"],
    by: EVERYONE,
    unasked: "task",
    class: "read",
    takes: {},
  },
  "task-gate-new": {
    kind: "declared",
    spelled: "task gate new",
    help: [
      {
        form: [
          all(arg("before")),
          arg("after"),
          all(arg("until")),
          turn(14),
          as("by", "<who>"),
          all(arg("expect")),
          as("note", "<text>"),
        ],
        text: `ゲート: 後の作業が待つもの。次のどれか: time:<datetime>、external:'<what>' (満たす者だけが言える)、changed:<owner/repo#N|URL> (タスク自身のカードの外の Issue か pull request の変化: 状態、コメント、レビュー、スレッド、ラベル、担当者、push、レーン)。もう閉じた・マージした項目ならすぐ満たされる。cmd:、checks-*:、lane-left: はもうない (断る)。足せるのは、${GATEABLE}の前だけ。止まっていないタスクのゲートと、cmd:/checks-*:/lane-left: や --by のループのゲートは DevHub が外す (記録して通知する)。自分やメンバーがする変化を、タスク自身の Issue や pull request の changed: で待たない: それは待ちではなく作業で、ゲートは自分の push やコメントで開く。ゲートなしで止まっているタスクは wait_unrecorded をリーダーに上げる。--by は満たす者で、省けるのは条件が time: だけのとき (時計のもの): agent=<a>、%<t>、DevHub の外の誰か ('upstream maintainer'。マスターではない: マスターにはエスカレーションで聞く)。<t> 自身が、解放するタスクを待っているなら %<t> は断る。--expect は必須: 過ぎるとゲートは段階に乗る (gate_overdue)。DevHub は external: 以外は自分で読む。${EXTERNAL_ASKED_EVERY} (時計の :00 と :30) に聞くので、task gate pass か task gate wait で答える。開いている質問のあるタスク (答えを待っている) の前には付けられない`,
      },
    ],
    for: ["leader"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    onlySays: true,
    takes: {
      flags: [
        flag("before", { shown: "<t>,...", gathers: typedNodes }),
        flag("after", { shown: "<node>,...", gathers: typedNodes }),
        flag("until", { shown: "<cond>...", gathers: gateTerms }),
        flag("by", { shown: "<who>" }),
        flag("expect", { shown: "<duration|datetime>", reads: expectation }),
        flag("note", { shown: "<text>", stdin: true }),
      ],
    },
  },
  "task-gate-pass": {
    kind: "declared",
    spelled: "task gate pass",
    help: [
      {
        form: [arg("id"), as("note", "<text>")],
        text: "満たされた (external: なら確かめた)",
      },
    ],
    for: ["leader", "gate"],
    by: EVERYONE,
    unasked: "task",
    class: "gate",
    takes: {
      positionals: [positional("id", GATE)],
      flags: [flag("note", { shown: "<text>", stdin: true })],
    },
  },
  "task-gate-wait": {
    kind: "declared",
    spelled: "task gate wait",
    help: [
      {
        form: [arg("id"), all(as("note", "<what was checked>"))],
        text: "external: のゲートを確かめ、まだ満たされていない: 確かめたことと分かったことを記録する。次の確認は次の枠",
      },
    ],
    for: ["leader", "gate"],
    by: EVERYONE,
    unasked: "task",
    class: "gate",
    onlySays: true,
    takes: {
      positionals: [positional("id", GATE)],
      flags: [flag("note", { shown: "<text>", stdin: true })],
    },
  },
  "task-gate-edit": {
    kind: "declared",
    spelled: "task gate edit",
    help: [
      {
        form: [
          arg("id"),
          arg("until"),
          as("by", "…"),
          as("expect", "…"),
          as("note", "…"),
        ],
        text: `直す。--until は条件をまるごと置き換え (new と同じ形、何個でも)、そのときゲートは今から有効になったものとして数え直す (--expect の期間、${timeLength(GATE_CHECK_EVERY_MS)}ごとの確認、changed: の新しい項目)。時計のゲート (時刻だけ) をほかの条件にするなら --by も付ける`,
      },
    ],
    for: ["leader"],
    by: EVERYONE,
    unasked: "task",
    class: "gate",
    takes: {
      positionals: [positional("id", GATE)],
      flags: [
        flag("until", { shown: "<cond>...", gathers: gateTerms }),
        flag("by", { shown: "<who>" }),
        flag("expect", { shown: "<duration|datetime>", reads: expectation }),
        flag("note", { shown: "<text>", stdin: true }),
      ],
    },
  },
  "task-gate-remove": {
    kind: "declared",
    spelled: "task gate remove",
    help: [{}],
    for: ["leader"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    takes: { positionals: [positional("id", GATE)] },
  },
  "task-link": {
    kind: "declared",
    spelled: "task link",
    help: [
      {
        form: [all(arg("id"), once("url"))],
        text: "タスクの作業の pull request をタスクに付ける: これでそのタスクのものになる (GitHub が Issue に関連付けたものも、DevHub が読むときに付ける)。ほかは何もリンクしない: ほかの Issue、ほかの URL、ラベルはなし",
      },
    ],
    for: ["leader", "member"],
    by: EVERYONE,
    unasked: "task",
    class: "act",
    onlySays: true,
    takes: {
      positionals: [
        positional("id", { ...TASK, optional: true }),
        positional("url", { brief: "<pr>", optional: true, many: true }),
      ],
      flags: [
        flag("under", { unsaid: "gone" }),
        flag("not-under", { unsaid: "gone" }),
      ],
    },
  },
  "task-unlink": {
    kind: "declared",
    spelled: "task unlink",
    help: [
      {
        text: "pull request をタスクから外す",
      },
    ],
    for: ["leader", "member"],
    by: EVERYONE,
    unasked: "task",
    class: "act",
    onlySays: true,
    takes: {
      positionals: [
        positional("id", TASK),
        positional("url", { brief: "<pr>" }),
      ],
      wants:
        "task unlink には <task> <pull request> を付けてください: タスクから外す pull request 1 つです。",
    },
  },
  "task-bind": {
    kind: "declared",
    spelled: "task bind",
    help: [
      {
        form: [arg("id"), arg("agent"), below(lineOf("task-unbind"))],
        text: "タスクで作業するエージェント (エージェントは開いているタスク 1 つに付く: 付けると移る)。タスクのエージェントは 1 体で、イベント、マスターの言葉、%T が届く: 開いているエージェントがいれば断る。unbind は止まった・古いエージェントをタスクから外す (会話は CLI に残る)",
      },
    ],
    for: ["leader"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    takes: {
      positionals: [positional("id", TASK), positional("agent", AGENT)],
      wants: `task bind には <task> <agent> を付けてください: タスクのエージェントにする、いま開いているエージェント ${AGENT_NAMED}。`,
    },
  },
  "task-unbind": {
    kind: "declared",
    spelled: "task unbind",
    help: { in: "task unbind" },
    for: ["leader"],
    by: EVERYONE,
    unasked: "task",
    class: "upkeep",
    takes: {
      positionals: [positional("id", TASK), positional("agent", AGENT)],
    },
  },
  "task-done": {
    kind: "declared",
    spelled: "task done",
    help: [
      {
        form: [
          arg("id"),
          all(arg("body")),
          arg("title"),
          arg("agent"),
          turn(14),
          arg("attach"),
          arg("link"),
          arg("no-visual-appropriate"),
        ],
        text: `作業が終わり、残りはない: メンバー (かリーダー) がタスクの完了のエスカレーションをボードに直接上げる。${DONE_CLOSES} (${GONE_WITH_THE_TASK})。${ANSWERED_AGENT} (既定: タスクのものなら呼び出し元、でなければ %T の指すエージェント)。使えるのは、ワークフローの状態が done = "confirm" のとき (そこで done = "self" か "auto" なら、${CLOSES_UNASKED}) か、ワークフローがないとき。ほかではおとり (ワークフローの工程を終える: done = "auto" の状態で DevHub がタスクを閉じる)。--follow-up はおとり (done は何も残さない)。${CLOSES_AT_ONCE}。完了のエスカレーションになるときの${VISUAL_RULE}。${PICTURE_PLACED}`,
      },
    ],
    for: ["leader", "member", "anyone"],
    by: EVERYONE,
    unasked: "task",
    class: "act",
    onlySays: true,
    takes: {
      positionals: [positional("id", TASK)],
      flags: [
        ...BODY,
        flag("title", { shown: "<t>" }),
        flag("agent", { shown: "<a>" }),
        flag("link", { shown: "<url>[=<label>]", gathers: links }),
        flag("note", { unsaid: "gone" }),
        flag("follow-up", { unsaid: "wrong turn" }),
        flag("then", { unsaid: "wrong turn" }),
        flag("next", { unsaid: "wrong turn" }),
      ],
    },
  },
  "task-drop": {
    kind: "declared",
    spelled: "task drop",
    help: [
      {
        text: `リーダー (メインか fork): カードがあってもなくてもタスクをあきらめる (完了ではなく、何も伝えない。${GONE_WITH_THE_TASK}。何かが動いている間は断る)。メンバーが使うと、リーダーへの頼みになる`,
      },
    ],
    for: ["leader", "anyone"],
    by: ["leader"],
    unasked: "task",
    class: "discard",
    takes: { positionals: [positional("id", TASK)] },
  },
  "task-cleanup": {
    kind: "declared",
    spelled: "task cleanup",
    help: [
      {
        text: `リーダーかマスター (メンバーが使うとリーダーへの頼み): worktree に作業が残って後片付けが止まった完了・取り下げを片付ける (${CLEANUP_SHOWS})。もう一度実行する (作業が残っていれば断る)。--discard は残ったもの — ${UNCOMMITTED}と追跡していないファイル — を worktree ごと消し、決まったとおりタスクを閉じるか取り下げる (${BRANCH_STAYS}。${LOOSE_COMMITS}があれば断る)`,
      },
    ],
    for: ["leader"],
    by: LEADERS,
    unasked: "task",
    class: "discard",
    takes: {
      positionals: [positional("id", TASK)],
      flags: [toggle("discard", { absent: false })],
    },
  },
  "task-show": {
    kind: "declared",
    spelled: "task show",
    help: [
      {
        text: "タスク、そのエージェント、開いている質問",
      },
    ],
    for: ["leader", "gate", "member", "anyone"],
    by: EVERYONE,
    unasked: "task",
    class: "read",
    takes: { positionals: [positional("id", TASK)] },
  },
  "task-list": {
    kind: "declared",
    spelled: "task list",
    help: [
      {
        text: "開いているタスク (DevHub はほかを持たない)",
      },
    ],
    for: ["anyone"],
    by: EVERYONE,
    unasked: "task",
    class: "read",
    takes: {},
  },
  "task-workflow-enter": {
    kind: "declared",
    spelled: "task workflow enter",
    help: [
      {
        form: [all(arg("id")), once("state"), arg("project")],
        text: "リーダーかマスター: タスクの Issue をワークフローの入口の状態 (か指定した状態) に入れる",
      },
    ],
    for: ["leader", "member"],
    by: ["leader", "member", "person"],
    unasked: "task",
    class: "upkeep",
    onlySays: true,
    takes: {
      positionals: [
        positional("id", { ...TASK, optional: true }),
        positional("state", { optional: true, many: true }),
      ],
      flags: [flag("project", { shown: "<owner/n>" })],
    },
  },
  "escalation-new": {
    kind: "declared",
    spelled: "escalation new",
    help: [
      {
        form: [
          all(arg("task"), arg("title"), arg("body")),
          arg("option"),
          turn(15),
          arg("step"),
          maybe(arg("event"), maybe(arg("pr"))),
          arg("attach"),
          turn(15),
          arg("link"),
          arg("no-visual-appropriate"),
          maybe(arg("returned"), arg("reply")),
        ],
        text: `自分のタスクについてマスターに聞く: ${askHow()}。どちらもなければ、答えが何でも何も記録しない。答えはリーダーに届く (task done への「${DONE_YES}」だけの答えは、DevHub がタスクを閉じるだけで届かない)。${READ_AS_IT_IS}書く: 何をなぜしたか、証拠 (--attach、PR の URL)、何が要るか、答えのあと何をするか。自分の${DRAFT_UNTIL} (その間は escalation edit で直せる) で、終わると${MEMBERS_SCREENED}。タスクにほかの下書きがあっても断らない: 下書きは 1 つずつ出る。終えた作業は task done で報告する。--returned N --reply: スクリーナーに差し戻された N を書き直したもの。返事 (何を直したか、なぜマスターが要るか) は${REPLY_IS_THE_SCREENERS}。${VISUAL_RULE}。${PICTURE_PLACED}。--to-master はおとり`,
      },
      {
        form: [
          all(arg("task"), arg("title"), as("body", "-")),
          arg("step"),
          turn(15),
          arg("agent"),
        ],
        text: `代理回答したもの・差し戻されたものが実はマスターのもの (外への影響、マスターにしかないもの) だったときの、リーダー自身のマスターへの道: 本文にメンバーの報告と、なぜマスターのものかを書く。${DRAFT_UNTIL}で、終わると${LEADERS_SCREENED} (${BACK_TO_LEADER}。--step 付きはそのままボードに出る)。${ANSWERED_AGENT} (エージェントのいるタスクでは必須)。${RAISED_BY_NO_AGENT}。--agent は省ける`,
        after: "trouble-screen",
      },
    ],
    for: ["leader", "member"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    inDirectTalk: "person",
    onlySays: true,
    takes: {
      flags: [
        flag("task", { shown: "<t>", reads: typedTask }),
        flag("title", { shown: "<t>" }),
        ...BODY,
        flag("option", { shown: "<o>", gathers: list }),
        flag("step", { shown: "<s>" }),
        flag("event", { shown: "<kind>" }),
        flag("pr", { shown: "<url>" }),
        flag("link", { shown: "<url>[=<label>]", gathers: links }),
        flag("agent", { shown: "<a>" }),
        flag("returned", { shown: "<n>", ...ESCALATION }),
        flag("reply", { shown: "<text>" }),
        toggle("to-master", { unsaid: "wrong turn" }),
        // The old classifications: what an escalation asks is named by what it carries (`docs/orchestrator.md`, "Raising one: a draft").
        flag("kind", { unsaid: "gone" }),
        flag("recommend", { unsaid: "gone" }),
        flag("recommend-option", { unsaid: "gone" }),
        flag("undo", { unsaid: "gone" }),
        flag("about", { unsaid: "gone" }),
        flag("scope", { unsaid: "gone" }),
        flag("branch", { unsaid: "gone" }),
        flag("action", { unsaid: "gone" }),
        toggle("review", { unsaid: "gone" }),
        toggle("secret", { unsaid: "gone" }),
        toggle("reversible", { unsaid: "gone" }),
        toggle("irreversible", { unsaid: "gone" }),
      ],
    },
  },
  "trouble-new": {
    kind: "declared",
    spelled: "trouble new",
    help: [
      {
        form: [
          all(arg("title"), arg("body")),
          oneNeeded(arg("task"), arg("no-task")),
          arg("blocking"),
        ],
        text: `${TROUBLE_CASES.join("、")} (例: CI がとても長く、待ちが誤りと判定された) ときの困りごと。上げるとすぐ出て、下書きはない。マスターに知らせる前にリーダーが確かめ、誤解ならやり方を伝えて閉じ、本当の問題ならマスターに知らせる (聞けるリーダーがいなければすぐに、${timeLength(TROUBLE_SCREENING_MS)}で済まなければそのまま知らせる)。上げたら作業を続ける。既定では別タスクになり、自分のタスクを名指す。--body: 何が起きたか、何を期待したか、証拠。--task: どのタスクで起きたか ${MEMBERS_OWN_TASK}。--no-task: どのタスクにもよらない。何も補わないので、どちらかを付ける。--blocking (--task と): 直るまで進めない — タスクはマスターを待つ`,
      },
    ],
    for: ["leader", "gate", "member", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    onlySays: true,
    takes: {
      flags: [
        flag("title", { shown: "<t>" }),
        flag("body", { shown: "<text>", stdin: true }),
        flag("task", { shown: "<t>", reads: typedTask }),
        toggle("no-task"),
        toggle("blocking"),
      ],
      text: true,
    },
  },
  "trouble-list": {
    kind: "declared",
    spelled: "trouble list",
    help: [
      {
        text: `開いている困りごとを 1 行ずつ (${TROUBLE_IS}。マスターへの問いは escalation list)`,
      },
    ],
    for: ["leader", "member", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: { flags: [flag("task", { shown: "<t>", reads: typedTask })] },
  },
  "trouble-show": {
    kind: "declared",
    spelled: "trouble show",
    help: [
      {
        text: "開いている困りごと 1 つの全体: タスク、文面、マスターのボタン",
      },
    ],
    for: ["leader", "member", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: {
      positionals: [
        positional("id", { shown: "<n>", reads: typedTrouble("show") }),
      ],
    },
  },
  "trouble-edit": {
    kind: "declared",
    spelled: "trouble edit",
    help: [
      {
        text: `開いている困りごとの文面をよりよく書き直す (誰でもよい: 上げた者、ほかのエージェント、リーダー、マスター)。${TROUBLE_REWRITTEN}`,
      },
    ],
    for: ["leader", "member", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    onlySays: true,
    takes: {
      positionals: [
        positional("id", { shown: "<n>", reads: typedTrouble("edit") }),
      ],
      flags: [
        flag("title", { shown: "<t>" }),
        flag("body", { shown: "<text>", stdin: true }),
      ],
    },
  },
  "trouble-separate": {
    kind: "declared",
    spelled: "trouble separate",
    help: [
      {
        form: [arg("id"), as("reason", "<r>")],
        text: "止めている困りごとを別タスクに移す (誰でもよい): 止めていたタスクは続く (回り道が見つかった。--reason で理由を言う)。止まったメンバーのものは移せない (タスクが続けられない)",
      },
    ],
    for: ["leader", "member", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    onlySays: true,
    takes: {
      positionals: [
        positional("id", { shown: "<n>", reads: typedTrouble("separate") }),
      ],
      flags: [flag("reason", { stdin: true })],
    },
  },
  "trouble-screen": {
    kind: "declared",
    spelled: "trouble screen",
    help: [
      {
        form: [
          arg("id"),
          words("answer"),
          all(as("text", "<words>"), as("reason", "<why>")),
          next(arg("id"), words("release"), all(as("reason", "<why>"))),
        ],
        text: `リーダーの確認: メンバーの困りごとが誤解・誤用か、あなたが決められることなら、マスターに知らせずに閉じる (answer。--text がメンバーに届く)。通知や断りが本当に不適当・DevHub の誤りなら、確かめたことを理由に添えてマスターに上げる (release。確認しないまま ${timeLength(TROUBLE_SCREENING_MS)}たつと DevHub が上げる)`,
      },
    ],
    for: ["leader"],
    by: ["leader"],
    unasked: true,
    instead: `この確認はリーダーがして、結果をメンバーに伝えます。自分で足したり直したりするなら trouble edit <n> --body - 、タスクを止めずに進められるなら trouble separate <n> を使い、結果を${GO_ON_MEANWHILE}`,
    class: "upkeep",
    takes: {
      positionals: [
        positional("id", { shown: "<n>", reads: typedTrouble("screen") }),
        positional("verdict"),
      ],
      flags: [
        flag("reason", { shown: "<why>", stdin: true }),
        flag("text", { stdin: true }),
      ],
    },
  },
  "escalation-reraise": {
    kind: "declared",
    spelled: "escalation reraise",
    help: [
      {
        form: [arg("id"), arg("reply")],
        text: `取り下げられたエスカレーション (マスターの一括再確認、メンバーが動いた) を、同じ文面のまま新しく上げ直す。題、本文、種類、工程かイベント、ボタン、推奨、リンク、添付、窓口はそのまま。タスクの下書きになり、番が終わると新しいものとして出る。スクリーナーが差し戻したものには --reply で理由への返事 (なぜマスターが要るか) を付ける: ${REPLY_IS_THE_SCREENERS}。文面は変えられない: 変えるなら ${RAISE_NEW}`,
      },
    ],
    for: ["leader", "member"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    inDirectTalk: "person",
    onlySays: true,
    takes: {
      positionals: [positional("id", ESCALATION)],
      flags: [
        flag("reply", { shown: "<text>" }),
        flag("title", { unsaid: "wrong turn" }),
        flag("body", { unsaid: "wrong turn" }),
      ],
    },
  },
  "escalation-show": {
    kind: "declared",
    spelled: "escalation show",
    help: [
      {
        text: "問い (--body: Markdown だけ)",
      },
    ],
    for: ["leader", "member", "anyone"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: {
      positionals: [positional("id", ESCALATION)],
      flags: [toggle("body")],
    },
  },
  "escalation-list": {
    kind: "declared",
    spelled: "escalation list",
    help: [
      {
        form: [arg("state"), arg("task"), arg("kind"), turn(14), arg("cause")],
        text: `未処理のエスカレーション (${ESCALATION_IS}。困りごとは trouble list): すべての種類の未処理のものを状態つきで (screening: スクリーナーかリーダーの代理判断の番を待っていて、まだどのボードにもない)。--state で絞る (draft: 上げたが、上げた者の番が終わるまで出ない)。--kind: ${ESCALATION_KINDS.join(", ")}。--cause: その種類の配信で上がったもの (gate.check、timer.review_plan、router、unknown …)。それぞれ起票のきっかけを出す`,
      },
    ],
    for: ["leader"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: {
      flags: [
        flag("cause", { shown: "<kind>" }),
        flag("state", { values: PENDING_STATES }),
        flag("kind", { shown: "<k>" }),
        flag("task", { shown: "<t>", reads: typedTask }),
        flag("class", { unsaid: "gone" }),
      ],
    },
  },
  "escalation-edit": {
    kind: "declared",
    spelled: "escalation edit",
    help: [
      {
        form: [
          arg("id"),
          arg("title"),
          maybe(
            arg("body"),
            maybe(arg("attach")),
            maybe(arg("no-visual-appropriate")),
          ),
          arg("agent"),
        ],
        text: `--title、--body: 自分の下書きの題・本文をまるごと置き換える (上げた者だけ、出る前だけ)。新しい本文も escalation new と同じ規則 (視覚資料か ${NO_VISUAL_FLAG}): 前の本文の画像は ${FORMER_PICTURE}残すか、--attach で付け直して ${pictureReference("FILE", "説明")} で置く。--agent: 連絡する別のタスクのエージェント (${ANSWER_GOES_THERE})`,
      },
    ],
    for: ["leader", "member"],
    by: EVERYONE,
    unasked: true,
    class: "act",
    onlySays: true,
    takes: {
      positionals: [positional("id", ESCALATION)],
      flags: [
        flag("agent", { shown: "<a>" }),
        flag("title", { shown: "<t>" }),
        ...BODY,
      ],
    },
  },
  "escalation-screen": {
    kind: "declared",
    spelled: "escalation screen",
    help: [
      {
        form: [
          arg("id"),
          words("answer"),
          all(as("text", "<words>"), as("reason", '"<why>"')),
          next(arg("id"), words("release"), all(as("reason", '"<why>"'))),
        ],
        text: `スクリーナーがリーダーに回したメンバーのエスカレーションへの、リーダーの代理判断の番。書いてあることから判断する (記録は見ない): 原則は過去のマスターの判断に従って代理回答する (answer。--text がメンバーに届く)。${NOT_YOURS_ONLY}、理由をつけて書いたとおりボードに出す (release)。問う中身はメンバーのもの。release --incomplete はおとり: 情報が足りないと感じても手元のもので代理回答する`,
      },
    ],
    for: ["leader"],
    by: ["leader"],
    unasked: true,
    instead: `マスターに聞くことは escalation new で上げ、答えを${GO_ON_MEANWHILE}`,
    class: "upkeep",
    takes: {
      positionals: [positional("id", ESCALATION), positional("verdict")],
      flags: [
        flag("reason", { shown: "<why>", stdin: true }),
        flag("text", { stdin: true }),
        flag("as", { unsaid: "gone" }),
        toggle("incomplete", { unsaid: "wrong turn" }),
      ],
    },
  },
  "escalation-withdraw": {
    kind: "declared",
    spelled: "escalation withdraw",
    help: [
      {
        form: [arg("id"), as("note", "<why>")],
        text: "問いがもう成り立たない: 答えを待たずに終わらせる (ボードから消え、マスターには答えられなくなる)。上げた本人が自分のものを、リーダーはメンバーのものも取り下げられる。DevHub が上げたものは取り下げられない",
      },
    ],
    for: ["leader"],
    by: EVERYONE,
    unasked: true,
    class: "upkeep",
    takes: {
      positionals: [positional("id", ESCALATION)],
      flags: [flag("note", { shown: "<text>", stdin: true })],
    },
  },
  "memory-show": {
    kind: "declared",
    spelled: "memory show",
    help: [
      {
        text: `リーダーの記憶 (${LEADER_MEMORY_IS}。DevHub が保存し、会話が始まったとき・要約のあと・変わったあとにメインリーダーに渡す) を、番号つきで 1 行ずつ`,
      },
    ],
    for: ["leader"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: {},
  },
  "memory-edit": {
    kind: "declared",
    spelled: "memory edit",
    help: [
      {
        form: [arg("line"), all(arg("text")), below(lineOf("memory-forget"))],
        text: `リーダーの記憶の n 行目 (memory show の番号) を書き直す / 消す。リーダーとマスターのもの (メンバーからは断る)。${MASTER_MENDS_MEMORY}のと同じ記憶で、変わったところはメインリーダーに渡る。答えは書き直した・消した行を言う。行を足すのは DevHub (マスターの答えのあとの quick_text)`,
      },
    ],
    for: ["leader"],
    by: LEADERS,
    unasked: true,
    instead: TELL_LEADER_OR_PERSON,
    class: "upkeep",
    takes: {
      positionals: [
        positional("line", { shown: "<n>", reads: memoryLine("edit") }),
      ],
      flags: [flag("text", { shown: "<line>", stdin: true })],
    },
  },
  "memory-forget": {
    kind: "declared",
    spelled: "memory forget",
    help: { in: "memory forget" },
    for: ["leader"],
    by: LEADERS,
    unasked: true,
    instead: TELL_LEADER_OR_PERSON,
    class: "upkeep",
    takes: {
      positionals: [
        positional("line", { shown: "<n>", reads: memoryLine("forget") }),
      ],
    },
  },
  "orchestrator-start": {
    kind: "declared",
    spelled: "orchestrator start",
    help: [
      {
        form: [all(arg("root")), arg("prompt")],
        text: "<path> をワークスペースとして開き、そこでフォーカスせずにリーダーを始め、init イベント (か --prompt) を送る。いつも Claude Code の GUI エージェントとして [orchestrator] の model、effort、env で動く。--profile は断る。動いている間は断る",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "upkeep",
    takes: {
      flags: [
        flag("root", { shown: "<path>" }),
        flag("prompt", { shown: "<text>", stdin: true }),
        flag("profile", { unsaid: "gone" }),
      ],
    },
  },
  "orchestrator-status": {
    kind: "declared",
    spelled: "orchestrator status",
    help: [
      {
        text: "エージェント、状態、タスクの数、イベントを止めているか、GitHub のボードごとの項目と自分への割り当て",
      },
    ],
    for: ["help"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: {},
  },
  "orchestrator-stop": {
    kind: "declared",
    spelled: "orchestrator stop",
    help: [
      {
        form: [orVerb("orchestrator-restart")],
        text: "それを閉じる / 再起動する",
      },
    ],
    for: ["help"],
    by: NOT_MEMBERS,
    unasked: true,
    class: "upkeep",
    takes: {},
  },
  "orchestrator-restart": {
    kind: "declared",
    spelled: "orchestrator restart",
    help: { in: "orchestrator stop | restart" },
    for: ["help"],
    by: NOT_MEMBERS,
    unasked: true,
    class: "upkeep",
    takes: {},
  },
  "orchestrator-mode": {
    kind: "declared",
    spelled: "orchestrator mode",
    help: [
      {
        text: `モードを見る、または選ぶ: full はイベントをそれぞれすぐ届ける。saving は並列を抑えた full (fork ${String(SAVING_FORK_CAP)}、実行中のタスク ${String(SAVING_MAX_RUNNING)}) で、ほかは同じ。off はマスターの答え以外をすべて止め、タイマーを捨てる (起動時はいつも ${LAUNCH_MODE})。full はプランの窓の [orchestrator] saving_threshold で自分で ${turnsUntilReset("saving")}。[orchestrator.auto_off] の時間には毎正時に自分で off になる (自分で on にはならない)`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "upkeep",
    takes: {
      positionals: [positional("mode", { values: MODES, optional: true })],
    },
  },
  // Of `orchestrator mode`'s line, what only says it.
  "orchestrator-mode-show": {
    kind: "line-of",
    spelled: "orchestrator mode",
    help: { in: "orchestrator mode" },
    for: ["help"],
    by: EVERYONE,
    class: "read",
    lineOf: "orchestrator-mode",
  },
  "orchestrator-pause": {
    kind: "declared",
    spelled: "orchestrator pause",
    help: [
      {
        form: [orVerb("orchestrator-resume")],
        text: "mode off / mode full: off はマスターの言葉だけを届け、後のために何も取っておかない。on にすると、いま成り立っていることを伝える",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "upkeep",
    takes: {},
  },
  "orchestrator-resume": {
    kind: "declared",
    spelled: "orchestrator resume",
    help: { in: "orchestrator pause | resume" },
    for: ["help"],
    by: ["person"],
    class: "upkeep",
    takes: {},
  },
  "orchestrator-recheck": {
    kind: "declared",
    spelled: "orchestrator recheck",
    help: [
      {
        text: `仕事に戻る: ${RECHECK_DOES}。ボードの一括再確認と同じ`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "upkeep",
    takes: {},
  },
  "orchestrator-forks": {
    kind: "declared",
    spelled: "orchestrator forks",
    help: [
      {
        text: "配信ごとのセッションの fork: 待ち、実行中、最近終わったもの (失敗したものは理由も)",
      },
    ],
    for: ["help"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: { flags: [toggle("json")] },
  },
  "orchestrator-forks-stop": {
    kind: "declared",
    spelled: "orchestrator forks stop",
    help: [
      {
        text: "実行中の fork を止める",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "upkeep",
    takes: { positionals: [positional("key", { shown: "<fork-N>" })] },
  },
  "orchestrator-forks-drop": {
    kind: "declared",
    spelled: "orchestrator forks drop",
    help: [
      {
        form: [
          either(all(once("key"), maybe(arg("words"))), arg("all-waiting")),
        ],
        text: `待っている配信、または保留した失敗したものを捨て、マスターが捨てたと記録する。${WORDS_DROPPED_ONLY}`,
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "upkeep",
    takes: {
      positionals: [
        positional("key", {
          brief: "<fork-N>",
          optional: true,
          many: true,
        }),
      ],
      flags: [toggle("words"), toggle("all-waiting")],
    },
  },
  "orchestrator-events": {
    kind: "declared",
    spelled: "orchestrator events",
    help: [
      {
        text: `最近のイベントを 1 行ずつ、どうなったかとともに: delivered、filtered、dropped-stale、dropped (既定 ${String(DEFAULT_EVENTS_LAST)}。--json: データ)`,
      },
    ],
    for: ["help"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: {
      flags: [
        flag("last", {
          shown: "<n>",
          reads: count(1, EVENT_LOG_SIZE),
          absent: DEFAULT_EVENTS_LAST,
        }),
        toggle("json"),
      ],
    },
  },
  "orchestrator-emit": {
    kind: "declared",
    spelled: "orchestrator emit",
    help: [
      {
        form: [all(arg("type"), arg("text"))],
        text: "スクリプトのイベントを送る: すぐ届くか、off (かリーダーなし) の間は取っておいて on で一度伝える。[orchestrator] events が除く種類は断る (0 以外で終わる)",
      },
    ],
    for: ["help"],
    by: ["person"],
    class: "upkeep",
    takes: {
      flags: [
        flag("type", { shown: "custom.<name>" }),
        flag("text", { shown: "<text>", stdin: true }),
      ],
    },
  },
  "orchestrator-timer-list": {
    kind: "declared",
    spelled: "orchestrator timer list",
    help: [
      {
        text: "マスターの [[orchestrator.timers]] (timer.elapsed)。リーダーは自分のタイマーを作らない: 待ちはゲート",
      },
    ],
    for: ["help"],
    by: EVERYONE,
    unasked: true,
    class: "read",
    takes: {},
  },
} as const satisfies Readonly<Record<string, VerbCard>>;

export type CardedVerb = keyof typeof VERB_CARDS;

export type SpelledVerb = (typeof VERB_CARDS)[CardedVerb]["spelled"];

export type DeclaredCard<V extends CardedVerb> = (typeof VERB_CARDS)[V];

/** None for a named wrong turn (`decoy`). */
export function cardOf(verb: string): VerbCard | undefined {
  return Object.hasOwn(VERB_CARDS, verb)
    ? VERB_CARDS[verb as CardedVerb]
    : undefined;
}

/**
 * What `verb`'s own words take; none for one its card says nothing of, or that
 * is a line of another's.
 */
export function ownTakes(verb: string): TellSignature {
  const card = cardOf(verb);
  return card?.kind === "declared" ? card.takes : {};
}

/** In the order of their cards. */
export function verbsTaking(flag: string): readonly CardedVerb[] {
  return everyVerb().filter((verb) =>
    ownTakes(verb).flags?.some(({ name }) => name === flag),
  );
}

export function readsConversation(verb: string): boolean {
  return cardOf(verb)?.class === "transcript";
}

export function onlyReads(verb: string): boolean {
  return cardOf(verb)?.class === "read" || readsConversation(verb);
}

/** One that is a line of another's takes what that one does. */
function formed(verb: string): FormedVerb {
  const card = cardOf(verb)!;
  if (card.kind === "declared") return card;
  const { takes } = formed(card.lineOf);
  return { spelled: formed(card.lineOf).spelled, takes };
}

interface PrintedHelp extends HelpEntry {
  /** Each line as it is printed, from its entry's edge. */
  readonly synopsis: string;
}

const MADE = new Map<string, readonly PrintedHelp[]>();

export function flagTyped(verb: CardedVerb, name: string): string {
  const { spelled, takes } = formed(verb);
  const one = takes.flags?.find((it) => it.name === name);
  if (one === undefined) throw new Error(`${spelled} takes no --${name}`);
  return typedFlag(one);
}

/** None: another tells of it. */
export function helpEntriesOf(verb: CardedVerb): readonly PrintedHelp[] {
  const before = MADE.get(verb);
  if (before !== undefined) return before;
  const { help } = VERB_CARDS[verb] as VerbCard;
  const made = ("in" in help ? [] : help).map((one) => ({
    ...one,
    synopsis: synopsisOf(formed(verb), one.form, formed),
  }));
  MADE.set(verb, made);
  return made;
}

const everyVerb = () => Object.keys(VERB_CARDS) as CardedVerb[];

function printedForm(synopsis: string): string {
  return `  ${synopsis.replaceAll("\n", "\n  ")}`;
}

/** `task` of `task new`. */
export const nounOf = (verb: string): string | undefined =>
  cardOf(verb)?.spelled.split(" ")[0];

/**
 * In the cards' order. A part of `--help` is headed where it is written
 * (`TELL_USAGE`); a verb of a noun already there needs only its card.
 */
export function helpOf(...nouns: readonly string[]): string {
  const cards = everyVerb()
    .filter((verb) => nouns.includes(nounOf(verb)!))
    .map((verb) => ({ verb, help: helpEntriesOf(verb) }));
  const moved = cards
    .flatMap(({ help }) => help)
    .filter((one) => one.after !== undefined);
  return cards
    .flatMap(({ verb, help }) => [
      ...help.filter((one) => one.after === undefined),
      ...moved.filter((one) => one.after === verb),
    ])
    .map(printedEntry)
    .join("\n");
}

function printedEntry({ synopsis, text }: PrintedHelp): string {
  const printed = printedForm(synopsis);
  return text === undefined ? printed : helpEntry(printed, text);
}

/**
 * The entries of the verb typed as `words`, or of every verb that begins with
 * them (a noun); of one that another verb's entry tells of, that entry.
 * Undefined: none.
 */
export function helpUnder(words: string): string | undefined {
  const entries = new Set(
    everyVerb()
      .filter((verb) => {
        const { spelled } = VERB_CARDS[verb];
        return spelled === words || spelled.startsWith(`${words} `);
      })
      .flatMap((verb) => {
        const { help } = VERB_CARDS[verb] as VerbCard;
        return "in" in help
          ? everyVerb()
              .flatMap(helpEntriesOf)
              .filter(({ synopsis }) =>
                synopsis.split("\n").some((line) => line.startsWith(help.in)),
              )
          : helpEntriesOf(verb);
      }),
  );
  return entries.size === 0
    ? undefined
    : [...entries].map(printedEntry).join("\n");
}

export function synopsisOfVerb(verb: CardedVerb): string {
  return helpEntriesOf(verb)
    .map(({ synopsis }) => synopsis)
    .join("\n");
}

export function formOf(verb: CardedVerb): string {
  return helpEntriesOf(verb)
    .map(({ synopsis }) => typed(synopsis))
    .join(" か ");
}

export function formsOf(noun: string): string {
  return everyVerb()
    .filter((verb) => VERB_CARDS[verb].spelled.startsWith(`${noun} `))
    .flatMap(helpEntriesOf)
    .map(({ synopsis }) => printedForm(synopsis))
    .join("\n");
}

/** The spec's table of who is told of each verb ("Rule cards"). */
export function verbsTable(): string {
  return table(
    ["reader", "verbs"],
    VERB_READERS.map((reader) => [
      reader,
      [
        ...new Set(
          Object.values(VERB_CARDS)
            .filter((card) =>
              (card.for as readonly VerbReader[]).includes(reader),
            )
            .map((card) => `\`${card.spelled}\``),
        ),
      ].join(", "),
    ]),
  );
}
