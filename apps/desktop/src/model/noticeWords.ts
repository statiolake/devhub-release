/**
 * Every sentence a conversation adapter says in the transcript, in one
 * place.
 *
 * A transcript notice is a sentence for the person: what happened, and what
 * they can do. It names no code, id, method or event. Words the provider
 * wrote for the person (a usage limit and its reset, a refusal's reason, an
 * error addressed to the user) are content: the kinds that carry them quote
 * them under the sentence, unaltered (`quote`; of a reply printed as JSON, the
 * message in it: `failureSaid`). Program matter (`detail`:
 * DevHub's own technical account, codes and ids, the event as it came, a
 * note addressed to DevHub) is data on the notice: logged, and offered only
 * as 「詳細をコピー」, never drawn.
 *
 * An adapter can say nothing else: its `notice` takes `NoticeLine`, which
 * only this table makes. The arguments are content, never program text: the
 * agent's product name, a model's name, a file's path, and words an agent or
 * a teammate addressed to the person.
 */

import { IDLE_CLI_STOPPED } from "./agentLoopForAgents.js";
import { BROWSER_DECLINE } from "./escalationKinds.js";
import { TRUST_HEADING } from "./trust.js";
import type { JsonValue } from "./jsonValue.js";
import { SAID_MS } from "./hand.js";
import { failureSaid } from "./providerWords.js";
import { COPY_DETAIL_LABEL } from "./notice.js";

/** What goes on from where a turn was cut. */
export const GO_ON_LABEL = "続ける";

export const GOES_ON_WITH = `「${GO_ON_LABEL}」か次のメッセージで、続きから始まります。`;

export const ASSIGN_AN_ISSUE = "Issue をアサイン";

export const GO_TO_OPEN_AGENT = "開いているエージェントに移動";

declare const words: unique symbol;

/**
 * What a notice says, made only by this table: DevHub's sentence (`text`)
 * and, for the kinds that carry them, the provider's own words to the
 * person (`quoted`), unaltered, drawn under the sentence as a quotation.
 */
export interface NoticeLine {
  readonly text: string;
  readonly quoted: string | undefined;
  readonly [words]: true;
}

/** A sentence that stands alone. */
function say(sentence: string): NoticeLine {
  return { text: sentence, quoted: undefined } as NoticeLine;
}

/**
 * A sentence over what the provider told the person (`said`): a usage
 * limit and when it resets, the reason a request was refused, an error
 * addressed to the user. Which kinds carry such words is decided here, by
 * the entry, never where a notice is raised.
 */
function quote(sentence: string, said: string): NoticeLine {
  return {
    text: sentence,
    quoted: said.trim() === "" ? undefined : failureSaid(said).words,
  } as NoticeLine;
}

const RESTART_IF_ODD =
  "表示がおかしい場合は、エージェントを再起動してください。";

const GOES_ON = "会話はこのまま続けられます。";
/** Opens a machine's connection now, the person there to answer it. */
export const CONNECT_LABEL = "接続する";
/** Opens a machine's connection again after its Tailscale sign-in did not finish. */
export const SIGN_IN_AGAIN_LABEL = "再サインイン";
/** Starts an Agent's CLI again in the same conversation. */
export const RESTART_SESSION_LABEL = "セッションを再起動";
/** Goes on with an earlier conversation. */
export const RESUME_SESSION_LABEL = "セッションを再開";
/** The headline of a copy that failed, wherever it was asked for. */
export const COPY_FAILED = "コピーできませんでした";

const COPY = `内容は「${COPY_DETAIL_LABEL}」で確認できます。`;

const notGoneOn = (agent: string) =>
  `${agent} はこの会話の続きを開けませんでした。`;

