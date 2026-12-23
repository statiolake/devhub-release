import {
  AGENT_PROFILE_KINDS,
  AGENT_KIND_NAMES,
  reservedProfileIdRule,
  type AgentProfileKind,
} from "../agentProfile.js";
import { PLAINTEXT_KEPT, secretRuleSentence } from "../profileSecrets.js";
import {
  setting,
  type ConfigPart,
  type ValueRefusal,
  type ValuesOf,
} from "./declare.js";
import {
  ID_NOTE,
  idRefusal,
  idsDiffer,
  profileNameRefusal,
  oneSourceEach,
  SECRETS_MOVED,
  secretVariables,
  variables,
} from "./names.js";
import type { TomlPath } from "../tomlPath.js";
import { SETTINGS_SECTION_NAMES } from "../settingsSections.js";

const NOT_TAKEN = { code: "invalid_profile" } as const satisfies ValueRefusal;

/** The most of a `description`, which is one line of a list. */
const DESCRIPTION_LENGTH = 300;

/**
 * The program a kind runs when the file does not name one; undefined: the
 * whole of what such a profile says is "run this", so it has to say it.
 *
 * Cursor's is not the kind's own name: `cursor` is itself a real command on
 * any machine with the editor installed, which opens the editor, so it would
 * not have failed with "command not found" but started the wrong program.
 */
function programOf(kind: AgentProfileKind): string | undefined {
  if (kind === "custom" || kind === "acp") return undefined;
  return kind === "cursor" ? "cursor-agent" : kind;
}

/** What is said of a profile that says no program, and whose kind has none of its own. */
const NO_COMMAND = "エージェントプロファイルには実行するコマンドが必要です。";

/** The kinds that take a key only some do. */
const TAKEN_BY = {
  advisor: ["claude"],
  bare: ["claude", "codex"],
} as const satisfies Readonly<Record<string, readonly AgentProfileKind[]>>;

type KindsKey = keyof typeof TAKEN_BY;

/** The kinds whose profiles may have `key`. */
export type KindTaking<K extends KindsKey> = (typeof TAKEN_BY)[K][number];

/** Whether a profile of `kind` may have `key`. */
export function kindTakes<K extends KindsKey>(
  kind: AgentProfileKind,
  key: K,
): kind is KindTaking<K> {
  return (TAKEN_BY[key] as readonly AgentProfileKind[]).includes(kind);
}

const TEXT = { type: "string" } as const;

