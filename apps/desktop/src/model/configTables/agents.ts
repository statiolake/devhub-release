import { COMPACT_COMMAND } from "../conversationReadings.js";
import { stringsIn } from "../record.js";
import { CLI_WORDS, guiNotChosen } from "../agentProfile.js";
import {
  ANTIGRAVITY_MODES,
  BUILT_IN_ANTIGRAVITY_START,
  BUILT_IN_CLI_DEFAULTS,
  CLAUDE_EFFORTS,
  CLI_MODES,
  STRICTEST_ANTIGRAVITY_MODE,
  STRICTEST_CLI_MODE,
  type CliMode,
  type CliName,
  CLAUDE_FLAGS,
  CLAUDE_SKIP_PERMISSIONS,
  CODEX_KEYS,
} from "../cliDefaults.js";
import { DEFAULT_ASK_BEFORE_COMMANDS, isAskCommand } from "../commandAsk.js";
import { ASK_GRANTS, ASK_COST, grantCommand, grantLabel } from "../grants.js";
import { agentAccess } from "./agentAccess.js";
import {
  setting,
  type ConfigTable,
  type ValueRefusal,
  type SettingFields,
  BACK_TO_DEFAULT,
  isSendable,
  closedWhileUnread,
} from "./declare.js";
import { modelNameRule } from "./names.js";
import { PERMISSION_ASKED } from "../requestChoices.js";
import { GOAL_LOOKED_AT } from "../goal.js";

const PROFILE_FIRST = "プロファイルの引数が優先する。";

const RUNNING_LOOPS_STAY = "すでに動いている繰り返しは変わらない。";

/** Makes a conversation's model or permission the profile's default. */
export const MAKE_DEFAULT_LABEL = "既定にする";

const NOT_A_START = {
  code: "invalid_cli_default",
} as const satisfies ValueRefusal;

const notTaken = (cli: CliName, key: string) => (typed: string) =>
  `${CLI_WORDS[cli]} は ${key} に ${JSON.stringify(typed)} を受け付けません`;

type StartSaid = Required<Pick<SettingFields<string>, "means" | "example">>;

/**
 * `[agents.<name>] mode`: the permission mode its sessions start in, one of
 * `modes`.
 */
function startMode(
  modes: readonly CliMode[],
  { builtIn, strictest }: { builtIn: string; strictest: string },
  says: StartSaid & Required<Pick<SettingFields<string>, "row">>,
) {
  return setting(
    { type: "enum", values: modes.map((mode) => mode.id) },
    {
      default: builtIn,
      refused: NOT_A_START.code,
      means: says.means,
      example: says.example,
      permission: {
        closed: () => strictest,
        said: `${closedWhileUnread(`いちばん厳しいモード ${JSON.stringify(strictest)} で始めます`)}書けるのは ${modes.map((mode) => JSON.stringify(mode.id)).join("、")} です。${BACK_TO_DEFAULT}`,
      },
      row: {
        ...says.row,
        values: Object.fromEntries(modes.map((mode) => [mode.id, mode.label])),
      },
    },
  );
}

function startModel(cli: CliName, says: StartSaid) {
  return setting(
    { type: "string" },
    {
      default: BUILT_IN_CLI_DEFAULTS[cli].model,
      ...modelNameRule(NOT_A_START.code),
      row: {
        label: `${CLI_WORDS[cli]} のモデル`,
        help: PROFILE_FIRST,
        mono: true,
        trimmed: true,
        refused: notTaken(cli, "model"),
      },
      ...says,
    },
  );
}

const effortRow = (cli: CliName) =>
  ({
    label: `${CLI_WORDS[cli]} の Effort`,
    help: PROFILE_FIRST,
  }) as const;

const modeRow = (cli: CliName) =>
  ({
    label: `${CLI_WORDS[cli]} の権限モード`,
    help: `${PROFILE_FIRST}再開したセッションもこのモードで始まる。`,
  }) as const;

const cliMode = (cli: CliName) => ({
  builtIn: BUILT_IN_CLI_DEFAULTS[cli].mode,
  strictest: STRICTEST_CLI_MODE[cli],
});

/**
 * What every Agent is started on, and what DevHub does for one that is idle or
 * stopped.
 */
