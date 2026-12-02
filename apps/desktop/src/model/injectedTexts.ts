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

export interface InjectedText {
  /** What it is, for the skill's list. */
  readonly about: string;
  /** The placeholders it takes, each `{NAME}` in the template. */
  readonly placeholders: readonly string[];
  readonly text: string;
}

const taskHandlingNextSteps =
  "自分の担当分に続きがあれば進めてください。担当分が終わっていれば、成果と残作業をエスカレーションで伝えてください。タスク全体の成果物がそろっている場合は完了報告 (escalation new --review) として出してください。取り返しのつかない判断が要るときや、マスターしか持っていない認証情報・機密情報が要るとき (escalation new --secret) もエスカレーションしてください。";

export const INJECTED_TEXTS = {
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
    text: "マスターとの直接対話になりました。マスターはこの会話にいるので、確認や相談はエスカレーションにせず、ここで直接してください。\nこの間 `devhub --tell escalation new` とリーダーへの `agent send` は断られます。",
  },
  direct_leave: {
    about: "to a member, as direct talk ends",
    placeholders: [],
    text: "マスターとの直接対話が終わりました。\n以後の確認や相談はエスカレーション (`devhub --tell escalation new`) でしてください。リーダーからの連絡も再び届きます。",
  },
  recommendation_taken: {
    about:
      "to a member: the master took its recommendation ({EXECUTED}: what DevHub carried out, a line, or empty)",
    placeholders: ["ID", "TITLE", "RECOMMENDATION", "EXECUTED"],
    text: "!{ID}「{TITLE}」は推奨どおりに: {RECOMMENDATION}\n{EXECUTED}これに沿って作業を続けてください。",
  },
  words_answer: {
    about:
      "to a member: the master's own words ({OPTION}: the option picked, or empty)",
    placeholders: ["ID", "TITLE", "OPTION", "WORDS"],
    text: "!{ID}「{TITLE}」への回答{OPTION}:\n{WORDS}\nこれに沿って作業を続けてください。足りなければ、新しいエスカレーションで聞いてください。",
  },
  decided: {
    about: "to a member: the leader decided its escalation",
    placeholders: ["ID", "TITLE", "WORDS", "REASON", "EXECUTED"],
    text: "!{ID}「{TITLE}」は {WORDS} とします。理由: {REASON}\n{EXECUTED}これに沿って作業を続けてください。",
  },
  returned: {
    about: "to a member: the leader sent its escalation back",
    placeholders: ["ID", "TITLE", "WHY"],
    text: "!{ID}「{TITLE}」は差し戻します (マスターには上げていません)。理由: {WHY}\n足りないものを補い、経緯を知らない人が単独で読んで判断できるように escalation new で書き直してください。",
  },
  review_comment: {
    about:
      "to a member: the master's review comment from the レビュー tab, sent on its own",
    placeholders: ["ROOT", "COMMENT"],
    text: "レビューコメント ({ROOT}):\n{COMMENT}\nこれに沿って直してください。",
  },
  review_submitted: {
    about:
      "to a member: the master's review from the レビュー tab, its pending comments sent together",
    placeholders: ["ROOT", "COUNT", "SUMMARY", "COMMENTS"],
    text: "レビュー ({ROOT}、コメント {COUNT} 件):\n{SUMMARY}{COMMENTS}\nこれに沿って直してください。",
  },
  review_question: {
    about: "to a member: the master's question about lines of code",
    placeholders: ["ROOT", "COMMENT"],
    text: "コードについての質問 ({ROOT}):\n{COMMENT}\n答えてください。質問なので、頼まれない限りコードは変えないでください。",
  },
  missing_escalation: {
    about:
      "to the member that last worked on a task that stands still with no escalation",
    placeholders: ["TASK", "TITLE"],
    text: `%{TASK}「{TITLE}」が止まったままで、エスカレーションが出ていません。${taskHandlingNextSteps}`,
  },
  task_pr_handling: {
    about: "to a member: a task's pull requests need attention",
    placeholders: ["TASK", "TITLE", "ACTIONS"],
    text: `%{TASK}「{TITLE}」のPRに対応が必要です。自分の担当に当たる項目を確認してください。\n{ACTIONS}\n${taskHandlingNextSteps}`,
  },
  screening: {
    about: "to the leader: a member raised an escalation",
    placeholders: ["ID", "TITLE", "TASK", "BY"],
    text: "メンバー ({BY}) が !{ID}「{TITLE}」(%{TASK}) を起票した (マスターのボードにはまだない)。escalation show {ID} で読み、憲章 (マスターの代わりに判断する) どおり return / answer / release する。",
  },
  retry: {
    about: "to the leader, before a state line re-sent once",
    placeholders: [],
    text: "前回の処理で何も起動・キューイングされなかった。止まっている理由を読み、どう進めるかを自分で決めて動かすこと (マスターに中継しない)",
  },
  prompted: {
    about: "to the leader, before a 放置 task's second line",
    placeholders: [],
    text: "一度見たのにまだ放置のまま (起動を預けることもエスカレーションもなかった)。なぜ動かなかったかを確かめ、回復できるなら直して動かすこと。マスターの判断が要るなら、担当のメンバーにエスカレーションを上げさせること",
  },
  pick_member: {
    about:
      "to the leader: a task with no escalation has several active members ({MEMBERS})",
    placeholders: ["MEMBERS"],
    text: "担当のメンバーが複数いる ({MEMBERS})。どのメンバーに促すかを決め、agent send で完了報告かエスカレーションを促すこと",
  },
  fork_note: {
    about:
      "after the delivery a leader fork handles ({LEADER}: the main leader's id)",
    placeholders: ["LEADER"],
    text: "— DevHub より: あなたはこの配信を処理するリーダー (fork) です。上のメッセージを憲章 4「あなたが配信を処理するリーダーのとき」どおりに処理する。メインリーダーは {LEADER}。",
  },
  fork_pending: {
    about: "before the earlier forks' summaries a fork is given",
    placeholders: [],
    text: "メインリーダーにまだ届いていない、ほかのリーダーの要約 (同じタスクの続きなら踏まえる):",
  },
  gate_check_note: {
    about: "after the gates the gate checker is given",
    placeholders: [],
    text: "— DevHub より: 上の各ゲートを憲章「ゲートの確認係」どおりに確かめて答える。",
  },
  instruction: {
    about:
      "before the master's instruction about a task, sent from its popover on the board ({TASK}, {TITLE})",
    placeholders: ["TASK", "TITLE"],
    text: "%{TASK}「{TITLE}」へのマスターの指示 (マスターの決定。決定ログに記録済み。エスカレーションへの答えと同じに扱う: devhub --tell task show {TASK} で今の状態を読み、指示どおりにする — 担当に伝える (agent send)、要らなくなったなら担当を止めて閉じる (完了報告を上げさせる / task drop)、計画を直す、など):",
  },
  instruction_copy: {
    about:
      "to the main leader, the master's instruction about a task that a fork handles ({TASK}, {WORDS})",
    placeholders: ["TASK", "WORDS"],
    text: "マスターが %{TASK} に指示した (別のリーダーが処理する。中継は要らない): 「{WORDS}」",
  },
  fork_summaries: {
    about: "before the forks' summaries the main leader is sent",
    placeholders: [],
    text: "[リーダー] DevHub が配信ごとのリーダーで処理した結果の要約です (処理済み: 憲章 4)。問題がなければ「了解」とだけ返す。",
  },
  upgraded: {
    about:
      "to the main leader at its start, when DevHub's version changed since its last ({FROM}, {TO})",
    placeholders: ["FROM", "TO"],
    text: 'DevHub が {FROM} から {TO} に更新された。開いている「DevHub への要望:」を読み、この版で解決したものは escalation withdraw N --note "{TO} で解決" で閉じる。',
  },
  issues_split: {
    about:
      "to the main leader once, after the tasks that linked several Issues were split into one task per Issue ({LIST}: a line each)",
    placeholders: ["LIST"],
    text: "DevHub の更新で、タスクがリンクできる Issue は 1 つになった。複数の Issue をリンクしていたタスクを Issue ごとのタスクに分けた (分けた側は元の前後関係と期限を写し、優先度は元のすぐ下):\n{LIST}\nそれぞれ題名を Issue に合わせて直し、依存 (task deps set)・PR とエージェントの付け先・状態 (重複なら統合して task drop) を整える。",
  },
  dependency_sync: {
    about:
      "to the main leader, once each: what the sync of the plan's dependencies with GitHub's blocked-by did or could not do ({WHAT})",
    placeholders: ["WHAT"],
    text: "[依存の GitHub 同期] {WHAT}。必要なら依存 (task deps set) やタスクを直す。",
  },
  cards_closed: {
    about:
      "to the leader: a task's cards are all closed but it is not done ({ID}: the task; {WHO}: its members, or empty)",
    placeholders: ["ID", "WHO"],
    text: "not_blocked: カードがすべて閉じたが未完了。{WHO}完了報告 (escalation new --review) を上げさせる (担当がいなければ選んで付ける: agent resume %{ID} / agent new --task {ID})。解決: 承認された完了報告で task done {ID}",
  },
  pr_under_closed_issue: {
    about:
      "to the leader: an open pull request is under a closed Issue of a task ({ID}: the task; {PAIRS}: `PR #N (Issue #M)`, joined)",
    placeholders: ["ID", "PAIRS"],
    text: "pr_under_closed_issue: 閉じた Issue の下に開いた PR がある ({PAIRS})。担当に (いなければ付けて: agent resume %{ID} / agent new --task {ID}) すぐ直させる: Issue の状態を見直す (続くなら reopen) か、別の Issue を立てるか選んで PR を付け替える (task link {ID} <pr> --under <issue>)。この間は完了報告を求めない。解決: PR が閉じるか、開いた Issue の下に移る",
  },
  background_wait: {
    about:
      "to a leader session found waiting on its background work ({SECONDS}: how long)",
    placeholders: ["SECONDS"],
    text: "— DevHub より: このセッションは {SECONDS} 秒以上、自分のバックグラウンドの作業を待っています。いますぐすべて止め (TaskStop / kill)、この番を終えてください。時間のかかる作業はエージェントに渡します (devhub --tell agent send)。あと {SECONDS} 秒待っていれば、DevHub がこの番を終わらせます。",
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

/** Why `template` cannot be the text `name`; undefined: it can. */
export function injectedTextProblem(
  name: string,
  template: string,
): string | undefined {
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