const PROFILE = {
  rule: (
    profile: {
      readonly kind: AgentProfileKind;
      readonly command?: string;
      readonly env: Readonly<Record<string, string>>;
      readonly secret_env?: Readonly<Record<string, string>>;
      readonly advisor?: string;
      readonly bare?: boolean;
    },
    path: TomlPath,
  ): ValueRefusal | undefined => {
    const { kind, command, advisor, bare } = profile;
    if (command === undefined && programOf(kind) === undefined)
      return {
        code: "missing_required_field",
        at: ["command"],
        hint: NO_COMMAND,
      };
    if (advisor !== undefined && !kindTakes(kind, "advisor"))
      return { ...NOT_TAKEN, at: ["advisor"] };
    if (bare === true && !kindTakes(kind, "bare"))
      return { ...NOT_TAKEN, at: ["bare"] };
    return oneSourceEach(profile, path);
  },
  keys: {
    id: setting(TEXT, {
      required: true,
      rule: idRefusal,
      typeNote: ID_NOTE,
      means: `プロファイルの id（\`--profile\`）。${reservedProfileIdRule()} そうしたプロファイルのあるファイルも読み込むが、そのプロファイルは使わず、通知で伝える。`,
      example: "claude-work",
      row: {
        label: "識別子",
        name: "エージェントプロファイルの識別子",
        help: "settings.toml での名前。",
        mono: true,
      },
    }),
    display_name: setting(TEXT, {
      required: true,
      rule: profileNameRefusal,
      means: "選択肢での名前。",
      example: "Claude (work)",
      row: { label: "名前", name: "エージェントの表示名" },
    }),
    kind: setting(
      { type: "enum", values: AGENT_PROFILE_KINDS },
      {
        required: true,
        refused: "invalid_profile_kind",
        means:
          "どの CLI か。エージェントは GUI で始まる（custom だけはターミナル: DevHub が読めるプロトコルがない）。表示を選ぶ設定はない。acp: 標準入出力で Agent Client Protocol を話す任意のエージェント。command と args だけで始める。",
        example: "claude",
        row: {
          label: "ランタイム",
          name: "エージェントのランタイム",
          help: "DevHub が状態を読み取る方法を決める。その他（custom）はターミナルで、それ以外は GUI で起動する。",
          values: {
            ...AGENT_KIND_NAMES,
            custom: "その他（ターミナル、状態なし）",
          },
        },
      },
    ),
    /**
     * The program to start. It is separate from `kind` because the two answer
     * different questions: this one is what to start, and `kind` is whose
     * screen it is, which is the only thing status detection can be keyed on.
     */
    command: setting(TEXT, {
      rule: (command) =>
        command.trim() === "" || command.includes("\0")
          ? { ...NOT_TAKEN, hint: NO_COMMAND }
          : undefined,
      means:
        "プログラム。なし: その kind のもの（claude、codex、cursor-agent、opencode）。acp と custom では必須。",
      example: "~/.local/bin/claude",
      machine: true,
      row: {
        label: "コマンド",
        name: "エージェントのコマンド",
        help: "ターミナルと同じ PATH から探す。",
        mono: true,
      },
    }),
    args: setting(
      { type: "list", of: TEXT },
      {
        default: [],
        mayHoldKey: true,
        rule: (args) =>
          args.some((argument) => argument.includes("\0"))
            ? NOT_TAKEN
            : undefined,
        means:
          "毎回の起動に足す引数。キーは書かない: --api-key や --token のあるプロファイルは始めない（そのファイルも通知付きで読み込む）。キーは secret_env で指定する。",
        example: ["--model", "opus"],
        row: { label: "引数", add: "引数を追加", placeholder: "--model" },
      },
    ),
    env: variables({
      means: `CLI の環境。キーは書かない: ${secretRuleSentence()} 値のあるものは保存せず、ファイルにそれがあるプロファイルは始めず、そう通知する。ほかの設定は動く。設定ウインドウはその値を "${PLAINTEXT_KEPT}" と見せ、ウインドウには送らない。そのままなら保存はファイルの値を保ち、代わりに入力したものは断る。空の値はよい: CLI が受け継ぐキーを取り除く。`,
      example: { CLAUDE_CONFIG_DIR: "~/.claude-work" },
    }),
    /**
     * Variables whose values are secrets, each by its reference
     * (`model/secretRef.ts`). DevHub resolves each at every start of the
     * profile's program and hands it over in a file the program's launch reads
     * and deletes before it starts (`main/secrets/secretLaunch.ts`), so a value
     * is never in an argv, a log or the settings.
     */
    secret_env: secretVariables(
      ({ path, said }) => ({
        kind: "profile",
        name: said("display_name") ?? "",
        variable: String(path[path.length - 1]),
      }),
      {
        unsaid: {},
        means: `値がシークレットの変数を、その参照で: devhub://<名前空間>/<名前>（DevHub の保存先。値は DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」で登録する）か op://<保管庫>/<項目>/<フィールド>（1Password。DevHub が op で読む）。DevHub は起動のたびに値を読み、プログラムが動くマシンの ~/.devhub/secrets（0600、そのログインの 0700 のフォルダ）のファイルに接続の標準入力で書き、起動はプログラムを始める直前にそれを読んで消す。GUI エージェントのホストは CLI を始めるたびに読むので、DevHub はそのたびに置き直す（再起動すればその後保存先に入れたキーも使う）。読まれずに残ったファイルは、そのマシンへの次の書き込みが 10 分を過ぎたものを消す。値は設定にも argv にもログにも出ない。変数は env かここのどちらか一方に書く。env に devhub:// と書いても参照ではなくその文字列のまま渡る。`,
        example: { CURSOR_API_KEY: "devhub://local/cursor-api-key" },
      },
    ),
    /**
     * Kept out of the person's agent-start pickers and menus: a profile for
     * `[orchestrator.purposes]` and the orchestrator's starts only.
     */
    hidden: setting(
      { type: "boolean" },
      {
        unsaid: false,
        means:
          "新しいエージェントの選択肢やメニューに出さない。[orchestrator.purposes] と Orchestrator は使える（メンバーのプロファイルを選ぶリーダーには profile list が見せる）。",
        example: true,
        row: {
          label: "非表示",
          help: "Orchestrator は引き続き使える（用途とメンバーの選択）。",
        },
      },
    ),
    /**
     * What it is good and bad at: what the leader chooses a member's profile
     * by at each start, beside what its plan has left (`devhub --tell profile
     * list`, and a start's refusal that lists them).
     */
    description: setting(TEXT, {
      kept: (description) => description.trim() || undefined,
      rule: (description) =>
        description.includes("\0") || description.length > DESCRIPTION_LENGTH
          ? {
              ...NOT_TAKEN,
              hint: `${String(DESCRIPTION_LENGTH)} 文字以内。`,
            }
          : undefined,
      typeNote: `（${String(DESCRIPTION_LENGTH)} 文字まで）`,
      means:
        "得手不得手: リーダーが起動のたびに、プランの残りとあわせて各メンバーのプロファイルを選ぶ材料（devhub --tell profile list と、プロファイルのない起動の断り。いまメンバーが動けるプロファイルを並べる）。その選択のために書く: 向いている作業、苦手な作業。",
      example: "cheap and fast: mechanical edits, lookups",
      row: {
        label: "説明",
        name: "プロファイルの説明",
        help: "得意・不得意。リーダーはメンバーを起動するたびに、これと残りの使用量からプロファイルを選ぶ。",
        placeholder: "得意な作業と不得意な作業",
      },
    }),
    /** The model Claude's server-side advisor tool consults (`--advisor`): a Sonnet agent that asks Opus. */
    advisor: setting(TEXT, {
      kept: (model) => model.trim(),
      rule: (model) =>
        model === "" || model.includes("\0") ? NOT_TAKEN : undefined,
      typeNote: "（kind claude のみ）",
      means:
        "Claude の advisor ツールが相談するモデル。プロファイルの args のあとに --advisor <model> として渡す（args の --advisor が優先）。Opus に聞く Sonnet のエージェント向け。",
      example: "opus",
      row: {
        label: "Advisor",
        name: "プロファイルの Advisor",
        help: "Advisor に使うモデル。空ならなし。",
        placeholder: "opus",
      },
    }),
    /**
     * Its sessions start with no tools and the least of a system prompt, for
     * questions that need only words, as fast and cheap as the model answers
     * (`docs/agent-gui.md`, "Bare profiles"). The model and effort stay the
     * profile's.
     */
    bare: setting(
      { type: "boolean" },
      {
        unsaid: false,
        typeNote: "（kind claude か codex）",
        means:
          "セッションを素で始める: GUI のみ、ツールなし、CLI のものの代わりに 1 行のシステムプロンプト。設定、CLAUDE.md / AGENTS.md、MCP サーバー、スキル、プラグイン、フック、DevHub 自身の指示やスキルもなし。モデルと effort はプロファイルのまま（args、[agents.<cli>]）。言葉だけで済む問いに最も速く安い — DevHub の短い問いのための quick_text の用途のプロファイル。quick_text とスクリーナーでは、bare のプロファイルはセッションを作らず、CLI の一発の実行（Claude は claude -p、Codex は codex exec）で答える: 行もペーンもなく、問いごとに 1 つのプロセス。作業するエージェントには使えない: ツールがないので devhub CLI もなく報告できないため、ゲートの確認役は飛ばし（並びにないものとして）、profile list は member: no とし、タスクや Orchestrator の側からこれを指す --profile は断る。マスター自身の GUI エージェントは始められる。",
        example: true,
        row: {
          label: "素の起動",
          help: "ツールなし・最小のシステムプロンプトで GUI セッションを起動する。設定・MCP・スキル・フック・DevHub の指示を読まない。文章だけの短い問い向け。",
        },
      },
    ),
    secrets: SECRETS_MOVED,
    presentation: {
      removed:
        "エージェントは、種類が GUI を持つかぎり GUI で起動します（`custom` だけがターミナルです）。プロファイルごとに表示を選ぶ設定はありません。",
    },
  },
} as const;

