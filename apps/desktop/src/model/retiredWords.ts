/**
 * The words a past DevHub took and this one does not, by where they are
 * written, each with what to write instead. Who writes one is refused by name,
 * saying this, never by "not one of".
 *
 * Read while the settings' tables are loaded: it imports none of them.
 */

import { AUTO_CLOSES } from "./escalationKinds.js";
import { MEMBERS_SCREENED, CARDS_SETTLED } from "./ruleCards.js";
import { PAUSE_IS_A_WAIT } from "./wait.js";
import { commandTitle } from "./commands.js";

const NO_TAKING_BACK =
  "マスターがエージェントを Orchestrator から取り戻すことはなくなりました: 空いたタスクは別のエージェントのもので、マスターはメンバーと直接話します (`direct_talk`)";

const renamed = (now: string): string => `\`${now}\` に改名されました`;

/** The task loop's notices, which replaced the old idle and stalled types. */
const LEADER_DECIDES_AS_RULE =
  "タスクについてリーダーが決めることは規則の種類のエスカレーションです";
const THE_LOOP =
  "なくなりました: 誰も動かしていないタスクは DevHub が扱う: 担当がいれば担当に止まっていること (`no_progress`) を、いなければリーダーに担当がいないこと (`start_member`) を伝える。どちらも同じ段 (メンバー、リーダー、マスターへの困りごと) を上がる";
const CLOSED_BY_DEVHUB =
  "Issue と PR が閉じたかマージされたタスクは、DevHub の完了判定が後片付けとともに閉じます (何も知らせません)";
const MANAGED_STOPS =
  "管理下のエージェントが何も片付かないまま止まったときは DevHub が扱います: タスクがあれば `no_progress` か `start_member`、なければ `agent.untasked`";
/** What DevHub does for a task nobody has. */
export const ASKS_FOR_A_MEMBER = "リーダーにメンバーを求めます (`task.notice`)";
export const LEADER_IS_CLAUDE = "リーダーはいつも Claude Code で動きます。";
export const USAGE_WAKES_NOBODY =
  "使用量で Orchestrator を起こすことはなくなりました";
/** What becomes of a task that waits in the plan, once nothing holds it. */
export const FREED_BY_THE_PLAN = `計画で空いたタスクは DevHub が扱います: 誰も担当していなければ、${ASKS_FOR_A_MEMBER}`;
const WAITING_IS_THE_PLAN = `待つのは計画の役目になりました。${FREED_BY_THE_PLAN}`;
const DIRECT_TALK =
  "マスターがタスクのメンバーと話すと、タスクにリーダー向けの規則の種類 `direct_talk` が立ちます: 会話に追いついてから答えます";
const PREMISE_AT_ANSWER =
  "前提が変わった質問を DevHub が取り下げることはなくなりました: 質問は答えを待ち続け、マスターの答えはいつもそのまま `person.answered` で届きます";
const GETS_ITS_TASK = "DevHub が専用のタスクを作ります";
const UNTRACKED_GETS_A_TASK = `あなたに割り当てられた、誰も担当していない開いた Issue には、${GETS_ITS_TASK}`;
const PR_IS_AN_ITEM = `あなたに割り当てられた PR は Issue と同じ項目です: どのタスクにも入っていないものには ${GETS_ITS_TASK}`;
const WORKSPACE_SHOW = "ワークスペースの状態は `workspace show` で読みます";
/** Of DevHub's own lines (`devhub.*`). */
const NOT_FILTERED = "`events` では絞れません";
const DEVHUB_LINE = (now: string): string =>
  `${renamed(now)}: DevHub 自身の行は \`devhub.*\` で、${NOT_FILTERED} (\`custom.*\` はスクリプトの \`orchestrator emit\` のもの)`;
const STATUS_GIVES = (what: string): string =>
  `項目の${what}はタスクのカードに出ます`;

const toldAnyway = (what: string): string =>
  `${what}と、ゲートがあってもなくても通知されるので、待たないでください。`;
const CHECKS_ARE_TOLD = toldAnyway("PR のチェックが決まる");
const CHANGES_ARE_TOLD = toldAnyway(
  "Issue や PR が変わる (閉じた、マージした、レビュー)",
);
const OVERDUE_GATES =
  "予定の時刻を過ぎたゲートは、そのゲートについての専用の番 (`devhub.gate_overdue`) で、止めているタスクを添えてリーダーに 1 度伝えます";

const WORKFLOWS_DOC = "(docs/orchestrator.md「Workflows」)。";

