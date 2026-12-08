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

const taskHandlingBugReport =
  'DevHubの不具合で作業を進められない場合や、対応済みの通知が繰り返される場合は、通知の内容と実際に確認した状態を添え、devhub --tell escalation new --kind devhub_bug --task {TASK} --title "…" --body - で報告してください。';
const taskHandlingNoParking =
  "バックグラウンドのタスク (開発サーバー、watcher、長いビルド) を待つために番を終えないでください。バックグラウンドで動いているだけでは進捗になりません。必要なものはフォアグラウンドで待つか、ほかの作業を進めるか、エスカレーションしてください。";
const raiseHow = `devhub --tell escalation new --kind ${MEMBER_KIND_CHOICES} --title … --body - (種類は自分で選ぶ: ${kindList("ja")}。本文は手を入れずにそのままマスターに見せられるように書く: 状況・証拠・いま要るもの・答えのあと何をするか。スクリーンショットや出力は --attach、PR や Issue は URL で)`;
const taskHandlingNextSteps =
  "次のどれかを選んでください。\n" +
  "1. 担当分に続きがあれば、作業を続ける。\n" +
  "2. 取り返しのつかない工程に進む許可、またはエージェントにはできないことが要るなら、エスカレーションを上げる: " +
  raiseHow +
  "。取り返しのつく選択は自分で決め、報告に書く。\n" +
  "3. 作業が終わり、ワークフローの工程が完了を許すなら (task show で確かめる)、task done {TASK} --body - で完了を報告する。残作業があるなら完了ではない。\n" +
  "4. DevHub の不具合なら報告する。" +
  taskHandlingBugReport +
  "\n" +
  taskHandlingNoParking;

