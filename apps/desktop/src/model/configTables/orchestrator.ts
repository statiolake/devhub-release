/**
 * `[orchestrator]` (`docs/orchestrator.md`, "Settings"): where the
 * orchestrator agent runs, how it is started, and what it is told when
 * something happens.
 *
 * A setting without a row has one of its own in Settings
 * (`settings/OrchestratorGroup.tsx`), or is set in the file.
 */

import { retiredWord } from "../retiredWords.js";
import { CLAUDE_EFFORTS } from "../cliDefaults.js";
import { isSlug } from "../ids.js";
import { isHomeOrAbsolutePath } from "../homePath.js";
import { secretRuleSentence } from "../profileSecrets.js";
import { injectedTextProblem } from "../injectedTexts.js";
import {
  DEFAULT_ORCHESTRATOR_PERMISSIONS,
  permissionProblem,
} from "../orchestratorPermissions.js";
import { clockMinutes } from "../autoOff.js";
import {
  EVENT_PLACEHOLDER,
  eventPatternProblem,
  isTimerName,
} from "../orchestratorEvents.js";
import { timeLength } from "../amounts.js";
import { intervalProblem } from "../interval.js";
import { projectRefProblem, sameProject } from "../projectRef.js";
import { PURPOSES, purposeRow, type Purpose } from "../orchestratorPurposes.js";
import {
  PLAN_REVIEW_EVERY_MS,
  SAVING_MAX_RUNNING,
} from "../orchestratorModes.js";
import {
  parseProjectWorkflows,
  projectWorkflowsDocument,
  type ProjectWorkflows,
} from "../projectWorkflow.js";
import {
  setting,
  unreadableValueWords,
  type ConfigSetting,
  type ConfigTable,
  type OwnValue,
  type TableValues,
  type ValueRefusal,
} from "./declare.js";
import { refuseValue } from "./fileValues.js";
import {
  modelNameRule,
  oneSourceEach,
  SECRETS_MOVED,
  secretVariables,
  variables,
} from "./names.js";

/** What a value `[orchestrator]` does not take is refused by. */
const REFUSED = {
  code: "invalid_orchestrator",
} as const satisfies ValueRefusal;

/** What the Orchestrator is sent, with the events in it. */
const PROMPT = {
  takes:
    "空でなく、ヌル文字のない文言（{EVENT} はイベントに、{EVENT_JSON} は同じものの JSON に置き換わる）",
  rule: (prompt: string) =>
    prompt.trim() === "" || prompt.includes("\0") ? REFUSED : undefined,
} as const;

/** An interval of `least` seconds or more. */
const interval = (least: number) =>
  ({
    takes: `90s、5m、1h30m のような、${String(least)}s 以上で 7 日までの間隔`,
    typeNote: `（間隔。${String(least)}s 以上）`,
    rule: (text: string) =>
      intervalProblem(text, least * 1000) ? REFUSED : undefined,
  }) as const;

/** An hour of `auto_off`; that the two are not one is a rule between them. */
const HOUR = {
  takes: "20:00 や 05:00 のような時刻",
  rule: (hour: string) =>
    clockMinutes(hour) === undefined ? REFUSED : undefined,
} as const;

/** The one row of the two hours of `auto_off`. */
const NIGHT = {
  label: "夜間の時間帯",
  help: "終了時刻は含まない。",
} as const;

/** What is said of the first of `patterns` that names an event DevHub no longer has. */
function retiredSaid(patterns: readonly string[]): string | undefined {
  for (const pattern of patterns) {
    const said = retiredWord("orchestrator.events", pattern.replace(/^!/u, ""));
    if (said !== undefined)
      return `${JSON.stringify(pattern)} は DevHub にもうないイベントの種類です: ${said}。このパターンを消してください。`;
  }
  return undefined;
}

const TEXT = { type: "string" } as const;
const TEXTS = { type: "list", of: TEXT } as const;

/** What `primary_entry_point` must be, said when it is not. */
const PRIMARY_ENTRY_POINT_RULE =
  "Project のワークフローごとに、ちょうど 1 つの状態に primary_entry_point = true を付け、その状態に entry の表を置いてください（DevHub は起動時に、どれにも当てはまらないタスクをそこへ入れます: docs/orchestrator.md「Reading and entering」）。";

/** What `drop` must be, said when it is not. */
const DROP_RULE =
  "drop = true は、DevHub が規則でタスクを外す状態の印です（docs/orchestrator.md「Workflows」）。値は true だけで、entry のある状態や primary_entry_point の状態には付けられません。";

const LEADER_FORKS =
  "リーダーのターンは（メンバーのエスカレーションへのリーダーの代理判断も）すべて、`orchestrator.model` と `orchestrator.effort` で動くリーダーのフォークです。そのモデルを使うなら、そちらに書いてください。";

/** How a member's profile is chosen: by the leader, at each start. */
const MEMBER_PROFILE_CHOSEN =
  "メンバーのプロファイルは、起動のたびにリーダーが各プロファイルの得意・不得意（`[[agent_profiles]]` の `description`）と、そのプランの残りの使用量から選びます。用途ごとの順序はもう使いません。得意・不得意は各プロファイルの `description` に書いてください。";

