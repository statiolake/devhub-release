import {
  ANTIGRAVITY_MODES,
  BUILT_IN_ANTIGRAVITY_START,
  BUILT_IN_CLI_DEFAULTS,
  CLAUDE_EFFORTS,
  CLI_MODES,
  CLI_WORDS,
  STRICTEST_ANTIGRAVITY_MODE,
  STRICTEST_CLI_MODE,
  type CliMode,
  type CliName,
} from "../cliDefaults.js";
import { DEFAULT_ASK_BEFORE_COMMANDS, isAskCommand } from "../commandAsk.js";
import { ASK_GRANTS } from "../grants.js";
import { agentAccess } from "./agentAccess.js";
import {
  setting,
  unreadableValueWords,
  type ConfigTable,
  type ValueRefusal,
  type SettingRowWords,
} from "./declare.js";
import { modelNameRule } from "./names.js";

/** What a value of `[agents.<cli>]` the CLI could not take is refused by. */
const NOT_A_START = {
  code: "invalid_cli_default",
} as const satisfies ValueRefusal;

/** What the row of a start's `key` says of a text the CLI does not take. */
const notTaken = (cli: CliName, key: string) => (typed: string) =>
  `${CLI_WORDS[cli]} は ${key} に ${JSON.stringify(typed)} を受け付けません`;

/**
 * `[agents.<name>] mode`: the permission mode its sessions start in, one of
 * `modes`. A permission: while it cannot be read it is the strictest, never
 * the built-in one (`STRICTEST_CLI_MODE`).
 */
function startMode(
  modes: readonly CliMode[],
  { builtIn, strictest }: { builtIn: string; strictest: string },
  says: {
    readonly means: string;
    readonly example: string;
    readonly row: SettingRowWords;
  },
) {
  return setting(
    { type: "enum", values: modes.map((mode) => mode.id) },
    {
      default: builtIn,
      refused: NOT_A_START.code,
      means: `${says.means}${unreadableValueWords(JSON.stringify(strictest), "いちばん厳しいモードで始める")}`,
      example: says.example,
      permission: {
        closed: () => strictest,
        said: `読み取れないあいだは、いちばん厳しいモード ${JSON.stringify(strictest)} で始めます（DevHub の既定の ${JSON.stringify(builtIn)} は使いません）。書けるのは ${modes.map((mode) => JSON.stringify(mode.id)).join("、")} です。既定に戻すにはキーを消してください。`,
      },
      row: {
        ...says.row,
        values: Object.fromEntries(modes.map((mode) => [mode.id, mode.label])),
      },
    },
  );
}

/** `[agents.<cli>] model`: a model name the CLI takes. */
function startModel(
  cli: CliName,
  says: {
    readonly means: string;
    readonly typeNote?: string;
    readonly example: string;
  },
) {
  return setting(
    { type: "string" },
    {
      default: BUILT_IN_CLI_DEFAULTS[cli].model,
      ...modelNameRule(NOT_A_START.code),
      row: {
        label: `${CLI_WORDS[cli]} のモデル`,
        help: "プロファイルの引数が優先する。",
        mono: true,
        trimmed: true,
        refused: notTaken(cli, "model"),
      },
      ...says,
    },
  );
}

/** The label and the help of the row of `[agents.<cli>] effort`. */
const effortRow = (cli: CliName) =>
  ({
    label: `${CLI_WORDS[cli]} の Effort`,
    help: "プロファイルの引数が優先する。",
  }) as const;

/** The label and the help of the row of `[agents.<cli>] mode`. */
const modeRow = (cli: CliName) =>
  ({
    label: `${CLI_WORDS[cli]} の権限モード`,
    help: "プロファイルの引数が優先する。再開したセッションもこのモードで始まる。",
  }) as const;

/** The built-in mode of `[agents.<cli>]`, and the strictest. */
const cliMode = (cli: CliName) => ({
  builtIn: BUILT_IN_CLI_DEFAULTS[cli].mode,
  strictest: STRICTEST_CLI_MODE[cli],
});