export const NOTICE_WORDS = {
  // ------------------------------------------------ what DevHub could not read
  /** An event, item or field DevHub does not know or cannot read; read past. */
  unread: (agent: string) =>
    say(
      `${agent} から DevHub が読み取れない知らせが届いたため、その分は表示していません。${GOES_ON}`,
    ),
  /** A line that does not fold into the transcript; skipped. */
  skipped: (agent: string) =>
    say(
      `${agent} の出力の一部を DevHub が処理できなかったため、その部分を飛ばしました。${GOES_ON}`,
    ),
  /** An event DevHub knows of and draws nothing for, said once. */
  undrawn: (agent: string) =>
    say(`${agent} から、DevHub が表示しない種類の知らせが届きました。`),
  /** The agent asked DevHub for something it does not do; refused. */
  requestRefused: (agent: string) =>
    say(
      `${agent} が DevHub の対応していない操作を求めてきたため、断りました。${GOES_ON}`,
    ),
  /** What a subagent did cannot be placed under the call that started it. */
  subagentUnplaced: (agent: string) =>
    say(
      `${agent} のサブエージェントの作業のうち、どの呼び出しから始まったか分からないものは表示していません。`,
    ),

  // ------------------------------------------------------- messages DevHub sent
  ledgerBroke: (agent: string) =>
    say(
      `${agent} に送ったメッセージの DevHub 側の記録が壊れたため、会話の内容から作り直しました。送信中の${RESTART_IF_ODD}`,
    ),
  unsentEcho: (agent: string) =>
    say(
      `${agent} が、DevHub から送っていないメッセージを受け取ったと知らせてきました。そのメッセージは会話に表示していません。${GOES_ON}繰り返し出る場合はエージェントを再起動してください。`,
    ),
  passedOver: (agent: string) =>
    say(
      `先に送ったメッセージを ${agent} が読まずに次へ進みました。そのメッセージに返事は来ません。必要ならもう一度送ってください。`,
    ),
  overdue: (agent: string) =>
    say(
      `送ったメッセージを ${agent} がまだ受け取っていません。返事が来ないままなら、もう一度送るかエージェントを再起動してください。`,
    ),
  commandUnsent: (agent: string) =>
    say(
      `${agent} が、DevHub から送っていないコマンドを実行しました。送信待ちのコマンドはそのまま待っています。`,
    ),
  turnEndUnclear: (agent: string) =>
    say(
      `${agent} がターンの終わり方を伝えてこなかったため、コマンドの完了を取り違えることがあります。${RESTART_IF_ODD}`,
    ),
  turnEndOdd: (agent: string) =>
    say(
      `${agent} のターンの終わり方が DevHub の記録と合いませんでした。送信中の${RESTART_IF_ODD}`,
    ),
  /** Raised where the refusal is read, which cannot say whether DevHub holds the message again. */
  messageRefused: (agent: string, said: string) =>
    quote(
      `${agent} がメッセージを受け取りませんでした。送信待ちに戻っていなければ、もう一度送ってください。`,
      said,
    ),

  // ------------------------------------------------------------ the session
  restarted: () => say("セッションを再起動しました。"),
  /** The program went in the middle of a turn: it exited, or the machine went down. */
  turnCut: (agent: string) =>
    say(
      `ターンの途中で ${agent} のプログラムが終了したため、ターンはここで切れています。${GOES_ON_WITH}`,
    ),
  /** The program ended in an error with no turn running. */
  programCrashed: (agent: string) =>
    say(
      `${agent} のプログラムが異常終了しました。次のメッセージを送ると、この会話の続きから始まります。`,
    ),
  contextCleared: () =>
    say("Context を消去しました。ここから新しく始まります。"),
  autoCompacted: () =>
    say(
      "しばらく操作がなくキャッシュの期限が近づいたため、会話を自動で Compact しました。",
    ),
  compactFailed: (said: string) =>
    quote(`会話の Compact に失敗しました。`, said),
  nothingBackgrounded: () =>
    say(
      "バックグラウンドに移したものはありません。呼び出しはすでに戻っていました。",
    ),
  operationRefused: (agent: string, said: string) =>
    quote(`${agent} が操作を受け付けませんでした。`, said),
  signedOut: (agent: string, said: string) =>
    quote(
      `${agent} のサインインが切れています。サインインし直してください。`,
      said,
    ),
  threadNotContinued: (agent: string, said: string) =>
    quote(notGoneOn(agent), said),
  threadOpenElsewhere: (agent: string) =>
    say(
      `${notGoneOn(agent)}ほかの場所で同じ会話を開いている場合は、そちらを閉じてからやり直してください。`,
    ),
  threadClosed: (agent: string) => say(`${agent} がこの会話を閉じました。`),
  sessionNotCarried: (agent: string) =>
    say(
      `${agent} は前のセッションを続けられないため、新しいセッションを始めました。上の会話は新しいセッションに引き継がれていません。`,
    ),
  /** The mode sessions start in is not one the agent offers here. */
  startModeNotOffered: (
    agent: string,
    wanted: string,
    current: string | undefined,
  ) =>
    say(
      `設定にある権限モード「${wanted}」は、この環境かアカウントの ${agent} では使えません。${
        current === undefined ? "エージェント自身のモード" : `「${current}」`
      }のまま始めます。`,
    ),
  accountUnread: (agent: string, said: string) =>
    quote(`${agent} のアカウントを読み込めませんでした。`, said),
  modelsUnlisted: (agent: string, said: string) =>
    quote(
      `${agent} のモデルを一覧できませんでした。ここではモデルを変更できません。`,
      said,
    ),
  skillsUnlisted: (agent: string, said: string) =>
    quote(
      `${agent} のスキルを一覧できませんでした。スキルの候補は出ません。`,
      said,
    ),
  undoRefused: (agent: string, said: string) =>
    quote(`${agent} は最後のターンを取り消しませんでした。`, said),
  rewindFailed: (agent: string) =>
    say(`${agent} を巻き戻せませんでした。何も取り消していません。`),
  interruptRefused: (agent: string, said: string) =>
    quote(`${agent} はターンを中断しませんでした。`, said),
  subagentStopRefused: (agent: string, said: string) =>
    quote(`${agent} はサブエージェントを停止しませんでした。`, said),
  /** The CLI would not set, pause, resume or clear the goal (`model/goal.ts`). */
  goalRefused: (agent: string, said: string) =>
    quote(
      `${agent} は目標の変更を受け付けませんでした。理由は下のとおりです。目標はいまのまま変わっていません。`,
      said,
    ),
  /** An agent lists a `/goal` of its own over ACP, where DevHub's is every Agent's. */
  ownGoalNotUsed: (agent: string) =>
    say(
      `${agent} にも /goal がありますが、DevHub では DevHub の /goal を使います。`,
    ),
  /** A Claude Code that kept its own schedules, which DevHub starts it without. */
  ownSchedulesOn: (agent: string) =>
    say(
      `この ${agent} は自分の予定の機能を使えるままになっています。${IDLE_CLI_STOPPED}、その予定は動かないことがあります。あとで、または繰り返し動かすには /loop を使ってください。`,
    ),
  /** A clear asked of an Agent that had no goal. */
  noGoalToClear: (agent: string) =>
    say(`${agent} には外す目標がありませんでした。`),

  // --------------------------------------------------------- errors and models
  apiRetrying: () =>
    say("API へのリクエストが失敗したため、再試行しています。"),
  apiRefused: (said: string) => quote(`API がリクエストを拒否しました。`, said),
  creditExhausted: () =>
    say("API がリクエストを拒否しました。クレジットの残高が不足しています。"),
  agentError: (agent: string, said: string) =>
    quote(`${agent} でエラーが起きました。`, said),
  agentRetrying: (agent: string, said: string) =>
    quote(`${agent} でエラーが起きたため、再試行しています。`, said),
  agentWarning: (agent: string, said: string) =>
    quote(`${agent} から警告が届きました。`, said),
  approvalApproved: (agent: string, said: string) =>
    quote(`${agent} が操作を自動で審査し、許可しました。`, said),
  approvalDenied: (agent: string, said: string) =>
    quote(
      `${agent} の自動審査が操作を許可しなかったため、操作は行われていません。必要な操作なら、理由を添えて頼み直してください。`,
      said,
    ),
  approvalTimedOut: (agent: string, said: string) =>
    quote(
      `${agent} の自動審査が時間内に終わらなかったため、操作は行われていません。必要な操作なら、もう一度頼んでください。`,
      said,
    ),
  approvalAborted: (agent: string, said: string) =>
    quote(`${agent} の自動審査は、結論を出さずに終わりました。`, said),
  approvalTurnStopped: (agent: string, said: string) =>
    quote(
      `${agent} の自動審査がこのターンの操作を何度も許可しなかったため、ターンを止めました。指示を見直して、もう一度送ってください。`,
      said,
    ),
  agentNote: (agent: string) => say(`${agent} から知らせが届きました。${COPY}`),
  modelSwitched: (from: string, to: string) =>
    say(
      `モデルが ${from} から ${to} に切り替わりました。このセッションは ${to} で続きます。`,
    ),
  modelSwitchedForTurn: (from: string, to: string) =>
    say(
      `このターンだけモデルが ${from} から ${to} に切り替わりました。次のターンはまた ${from} で試します。`,
    ),
  subagentModelSwitched: (from: string, to: string) =>
    say(
      `サブエージェントの回答は ${from} ではなく ${to} が返しました。セッションのモデルは変わっていません。`,
    ),

  // ---------------------------------------- what the agent says to the person
  /** The agent's own words to the person, as it said them. */
  agentSaid: (said: string) => say(said),
  /** The agent's words, and the reason the provider gave for them. */
  agentSaidWhy: (said: string, why: string) => quote(said, why),
  awaySummary: (summary: string) => say(`離れていた間のまとめ: ${summary}`),
  attached: (path: string) => say(`添付しました: ${path}`),
  changedOutside: (path: string) => say(`会話の外で変更されました: ${path}`),
  teammateSaid: (from: string, said: string) => say(`${from} から: ${said}`),
  denied: (said: string) => quote(`呼び出しは許可されませんでした。`, said),
  toolDenied: (tool: string, said: string) =>
    quote(`${tool} の呼び出しは許可されませんでした。`, said),
  backgroundTaskEnded: (summary: string) =>
    say(`バックグラウンドタスクが終わりました: ${summary}`),
  pushed: (branch: string) => say(`${branch} をプッシュしました。`),
  committed: (branch: string) => say(`${branch} にコミットしました。`),
  merged: (branch: string) => say(`${branch} にマージしました。`),
  rebased: (branch: string) => say(`${branch} をリベースしました。`),
  repositoryChanged: () => say("リポジトリに変更が加えられました。"),
  hookFailed: (said: string) =>
    quote(`ターンの終わりのフックが失敗しました。`, said),
  memoriesSaved: () => say("メモリを保存しました。"),
  backgroundAgentsStopped: () =>
    say("バックグラウンドのエージェントを停止しました。"),
  instructionsTooLong: () =>
    say(
      "指示ファイルの合計が推奨の長さを超えています。短くすると指示が守られやすくなります。",
    ),
  sessionNotSaved: (agent: string) =>
    say(
      `${agent} がこのセッションを保存できませんでした。再開したとき、最後のやり取りが欠けることがあります。ディスクの空きを確認してください。`,
    ),
  transcriptNotMirrored: (agent: string) =>
    say(`${agent} がセッションの記録を複製できませんでした。${COPY}`),
  attachmentsMissing: (agent: string) =>
    say(
      `メッセージに添付したファイルの一部が ${agent} に届きませんでした。もう一度添付してください。`,
    ),
  answerTooLate: () =>
    say("回答が間に合わなかったため、その呼び出しは実行されませんでした。"),
  pluginInstallFailed: (said: string) =>
    quote(`プラグインのインストールに失敗しました。`, said),
  reviewStarted: (review: string) => say(`レビュー開始: ${review}`),
  reviewDone: (review: string) => say(`レビュー完了: ${review}`),
} as const;