/** Where `[orchestrator.tiers]` went: DevHub's own launches per purpose; members, the leader's choice. */
function purposesMoved(): string {
  return `DevHub 自身の起動は用途ごとのプロファイルになりました。\`[orchestrator.purposes]\` に ${PURPOSES.map((one) => `\`${one}\``).join("、")} を（それぞれプロファイル ID かその順序付きリスト、例: \`gate_checker = ["claude-haiku", "codex-mini"]\`）、それと \`orchestrator.usage_limit_percent\` を書きます。${MEMBER_PROFILE_CHOSEN}`;
}

/** Where a blocking lane went: `work`, a state of the Project's workflow. */
function lanesMoved(work: "waiting" | "paused"): string {
  return `Project のワークフローに置き換わりました。レーンごとに \`[[orchestrator.github.workflows."OWNER/NUMBER"]]\` の状態を、\`work = "${work}"\` と \`when = [{ fact = "issue.state", equals = "open" }, { fact = "issue.lane", equals = "<lane>" }]\` で書きます（\`docs/orchestrator.md\` の「Workflows」）。`;
}

const SAID_ONCE =
  "対応が必要なことは、始まったときに一度だけ伝えます（時間が来ても再送しません）。";

/** What a key of a workflow's state must be, by the key: said when it is not. */
const WORKFLOW_KEY_RULES: Readonly<Record<string, string>> = {
  primary_entry_point: PRIMARY_ENTRY_POINT_RULE,
  drop: DROP_RULE,
  approval:
    'approval = "<step>" は、タスクがこの状態に入る前にマスターが許す工程（それを名指すエスカレーション: --step）の名前です。空でない文字列で、primary_entry_point の状態や drop の状態には付けられません。',
  exit_approval:
    'exit_approval = "<step>" は、タスクがこの状態を出る前にマスターが許す工程（それを名指すエスカレーション: --step）の名前です。許しなく出たことはメンバーとリーダーに伝え、書き戻しません。空でない文字列で、done = "auto" の状態や drop の状態には付けられません。',
};

const WORKFLOWS_EXAMPLE = {
  "my-org/7": [
    {
      name: "open",
      work: "active",
      primary_entry_point: true,
      entry: { assign_to_me: true },
      when: [
        { fact: "issue.state", equals: "open" },
        { fact: "issue.assigned_to_me", equals: true },
      ],
    },
    {
      name: "担当が他の人",
      work: "paused",
      when: [
        { fact: "issue.state", equals: "open" },
        { fact: "issue.assigned_to_me", equals: false },
      ],
    },
    {
      name: "closed",
      done: "auto",
      when: [
        { fact: "issue.state", equals: "closed" },
        { fact: "cards.all_closed", equals: true },
      ],
    },
  ],
};

/** `[[orchestrator.github.workflows."OWNER/NUMBER"]]`: the states of a Project's tasks (`model/projectWorkflow.ts`). */
const WORKFLOWS: OwnValue<ProjectWorkflows> = {
  read: (written, path) =>
    parseProjectWorkflows(written, (at, hint) =>
      refuseValue(
        {
          code: "invalid_type",
          hint: hint ?? WORKFLOW_KEY_RULES[at[at.length - 1] ?? ""],
        },
        [...path, ...at],
      ),
    ),
  document: projectWorkflowsDocument,
  type: "table of Project references to arrays of workflow states",
  means:
    '結びつけた Issue と、登録した Project で見た事実からタスクを分類する。各状態は条件、作業のモード、任意の entry の置き場所を宣言する。Project ごとにちょうど 1 つの状態が primary_entry_point = true で entry を持つ: DevHub の起動時、Issue がどの状態にも当てはまらないタスクはすべてそこへ入れる（ログに残し、リーダーに伝える）。approval = "<step>" の状態には、その工程についてのメンバーのエスカレーション（--step）にマスターの答えが「すすめてよい」のときだけ入る（留まるのは止めず、出ると使い切る）。exit_approval = "<step>" の状態はそれがあるときだけ出られる。どちらかを工程なしで越える GitHub での移動は、移動ごとに 1 度メンバー、リーダー、マスターに伝え、書き戻さない。事実 approved（contains = "<step>"、not = true）は、その工程がまだ進んでいない間だけ状態に当てはまる（1 つのレーンの 2 つの状態のため）。done はその状態でのタスクの完了の仕方: "confirm"（task done が done を上げ、マスターの 完了 で閉じる）、"self"（task done で確かめずにすぐ閉じる。完了 と同じ）、"auto"（タスクがその状態に入るとすぐ DevHub が規則で閉じる — いつかは自分の when が言う。例: { fact = "cards.all_closed", equals = true }。エージェントを止め、ワークツリーを消す。そうした状態は work も entry も持たない）。done がなければ、そこでは task done を断る。drop = true の状態（entry や primary_entry_point とは使えない）のタスクは規則で外す: DevHub は追跡をやめてリーダーに伝える。GitHub には触れない。状態の mute = ["ci_failing", "review_comments", …] は、タスクがその状態にある間は知らせない、タスクのカードで見るイベント（ci_failing、review_comments、review_approved、changes_requested、conflict、comment、mention、pr_closed、issue_closed、pr_under_closed_issue、cards_closed）を並べる。docs/orchestrator.md の Project workflows を参照。',
  example: WORKFLOWS_EXAMPLE,
};