/** `[agents]`: what every Agent is started on, and what DevHub does for one that is idle or stopped. */
export const AGENTS = {
  name: "agents",
  docs: "docs/agent-gui.md",
  keys: {
    /**
     * Whether a GUI Agent a usage limit stopped is gone on with once the limit
     * has reset: `resume_after_limit_message` is written for the person then.
     */
    resume_after_limit: setting(
      { type: "boolean" },
      {
        default: true,
        means:
          "GUI エージェントが使用上限で止まったら、上限がリセットされたときにメッセージを送る。",
        example: false,
        row: {
          label: "上限後に再開",
          help: "上限がリセットされたら下のメッセージを送る。",
        },
      },
    ),
    /** What is written: never empty. */
    resume_after_limit_message: setting(
      { type: "string" },
      {
        default: "続けて",
        rule: (text) =>
          text.trim() === "" || text.includes("\0")
            ? { code: "invalid_resume_message" }
            : undefined,
        means: "そのメッセージ。",
        example: "continue",
        row: {
          label: "再開メッセージ",
          name: "使用上限のリセット後に送るメッセージ",
        },
      },
    ),
    /**
     * Whether an idle GUI Claude Agent's conversation is compacted (`/compact`)
     * shortly before its prompt cache expires, as the step before its CLI is
     * put to sleep then, so the next message does not re-write the whole
     * conversation into the cache. The compaction itself costs tokens, so
     * conversations under `auto_compact_min_tokens` are only put to sleep
     * (`docs/agent-gui.md`, "Asleep").
     */
    auto_compact_before_cache_expiry: setting(
      { type: "boolean" },
      {
        default: true,
        means:
          "idle の GUI エージェントの Context を、プロンプトキャッシュが切れる少し前（CLI を止める直前）に圧縮する。",
        example: false,
        row: {
          label: "Auto-compact",
          help: "待機中の Claude エージェントの Prompt cache が切れる前に、CLI を止める前の一手として /compact を送る。",
        },
      },
    ),
    /** How long before the prompt cache expires the idle Agent is compacted and put to sleep. */
    auto_compact_lead_seconds: setting(
      { type: "number" },
      {
        default: 60,
        rule: (value) => (value > 0 ? undefined : { code: "invalid_type" }),
        means: "キャッシュが切れるどれだけ前に圧縮し、CLI を止めるか。",
        typeNote: "（秒。0 より大きい）",
        example: 120,
        row: {
          label: "前倒し時間",
          help: "Prompt cache が切れる何秒前に /compact を送り、CLI を止めるか。",
          unit: "秒",
          least: 1,
        },
      },
    ),
    /** The least context a conversation needs to be worth compacting. */
    auto_compact_min_tokens: setting(
      { type: "number", minimum: 0 },
      {
        default: 100_000,
        means: "これ以上の大きさの文脈だけを圧縮する（小さければ止めるだけ）。",
        typeNote: "（トークン）",
        example: 150_000,
        row: {
          label: "最小 Context",
          help: "これ未満の会話には送らず、CLI を止めるだけにする。",
          unit: "トークン",
        },
      },
    ),
    /**
     * How long a GUI Agent's CLI with no prompt cache's end to
     * watch (Codex, OpenCode; a Claude yet to take a turn) may sit with
     * nothing going on before DevHub stops it, and everything it started, to
     * free its memory. A Claude Agent's CLI is stopped when its cache expires
     * instead (`auto_compact_lead_seconds` before it), whatever this says
     * (`docs/agent-gui.md`, "Asleep"). The conversation stays; the next
     * message starts the CLI again on its session. 0 turns sleeping off
     * altogether, the cache's included; the compaction still runs.
     */
    sleep_idle_after_seconds: setting(
      { type: "number", minimum: 0 },
      {
        default: 3600,
        means:
          "プロンプトキャッシュの期限を報告しない GUI エージェント（Codex など）の CLI（とそれが始めたもの）を、何も起きないままこの時間たったら止める。Claude はこれによらず、キャッシュが切れる直前に止める。次のメッセージでまた始まる。0: 止めない（キャッシュ切れでも。圧縮は行う）。",
        typeNote: "（秒）",
        example: 1800,
        row: {
          label: "待機中の CLI を停止するまでの時間",
          help: "Prompt cache の期限を報告しないエージェント（Codex など）の場合。Claude はこれによらず、Prompt cache が切れる前に停止する。会話は残り、次のメッセージで再開する。0 なら停止しない（Prompt cache が切れても）。",
          unit: "秒",
        },
      },
    ),
    /**
     * The most checks a goal DevHub keeps (an Agent whose CLI has none, ACP)
     * may take before it stops unmet (`docs/agent-gui.md`, "A goal").
     */
    goal_max_checks: setting(
      { type: "number", integer: true, minimum: 1 },
      {
        default: 30,
        means:
          "DevHub が見守る目標（/goal。自分の目標機能を持たない ACP のエージェント）を、達成しないまま何回の確認で止めるか。確認は番が終わるたびに quick_text で 1 回。",
        example: 10,
        row: {
          label: "目標の確認回数の上限",
          help: "目標の機能を持たないエージェント（ACP）の /goal は、ターンが終わるたびに DevHub が達成したかを確認する。この回数で達成しなければ止まる。",
          unit: "回",
        },
      },
    ),
    /**
     * What ends a loop nobody stopped (`docs/agent-gui.md`, "A loop"): how
     * often it is sent, and how long it lasts. One set keeps the caps it was
     * set under.
     */
    loop_max_runs: setting(
      { type: "number", integer: true, minimum: 1 },
      {
        default: 100,
        means:
          "GUI エージェントの繰り返し（/loop）が、止められなくても終わる回数。/loop --times はこれまで。",
        example: 30,
        row: {
          label: "繰り返しの回数の上限",
          help: "/loop の繰り返しは、止めなくてもこの回数を送ると終わる。すでに動いている繰り返しは変わらない。",
          unit: "回",
        },
      },
    ),
    loop_max_days: setting(
      { type: "number", integer: true, minimum: 1 },
      {
        default: 7,
        means:
          "GUI エージェントの繰り返し（/loop）が、止められなくても終わる日数。",
        example: 1,
        row: {
          label: "繰り返しの日数の上限",
          help: "/loop の繰り返しは、止めなくても始めてからこの日数で終わる。すでに動いている繰り返しは変わらない。",
          unit: "日",
        },
      },
    ),
    /**
     * How many turns the members of a Workspace's group chat may start by
     * `group ask` in one round, as its control starts (`docs/group-chat.md`).
     * The control keeps the person's last choice.
     */
    group_budget: setting(
      { type: "number", integer: true, minimum: 0 },
      {
        default: 2,
        means:
          "ワークスペースのグループのメンバーが、マスターが決める前に 1 ラウンドで group ask によって始められる番の数。グループの操作はこの値から始まり、最後に選んだ値を保つ。",
        example: 4,
        row: {
          label: "グループの議論の枠",
          help: "1 ラウンドでメンバー同士の指名が始められるターン数の初期値。グループの入力欄の横で変えられる。",
          unit: "ターン",
        },
      },
    ),
    /**
     * The model, effort and permission mode every new session of the CLI
     * starts on, unless the Agent's command line names its own
     * (`model/cliDefaults.ts`).
     */
    claude: {
      keys: {
        model: startModel("claude", {
          means:
            "新しい Claude Code のセッションが始まる --model。DevHub は必ず 1 つ指定するので、Claude 自身の既定には任せない。args に --model があるプロファイル（やそれで始めたエージェント）は自分のものを使う。入力欄のモデル選択の「既定にする」がここに書く。",
          typeNote: "（別名か完全なモデル id）",
          example: "sonnet",
        }),
        effort: setting(
          { type: "enum", values: CLAUDE_EFFORTS as readonly string[] },
          {
            default: BUILT_IN_CLI_DEFAULTS.claude.effort,
            refused: NOT_A_START.code,
            means:
              "新しい Claude Code のセッションが始まる --effort（プロファイルの args になければ）。再開したセッションは自分のモデルのまま、この effort で始まる。",
            example: "high",
            row: effortRow("claude"),
          },
        ),
        mode: startMode(CLI_MODES.claude, cliMode("claude"), {
          means: `新しい Claude Code のセッションが始まる権限モード --permission-mode（プロファイルの args に --permission-mode も --dangerously-skip-permissions もなければ）。再開したセッションもこのモードで始まる。auto は Claude 自身の判定に任せ、判定で決まらないものだけが許可の確認で止まる。Orchestrator の管理下のエージェントなら、その確認はエスカレーションとしてボードに出る。入力欄の権限の選択の「既定にする」がここに書く。`,
          example: "acceptEdits",
          row: modeRow("claude"),
        }),
      },
    },
    codex: {
      keys: {
        model: startModel("codex", {
          means:
            "新しい Codex のセッションが始まるモデル（-c model=… で渡す。プロファイルの args に -c model= がなければ）。",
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
            means:
              "その reasoning effort（-c model_reasoning_effort=…。プロファイルの args になければ）。",
            typeNote: "（Codex が取る reasoning effort）",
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
          means: `その権限モード: 承認の方針とサンドボックスの組（-c approval_policy=… と -c sandbox_mode=…。プロファイルの args にどちらの -c も、承認やサンドボックスのフラグもなければ）。auto は workspace-write のサンドボックスで、承認の要求を Codex の自動レビューに回す。read-only は読み取り専用で要求は人に、full-access はサンドボックスも承認もなし。再開したセッションもこのモードで始まる。`,
          example: "read-only",
          row: modeRow("codex"),
        }),
      },
    },
    /**
     * The permission mode a session of the ACP agent that is Antigravity
     * starts in, asked for over ACP (`acpStartModes`).
     */
    antigravity: {
      keys: {
        mode: startMode(
          ANTIGRAVITY_MODES,
          {
            builtIn: BUILT_IN_ANTIGRAVITY_START.mode,
            strictest: STRICTEST_ANTIGRAVITY_MODE,
          },
          {
            means: `Antigravity（kind = "acp" で agy acp を動かすプロファイル）のセッションが始まる権限モード。セッションを開くたびに ACP で頼む（再開したセッションも）。auto は Antigravity 自身のサンドボックスと審査に任せる。その環境かアカウントで使えないモードなら、エージェントの開いたモードのまま始め、会話で知らせる。`,
            example: "accept-edits",
            row: {
              label: "Antigravity の権限モード",
              help: "ACP のプロファイルで動かす Antigravity のセッションが始まるモード。使えない環境やアカウントでは会話で知らせる。",
            },
          },
        ),
      },
    },
    /**
     * The commands an Agent asks the person before running, even in its Auto
     * mode, by how each starts (`model/commandAsk.ts`). Given to an Agent as
     * it is launched, where its CLI takes such a rule (Claude Code).
     */
    ask_before_commands: setting(
      { type: "list", of: { type: "string" } },
      {
        default: DEFAULT_ASK_BEFORE_COMMANDS,
        rule: (commands) => {
          const at = commands.findIndex((command) => !isAskCommand(command));
          return at < 0 ? undefined : { code: "invalid_ask_command", at: [at] };
        },
        means: `エージェントがこれらで始まるコマンドを実行する前に、自動モードでも必ず許可の確認を出す（ブロックはしない。Orchestrator の管理下ならエスカレーションになる）。始めるときに CLI 自身の規則として渡すので、効くのは次に始めたエージェントから。渡せるのは Claude Code だけ（--settings の permissions.ask。dontAsk モードでは確認せずに拒否する）。Codex と Antigravity などには起動時に渡す方法がなく、効かない。--settings にファイルを渡すプロファイルにも足さない。スクリプトや bash -c の中のコマンドは見えない。[]: なし。キーがあるのに読み取れない値（配列でない、コマンドの語として読めない項目がある）のあいだは、既定の一覧のすべてと、書かれた中で読み取れた項目の前で確認する（何も外さない。何も確認しないなら []、既定に戻すならキーを消す）。`,
        typeNote: "（コマンドの先頭の語）",
        example: ["ssh", "scp", "git push"],
        permission: {
          // More is stricter, so there is no one strictest list: the
          // built-in list whole, and every command of the file's that can be
          // read. Nothing the default or the person asked before is run
          // unasked for an entry that cannot be read.
          closed: (written) => [
            ...new Set([
              ...DEFAULT_ASK_BEFORE_COMMANDS,
              ...(Array.isArray(written) ? written : []).filter(
                (one): one is string =>
                  typeof one === "string" && isAskCommand(one),
              ),
            ]),
          ],
          said: `読み取れないあいだは、DevHub の既定の一覧（${DEFAULT_ASK_BEFORE_COMMANDS.join("、")}）のすべてと、書かれた中で読み取れたコマンドの前で確認します（一覧から何も外しません）。コマンドの先頭の語を、文字列の配列で書いてください。何も確認しないなら \`[]\` と書き、既定に戻すにはキーを消してください。`,
        },
        row: {
          label: "実行前に確認するコマンド",
          help: "カンマ区切り。これらで始まるコマンドは、自動モードでも実行の前に許可の確認を出す。空ならどれも確認しない。次に始めるエージェントから効く。",
          placeholder: "なし",
          mono: true,
        },
      },
    ),
    /** The grant every Agent starts with to ask other Agents, as `[browser] agent_access` is for the browser's. */
    agent_access: agentAccess(ASK_GRANTS, {
      default: [],
      means:
        'エージェントがほかのエージェントに横で聞く許可の既定（[browser] agent_access と同じ仕組み）。エージェントごとに、マスターがそのエージェントのステータスバーの許可の項目（またはコマンド agent_access_ask_agents）でチェックを付け外しした許可はそのエージェントだけのもので（DevHub を終えるまで続き、保存されない）、ほかの許可はいつもこの値に従う（この値の変更は、動いているエージェントにもすぐ届く）: "ask_agents"（ほかのエージェントに横で聞く: devhub --tell agent ask <a> --text <q>。答えるたびに相手の会話全体を読み直し、相手のプランか API キーを使う）。リーダーが自分のメンバーに聞くのに、この許可はいらない。決めるのはマスター: エージェントは頼まれずにこのキーを書かない。',
      example: ["ask_agents"],
    }),
    // An agent is a GUI wherever its kind has one: nothing chooses it.
    default_presentation: {
      removed:
        "エージェントは、種類が GUI を持つかぎり GUI で起動します（`custom` だけがターミナルです）。既定の表示を選ぶ設定はありません。",
    },
  },
} as const satisfies ConfigTable;