/** The Agent's CLI in a terminal of its own: a row's menu and the notice of a failed Agent. */
export const OPEN_CLI_LABEL = "CLI をターミナルで開く";

export const CLOSE_AGENT_LABEL = "エージェントを閉じる";

/** The one label of an action that runs the failed operation again. */
export const RETRY_LABEL = "再試行";
/** The one label of an action that takes back what the notice says was done. */
export const UNDO_LABEL = "取り消す";
/** Leaves what a notice offers for another day. */
export const NOT_NOW_LABEL = "今はしない";
/** Puts the question of trust of a folder. */
export const ASK_TRUST_LABEL = `${TRUST_HEADING}…`;
/** Takes the browser an Agent drives. */
export const TAKE_OVER_LABEL = "引き継ぐ";
/** Gives the browser back to the Agents. */
export const HAND_BACK_LABEL = "返す";
/** Turns down what an Agent asked to be done in the browser, with why. */
export const CANNOT_DO_LABEL = `${BROWSER_DECLINE}…`;
/** What that button says for a moment once it has copied. */
export const COPIED_LABEL = "コピーしました";
/**
 * How long a copy is said to be done, wherever it is said: a button's check,
 * a tooltip's line, a notice's button, the notice of a copied link
 * (`docs/design-language.md`, "Motion").
 */
export const COPIED_SHOWN_MS = SAID_MS;

/** A value to be read: a string as itself, without the quotes and escapes JSON gives it. */
export const valueWords = (value: JsonValue): string =>
  typeof value === "string" ? value : JSON.stringify(value, null, 2);

/**
 * A notice's detail: what the program said (`said`: DevHub's own technical
 * account, or the agent's text) and the event it is about, as one text to
 * copy. Never drawn.
 */
export function noticeDetail(
  said: string | undefined,
  raw?: JsonValue,
): string | undefined {
  const parts = [
    ...(said === undefined || said === "" ? [] : [said]),
    ...(raw === undefined ? [] : [valueWords(raw)]),
  ];
  return parts.length === 0 ? undefined : parts.join("\n\n");
}