/** `[orchestrator.purposes]`: a list of profiles, by priority. */
const purpose = <const F extends { readonly means: string }>(says: F) =>
  setting(TEXTS, {
    alone: true,
    refused: () => ({ code: "invalid_orchestrator_purpose" }),
    kept: (ids) => ids.map((id) => id.trim()),
    rule: (ids) =>
      ids.length === 0 || !ids.every(isSlug)
        ? { code: "invalid_orchestrator_purpose" }
        : undefined,
    typeNote: "（GUI プロファイルの id。優先順）",
    example: ["claude"],
    ...says,
  });

export const ORCHESTRATOR = {
  name: "orchestrator",
  note: "Orchestrator の動き方（その憲章）は DevHub のもの。ルート自身のスキル（make-progress など）が足すのはチームの知識だけ（チームのレーンや列の扱いなど）で、イベントの扱い、エスカレーション、ゲート、配送を言い直さない。書き方は /devhub-orchestrator スキルを見る。",
  rule: oneSourceEach,
  docs: "docs/orchestrator.md#settings-orchestrator",
  keys: {
    /** Its skills and instructions are the ones the folder has; the window's Start makes it when it is missing. */
    root: setting(TEXT, {
      default: "~/orchestrator",
      takes: "絶対パスか ~/ で始まるパス（または ~ だけ）",
      rule: (root) => (isHomeOrAbsolutePath(root) ? undefined : REFUSED),
      means: "Orchestrator が動くフォルダ。そのスキルはこのフォルダのもの。",
      typeNote: ": 絶対パスか ~/ のパス",
      example: "~/work/orchestrator",
      machine: true,
      row: {
        label: "フォルダ",
        name: "Orchestrator のフォルダ",
        help: "このフォルダのスキルと指示（CLAUDE.md など）で動く。",
        emptyAtDefault: true,
        mono: true,
      },
    }),
    /**
     * The model of the orchestrator's own session (the router) and of every
     * fork of it, one for each delivery (`main/orchestrator/forks.ts`): only a
     * gate check is a fresh session, on `purposes.gate_checker`. It always
     * runs Claude Code; there is no profile of its own.
     */
    model: setting(TEXT, {
      ...modelNameRule(REFUSED.code),
      means: "Orchestrator のセッションの --model。なし: agents.claude.model。",
      example: "opus",
      row: {
        label: "モデル",
        name: "Orchestrator のモデル",
        help: "空: エージェントの Claude のモデル。",
        mono: true,
        trimmed: true,
      },
    }),
    effort: setting(
      { type: "enum", values: CLAUDE_EFFORTS as readonly string[] },
      {
        refused: REFUSED.code,
        means:
          "Orchestrator のセッションの effort（--effort）。なし: agents.claude.effort。",
        example: "high",
        row: { label: "Effort", name: "Orchestrator の Effort" },
      },
    ),
    init_prompt: setting(TEXT, {
      ...PROMPT,
      means: "最初の配送の文言。なし: event_prompt。",
      typeNote: "（{EVENT} 入り）",
      example: "/start-orchestrating {EVENT}",
      row: {
        label: "開始メッセージ",
        name: "Orchestrator の開始メッセージ",
        help: "空: init イベントのイベントメッセージ。",
        placeholder: "init 用のイベントメッセージ",
      },
    }),
    /** In the leader's charter (section 14), in place of `DEFAULT_WORKER_GUIDE`. */
    worker_guide: setting(TEXT, {
      kept: (guide) => (guide.trim() === "" ? undefined : guide),
      means:
        "各メンバーのプロファイルを選ぶ方針を自然な言葉で。リーダーの憲章に入り、リーダーは起動のたびに各プロファイルの説明とプランの残り（profile list）から --profile を選ぶ。なし: 短い組み込みの既定。",
      typeNote: "（複数行）",
      example:
        "残りが同じくらいなら Claude を優先。設計の判断が要る仕事は説明に「設計」とあるものから。\n",
      row: {
        label: "メンバーの指針",
        name: "Orchestrator のメンバーの指針",
        help: "リーダーの憲章に入る。",
        placeholder:
          "実装は通常は Sonnet、重ければ Opus。レビュー系は Codex が得意。調査は…",
      },
    }),
    event_prompt: setting(TEXT, {
      default: EVENT_PLACEHOLDER,
      ...PROMPT,
      means:
        "イベントを届けるたびの文言。なし: DevHub の既定。スキルを呼んでもよい。",
      typeNote: "（{EVENT}（か {EVENT_JSON}）入り）",
      example: "/make-progress {EVENT}",
      row: {
        label: "イベントメッセージ",
        name: "Orchestrator のイベントメッセージ",
        help: "{EVENT} はイベントの行に、{EVENT_JSON} はその JSON に置き換わる。",
      },
    }),
    env: variables({
      means: `すべての Orchestrator のセッションの環境。プロファイルと同じ規則でキーは書かない: ${secretRuleSentence()} 値のあるものは保存せず、ファイルにそれがある間は Orchestrator のセッションを始めず、そう通知し続ける。`,
      example: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "256000" },
    }),
    secret_env: secretVariables(
      ({ path }) => ({
        kind: "orchestrator",
        variable: String(path[path.length - 1]),
      }),
      {
        means:
          "すべての Orchestrator のセッションの、値がシークレットの変数を参照で。agent_profiles[].secret_env と同じ規則。",
        example: { GH_TOKEN: "devhub://local/github-token" },
      },
    ),
    secrets: SECRETS_MOVED,
    texts: {
      each: setting(TEXT, { means: "", example: "" }),
      rule: (
        texts: Readonly<Record<string, string>>,
      ): ValueRefusal | undefined => {
        for (const [name, text] of Object.entries(texts)) {
          const hint = injectedTextProblem(name, text);
          if (hint !== undefined)
            return { code: "invalid_orchestrator_text", at: [name], hint };
        }
        return undefined;
      },
      type: "table NAME = string",
      means:
        "DevHub の差し込み文面（メンバーとリーダーに伝えること: 話し手の頭、答え、促し、fork の枠）を名前で置き換える。それぞれ自分の {PLACEHOLDER} だけを取り、知らない名前やプレースホルダーは断る。名前と既定は下の「差し込み文面」。",
      example: { leader_prefix: "リーダー: " },
    },
    /**
     * `eventAllowed`; `devhub.init` always goes. Everything by default: each
     * kind left is a signal it acts on, and there is no chatter to filter
     * (`docs/orchestrator.md`, "What goes to the leader, and how").
     */
    events: setting(TEXTS, {
      default: ["*"],
      takes:
        "イベントの種類（gate.check）、ファミリー（timer.*）、* の並び（前に ! を付けるとそれを除く）",
      rule: (events) => {
        const hint = retiredSaid(events);
        if (hint !== undefined) return { ...REFUSED, hint };
        return events.some(eventPatternProblem) ? REFUSED : undefined;
      },
      means: "どのイベントの種類が届くか。",
      typeNote: '（イベントの種類のパターン: "*"、"task.*"、"!timer.*"）',
      example: ["*", "!timer.*"],
      row: {
        label: "イベント",
        name: "Orchestrator のイベント",
        help: "カンマ区切り。!type で除外。空: すべて。",
        emptyAtDefault: true,
        mono: true,
      },
    }),
    permissions: setting(TEXTS, {
      default: DEFAULT_ORCHESTRATOR_PERMISSIONS,
      // Which entry is not one, and why.
      rule: (permissions) => {
        const hint = permissions
          .map(permissionProblem)
          .find((one) => one !== undefined);
        return hint === undefined ? undefined : { ...REFUSED, hint };
      },
      means: `Orchestrator が聞かずに実行してよいもの: DevHub が Orchestrator のすべてのセッションの最初のメッセージでマスターに代わってこの許可を言い、auto モードの分類器がマスターの言葉として受け取る（--allowedTools の規則ではないので、呼び出しごとに判断される）。取り消せない操作（delete、force、push、merge、release、deploy、publish）は決して許さない。${unreadableValueWords("[]", "何も許可しない")}`,
      typeNote:
        '（`devhub --tell` のコマンドの先頭の語: "agent stop"、"task"）',
      example: ["agent new", "agent stop", "escalation screen", "task"],
      permission: {
        closed: (): readonly string[] => [],
        said: "読み取れないあいだは、Orchestrator に何も許可しません（DevHub の既定の一覧も使いません）。何も許可しないなら `[]` と書き、既定に戻すにはキーを消してください。",
      },
      row: {
        label: "許可",
        name: "Orchestrator の許可",
        help: "カンマ区切り。取り返しのつかない操作（push、merge など）は許可しない。",
        emptyAtDefault: true,
        mono: true,
      },
    }),
    /** The switch and the way back are `main/orchestrator/mode.ts`'s. */
    saving_threshold: setting(
      { type: "number", integer: true, minimum: 1, maximum: 100 },
      {
        default: 80,
        refused: REFUSED.code,
        means:
          "アカウントのどれかの枠（7 日の Opus のようなモデルごとの週は数えない）がこのパーセントになると Full から Saving に切り替わり、リセットされると戻る。Saving は同時に動く数が少ない Full で、ほかは変わらない。",
        typeNote: "（パーセント）",
        example: 70,
        row: {
          label: "節約のしきい値",
          name: "Orchestrator の節約のしきい値",
          help: "プランの枠がこれ以上になると Full から Saving に切り替わり、リセットで戻る。",
          emptyAtDefault: true,
          mono: true,
        },
      },
    ),
    /** A task with an agent on it, at work or stopped; the run queue's head starts as a slot frees. */
    max_running: setting(
      { type: "number", integer: true, minimum: 1, maximum: 20 },
      {
        default: 5,
        refused: REFUSED.code,
        means: `Full のときに同時に動かすタスク（Saving と Off では ${String(SAVING_MAX_RUNNING)} まで）。答えを待っているタスクは数えない。`,
        example: 3,
        row: {
          label: "実行中のタスク",
          name: "Orchestrator の実行中のタスク",
          help: `Full での上限。Saving と Off では ${String(SAVING_MAX_RUNNING)}。`,
          emptyAtDefault: true,
          mono: true,
        },
      },
    ),
    /** A delivery: an event batch, the person's words, an agent handed over (`main/orchestrator/forks.ts`). */
    fork_deliveries: setting(
      { type: "boolean" },
      {
        default: true,
        means:
          "DevHub が配送ごとに Orchestrator のセッションを fork する。false: Orchestrator が自分で fork する。",
        example: false,
        row: {
          label: "配信ごとにフォーク",
          help: "オフ: すべての配信を Orchestrator 自身に送る。",
        },
      },
    ),
    /** The profiles of each of `PURPOSES`, by priority (`pickPurposeProfile`). */
    purposes: {
      header: '[orchestrator.purposes] <purpose> = ["<profile id>", …]',
      docs: "docs/orchestrator.md#purposes-orchestratorpurposes",
      note: 'リーダーが選ぶ場のない、DevHub 自身の起動のプロファイル: 短い文の手順、スクリーナー、ゲートの確認役。用途ごとにプロファイル id の並び（1 つでもよい）を優先順に書く。新しいセッションは並びの最初の使えるプロファイル（スクリーナーなら次に quick_text のもの）をそのプランで使い、どのプランも使えないときだけ有料の道（Claude の API キーか追加の使用量）を取る。メンバーのプロファイルはどの用途のものでもない: リーダーが起動のたびに各プロファイルの説明とプランの残り（devhub --tell profile list）から選んで --profile で指す。素のもの、GUI がないもの、いま上限のものは断る。リーダーとその fork は [orchestrator] の model / effort で動く。用途が選ぶのはプロファイルだけで、モデル、ツール、bare はプロファイルのもの。古い `[orchestrator.tiers]`、`purposes.handler`、メンバーの用途（`chore`、`research`、`solver`、`review_light`、`review_deep`）は断る。\n\n```toml\n[orchestrator.purposes]\nquick_text = ["quick-bare"]  # 短い問い\nscreener = ["quick-bare"]  # スクリーナー。なし: quick_text のもの\ngate_checker = ["claude-haiku", "codex-mini"]\n\n[[agent_profiles]]\nid = "quick-bare"\ndisplay_name = "Quick (bare)"\nkind = "claude"\nargs = ["--model", "haiku", "--effort", "low"]  # 小さいモデル、低い effort\nbare = true\nhidden = true\n```',
      keys: {
        // No key but a purpose, and every purpose: another is an error here.
        ...({
          quick_text: purpose({
            means:
              "DevHub の短い文の手順。bare = true のプロファイルなら CLI の一発の実行（claude -p、codex exec）、そうでなければこのプロファイルの新しい GUI セッション: 開いているエスカレーションが 5 つより多いとき、言葉での答えが関わるものを、答えが行ったあとに選ぶ（なし: すべて並べる）。10 分の待ちの確かめのために、メンバーの長い番を判断する（なし: 確かめない）。DevHub が自分で上げた困りごとを、人に知らせる前に読み、なぜうまくいかなかったかを報告に足す（なし: 足さずに知らせる）。この並びの最初の使えるプロファイルを、bare でもそうでなくても使い、ほかは使わない。新しいセッションは最初の使えるプロファイル（サブスクリプションが先、次に有料の道。上限に近くなく、入っているもの）で始まる。",
            row: {
              label: purposeRow("quick_text"),
              name: "Orchestrator の quick_text プロファイル",
              help: "DevHub の短いテキスト処理（問いごとに新しい GUI セッション。bare のプロファイル向け）と、DevHub が見る目標の達成の確認。空: 省略し、その目標は始められない。",
              add: "プロファイルを追加",
              placeholder: "プロファイル ID",
            },
          }),
          screener: purpose({
            means:
              "スクリーナー: 各メンバーのエスカレーションを、その文だけから最初に読み、差し戻すか、マスターかリーダーに回す一発の問い（bare のプロファイルなら CLI の一発の実行、そうでなければ新しい GUI セッション）。この並びの最初の使えるプロファイルを、bare でもそうでなくても（1 回の文の答えで devhub CLI なし）使い、プロファイルのまま（自分のモデルと args）動かす。なしか使えるものがない: quick_text の並び。そこにもなければリーダーだけで審査する。",
            row: {
              label: purposeRow("screener"),
              name: "Orchestrator の screener プロファイル",
              help: "メンバーのエスカレーションを最初に読むスクリーナー（問いごとに新しい GUI セッション。bare のプロファイルも使える）。空: 短い問いのプロファイル。",
              add: "プロファイルを追加",
              placeholder: "プロファイル ID",
            },
          }),
          gate_checker: purpose({
            means:
              "各ゲートの条件が満たされたかだけを確かめる軽いモデル（gate.check のイベントの配送）: fork ではない短い新しいセッション。kind は問わないが、bare のプロファイルは使えない（devhub CLI で答えるため）。なし: Orchestrator 自身のプロファイル。新しいセッションは最初の使えるプロファイル（サブスクリプションが先、次に有料の道。上限に近くなく、入っているもの）で始まる。",
            row: {
              label: purposeRow("gate_checker"),
              name: "Orchestrator の gate_checker プロファイル",
              help: "ゲートの条件の確認だけをする。空: Orchestrator 自身。メンバーのプロファイルはここでは決めず、起動のたびにリーダーが各プロファイルの説明と残りの使用量から選ぶ。",
              add: "プロファイルを追加",
              placeholder: "プロファイル ID",
            },
          }),
        } satisfies Readonly<Record<Purpose, ConfigSetting>>),
        handler: { removed: LEADER_FORKS },
        chore: { removed: MEMBER_PROFILE_CHOSEN },
        research: { removed: MEMBER_PROFILE_CHOSEN },
        solver: { removed: MEMBER_PROFILE_CHOSEN },
        review_light: { removed: MEMBER_PROFILE_CHOSEN },
        review_deep: { removed: MEMBER_PROFILE_CHOSEN },
      },
    },
    usage_limit_percent: setting(
      { type: "number", minimum: 1, maximum: 100 },
      {
        default: 90,
        refused: REFUSED.code,
        means:
          "使用量の枠がこのパーセント以上のプロバイダーは、リセットされるまで [orchestrator.purposes] で飛ばし、そのプロファイルでのメンバーの起動を断る（profile list: member: no）。",
        typeNote: "（パーセント）",
        example: 85,
      },
    ),
    github: {
      header: "[orchestrator.github]",
      note: 'レーンや担当者は Project のワークフローを通してだけ意味を持つ: DevHub はどちらにも自前の規則を持たない（ほかの人が担当する開いた Issue も、状態がそう言わない限り作業する。事実 issue.assigned_to_me、issue.assigned、issue.assignees がそれを言う）。作業がゲートを待つレーンは work = "waiting" の状態、マスターがカードを置いておくレーンは work = "paused"。状態は重なってはならない（完全に当てはまるものが複数あれば選択であって、先勝ちではない）:\n\n```toml\n[orchestrator.github]\nprojects = ["my-org/7"]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "work"\nwork = "active"\nprimary_entry_point = true\nentry = { assign_to_me = true }\nwhen = [\n  { fact = "issue.state", equals = "open" },\n  { fact = "issue.assigned_to_me", equals = true },\n  { fact = "issue.lane", equals = "Blocked", not = true },\n  { fact = "issue.lane", equals = "Parked", not = true },\n]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "blocked"\nwork = "waiting"\nwhen = [\n  { fact = "issue.state", equals = "open" },\n  { fact = "issue.assigned_to_me", equals = true },\n  { fact = "issue.lane", equals = "Blocked" },\n]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "parked"\nwork = "paused"\nwhen = [\n  { fact = "issue.state", equals = "open" },\n  { fact = "issue.assigned_to_me", equals = true },\n  { fact = "issue.lane", equals = "Parked" },\n]\n\n# 割り当ての意味はワークフローが言う (組み込みで読むものはない):\n# ここでは自分に割り当てられていない開いた Issue は、誰も促さずに 待機 (担当が他の人) として待つ。\n[[orchestrator.github.workflows."my-org/7"]]\nname = "担当が他の人"\nwork = "paused"\nmute = ["ci_failing", "review_comments"]  # ほかの人のものの間は、失敗した CI と未解決のレビュースレッドを知らせない\nwhen = [{ fact = "issue.state", equals = "open" }, { fact = "issue.assigned_to_me", equals = false }]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "done"\ndone = "auto"\nwhen = [{ fact = "issue.state", equals = "closed" }, { fact = "cards.all_closed", equals = true }]\n\n[[orchestrator.github.workflows."my-org/7"]]\nname = "closed, pull request open"\nwork = "paused"\nwhen = [{ fact = "issue.state", equals = "closed" }, { fact = "cards.all_closed", equals = false }]\n```\n\nマスターの許しがなければ入れない状態は approval = "<step>" でそう言う（例: approval = "merge" の "merge" の状態）: その工程についてのメンバーのエスカレーション（工程を名指す --step）に、そのときのタスクの前提で「すすめてよい」と答えられてはじめて入る。留まるのは止めず、出ると許しを使い切る。マスターの許しがなければ出られない状態は exit_approval = "<step>" でそう言う（approval と同じく求めて記録する）。どちらかの守りを工程なしで越える GitHub での移動 — エージェントによるものかマスターによるものか DevHub には見分けられない — は書き戻さない: 移動ごとに 1 度、メンバー（戻すか工程を求める）、リーダー、マスターに伝え、その間はどの状態でもないものとして数える。ほかの状態は { fact = "approved", contains = "<step>", not = true } で工程がまだ進んでいないことを言う — 1 つのレーンに前とあとの 2 つの状態。工程はどれかの状態の approval でなければならない。状態の done はそこでタスクをどう完了するかを言う: done = "confirm" は task done で作業の完了を宣言し、マスターが確かめる（done のエスカレーション）。done = "self" は task done で確かめずにすぐ閉じる。done = "auto" はタスクがその状態に入るとすぐ DevHub が規則で閉じる（エージェントの番なし。そこで作業する者はいないので work、entry、drop を取らず、自分の条件が要る。そこでの task done もすぐ閉じる）。done がなければ、その状態では task done を断る。事実 cards.all_closed は、タスクの Issue とそのすべての PR が閉じたかマージ済みと読めたら true。Issue がどのワークフローにもない（default_workflow もない）タスクにワークフローはない: 作業は自由で task done もできる。',
      rule: ({
        projects,
        workflows = {},
        default_workflow,
      }: {
        readonly projects: readonly string[];
        readonly workflows?: ProjectWorkflows;
        readonly default_workflow?: string;
      }): ValueRefusal | undefined => {
        const boards = Object.keys(workflows);
        for (const [index, board] of boards.entries()) {
          const at = ["workflows", board];
          if (!projects.some((watched) => sameProject(watched, board)))
            return {
              ...REFUSED,
              at,
              hint: `${board} のワークフローがあるのに、orchestrator.github.projects に ${board} がありません。projects に加えるか、settings.toml からそのワークフローを消してください。`,
            };
          const twice = boards
            .slice(0, index)
            .find((other) => sameProject(other, board));
          if (twice !== undefined)
            return {
              ...REFUSED,
              at,
              hint: `${twice} と ${board} は同じ Project です（大文字と小文字は区別しません）。ワークフローは Project ごとに 1 つにまとめてください。`,
            };
        }
        return default_workflow === undefined ||
          Object.hasOwn(workflows, default_workflow)
          ? undefined
          : {
              code: "invalid_type",
              at: ["default_workflow"],
              hint: 'default_workflow は [[orchestrator.github.workflows."OWNER/N"]] のどれか（その OWNER/N）を指します: ワークフローのある Project にない Issue のタスクが使うワークフローです。',
            };
      },
      keys: {
        projects: setting(TEXTS, {
          default: [],
          takes: "Projects のボード OWNER/NUMBER（my-org/7）の並び",
          rule: (projects) =>
            projects.some(projectRefProblem) ? REFUSED : undefined,
          means:
            "開いていてマスターに割り当てられた項目が対象になる Projects（v2）のボード。任意: なければ対象は空で、タスクが結びつけた項目（とその PR の詳細）はそれでも読む。",
          typeNote: '"OWNER/NUMBER"',
          example: ["my-org/7"],
          row: {
            label: "GitHub Projects",
            name: "Orchestrator の GitHub Projects",
            help: "OWNER/NUMBER をカンマ区切り。DevHub は読み込むだけ。",
            placeholder: "my-org/7",
            mono: true,
          },
        }),
        interval: setting(TEXT, {
          default: "90s",
          ...interval(30),
          means: "GitHub を読む基本の間隔。延びることはあっても縮まない。",
          example: "3m",
          row: {
            label: "GitHub の取得間隔",
            name: "Orchestrator の GitHub の取得間隔",
            emptyAtDefault: true,
            mono: true,
          },
        }),
        workflows: WORKFLOWS,
        default_workflow: setting(TEXT, {
          typeNote: '"OWNER/NUMBER"（workflows のどれか）',
          means:
            "制御する Issue がワークフローのあるどの Project にもないタスクのワークフロー。なし: そうしたタスクにワークフローはなく、作業は自由。",
          example: "my-org/7",
        }),
        blocking_lanes: { moved: lanesMoved("waiting") },
        blocked_lanes: { moved: lanesMoved("waiting") },
        quiet_lanes: { moved: lanesMoved("paused") },
        in_progress_lanes: {
          removed:
            "DevHub はもうカードを動かさないので、カードを移す先のレーンはありません（レーンは GitHub で変えます）。",
        },
      },
    },
    /**
     * A guard against forgetting: at every hour on the hour of the window a
     * mode that is not off goes off, the way the person switching it does, so
     * turned back on at 21:30 it goes off again at 22:00 (`autoOffDue`).
     */
    auto_off: {
      header: "[orchestrator.auto_off]",
      rule: ({
        from,
        until,
      }: {
        readonly from: string;
        readonly until: string;
      }): ValueRefusal | undefined =>
        clockMinutes(from) === clockMinutes(until)
          ? {
              ...REFUSED,
              at: ["until"],
              hint: "オフの開始と終了は同じ時刻にできません（日をまたいでもかまいません）。",
            }
          : undefined,
      keys: {
        enabled: setting(
          { type: "boolean" },
          {
            default: false,
            means:
              "時間帯の中の毎正時に、Orchestrator をひとりでにオフにする（オンにはしない）。",
            example: true,
            row: {
              label: "夜間の自動オフ",
              help: "時間帯の毎正時に Off にする。自動で戻すことはない。",
            },
          },
        ),
        from: setting(TEXT, {
          default: "20:00",
          ...HOUR,
          means: "時間帯の始まり。",
          typeNote: '"HH:MM"（ローカル）',
          example: "22:00",
          row: { ...NIGHT, name: "夜間の自動オフ from" },
        }),
        until: setting(TEXT, {
          default: "05:00",
          ...HOUR,
          means: "終わり（含まない）。",
          typeNote: '"HH:MM"（ローカル。日をまたいでよい）',
          example: "06:00",
          row: { ...NIGHT, name: "夜間の自動オフ until" },
        }),
      },
    },
    timers: {
      header: "[[orchestrator.timers]]",
      note: "timer.elapsed で Orchestrator を起こすタイマー。",
      rule: (
        timers: readonly { readonly name: string }[],
      ): ValueRefusal | undefined => {
        const names = timers.map(({ name }) => name);
        const twice = names.findIndex(
          (name, index) => names.indexOf(name) !== index,
        );
        return twice === -1
          ? undefined
          : {
              ...REFUSED,
              at: [twice, "name"],
              hint: `タイマー ${names[twice]!} が 2 つあります。名前は重ならないようにしてください。`,
            };
      },
      entry: {
        keys: {
          name: setting(TEXT, {
            required: true,
            takes:
              "英数字で始まる、英数字と - と _ の 40 文字までのタイマーの名前",
            rule: (name) => (isTimerName(name) ? undefined : REFUSED),
            typeNote: "重複なし",
            means: "timer.elapsed が運ぶもの。",
            example: "sweep",
            row: { label: "名前", placeholder: "tick" },
          }),
          interval: setting(TEXT, {
            required: true,
            ...interval(10),
            means: "間隔。",
            example: "30m",
            row: { label: "間隔", placeholder: "5m" },
          }),
        },
      },
    },
    blocking_lanes: { moved: lanesMoved("waiting") },
    blocked_lanes: { moved: lanesMoved("waiting") },
    in_progress_lane: {
      removed:
        "DevHub はもうカードを動かしません（レーンは GitHub で変えます）。",
    },
    saving_interval: {
      removed:
        "Saving はもう配信を溜めたり間隔を空けたりしません。同時実行数を減らした Full（リーダーターンとタスクを同時に少なく）で、各行は期限が来ればすぐ、それぞれ配信します。",
    },
    delivery_interval: {
      removed:
        "Saving はもう配信をまとめません。Full と同じく各イベントをすぐ、それぞれのリーダーターンに配信し、リーダーターンとタスクの同時実行数と催促を減らして節約します。",
    },
    state_resend: {
      removed: `時間が来ても何も再送しなくなりました（再送はトークンを使います）。状態は始まったときに一度だけ伝え、誰も対応しなければ一度だけ再試行してから、エスカレーションとしてあなたに上げます。計画のレビューは ${timeLength(PLAN_REVIEW_EVERY_MS)}ごとです。`,
    },
    wait_reminder_interval: {
      removed:
        "待ちの催促はなくなりました。計画で待っているタスクは、その前のものが満たされると `task.runnable` として戻ってきます。対応が必要なことは、始まったときに一度だけ伝えます。",
    },
    reminder_interval: { removed: SAID_ONCE },
    needs_action_reminder: { removed: SAID_ONCE },
    usage_thresholds: {
      removed:
        "使用量で Orchestrator を起こすことはなくなりました（`usage.threshold` はありません）。Saving には `orchestrator.saving_threshold` で自動的に切り替わり、各枠の使用量はサイドバーで見られます。",
    },
    review_interval: {
      removed: `今の状態を一覧するレビューはなくなりました。状態は始まったときに一度だけ伝え、計画のレビュー（\`timer.review_plan\`）は ${timeLength(PLAN_REVIEW_EVERY_MS)}ごとです。`,
    },
    profile: {
      removed:
        "Orchestrator はいつも Claude Code で動きます。自身のセッションには `orchestrator.model` と `orchestrator.effort` を、環境には `orchestrator.env` を設定し、起動するセッションのプロファイルは `orchestrator.purposes` で指定します。",
    },
    tiers: { moved: purposesMoved() },
    tier_limit_percent: { moved: purposesMoved() },
    delivery: {
      removed:
        "配信はいつもリーダーのセッションのフォークになりました（リーダーの Context、憲章、種類を共有します）。フォークは `orchestrator.model` と `orchestrator.effort` で動きます。",
    },
    presentation: {
      removed:
        "Orchestrator は、起動するものすべてと同じく、いつも GUI エージェントとして動きます。",
    },
    review: {
      removed:
        "フォークはすべて要約をメインリーダーに返し、それをレビューするものはありません。",
    },
    plan_first: {
      removed:
        "方針を先にリーダーと相談するかどうかはスキルで決めることになりました（`/devhub-member` スキル、またはチームのスキル）。",
    },
  },
} as const satisfies ConfigTable;

/** The table's values: the settings of the Orchestrator. */
export type OrchestratorConfig = TableValues<typeof ORCHESTRATOR>;
