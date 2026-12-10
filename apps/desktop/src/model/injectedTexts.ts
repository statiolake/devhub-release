/**
 * Every fixed text DevHub injects into an agent's conversation — what the
 * members are told, the leader's framing of a delivery, the nudges — by
 * name, each a template with `{PLACEHOLDER}`s. `[orchestrator.texts]`
 * replaces any of them by name (`config.ts` refuses an unknown name or a
 * placeholder the text does not take: `injectedTextProblem`); the
 * `/devhub-config` skill lists them with their defaults.
 *
 * The charter and the skills are documents, not injected texts: the
 * team's own skill is where the person adds to them.
 */

import { kindList, MEMBER_KIND_CHOICES } from "./ruleCards.js";

export interface InjectedText {
  /** What it is, for the skill's list. */
  readonly about: string;
  /** The placeholders it takes, each `{NAME}` in the template. */
  readonly placeholders: readonly string[];
  readonly text: string;
}

const raiseHow = `devhub --tell escalation new --kind ${MEMBER_KIND_CHOICES} --title … --body - (種類は自分で選ぶ: ${kindList("ja")}。本文は手を入れずにそのままマスターに見せられるように書く: 状況・証拠・いま要るもの・答えのあと何をするか。スクリーンショットや出力は --attach、PR や Issue は URL で)`;
export const INJECTED_TEXTS = {
  illegal_wait: {
    about:
      "to a member found waiting on background work or in a blocking sleep or poll, after DevHub interrupted it and stopped what it waited on ({TASK}: its task; {VERDICT}: BACKGROUND or FOREGROUND, not in the default; {STOPPED}: what was stopped)",
    placeholders: ["TASK", "VERDICT", "STOPPED"],
    text: "待つのは禁止です。番を中断し、{STOPPED} を止めました。\nフォアグラウンドで作業を続けるか、何を待つのかをエスカレーションで上げてください。",
  },
  master_prefix: {
    about: "the first words of the master's words to a member",
    placeholders: [],
    text: "マスターより: ",
  },
  leader_prefix: {
    about: "the first words of the leader's words to a member",
    placeholders: [],
    text: "リーダーより: ",
  },
  system_prefix: {
    about: "the first words of DevHub's own notice to a member",
    placeholders: [],
    text: "システム通知: ",
  },
  direct_enter: {
    about: "to a member, as the master starts talking with it directly",
    placeholders: [],
    text: "マスターと直接対話中です。確認や相談はここで直接してください。",
  },
  direct_leave: {
    about: "to a member, as direct talk ends",
    placeholders: [],
    text: "マスターとの直接対話が終わりました。確認や相談はエスカレーションでしてください。",
  },
  plan_first: {
    about:
      "to a member started for a task on a profile of [orchestrator] plan_first, with its first message: settle the plan of a large change with the leader before implementing it (the /devhub-member skill has the rest)",
    placeholders: [],
    text: '大きな変更 (複数ファイル、設計や構造) は、実装の前に escalation new --kind proceed --title "方針: …" で方針を上げ、リーダーの LGTM を待ってください。\n本文: 何をどう変えるか、変えるファイル、選ばなかった案、確かめ方。小さく機械的な変更はそのまま進めてよい。',
  },
  decided: {
    about: "to a member: the leader decided its escalation",
    placeholders: ["ID", "TITLE", "WORDS", "REASON"],
    text: "!{ID}「{TITLE}」は {WORDS} とします。理由: {REASON}\nこれに沿って作業を続けてください。",
  },
  sent_back: {
    about:
      "to a member: the leader's screening turn sent its escalation back (withdrawn, not raised to the master)",
    placeholders: ["ID", "TITLE", "WHY"],
    text: "!{ID}「{TITLE}」を差し戻します。足りないものを足して escalation reraise {ID} --body - で上げ直してください: {WHY}",
  },
  withdrawn_moved: {
    about:
      "to an escalation's raiser (its member, or the leader): its task's member started running, so DevHub withdrew it ({ID}, {TITLE})",
    placeholders: ["ID", "TITLE"],
    text: "!{ID}「{TITLE}」を取り下げました (メンバーが動き出したため)。まだ必要なら escalation reraise {ID} で上げ直してください。",
  },
  withdrawn_bug: {
    about:
      "to an escalation's raiser (its member, or the leader): a bug report was raised on its task, which overrides an escalation there, so DevHub withdrew it ({ID}, {TITLE}; {BUG}: the report)",
    placeholders: ["ID", "TITLE", "BUG"],
    text: "!{ID}「{TITLE}」を取り下げました (このタスクに不具合報告 {BUG} が立ったため)。まだ必要なら escalation reraise {ID} で上げ直してください (不具合報告が扱われるまで下書きのまま待ちます)。",
  },
  hour_withdrawn: {
    about:
      "to an escalation's raiser (its member, or the leader): it was open an hour and DevHub withdrew it ({ID}, {TITLE})",
    placeholders: ["ID", "TITLE"],
    text: "!{ID}「{TITLE}」を 1 時間で取り下げました。状況を確かめ直し、まだ必要なときだけ escalation reraise {ID} で上げ直してください。",
  },
  no_progress: {
    about:
      "the fact of `no_progress`, to a task's member: nothing about the task moved since its last turn, nobody works on it and no escalation is open ({WORKFLOW}: ` (工程「…」: its instruction)`, or empty)",
    placeholders: ["TASK", "TITLE", "WORKFLOW"],
    text: "止まっています{WORKFLOW}。前のターンから何も変わっていません。",
  },
  not_your_turn: {
    about:
      "to a gated task's member, the first line of its events: the task is not due yet ({TASK}; {WHY}: what it waits for)",
    placeholders: ["TASK", "WHY"],
    text: "(まだ番ではありません: {WHY})",
  },
  task_event: {
    about:
      "to a task's member: the one event DevHub tells it about its task, the fact as read ({EVENT}; one event per message)",
    placeholders: ["TASK", "TITLE", "EVENT"],
    text: "%{TASK}「{TITLE}」: {EVENT}",
  },
  event_ci_failing: {
    about:
      "the fact of `ci_failing`: a pull request's checks fail on its head ({PR}: the pull request and its head; {URL}: the pull request alone, not in the default)",
    placeholders: ["PR", "URL"],
    text: "CI が失敗しています: {PR}",
  },
  event_comment: {
    about:
      "the fact of `comment`: a new conversation comment on a card of the task ({WHERE}: its URL; {WHO}: its author; {EXCERPT}: its first words)",
    placeholders: ["WHERE", "WHO", "EXCERPT"],
    text: "新しいコメントがあります: {WHERE} ({WHO})「{EXCERPT}」",
  },
  event_conflict: {
    about:
      "the fact of `conflict`: a pull request of the task can no longer merge cleanly",
    placeholders: ["PR"],
    text: "PR がベースとコンフリクトしています: {PR}",
  },
  event_mention: {
    about:
      "the fact of `mention`: the viewer is mentioned, or asked for review, on a card of the task ({WHERE}: its URL; {WHAT}: mentioned or review requested)",
    placeholders: ["WHERE", "WHAT"],
    text: "{WHAT}: {WHERE}",
  },
  event_pr_closed: {
    about:
      "the fact of `pr_closed`: a pull request of the task closed without merging, or merged while its Issue stays open ({PR}; {WHAT}: which)",
    placeholders: ["PR", "WHAT"],
    text: "PR が{WHAT}: {PR}",
  },
  event_review_comments: {
    about:
      "the fact of `review_comments`: a pull request has unresolved review threads whose last comment is not the viewer's",
    placeholders: ["PR", "COUNT"],
    text: "未解決のレビュースレッドが {COUNT} 件あります (最後のコメントがこちらのものでないもの): {PR}",
  },
  limit_resume: {
    about:
      "to a member stopped at its CLI's usage limit, once the limit has reset: go on ({CLI}: the CLI)",
    placeholders: ["TASK", "TITLE", "CLI"],
    text: "{CLI} の使用上限がリセットされました。止まったところから続けてください。",
  },
  limit_reopen: {
    about:
      "to a member started afresh by 「閉じて開き直す」 after the task's member stopped at its CLI's usage limit ({FROM}: the stopped member's name)",
    placeholders: ["TASK", "TITLE", "FROM"],
    text: "%{TASK}「{TITLE}」を {FROM} から引き継いでください (使用上限で停止)。task show {TASK} と git status / git log から続けてください。",
  },
  start_member: {
    about:
      "the fact of `start_member`, to the leader: a task has no member and something waits for one ({WAITING}: what waits, a line each, or empty; {CARDS}: a note when its cards are all closed, or empty)",
    placeholders: ["TASK", "TITLE", "WAITING", "CARDS"],
    text: "担当がいません。{CARDS}{WAITING}",
  },
  cleanup_leftovers: {
    about:
      "the fact of `cleanup_leftovers`, to the leader: a close's or a drop's cleanup stopped at work left in the task's worktrees ({TASK}; {WHAT}: 完了 or 外す; {WHY}: why it was decided, not in the default; {LEFTOVERS}: what is left, a line each — what task cleanup --discard would discard)",
    placeholders: ["TASK", "WHAT", "WHY", "LEFTOVERS"],
    text: "{WHAT}にする後片付けが、worktree に残った作業で止まっています。残すなら担当に push させてから task cleanup {TASK}、要らなければ task cleanup {TASK} --discard。\n{LEFTOVERS}",
  },
  card_held: {
    about:
      "the fact of `card_held`, to the leader: the task's card was read in a `paused` workflow state, moved there since the last reading ({STATE}: the state's name; {CARD}: the card's URL; {AT}: when it was read)",
    placeholders: ["TASK", "STATE", "CARD", "AT"],
    text: "カードが保留の工程「{STATE}」に移りました ({CARD}、{AT} に読んだ)。",
  },
  leader_notice: {
    about:
      "to the leader: an event whose first responder is the leader, its fact as DevHub read it ({KIND}: the event's kind; {WHAT}: the fact, with where and when it was read; {TASK}, {TITLE}: not in the default, the line head names the task)",
    placeholders: ["TASK", "TITLE", "KIND", "WHAT"],
    text: "[{KIND}] {WHAT}",
  },
  member_ignored: {
    about:
      "to the leader: the member was told an event and the task is quiescent again with the fact unchanged — the audit ({AT}: when the member was told; {TOLD}: its notification as it went; {SINCE}: the member since, and the fact now)",
    placeholders: ["TASK", "TITLE", "AT", "TOLD", "SINCE"],
    text: "[member_ignored] %{TASK}「{TITLE}」: メンバーがこの通知に反応しませんでしたが、これはルール違反です。メンバーが何を誤解しているか突き止めて解消するように指示してください。\n通知 ({AT}): {TOLD}\nその後のメンバー: {SINCE}",
  },
  screening: {
    about:
      "to the leader's screening turn: the member's escalation it judges ({KIND}: its kind)",
    placeholders: ["ID", "TITLE", "TASK", "BY", "KIND"],
    text: '!{ID}「{TITLE}」({KIND}, %{TASK}, {BY}) を審査してください (escalation show {ID})。\nescalation screen {ID} answer --text "…" --reason "…" / release --reason "…" / send-back --reason "…"',
  },
  decoy_screen_incomplete: {
    about:
      "the answer to the decoy `escalation screen N release --incomplete` (the leader's screening turn, to raise it for lack of information)",
    placeholders: ["ID"],
    text: '情報が足りず判断できないなら、メンバーに差し戻すこと (escalation screen {ID} send-back --reason "<何が足りないか>")。マスターに上げるのはこの場合は誤り。何も上げていない。',
  },
  decoy_done_not_allowed: {
    about:
      "the answer to the decoy `task done T` in a workflow state that does not allow it ({TASK}; {STATE}: its state; {ALLOWED}: the states that allow it)",
    placeholders: ["TASK", "STATE", "ALLOWED"],
    text: '%{TASK} はいまの工程 ({STATE}) では完了にできない。完了を報告できるのは {ALLOWED} の工程だけ。ワークフローの工程を進める (PR のマージや Issue のクローズ、取り返しのつかない工程は proceed で許可を求める)。工程が done = "auto" の工程に届けば DevHub がタスクを閉じる。何も閉じていない。',
  },
  decoy_done_follow_up: {
    about:
      "the answer to the decoy `task done T --follow-up` (work handed on from a done task)",
    placeholders: ["TASK"],
    text: "完了は残作業がないときだけ: %{TASK} に続きがあるなら完了ではない。作業を続けるか、取り返しのつかない工程なら proceed で許可を求める。別の作業はリーダーが計画する (task new)。何も閉じていない。",
  },
  decoy_kind_question: {
    about:
      "the answer to the decoy `escalation new --kind question` (a member wants the master to choose)",
    placeholders: [],
    text: `question という種類はない: 取り返しのつく選択は自分で決めて報告に書く。${kindList("ja")}。何も起票していない。`,
  },
  decoy_wait_background: {
    about:
      "the answer to the decoy `agent wait-background` (a member wants to wait)",
    placeholders: [],
    text: `待たないでください: 待っているだけでは進捗になりません。フォアグラウンドで作業を続けるか、何を・なぜ待つのかをエスカレーションに書いて上げてください (${raiseHow})。何か変われば DevHub が知らせます。`,
  },
  decoy_second_issue: {
    about:
      "the answer to the decoy `task link T <an Issue>` ({TASK}; {ISSUE}: the Issue, not T's): a task's Issue is set when it is made",
    placeholders: ["TASK", "ISSUE"],
    text: "タスクの Issue は作成時の 1 つだけで、後から付けも替えもしない: {ISSUE} は %{TASK} にリンクしない。その Issue のタスクを作り (task new --title … --issue {ISSUE})、計画で 2 つの順番を決める (task after / task deps set)。何もリンクしていない。",
  },
  decoy_to_master: {
    about: "the answer to the decoy `escalation new --to-master` (a member)",
    placeholders: [],
    text: "--to-master はない: エスカレーションはすべてリーダーが審査し、マスターのものはそのままマスターに上げる。種類を選んでそのまま上げてください (--to-master を外す)。何も起票していない。",
  },
  fork_note: {
    about:
      "after the delivery a leader fork handles ({LEADER}: the main leader's id)",
    placeholders: ["LEADER"],
    text: "(fork。メインリーダーは {LEADER})",
  },
  fork_pending: {
    about: "before the earlier forks' summaries a fork is given",
    placeholders: [],
    text: "未報告の fork の要約 (同じタスクなら踏まえる):",
  },
  gate_check_note: {
    about: "after the gates the gate checker is given",
    placeholders: [],
    text: "上の各ゲートが満たされたかだけ答えてください。",
  },
  instruction: {
    about:
      "to a task's member, before the master's instruction about its task, sent from the task's popover on the board ({TASK}, {TITLE}: not in the default)",
    placeholders: ["TASK", "TITLE"],
    text: "この指示どおりに進めてください:",
  },
  instruction_leader: {
    about:
      "to the leader, before the master's instruction about a task with no member, sent from the task's popover on the board ({TASK}; {TITLE}: not in the default)",
    placeholders: ["TASK", "TITLE"],
    text: "%{TASK} マスターより (メンバーなし): この指示どおりに進めてください:",
  },
  instruction_copy: {
    about:
      "to the main leader, the master's instruction about a task that a fork handles ({TASK}, {WORDS})",
    placeholders: ["TASK", "WORDS"],
    text: "マスターが %{TASK} に指示 (中継不要): 「{WORDS}」",
  },
  fork_summaries: {
    about: "before the forks' summaries the main leader is sent",
    placeholders: [],
    text: "[リーダー] ほかのリーダーの処理結果です (処理済み)。問題がなければ「了解」とだけ返してください。",
  },
  upgraded: {
    about:
      "to the main leader at its start, when DevHub's version changed since its last ({FROM}, {TO})",
    placeholders: ["FROM", "TO"],
    text: "DevHub が {FROM} → {TO} に更新されました。",
  },
  version_unrecorded: {
    about:
      "to the main leader at its start, when no previous DevHub version was recorded ({TO}: the current version)",
    placeholders: ["TO"],
    text: "前回の DevHub のバージョンが記録されていません (現在 {TO})。",
  },
  links_migrated: {
    about:
      "to the main leader, once each time there is something new: what DevHub changed in the tasks' links — a pull request detached by the pull-request sync (GitHub relates it to the Issue on neither side, or answered that it is not there or not readable), and what the conversion to one controlling Issue per task did: tasks split, links, labels and the pull requests that needed GitHub to place dropped ({LIST}: a line each)",
    placeholders: ["LIST"],
    text: "タスクのリンクを直しました。各タスクの題名・依存・担当を確かめてください:\n{LIST}",
  },
  dependency_sync: {
    about:
      "to the leader (a turn of its own, `devhub.dependency_sync`; while off its row stays due and is said on the turn-on), once each: what the sync of the plan's dependencies with GitHub's blocked-by did or could not do ({WHAT})",
    placeholders: ["WHAT"],
    text: "{WHAT}。依存 (task deps set) かタスクを直してください。",
  },
  cards_closed: {
    about:
      "to the leader, in `start_member`: the task's cards are all closed but it is not done ({ID}: the task, not in the default)",
    placeholders: ["ID"],
    text: "\nカードはすべて閉じています。",
  },
  pr_under_closed_issue: {
    about:
      "the fact of `pr_under_closed_issue`, to a task's member: an open pull request is under a closed Issue of its task ({ID}: the task, not in the default; {PAIRS}: `PR #N (Issue #M)`, joined)",
    placeholders: ["ID", "PAIRS"],
    text: "閉じた Issue の下に開いた PR があります: {PAIRS}",
  },
  background_wait: {
    about:
      "to a leader session found waiting on its background work ({SECONDS}: how long)",
    placeholders: ["SECONDS"],
    text: "バックグラウンドの作業を {SECONDS} 秒待っています。いますぐ止めて (TaskStop / kill) この番を終えてください。",
  },
  group_rules: {
    about:
      "to a member of a Workspace's group chat, at the head of its first group message in each context ({WORKSPACE}: the Workspace; {HANDLE}: its handle; {MEMBERS}: `handle (kind)`, joined; docs/group-chat.md)",
    placeholders: ["WORKSPACE", "HANDLE", "MEMBERS"],
    text: "あなたはグループ「{WORKSPACE}」のメンバー {HANDLE} です。メンバー: {MEMBERS}。グループの会話は、あなたの番が来たときに、前回からの分がまとめて届きます (マスターと各メンバーの最終発言の全文。ツールの実行内容は含みません)。あなたの返答の最後の文章が、全員に届くあなたの発言です。ほかのメンバーの意見が要るときだけ、devhub --tell group ask <handle> で番を渡してください (1 ラウンドに渡せる回数はマスターが決め、コマンドが残りを答えます)。渡さなければ番はマスターに戻ります。足すことがなければ短くそう言ってください。ほかのメンバーへの agent send は使えません。",
  },
  group_header: {
    about:
      "a group message's first line, after DevHub's `[グループ #FROM–#TO]` (the log entries it carries)",
    placeholders: [],
    text: "前にあなたに届いてからの会話です (古い順)。",
  },
  group_entry: {
    about:
      "the line before each log entry in a group message ({N}: its number; {SPEAKER}: who said it, and to whom)",
    placeholders: ["N", "SPEAKER"],
    text: "── #{N} {SPEAKER}",
  },
  group_turn: {
    about:
      "a group message's last line, when the master's message gives the turn",
    placeholders: [],
    text: "あなたの番です。",
  },
  group_asked: {
    about:
      "a group message's last line, when a member's group ask gives the turn ({BY}: its handle)",
    placeholders: ["BY"],
    text: "{BY} があなたを指名しました。あなたの番です。",
  },
} as const satisfies Record<string, InjectedText>;

