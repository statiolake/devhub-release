import { planWindowName } from "../usage.js";
import {
  GO_ON_BY_API_LABEL,
  WAIT_FOR_RESET_LABEL,
  API_KEY_VARIABLE,
} from "../apiKey.js";
import { migrates } from "./names.js";
import { firstTwice } from "../twice.js";
import {
  DEFAULT_API_KEY,
  namedRefProblem,
  SECRETS_PAGE,
  DEVHUB_FORM,
  STORE_KEPT_IN,
  DEFAULT_REF_FORM,
} from "../secretRef.js";
import {
  setting,
  type ConfigTable,
  type ValueRefusal,
  type TableValues,
} from "./declare.js";

/** The plan's two windows, as the person reads them. */
const FIVE_HOUR = planWindowName("five-hour");
const WEEKLY = planWindowName("weekly");

/** What a value `[claude]` does not take is refused by. */
const NOT_TAKEN = "invalid_claude";

/** The refusal of a list that has one of its entries twice. */
function twice(values: readonly string[]): ValueRefusal | undefined {
  return firstTwice(values, (one) => one) === undefined
    ? undefined
    : { code: NOT_TAKEN };
}

/**
 * `[claude]`: what Claude Agents' CLIs are billed to — the subscription, or
 * the API key while the subscription is out (`main/agent/claudeBilling.ts`,
 * `docs/claude-billing.md`). Off by default. The key itself is never in the
 * settings: they name it by a secret reference (`api_keys`,
 * `model/secretRef.ts`); main resolves it at each start of a CLI on it and
 * hands it over in a file on the Agent's machine that the start reads into
 * `ANTHROPIC_API_KEY` and deletes, nowhere else.
 */
export const CLAUDE = {
  name: "claude",
  docs: "docs/claude-billing.md",
  note: `ここにキーは書かない: ここに書くのはキーの参照（api_keys。DevHub の保存先 — ${STORE_KEPT_IN} — に ${SECRETS_PAGE}で登録したもの）。使う順は、まずサブスクリプション、DevHub が数えた支出が月の上限より下なら API キー（同じ CLI に ${API_KEY_VARIABLE} で渡す。プランの月の API クレジットで払える）、次にプランの追加の使用量、それから再び API キー。キーの作り方: サードパーティのアプリに API キーを渡す OAuth や CLI の道はない（Claude Code 自身の Console へのログインは Claude Code の中だけのもので、使い回せない）ので、マスターが Claude Console で作る。まず claude.ai でプランに Console の組織を結びつけ（Settings > Billing > API credits）、月のクレジットがそこに入るようにする。API キー: その組織で Console > Settings > API keys（platform.claude.com/settings/keys）。それからマスターが ${SECRETS_PAGE}で Claude の API キーとして登録する（api_keys が空なら、DevHub がそのとき api_keys = ["${DEFAULT_API_KEY}"] を書く）。値は表示しない。`,
  keys: {
    /**
     * Run a Claude Agent's CLI on the API key while the subscription's
     * window is full, and back on the subscription once it resets
     * (`docs/claude-billing.md`).
     */
    api_switch: setting(
      { type: "boolean" },
      {
        default: false,
        means: `Claude の ${FIVE_HOUR}か${WEEKLY}がいっぱいの間（やエージェントが上限で止まったとき）、Claude GUI エージェント（SSH ホスト上のものも）を、番と番の間に同じセッションのまま、API キーで動かす。枠がリセットされたら idle のときにサブスクリプションに戻る。その間に始まる新しい Claude のセッションは API キーで始まる。エージェントには API の印が出る。api_keys にキーが要る。`,
        example: true,
        row: {
          label: "サブスクリプションが上限のとき API キーを使う",
          help: "SSH ホスト上のエージェントも、このマシンと同じアカウントにサインインしているものとして切り替える。",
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
        means: `api_switch がオンでキーが指定されているときに、Claude の ${FIVE_HOUR}を使い切って止まったらどうするか。「${GO_ON_BY_API_LABEL}」はすべてをすぐ API キーに切り替えて続け、通知はまとめて 1 つ。${WEEKLY}は、これによらず api_switch_weekly_percent でひとりでに切り替わる。`,
        example: "auto",
        row: {
          label: `${FIVE_HOUR}を使い切ったとき`,
          help: `確認する: 止まったエージェントに「${GO_ON_BY_API_LABEL}」と「${WAIT_FOR_RESET_LABEL}」を出す。答えなければリセットを待つ。`,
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
        means: `api_switch がオンのとき、Claude のエージェントが API キーに切り替わる${WEEKLY}の使用量。下げると、${WEEKLY}の一部を自分の対話の作業に残せる。${WEEKLY}がこれを下回り（${FIVE_HOUR}が 100 未満）になったら、idle のときに戻る。`,
        example: 80,
        row: {
          unit: "%",
          label: "週間の切り替え点",
          help: `${FIVE_HOUR}は使い切ったときだけ移す。`,
        },
      },
    ),
    /** While DevHub's tracked API spend is below the monthly limit, use the API key before the plan's extra usage. */
    api_before_extra_usage: setting(
      { type: "boolean" },
      {
        default: true,
        means:
          "プランの追加の使用量より先に API キーを使う。どちらが先でも、API キーは今月 DevHub が数えた API の支出が api_monthly_limit_usd より下のときだけ。",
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
          "DevHub が数えた API の支出の月の上限: DevHub 自身のエージェントがこの暦月（UTC）に API バックエンドで行った要求を定価で数える。数えた支出がこれより下で、API がクレジットの残高不足を返していない間だけ API キーを選ぶ（週の切り替え、5 時間の auto と ask、新しいセッション）。DevHub の価格表に価格のないモデルの要求は、表で最も高い価格で数える。上限に達すると、API のエージェントは idle のときにサブスクリプションに戻り、通知は 1 つ。プランのクレジットか予算の許す値にする。何も仮定しない。",
        example: 50,
        row: {
          unit: "米ドル",
          label: "月間の API 上限",
          help: "DevHub での使用分だけを数える。0 なら、ほかの設定によらず API を使わない。",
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
          // The setting is the list and `path` its entry's: the last step is the index.
          index: path.at(-1) as number,
        }),
        rule: twice,
        means: `API バックエンドの API キー（1 つのキーは 1 つだけの並び）。${DEVHUB_FORM} は DevHub の保存先（${SECRETS_PAGE}で登録したもの）、op://… は 1Password（この起動で読むのに失敗するまでは使えるキーと見なす）。API キーで CLI を始めるたびに DevHub が値を読み、エージェントのマシンに置いたファイルで渡す。起動のときに読まれて消え、CLI の ${API_KEY_VARIABLE} にだけ入る。すべてのキーが断られてはじめて API は尽きる。claude.accounts とは独立: クレジットはサブスクリプションではなくキーの Console の組織のもの。空: キーなし、API では動かさない。`,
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
      moved: `\`[claude] api_keys\` にシークレットの参照で書きます（1 つのキーは 1 つだけの並び: \`api_keys = ["${DEFAULT_REF_FORM}"]\`）。${migrates("この行", "api_keys")}`,
    },
    api_key_env: {
      removed: `DevHub は API キーを環境変数から読みません。キーを${SECRETS_PAGE}で \`${DEFAULT_REF_FORM}\` として登録し、\`[claude] api_keys = ["${DEFAULT_REF_FORM}"]\` に書いてください。`,
    },
  },
} as const satisfies ConfigTable;

export type ClaudeConfig = TableValues<typeof CLAUDE>;