export const INJECTED_TEXTS = {
  illegal_wait: {
    about:
      "to a member found waiting on background work or in a blocking sleep or poll, after DevHub interrupted it and stopped what it waited on ({TASK}: its task; {VERDICT}: BACKGROUND or FOREGROUND; {STOPPED}: what was stopped)",
    placeholders: ["TASK", "VERDICT", "STOPPED"],
    text: `— DevHub より: あなたは待つだけの状態でした ({VERDICT})。DevHub が番を中断し、待っていたもの ({STOPPED}) を止めました。待たないでください: 待つことはメンバーの仕事ではありません。何を・なぜ待つのかをエスカレーションに書いて上げる (${raiseHow}。リーダーが審査する) か、ほかの作業を進めてください。何か変われば DevHub が知らせます。`,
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
    text: "マスターとの直接対話になりました。マスターはこの会話にいるので、確認や相談はエスカレーションにせず、ここで直接してください。\nこの間 `devhub --tell escalation new` とリーダーへの `agent send` は断られます。",
  },
  direct_leave: {
    about: "to a member, as direct talk ends",
    placeholders: [],
    text: "マスターとの直接対話が終わりました。\n以後の確認や相談はエスカレーション (`devhub --tell escalation new`) でしてください。リーダーからの連絡も再び届きます。",
  },
  plan_first: {
    about:
      "to a member started for a task on a profile of [orchestrator] plan_first, with its first message: settle the plan of a large change with the leader before implementing it",
    placeholders: [],
    text: '方針を先に決めてください (マスターの設定 [orchestrator] plan_first で、このプロファイルのメンバーはそうする)。このタスクで大きな変更 (複数のファイルにまたがる、設計や構造に関わる) をするときは、実装を始める前に方針をエスカレーションで上げ、リーダーの LGTM を受けてから実装を始めてください: devhub --tell escalation new --kind proceed --title "方針: …" --body - (何をどう変えるか、変えるファイル、選ばなかった案とその理由、どう確かめるか)。上げたら実装には手を付けずに番を終えます (調べるのは続けてよい)。方針はリーダーが審査して答え、マスターには上がりません: LGTM なら実装を始め、直す点が返ればそれに沿って方針を直してもう一度上げます。小さく明快な変更 (1 ファイルで済む、機械的な修正) は、方針を上げずにそのまま進めてかまいません。',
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
    text: "!{ID}「{TITLE}」は差し戻します (マスターには上げていません)。足りないもの: {WHY}\nescalation show {ID} --body で元の Markdown を取り出し、足りないものを足して escalation reraise {ID} --body - に渡してください。",
  },
  withdrawn_moved: {
    about:
      "to an escalation's raiser (its member, or the leader): its task's member started running, so DevHub withdrew it ({ID}, {TITLE})",
    placeholders: ["ID", "TITLE"],
    text: "!{ID}「{TITLE}」は、メンバーが動き出したので DevHub が取り下げました。まだ必要なら escalation reraise {ID} で上げ直してください (変わったところだけ --title / --body -。下書きになり番を終えると出ます)",
  },
  hour_withdrawn: {
    about:
      "to an escalation's raiser (its member, or the leader): it was open an hour and DevHub withdrew it ({ID}, {TITLE})",
    placeholders: ["ID", "TITLE"],
    text: "!{ID}「{TITLE}」は 1 時間たったので DevHub が取り下げました。マスターが DevHub の外で済ませていることが多いので、状況を確かめ直してください。まだマスターの判断が要るときだけ escalation reraise {ID} (何が変わったかは --body -) で上げ直し、要らなければそのまま進めてください。",
  },
  nag: {
    about:
      "to a task's member, once, when nobody moves the task and no escalation is open ({WORKFLOW}: its workflow state's instruction, or empty); the next time DevHub raises `stalled` to the leader instead",
    placeholders: ["TASK", "TITLE", "WORKFLOW"],
    text: `%{TASK}「{TITLE}」が止まったままで、エスカレーションが出ていません。{WORKFLOW}${taskHandlingNextSteps}\nこのまま何も変わらなければ、次は DevHub がリーダーに知らせます (stalled)。`,
  },
  not_your_turn: {
    about:
      "to a gated task's member, before its events: the task is not due yet ({TASK}; {WHY}: what it waits for)",
    placeholders: ["TASK", "WHY"],
    text: "%{TASK} はまだ番ではありません ({WHY})。前のタスク (前提) を待っているだけなら、エスカレーションは要りません。下の知らせが状況を変えるなら対応し、必要ならエスカレーションしてください。",
  },
  task_events: {
    about:
      "to a task's member: what DevHub observed about its task ({EVENTS}: one line each)",
    placeholders: ["TASK", "TITLE", "EVENTS"],
    text: `%{TASK}「{TITLE}」について DevHub が見つけたことです。自分の担当に当たる項目に対応してください。\n{EVENTS}\n${taskHandlingNextSteps}`,
  },
  event_ci_failing: {
    about:
      "one event line: a pull request's checks fail on its head ({PR}: the pull request and its head; {URL}: the pull request alone)",
    placeholders: ["PR", "URL"],
    text: "- CI: {PR} のチェックが失敗しています。ログを確認し、原因を直してください。原因が作業の外 (外部サービスの障害など) にあって直せず、この知らせが誤りだと思うなら、devhub --tell escalation new --kind suppress_event --event ci_failing --pr {URL} --title … --body - で、この PR の CI の知らせを止めてよいかマスターに聞けます (聞いている間は保留)。",
  },
  event_comment: {
    about:
      "one event line: a new conversation comment on a card of the task ({WHERE}: its URL; {WHO}: its author; {EXCERPT}: its first words)",
    placeholders: ["WHERE", "WHO", "EXCERPT"],
    text: "- コメント: {WHERE} に新しいコメントがあります ({WHO}):「{EXCERPT}」。読んで、必要なら対応してください。",
  },
  event_conflict: {
    about:
      "one event line: a pull request of the task can no longer merge cleanly",
    placeholders: ["PR"],
    text: "- コンフリクト: {PR} がベースときれいにマージできなくなりました。ベースを取り込む (rebase か merge) して解消してください。",
  },
  event_mention: {
    about:
      "one event line: the viewer is mentioned, or asked for review, on a card of the task ({WHERE}: its URL; {WHAT}: mentioned or review requested)",
    placeholders: ["WHERE", "WHAT"],
    text: "- {WHAT}: {WHERE}。読んで、必要なら対応してください。",
  },
  event_pr_closed: {
    about:
      "one event line: a pull request of the task closed without merging, or merged while its Issue stays open ({PR}; {WHAT}: which)",
    placeholders: ["PR", "WHAT"],
    text: "- PR: {PR} は{WHAT}。ワークフローの次の工程を確かめて進めてください (続きの PR、Issue を閉じる、承認を求める)。",
  },
  event_review_comments: {
    about: "one event line: a pull request has unresolved review threads",
    placeholders: ["PR", "COUNT"],
    text: "- レビュー: {PR} に未解決のスレッドが {COUNT} 件あります。読んで、必要な修正や返信をして解決してください。",
  },
  limit_resume: {
    about:
      "to a member stopped at its CLI's usage limit, once the limit has reset: go on ({CLI}: the CLI)",
    placeholders: ["TASK", "TITLE", "CLI"],
    text: "%{TASK}「{TITLE}」: {CLI} の使用上限がリセットされた。止まったところから作業を続けてください。",
  },
  limit_reopen: {
    about:
      "to a member started afresh by 「閉じて開き直す」 after the task's member stopped at its CLI's usage limit ({FROM}: the stopped member's name)",
    placeholders: ["TASK", "TITLE", "FROM"],
    text: "%{TASK}「{TITLE}」の担当を引き継いでください。前の担当 {FROM} は CLI の使用上限で止まったため閉じました。task show {TASK} でタスクと経緯を読み、このワークスペースの作業 (git status、git log) から続けてください。",
  },
  start_member: {
    about:
      "to the leader: a task has no member and something waits for one ({WAITING}: what waits, a line each, or empty; {CARDS}: a note when its cards are all closed, or empty)",
    placeholders: ["TASK", "TITLE", "WAITING", "CARDS"],
    text: "%{TASK}「{TITLE}」に担当のメンバーがいない。メンバーを付けて進める (agent new --task {TASK}、Issue があれば issue assign <URL> --task {TASK}、前のエージェントを続けるなら agent resume %{TASK})。要らなければ task done {TASK} / task drop {TASK}、待つものがあるならゲート (task gate new --before {TASK} …)。どれもしなければ DevHub はもう一度だけ聞き、それでも変わらなければ DevHub の不具合としてマスターに上げる。{CARDS}{WAITING}",
  },
  workflow_correction: {
    about:
      "to a member: after a turn, the task's Issue matches no state of its Project workflow; DevHub writes nothing back, the member corrects it ({OUTCOME}: where it is)",
    placeholders: ["TASK", "OUTCOME"],
    text: `%{TASK} のターン終了時にワークフローを確認しました。{OUTCOME}\ntask show {TASK} と GitHub の状態を読み、条件を満たす工程になるよう更新してください。\n${taskHandlingBugReport}`,
  },
  workflow_guard: {
    about:
      "to a member: a move of the task's Issue on GitHub that a guard of its workflow forbids (into a state with approval, or out of one with exit_approval, the step not proceeded); DevHub writes nothing back, the member moves it back or has the step approved ({WHAT}: the move; {OUTCOME}: where to move it back to; {STEP}: the step)",
    placeholders: ["TASK", "WHAT", "OUTCOME", "STEP"],
    text: `%{TASK}: {WHAT}{OUTCOME}\nこの移動にはマスターの承認が要ります。承認が要らない移動なら、GitHub で元の工程に戻してください。進める必要があるなら devhub --tell escalation new --kind proceed --step {STEP} で証拠を添えて聞いてください (「すすめてよい」が出れば、移した工程はそのまま通ります)。GitHub 上で誰が動かしても承認にはなりません。\n${taskHandlingBugReport}`,
  },
  stalled: {
    about:
      "the problem line of `stalled`, the notice DevHub gives the leader when a nag would go a second time with nothing changed ({TASK})",
    placeholders: ["TASK"],
    text: "%{TASK} の担当に一度促したが、そのあとのターンでも何も変わらず、エスカレーションも出ていない。誰も動かしていない。",
  },
  cleanup_leftovers: {
    about:
      "the problem line of `cleanup_leftovers`, the notice DevHub gives the leader when a close's or a drop's cleanup stopped at work left in the task's worktrees ({TASK}; {WHAT}: 完了 or 外す; {WHY}: why it was decided; {LEFTOVERS}: what is left, a line each — what --discard would discard)",
    placeholders: ["TASK", "WHAT", "WHY", "LEFTOVERS"],
    text: "%{TASK} は{WHAT}に決まった ({WHY}) が、後片付け (エージェントを止め worktree を消す) が worktree に残っている作業で止まった。DevHub は何も捨てていない。タスクは待機 (後片付け待ち) で、閉じていない。残っているもの (--discard で捨てるもの):\n{LEFTOVERS}\nworktree を見て (git status / git diff / git log)、決める: 調査用のメモや一時ファイルなど要らないものなら task cleanup {TASK} --discard (捨てて{WHAT}にする。コミットはブランチに残る)。要るものなら担当にコミットして push させ (agent send)、終わったら task cleanup {TASK}。捨ててよいか自分で判断できない (まだ push していない本物の作業に見える) ときだけ、escalation new --kind proceed --task {TASK} で何が失われるかを書いてマスターに聞く。",
  },
  leader_notice: {
    about:
      "to the leader: DevHub's notice about a task ({KIND}: `start_member`, `stalled`, `start_failed`, `wait_unrecorded`, `workflow_unmatched`, `cleanup_leftovers`, `deadline_passed`, `direct_talk`, `report_withdrawn`; {WHAT}: the condition and its evidence; {AGAIN}: the retry's note, or empty)",
    placeholders: ["TASK", "TITLE", "KIND", "WHAT", "AGAIN"],
    text: "[通知] %{TASK}「{TITLE}」: {KIND}。{WHAT}\n{AGAIN}task show {TASK} で読み、対処する: 担当に伝える (agent send)、メンバーを付ける・替える、計画やゲートを直す、task done / task drop。条件がなくなれば DevHub が通知を閉じる。",
  },
  notice_again: {
    about:
      "the retry's note in `leader_notice`: the leader's turn ended and the condition still holds",
    placeholders: [],
    text: "2 回目: 前の番のあとも状況が変わっていない。この番で対処しなければ、DevHub の不具合 (devhub_bug) としてマスターのボードに上がる。\n",
  },
  screening: {
    about:
      "to the leader's screening turn: the member's escalation it judges ({KIND}: its kind)",
    placeholders: ["ID", "TITLE", "TASK", "BY", "KIND"],
    text: 'メンバー ({BY}) が !{ID}「{TITLE}」({KIND}, %{TASK}) を上げた。escalation show {ID} を読み、メンバーのトランスクリプトは読まず (読めない)、書かれた内容 (本文・添付・リンク)・タスクの Issue と PR・決定ログ (decisions search) だけで判定する: 自分で決められるなら escalation screen {ID} answer --text "<担当への言葉>" --reason "<根拠>"、マスターにしか決められず報告がそのまま見せられるなら escalation screen {ID} release --reason "…"、報告だけで判断できない・そのまま見せられないなら escalation screen {ID} send-back --reason "<何が足りないか>"。種類は変えない。',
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
      "to a task's member, before the master's instruction about its task, sent from the task's popover on the board ({TASK}, {TITLE})",
    placeholders: ["TASK", "TITLE"],
    text: "%{TASK}「{TITLE}」へのマスターの指示 (マスターの決定。決定ログに記録済み。この指示どおりに進める):",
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
    text: 'DevHub が {FROM} から {TO} に更新された。開いている DevHub の不具合 (escalation list --kind devhub_bug) を読み、この版で解決したものは escalation withdraw N --note "{TO} で解決" で閉じる。',
  },
  version_unrecorded: {
    about:
      "to the main leader at its start, when no previous DevHub version was recorded ({TO}: the current version)",
    placeholders: ["TO"],
    text: "前回起動時の DevHub のバージョンが記録されていない。現在は {TO}。",
  },
  version_review: {
    about:
      "to the main leader at its start, when DevHub's previous version differs or was not recorded",
    placeholders: [],
    text: "DevHub の仕組みが変わっている可能性があるため、現在の DevHub の仕様を確認し、使っているスキル・起動プロンプト・関連設定を見直して、必要に応じて更新する。",
  },
  links_migrated: {
    about:
      "to the main leader, once each time there is something new: what DevHub changed in the tasks' links — a pull request detached by the pull-request sync (GitHub relates it to the Issue on neither side, or answered that it is not there or not readable), and what the conversion to one controlling Issue per task did: tasks split, links, labels and the pull requests that needed GitHub to place dropped ({LIST}: a line each)",
    placeholders: ["LIST"],
    text: "DevHub がタスクのリンク (制御 Issue とその PR。PR は GitHub 上で Issue に関係づいたものだけを DevHub が付ける) を次のように直した:\n{LIST}\nそれぞれ題名・依存 (task deps set)・エージェントの付け先 (task bind)・状態 (重複なら task drop) を整える。外れた PR の作業で追跡が要るものは、PR がその Issue を閉じるようにする (Fixes owner/repo#n) か、その Issue のタスクを作る (task new --issue)。",
  },
  dependency_sync: {
    about:
      "to the leader (a turn of its own, `devhub.dependency_sync`; while off its row stays due and is said on the turn-on), once each: what the sync of the plan's dependencies with GitHub's blocked-by did or could not do ({WHAT})",
    placeholders: ["WHAT"],
    text: "[依存の GitHub 同期] {WHAT}。必要なら依存 (task deps set) やタスクを直す。",
  },
  cards_closed: {
    about:
      "to the leader, in `start_member`: the task's cards are all closed but it is not done ({ID}: the task)",
    placeholders: ["ID"],
    text: "カードがすべて閉じたが、タスクはまだ開いている。作業が終わっていれば、ワークフローが完了を許す工程で task done {ID} --body - を出させる (マスターの「完了」で閉じる)。続きがあれば進めさせる。\n",
  },
  pr_under_closed_issue: {
    about:
      "one event line, to a task's member: an open pull request is under a closed Issue of its task ({ID}: the task; {PAIRS}: `PR #N (Issue #M)`, joined)",
    placeholders: ["ID", "PAIRS"],
    text: "- 閉じた Issue の下に開いた PR があります ({PAIRS})。Issue の状態を見直す (続くなら reopen) か、PR を閉じるか、別の Issue の下に移すかを決めて直してください (%{ID})。",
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