export const AGENTS = {
  kind: "table",
  name: "agents",
  docs: "docs/agent-gui.md",
  keys: {
    resume_after_limit: setting(
      { type: "boolean" },
      {
        default: true,
        example: false,
        row: {
          label: "上限後に再開",
          help: "使用上限で止まった GUI エージェントに、上限がリセットされたら再開メッセージを送る。",
        },
      },
    ),
    resume_after_limit_message: setting(
      { type: "string" },
      {
        default: "続けて",
        rule: (text) =>
          isSendable(text) ? undefined : { code: "invalid_resume_message" },
        means: "その再開メッセージ。",
        example: "continue",
        row: {
          label: "再開メッセージ",
          name: "使用上限のリセット後に送るメッセージ",
        },
      },
    ),
    /** `docs/agent-gui.md`, "Asleep when idle", says why. */
    auto_compact_before_cache_expiry: setting(
      { type: "boolean" },
      {
        default: true,
        example: false,
        row: {
          label: "Auto-compact",
          help: `待機中の Claude エージェントの Prompt cache が切れる前に、CLI を止める前の一手として ${COMPACT_COMMAND} を送る。`,
        },
      },
    ),
    auto_compact_lead_seconds: setting(
      { type: "number" },
      {
        default: 60,
        takes: "0 より大きい数",
        rule: (value) => (value > 0 ? undefined : { code: "invalid_type" }),
        example: 120,
        row: {
          label: "前倒し時間",
          help: `Prompt cache が切れる何秒前に ${COMPACT_COMMAND} を送り、CLI を止めるか。`,
          unit: "秒",
          least: 1,
        },
      },
    ),
    auto_compact_min_tokens: setting(
      { type: "number", minimum: 0 },
      {
        default: 100_000,
        means: "圧縮する会話の最小の大きさ。",
        example: 150_000,
        row: {
          label: "最小 Context",
          help: "これ未満の会話には送らず、CLI を止めるだけにする。",
          unit: "トークン",
        },
      },
    ),
    sleep_idle_after_seconds: setting(
      { type: "number", minimum: 0 },
      {
        default: 3600,
        means:
          "GUI エージェントの CLI（とそれが始めたもの）を、何も起きないままこの時間たったら止める。圧縮は 0 でも行う。",
        example: 1800,
        row: {
          label: "待機中の CLI を停止するまでの時間",
          help: "Prompt cache の期限を報告しないエージェント（Codex など）の場合。Claude はこれによらず、Prompt cache が切れる前に停止する。会話は残り、次のメッセージで再開する。0 なら停止しない（Prompt cache が切れても）。",
          unit: "秒",
        },
      },
    ),
    /**
     * For an Agent whose CLI keeps no goal, ACP (`docs/agent-gui.md`, "A
     * goal").
     */
    goal_max_checks: setting(
      { type: "number", integer: true, minimum: 1 },
      {
        default: 30,
        means:
          "DevHub が見守る目標（/goal）の確認の回数。1 回の確認は quick_text への問い 1 つ。",
        example: 10,
        row: {
          label: "目標の確認回数の上限",
          help: `目標の機能を持たないエージェント（ACP）の /goal は、${GOAL_LOOKED_AT}する。この回数で達成しなければ止まる。`,
          unit: "回",
        },
      },
    ),
    /**
     * What ends a loop nobody stopped (`docs/agent-gui.md`, "A loop"). One set
     * keeps the caps it was set under.
     */
    loop_max_runs: setting(
      { type: "number", integer: true, minimum: 1 },
      {
        default: 100,
        means: "/loop --times に書ける回数の上限でもある。",
        example: 30,
        row: {
          label: "繰り返しの回数の上限",
          help: `/loop の繰り返しは、止めなくてもこの回数を送ると終わる。${RUNNING_LOOPS_STAY}`,
          unit: "回",
        },
      },
    ),
    loop_max_days: setting(
      { type: "number", integer: true, minimum: 1 },
      {
        default: 7,
        example: 1,
        row: {
          label: "繰り返しの日数の上限",
          help: `/loop の繰り返しは、止めなくても始めてからこの日数で終わる。${RUNNING_LOOPS_STAY}`,
          unit: "日",
        },
      },
    ),
    /** What a Workspace's group chat starts with (`docs/group-chat.md`). */
    group_budget: setting(
      { type: "number", integer: true, minimum: 0 },
      {
        default: 2,
        means:
          "ワークスペースのグループの、group ask による指名の枠。グループは最後に選んだ値を保つ。",
        example: 4,
        row: {
          label: "グループの議論の枠",
          help: "1 ラウンドでメンバー同士の指名が始められるターン数の初期値。グループの入力欄の横で変えられる。",
          unit: "ターン",
        },
      },
    ),
    claude: {
      kind: "table",
      keys: {
        model: startModel("claude", {
          means: `新しい Claude Code のセッションが始まる --model。DevHub は必ず 1 つ指定するので、Claude 自身の既定には任せない。入力欄のモデル選択の「${MAKE_DEFAULT_LABEL}」がここに書く。`,
          example: "sonnet",
        }),
        effort: setting(
          { type: "enum", values: CLAUDE_EFFORTS as readonly string[] },
          {
            default: BUILT_IN_CLI_DEFAULTS.claude.effort,
            refused: NOT_A_START.code,
            means: `新しい Claude Code のセッションが始まる ${CLAUDE_FLAGS.effort}。再開したセッションは自分のモデルのまま、この effort で始まる。`,
            example: "high",
            row: effortRow("claude"),
          },
        ),
        mode: startMode(CLI_MODES.claude, cliMode("claude"), {
          means: `新しい Claude Code のセッションが始まる権限モード ${CLAUDE_FLAGS.mode}（args の ${CLAUDE_SKIP_PERMISSIONS} も権限の引数）。auto は Claude 自身の判定に任せ、判定で決まらないものだけが${PERMISSION_ASKED}で止まる。Orchestrator の管理下でタスクに付いたエージェントなら、その確認はエスカレーションとしてボードに出る。入力欄の権限の選択の「${MAKE_DEFAULT_LABEL}」がここに書く。`,
          example: "acceptEdits",
          row: modeRow("claude"),
        }),
      },
    },
    codex: {
      kind: "table",
      keys: {
        model: startModel("codex", {
          means: "新しい Codex のセッションが始まるモデル（-c model=…）。",
          example: "gpt-6.1-sol",
        }),
        effort: setting(
          { type: "string" },
          {
            default: BUILT_IN_CLI_DEFAULTS.codex.effort,
            refused: NOT_A_START.code,
            takes: "`medium` のような小文字の 1 語",
            rule: (value) =>
              /^[a-z]+$/u.test(value) ? undefined : NOT_A_START,
            means: `新しい Codex のセッションの reasoning effort（-c ${CODEX_KEYS.effort}=…）。`,
            example: "high",
            row: {
              ...effortRow("codex"),
              mono: true,
              narrow: true,
              trimmed: true,
              refused: notTaken("codex", "effort"),
            },
          },
        ),
        mode: startMode(CLI_MODES.codex, cliMode("codex"), {
          means: `新しい Codex のセッションの権限モード: 承認の方針とサンドボックスの組（-c ${CODEX_KEYS.approval}=… と -c ${CODEX_KEYS.sandbox}=…。args の承認やサンドボックスのフラグも権限の引数）。auto は workspace-write のサンドボックスで、承認の要求を Codex の自動レビューに回す。read-only は読み取り専用で要求は人に、full-access はサンドボックスも承認もなし。`,
          example: "read-only",
          row: modeRow("codex"),
        }),
      },
    },
    antigravity: {
      kind: "table",
      keys: {
        mode: startMode(
          ANTIGRAVITY_MODES,
          {
            builtIn: BUILT_IN_ANTIGRAVITY_START.mode,
            strictest: STRICTEST_ANTIGRAVITY_MODE,
          },
          {
            means: `kind = "acp" で agy acp を動かすプロファイルのもの。セッションを開くたびに ACP で頼む（再開したセッションも）。auto は Antigravity 自身のサンドボックスと審査に任せる。使えないモードなら、エージェントの開いたモードのまま始める。`,
            example: "accept-edits",
            row: {
              label: "Antigravity の権限モード",
              help: "ACP のプロファイルで動かす Antigravity のセッションが始まるモード。使えない環境やアカウントでは会話で知らせる。",
            },
          },
        ),
      },
    },
    /** Asked by how each command starts (`model/commandAsk.ts`). */
    ask_before_commands: setting(
      { type: "list", of: { type: "string" } },
      {
        default: DEFAULT_ASK_BEFORE_COMMANDS,
        rule: (commands) => {
          const at = commands.findIndex((command) => !isAskCommand(command));
          return at < 0 ? undefined : { code: "invalid_ask_command", at: [at] };
        },
        means: `エージェントの CLI 自身の規則として渡す確認で、ブロックはしない。Orchestrator の管理下なら、確認はエスカレーションになる。渡せるのは Claude Code だけ（--settings の permissions.ask。dontAsk モードでは確認せずに拒否する）。Codex と Antigravity などには起動時に渡す方法がなく、効かない。--settings にファイルを渡すプロファイルにも足さない。スクリプトや bash -c の中のコマンドは見えない。`,
        typeNote: "（コマンドの先頭の語）",
        example: ["ssh", "scp", "git push"],
        permission: {
          // More is stricter, so there is no one strictest list. Nothing the
          // default or the person asked before is run unasked for an entry that
          // cannot be read.
          closed: (written) => [
            ...new Set([
              ...DEFAULT_ASK_BEFORE_COMMANDS,
              ...stringsIn(written).filter(isAskCommand),
            ]),
          ],
          said: `読み取れないあいだは、DevHub の既定の一覧（${DEFAULT_ASK_BEFORE_COMMANDS.join("、")}）のすべてと、書かれた中で読み取れたコマンドの前で確認します（一覧から何も外しません）。コマンドの先頭の語を、文字列の配列で書いてください。何も確認しないなら \`[]\` と書き、${BACK_TO_DEFAULT}`,
        },
        row: {
          label: "実行前に確認するコマンド",
          help: `これらで始まるコマンドは、自動モードでも実行の前に${PERMISSION_ASKED}を出す。空ならどれも確認しない。次に始めるエージェントから効く。`,
          placeholder: "なし",
          mono: true,
        },
      },
    ),
    agent_access: agentAccess(ASK_GRANTS, {
      default: [],
      of: `エージェントが${grantLabel("ask_agents")}許可の既定`,
      commands: `コマンド ${grantCommand("ask_agents")}`,
      besides: `${ASK_COST}。`,
      example: ["ask_agents"],
    }),
    default_presentation: {
      kind: "removed",
      removed: guiNotChosen("既定の"),
    },
  },
} as const satisfies ConfigTable;
