import {
  DEFAULT_API_KEY,
  MIGRATE_SECRETS,
  DEFAULT_NAMESPACE,
  namedRefProblem,
  SECRETS_PAGE,
} from "../secretRef.js";
import {
  setting,
  type ConfigTable,
  type ValueRefusal,
  type TableValues,
} from "./declare.js";
import { SETTINGS_SECTION_NAMES } from "../settingsSections.js";

/** What a value `[claude]` does not take is refused by. */
const NOT_TAKEN = "invalid_claude";

/** The refusal of a list that has one of its entries twice. */
function twice(values: readonly string[]): ValueRefusal | undefined {
  return new Set(values).size === values.length
    ? undefined
    : { code: NOT_TAKEN };
}

/**
 * `[claude]`: which backend Claude Agents run on — the subscription's CLI,
 * or the Agent SDK with the API key while the subscription is out
 * (`main/agent/claudeBilling.ts`, `docs/claude-billing.md`). Off by default.
 * The key itself is never in the settings: they name it by a secret
 * reference (`api_keys`, `model/secretRef.ts`); main resolves it at the SDK
 * backend's start and hands it over in a file the backend reads and deletes,
 * into the SDK's `env` option as `ANTHROPIC_API_KEY`, nowhere else.
 */
export const CLAUDE = {
  name: "claude",
  docs: "docs/claude-billing.md",
  note: `ここにキーは書かない: ここに書くのはキーの参照（api_keys。DevHub の保存先 — macOS ではキーチェーン、ほかでは 0600 のファイル — に DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」で登録したもの）。使う順は、まずサブスクリプション、DevHub が数えた支出が月の上限より下なら API キー（Agent SDK のバックエンド。プランの月の API クレジットで払える）、次にプランの追加の使用量、それから再び API キー。キーの作り方: サードパーティのアプリに API キーを渡す OAuth や CLI の道はない（Claude Code 自身の Console へのログインは Claude Code の中だけのもので、使い回せない）ので、マスターが Claude Console で作る。まず claude.ai でプランに Console の組織を結びつけ（Settings > Billing > API credits）、月のクレジットがそこに入るようにする。API キー: その組織で Console > Settings > API keys（platform.claude.com/settings/keys）。それからマスターが DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」で Claude の API キーとして登録する（api_keys が空なら、DevHub がそのとき api_keys = ["devhub://local/anthropic-api-key"] を書く）。値は表示しない。`,
  keys: {
    /**
     * Run a Claude Agent on its Agent SDK backend with the API key while the
     * subscription's window is full, and back on the CLI once it resets
     * (`docs/claude-billing.md`).
     */
    api_switch: setting(
      { type: "boolean" },
      {
        default: false,
        means:
          "Claude の 5 時間枠か週間枠がいっぱいの間（やエージェントが上限で止まったとき）、このマシンの Claude GUI エージェントを、番と番の間に同じセッションのまま、API キーで Agent SDK のバックエンドで動かす。枠がリセットされたら idle のときに CLI とサブスクリプションに戻る。その間に始まる新しい Claude のセッションは SDK で始まる。エージェントには API の印が出る。api_keys にキーが要る。",
        example: true,
        row: {
          label: "サブスクリプションが上限のとき API キーを使う",
          help: "SSH ホスト上のエージェントは切り替えない。",
        },
      },
    ),
    /**
     * What a stop at the 5-hour limit does with `api_switch` on: `ask` (the
     * Agents stopped at it carry 「API で続ける」/「待つ」), `auto` (switch at
     * once), `never` (wait for the reset).
     */
    api_switch_five_hour: setting(
      { type: "enum", values: ["ask", "auto", "never"] },
      {
        default: "ask",
        means:
          "api_switch がオンでキーが指定されているときに、Claude の 5 時間枠を使い切って止まったらどうするか。ask: 止まったエージェントに「API で続ける」（すべてをすぐ API キーに切り替えて続ける）と「待つ」（リセットを待つ）を出し、通知はまとめて 1 つ。答えがなければリセットで消え、サブスクリプションでの再開はいつもどおり続く。auto: すぐ切り替える。never: いつも待つ。週間枠は、これによらず api_switch_weekly_percent でひとりでに切り替わる。",
        example: "auto",
        row: {
          label: "5 時間枠を使い切ったとき",
          help: "確認する: 止まったエージェントに「API で続ける」と「待つ」を出す。答えなければリセットを待つ。",
          values: {
            ask: "確認する",
            auto: "自動で切り替える",
            never: "切り替えない: リセットを待つ",
          },
        },
      },
    ),
    /** The weekly window's percentage at which a Claude Agent switches to the API key; the 5-hour switches at 100. */
    api_switch_weekly_percent: setting(
      { type: "number", integer: true, minimum: 1, maximum: 100 },
      {
        default: 100,
        refused: NOT_TAKEN,
        means:
          "api_switch がオンのとき、Claude のエージェントが API キーに切り替わる週間枠の使用量。5 時間枠は使い切ったとき（100）だけ切り替わる。下げると、週間枠の一部を自分の対話の作業に残せる。週間枠がこれを下回り（5 時間枠が 100 未満）になったら、idle のときに戻る。100: 週間枠を使い切ったときだけ。",
        example: 80,
        row: {
          label: "週間の切り替え点",
          name: "週間の切り替え点（パーセント）",
          help: "5 時間枠は使い切ったときだけ移す。",
          refused: () => "1 から 100 までの整数にしてください。",
        },
      },
    ),
    /** While DevHub's tracked API spend is below the monthly limit, use the API key before the plan's extra usage. */
    api_before_extra_usage: setting(
      { type: "boolean" },
      {
        default: true,
        means:
          "今月 DevHub が数えた API の支出が api_monthly_limit_usd より下なら、プランの追加の使用量より先に API キーを使う。false: 追加の使用量が先で、それがオフか使い切ったら API キー（やはり上限より下のときだけ）。",
        example: true,
        row: {
          label: "Extra usage より先に API クレジットを使う",
          help: "オフ: Extra usage を使い切ってから API キーを使う。",
        },
      },
    ),
    /**
     * The hard monthly limit on DevHub's tracked API spend, in USD (its own
     * Agents' API-billed requests this calendar month, UTC). 0:
     * DevHub never runs Claude on the API. Above 0: the API backend is chosen
     * only while the tracked spend is below it.
     */
    api_monthly_limit_usd: setting(
      { type: "number", minimum: 0 },
      {
        default: 0,
        refused: NOT_TAKEN,
        means:
          "DevHub が数えた API の支出の月の上限: DevHub 自身のエージェントがこの暦月（UTC）に API バックエンドで行った要求を定価で数える。数えるのは DevHub 自身のキーの使用だけで、ほかでの使用は数えない。0: api_switch がオンでキーがあっても、DevHub は Claude を API で動かさない。0 より大きければ、数えた支出がそれより下で、API がクレジットの残高不足を返していない間だけ API キーを選ぶ（週の切り替え、5 時間の auto と ask、新しいセッション）。DevHub の価格表に価格のないモデルの要求は、表で最も高い価格で数える。上限に達すると、API のエージェントは idle のときにサブスクリプションに戻り、通知は 1 つ。プランのクレジットか予算の許す値にする。何も仮定しない。",
        typeNote: "（米ドル）",
        example: 50,
        row: {
          label: "月間の API 上限",
          help: "米ドル。DevHub での使用分だけを数える。",
          refused: () =>
            "0 以上の数にしてください（0 なら API を使いません）。",
        },
      },
    ),
    /**
     * Claude subscriptions DevHub may move a GUI Agent between, in the order
     * to use them: when the one an Agent is on runs out, it goes on on the
     * next with room (`main/agent/claudeAccounts.ts`,
     * `docs/multi-account.md`). Empty: no switching between accounts. That
     * each is a profile of kind `claude` is a rule between two tables
     * (`validateConfig`).
     */
    accounts: setting(
      { type: "list", of: { type: "string" } },
      {
        default: [],
        refused: NOT_TAKEN,
        takes:
          "`claude` の種類のエージェントプロファイルの ID のリスト（同じ ID は 1 回だけ）",
        rule: twice,
        means: `複数の Claude のサブスクリプション。1 つにつき 1 プロファイル（それぞれの CLAUDE_CONFIG_DIR でサインイン済み）を、使う順に。このマシンの GUI エージェントのアカウントが尽きたら（枠が切り替えの点に達したか、番が上限で止まった）、エージェントは番と番の間に同じ会話のまま、余裕のある次のアカウントで続ける: セッションファイルをそのアカウントの設定フォルダに写し、CLI が再開する。すべてのアカウントが尽きてはじめて api_switch（API キー）かリセット待ちになる。切り替えのたびに通知 1 つとログ 1 行。空か 1 アカウント: アカウント間で切り替えない。各 id は kind claude のエージェントプロファイル。例: ["claude", "claude-b"] と、env で CLAUDE_CONFIG_DIR を自分のフォルダ（絶対パス）にした 2 つ目のプロファイル。docs/multi-account.md を参照。`,
        typeNote: "（kind claude のエージェントプロファイルの id）",
        example: ["claude"],
      },
    ),
    /**
     * The API keys, in the order to use them; one key is a list of one. When
     * the API refuses the key in use for want of credit, the next one is used
     * (`main/agent/apiKeyPool.ts`). Empty: no key, and the API backend is
     * never chosen.
     */
    api_keys: setting(
      { type: "list", of: { type: "string" } },
      {
        default: [],
        refused: NOT_TAKEN,
        takes: "シークレットの参照のリスト（同じ参照は 1 回だけ）",
        secret: ({ path }) => ({
          kind: "claude-key",
          index: Number(path[path.length - 1]),
        }),
        rule: twice,
        means: `API バックエンドの API キーを、シークレットの参照で、使う順に（1 つのキーは 1 つだけの並び）。devhub://<名前空間>/<名前> は DevHub の保存先（DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」で登録したもの）、op://… は 1Password（この起動で読むのに失敗するまでは使えるキーと見なす）。Agent SDK のバックエンドを始めるたびに DevHub が値を読み、ブリッジが読んで消すファイルで渡す。SDK の env オプション（ANTHROPIC_API_KEY）にだけ入る。使っているキーを API がクレジット不足で断ったら、API のエージェントは次のキーで続ける。すべてのキーが断られてはじめて API は尽きる。claude.accounts とは独立: クレジットはサブスクリプションではなくキーの Console の組織のもの。空: キーなし、API では動かさない。`,
        typeNote: "（シークレットの参照）",
        example: [
          "devhub://work/anthropic-api-key",
          "devhub://local/anthropic-api-key.personal",
        ],
        machine: true,
        row: {
          label: "API キーを使う順",
          help: "上から使い、残高がなくて断られたら次を使う。",
          add: "シークレットの参照を追加",
          placeholder: DEFAULT_API_KEY,
          trimmed: true,
          refused: (typed) =>
            namedRefProblem(typed) ?? "同じ参照がもう一覧にあります。",
        },
      },
    ),
    // A key is a secret reference in `api_keys` (`docs/secrets.md`).
    api_key_secret: {
      moved: `\`[claude] api_keys\` にシークレットの参照で書きます（1 つのキーは 1 つだけの並び: \`api_keys = ["devhub://${DEFAULT_NAMESPACE}/<名前>"]\`）。コマンドラインの「${MIGRATE_SECRETS}」を実行すると、保存先の項目を \`devhub://${DEFAULT_NAMESPACE}/<名前>\` に移し、この行を \`api_keys\` に書き換えます。`,
    },
    api_key_env: {
      removed: `DevHub は API キーを環境変数から読みません。キーを${SECRETS_PAGE}で \`devhub://${DEFAULT_NAMESPACE}/<名前>\` として登録し、\`[claude] api_keys = ["devhub://${DEFAULT_NAMESPACE}/<名前>"]\` に書いてください。`,
    },
  },
} as const satisfies ConfigTable;

export type ClaudeConfig = TableValues<typeof CLAUDE>;