/** An Agent profile, its `command` its kind's where the file names none. */
export type ConfiguredAgentProfile = ValuesOf<typeof PROFILE> & {
  readonly command: string;
};

/**
 * The profiles of a file that names none. Nothing checks that a program is
 * installed: a profile whose program is not fails where it is run, visibly.
 */
const DEFAULT_PROFILES: readonly ConfiguredAgentProfile[] = (
  ["codex", "claude", "cursor", "opencode"] as const
).map((kind) =>
  withProgram({
    id: kind,
    display_name: AGENT_KIND_NAMES[kind],
    kind,
    args: [],
    env: {},
  }),
);

/** `[[agent_profiles]]`: the Agents that can be started. */
export const AGENT_PROFILES = {
  name: "agent_profiles",
  header: "[[agent_profiles]]",
  docs: "docs/agent-gui.md",
  note: `一つも書いていなければ、既定のプロファイル（${DEFAULT_PROFILES.map(
    ({ id }) => `\`${id}\``,
  ).join(
    "、",
  )}。それぞれ id と同じ kind）がある。一つでも書くと、書いたものだけになる: 足すときは、残す既定のものも書く。`,
  default: DEFAULT_PROFILES,
  entry: PROFILE,
  rule: idsDiffer,
} as const satisfies ConfigPart;

/** `profile`, as the file has it, with the program it runs. */
export function withProgram(
  profile: ValuesOf<typeof PROFILE>,
): ConfiguredAgentProfile {
  // One without either was refused (`PROFILE.rule`).
  return { ...profile, command: profile.command ?? programOf(profile.kind)! };
}

/**
 * `profile` with `typed` as its command: nothing typed is a file that does not
 * say one, so the program is its kind's, where that has one.
 */
export function withCommand(
  profile: ConfiguredAgentProfile,
  typed: string,
): ConfiguredAgentProfile {
  return {
    ...profile,
    command: typed.trim() === "" ? (programOf(profile.kind) ?? "") : typed,
  };
}

/**
 * `profile` made one of `kind`: a command that was its old kind's program is
 * the new one's, as it is in a file that does not say one, and what the new
 * kind does not take goes.
 */
export function asKind(
  profile: ConfiguredAgentProfile,
  kind: AgentProfileKind,
): ConfiguredAgentProfile {
  const { command, ...rest } = profile;
  const kept = Object.fromEntries(
    Object.entries(rest).filter(
      ([key]) => !(key in TAKEN_BY) || kindTakes(kind, key as KindsKey),
    ),
  ) as typeof rest;
  return {
    ...kept,
    kind,
    command:
      command === programOf(profile.kind)
        ? (programOf(kind) ?? command)
        : command,
  };
}