export const RETIRED_WORDS = {
  /**
   * A pattern of `[orchestrator] events`, with the families that have nothing
   * left in them.
   */
  "orchestrator.events": {
    init: renamed("devhub.init"),
    escalation_answered: renamed("person.answered"),
    request: renamed("person.new_request"),
    agent_managed: renamed("person.manage_agent"),
    agent_unmanaged: NO_TAKING_BACK,
    "human.unmanage_agent": NO_TAKING_BACK,
    "human.answered": renamed("person.answered"),
    "human.new_request": renamed("person.new_request"),
    "human.manage_agent": renamed("person.manage_agent"),
    "human.*": `${renamed("person.*")}: マスター自身の言葉と操作です`,
    "plan.review": renamed("timer.review_plan"),
    "task.idle": THE_LOOP,
    "task.maybe_done": CLOSED_BY_DEVHUB,
    "gate.stalled": OVERDUE_GATES,
    "task.human_direct": DIRECT_TALK,
    "escalation.withdrawn": `DevHub は、メンバーが動き出したとき、承認を求めた PR がマージ済みかクローズ済みになったとき、マスターが作業を再開して一括で再確認したとき (「${commandTitle("orchestrator_recheck")}」) にエージェントのエスカレーションを取り下げ、上げた者に見直すよう伝えます`,
    "task.unowned": THE_LOOP,
    "task.stalled": THE_LOOP,
    "task.runnable": FREED_BY_THE_PLAN,
    "task.obsolete": CLOSED_BY_DEVHUB,
    "usage.threshold": `${USAGE_WAKES_NOBODY}: \`saving_threshold\` で節約にひとりでに切り替わります`,
    "plan.unplaced":
      "未配置のタスクはなくなりました: 期限は任意で、はっきり与えられたときだけ設定し、期限のないタスクを断ることも印を付けることもありません",
    "plan.scope_conflict":
      "順序のない範囲の重なりは `task new` / `task edit --scope` が断ります: 辺で順序を付けてください",
    "escalation.stale": PREMISE_AT_ANSWER,
    triage:
      "対応の要ることは、起きたときに 1 度、それぞれ 1 行で伝えます。計画の見直しは `timer.review_plan`、ゲートの確認は `gate.check` です",
    needs_action: `対応の要ることごとに 1 つの種類に分かれ、起きたときに 1 度伝えます: \`agent.untasked\`、\`gate.check\`。${LEADER_DECIDES_AS_RULE}`,
    escalation_withdrawn: PREMISE_AT_ANSWER,
    "task.integration":
      "統合はふつうのタスクになりました (`task new … --after A --before B`)。衝突を見つけた者が作ります: 知らせることはありません",
    unsettled: `変化ごとに 1 つの種類に分かれました (\`agent.untasked\`、\`gate.check\`): どの行も対象とすることを言います。${LEADER_DECIDES_AS_RULE}`,
    "escalation.stalled": MANAGED_STOPS,
    "escalation.waiting_reminder": WAITING_IS_THE_PLAN,
    "escalation.wait_due": `時刻は計画のゲートになりました: ${FREED_BY_THE_PLAN}`,
    "waiting.changed": WAITING_IS_THE_PLAN,
    "task.changed": WAITING_IS_THE_PLAN,
    "escalation.human_direct": DIRECT_TALK,
    "github.assigned": UNTRACKED_GETS_A_TASK,
    "github.unattended": UNTRACKED_GETS_A_TASK,
    "github.lane_changed": STATUS_GIVES("レーン"),
    "github.pr_opened": STATUS_GIVES(" PR "),
    "github.pr_ready": STATUS_GIVES(" PR "),
    "github.pr_approved": STATUS_GIVES("レビュー判定"),
    "github.changes_requested": STATUS_GIVES("レビュー判定"),
    "github.review_comment": STATUS_GIVES("未解決の会話"),
    "github.checks": STATUS_GIVES("チェック"),
    "github.pr_merged": STATUS_GIVES(" PR "),
    "github.pr_closed": STATUS_GIVES(" PR "),
    "github.review_requested": PR_IS_AN_ITEM,
    "github.reply": PR_IS_AN_ITEM,
    "github.*":
      "GitHub 自体からは何も知らせません: どのタスクにも入っていない項目には DevHub がタスクを作り、その状態はタスクのカードに出ます",
    "item.unowned": `なくなりました: 登録した Project にある、あなたに割り当てられた開いた項目で、どのタスクのカードにも入っていないものには、${GETS_ITS_TASK} (その題で、項目を結びつけて)`,
    "workspace.*": WORKSPACE_SHOW,
    "workspace.opened": WORKSPACE_SHOW,
    "workspace.closed": WORKSPACE_SHOW,
    "workspace.issue_assigned": WORKSPACE_SHOW,
    "workspace.branch_changed": WORKSPACE_SHOW,
    "workspace.pr_linked": WORKSPACE_SHOW,
    "agent.turn_ended": MANAGED_STOPS,
    "agent.asked": MANAGED_STOPS,
    "agent.permission_requested": MANAGED_STOPS,
    "agent.started": MANAGED_STOPS,
    "agent.exited": `エージェントのいなくなったタスクは DevHub が扱います: ${ASKS_FOR_A_MEMBER}`,
    "agent.failed": MANAGED_STOPS,
    "task.needs_handling": `なくなりました: タスクの事実は 1 つずつ同じ段で伝えます (リーダーへの \`task.notice\`: \`wait_unrecorded\`、\`workflow_unmatched\`、メンバーのあとの \`no_progress\` …)。${OVERDUE_GATES}`,
    "task.start_member": `${renamed("task.notice")}: リーダーへの DevHub の知らせ (\`start_member\` もその 1 つ) で、${NOT_FILTERED}`,
    "custom.escalation_screening": DEVHUB_LINE("devhub.screening"),
    "custom.member_question": DEVHUB_LINE("devhub.member_question"),
    "custom.untracked_issues": DEVHUB_LINE("devhub.untracked_issues"),
    "custom.dependency_sync": DEVHUB_LINE("devhub.dependency_sync"),
    "custom.gate_removed": DEVHUB_LINE("devhub.gate_removed"),
    "custom.workflow_reset": DEVHUB_LINE("devhub.workflow_reset"),
    "custom.links_changed": DEVHUB_LINE("devhub.links_changed"),
    "custom.escalation_leader": `なくなりました: リーダーのために保っていたものは知らせ (\`task.notice\`) になり、メンバーのエスカレーションは、${MEMBERS_SCREENED} (リーダーは \`devhub.screening\` の番で代理回答する)`,
  },
  /** A key of a workflow's state. */
  "workflow state": {
    done_allowed: `done_allowed はなくなりました: done_allowed = true なら done = "confirm"、done_allowed = true と done_confirm = false なら done = "self" と書き、done_allowed を消してください ${WORKFLOWS_DOC}`,
    done_confirm: `done_confirm はなくなりました: done_allowed = true と done_confirm = false なら done = "self"、done_confirm = true なら done = "confirm" と書き、done_allowed と done_confirm を消してください ${WORKFLOWS_DOC}`,
    requires_review: `requires_review はなくなりました: マスターの承認はワークフローの工程になりました。マスターがその工程を承認してから入れる状態 (レビューのあとの状態) に approval = "<step>" と書き、requires_review を消してください ${WORKFLOWS_DOC}`,
  },
  /** The `work` of a workflow's state. */
  "workflow work": {
    complete: `work = "complete" はなくなりました: 代わりに done = "auto" と書き (${AUTO_CLOSES}。work は書かない)、complete がほかに待っていたもの (${CARDS_SETTLED}) のために、when に { fact = "cards.all_closed", equals = true } を足してください ${WORKFLOWS_DOC}`,
  },
  /** A `fact` of a state's `when`. */
  "workflow fact": {
    "report.accepted": `report.accepted はなくなりました: マスターの承認が要る状態は approval = "<step>" で自分でそう言います (その工程が承認されてから当てはまる)。この条件を消し、状態に approval を書いてください ${WORKFLOWS_DOC}`,
  },
  /** The kind of a gate's condition (`task gate new --until`). */
  "gate --until": {
    cmd: "cmd: はなくなりました。DevHub が自動でコマンドを実行して待つことはしません。ほかのタスクの完了を待つなら計画の辺 (task after)、Issue か PR の変化なら changed:、時刻なら time:、それ以外は external:'<何を>' を使ってください。",
    "lane-left": `lane-left: はなくなりました。Issue のワークフローの状態が待ち (work = "waiting") のタスクはゲートを待ち、止める状態のタスクは${PAUSE_IS_A_WAIT}です。`,
    "checks-passed": `checks-passed: はなくなりました。${CHECKS_ARE_TOLD}`,
    "checks-failed": `checks-failed: はなくなりました。${CHECKS_ARE_TOLD}`,
    "issue-closed": `issue-closed: はなくなりました。${CHANGES_ARE_TOLD}`,
    "issue-reopened": `issue-reopened: はなくなりました。${CHANGES_ARE_TOLD}`,
    "pr-merged": `pr-merged: はなくなりました。${CHANGES_ARE_TOLD}`,
    "pr-closed": `pr-closed: はなくなりました。${CHANGES_ARE_TOLD}`,
    "pr-approved": `pr-approved: はなくなりました。${CHANGES_ARE_TOLD}`,
    "task-done":
      "ほかのタスクはゲートの条件ではなく計画の辺です: task after <このタスク> <そのタスク> を使ってください。",
  },
} as const satisfies Readonly<Record<string, Readonly<Record<string, string>>>>;

export const RETIRED_WORKFLOW_PLACES = [
  "workflow state",
  "workflow work",
  "workflow fact",
] as const satisfies readonly (keyof typeof RETIRED_WORDS)[];

export function retiredWord(
  place: keyof typeof RETIRED_WORDS,
  word: string,
): string | undefined {
  const words: Readonly<Record<string, string>> = RETIRED_WORDS[place];
  return Object.hasOwn(words, word) ? words[word] : undefined;
}