export type InjectedTextName = keyof typeof INJECTED_TEXTS;

const PLACEHOLDER = /\{([A-Z][A-Z_]*)\}/gu;

let overrides: Readonly<Record<string, string>> = {};

/** `[orchestrator.texts]`, as the settings are now: applied from here on. */
export function applyInjectedTexts(
  texts: Readonly<Record<string, string>>,
): void {
  overrides = texts;
}

/** The text `name`, the person's if they set one, its placeholders filled. */
export function injected(
  name: InjectedTextName,
  values: Readonly<Record<string, string>> = {},
): string {
  const template = overrides[name] ?? INJECTED_TEXTS[name].text;
  return template.replace(
    PLACEHOLDER,
    (whole, key: string) => values[key] ?? whole,
  );
}

/**
 * Texts that left DevHub with the in-tree レビュー tab (RV4): the Review
 * extension's settings now, in the settings tree under its name. A
 * `[orchestrator.texts]` key of these is refused saying where it went.
 */
const MOVED_TEXTS: ReadonlySet<string> = new Set([
  "review_comment",
  "review_submitted",
  "review_question",
]);

/** Why `template` cannot be the text `name`; undefined: it can. */
export function injectedTextProblem(
  name: string,
  template: string,
): string | undefined {
  if (MOVED_TEXTS.has(name))
    return `${name} is the Review extension's setting now (statiolake/review-relay): write it as [review] ${name} = "…" in editor-settings.toml, with "マスターより: " at its start if you want it (the extension sends the text as written), and remove it here`;
  if (!Object.hasOwn(INJECTED_TEXTS, name))
    return `there is no injected text ${JSON.stringify(name)} (the /devhub-config skill lists them)`;
  if (template.includes("\0")) return "it holds a null character";
  const takes: readonly string[] =
    INJECTED_TEXTS[name as InjectedTextName].placeholders;
  for (const match of template.matchAll(PLACEHOLDER))
    if (!takes.includes(match[1]!))
      return `{${match[1]!}} is not a placeholder of ${name} (${takes.length === 0 ? "it takes none" : `it takes ${takes.map((one) => `{${one}}`).join(", ")}`})`;
  return undefined;
}

/** The list the `/devhub-config` skill gives: name, placeholders, default. */
export function injectedTextsDoc(): string {
  return Object.entries(INJECTED_TEXTS as Record<string, InjectedText>)
    .map(
      ([name, one]) =>
        `- \`${name}\`${one.placeholders.length === 0 ? "" : ` (${one.placeholders.map((key) => `{${key}}`).join(", ")})`}: ${one.about}. Default: ${JSON.stringify(one.text)}`,
    )
    .join("\n");
}
