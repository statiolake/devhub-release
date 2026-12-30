/**
 * What DevHub failed to do for a task, and when it does it again
 * (`docs/orchestrator.md`, "A step that failed is tried again").
 *
 * Only what is asked again from the facts each time belongs here: an act done
 * twice must do no harm.
 *
 * Pure.
 */

import type { GitHubItemId } from "./github.js";
import { clamp } from "./clamp.js";
import { withoutStop } from "./cutText.js";
import { MINUTE_MS } from "./clock.js";
import { passedOn, SWEEP_INTERVAL_MS } from "./passTimes.js";
import { clockTime } from "./clockTime.js";
import type { Reason, ReasonReader } from "./refusal.js";
import { failedInARow } from "./amounts.js";

export const IT_TAKES_WORDS =
  "入力を受け付けるか（サインイン、使用上限、固まっていないか）を確かめてください。";

export type TaskAct =
  /** Its close or drop carried out: agents, worktrees, Workspaces. */
  | "cleanup"
  /** What is due to the leader, said in a turn that ends. */
  | "leader_turn"
  /** Words or an event into its member's conversation. */
  | "send"
  /** Its cards read again before anything is told. */
  | "read"
  /** The person's words, with neither a member nor a leader to take them. */
  | "words"
  /** Its member's question given on. */
  | "question"
  /** Its escalation given to the screener, and its verdict kept. */
  | "screening"
  /** The look at its member's long turn. */
  | "wait_check";

export interface FailedAct {
  readonly act: TaskAct;
  readonly reason: Reason;
  /** How many times in a row; 0: only while the network was away. */
  readonly tries: number;
  /** When it first failed of those; the network away since, when that was back. */
  readonly since: number;
  /** When it last failed. */
  readonly at: number;
  /** When it is tried again. */
  readonly next: number;
  /**
   * `read`: the card, by its key, that GitHub answers is not there for this
   * token (`CardGoneError`); absent: GitHub gave no answer.
   */
  readonly card?: GitHubItemId;
}

/** As its task says it: on its page, its node, in `task show`, in its report. */
export interface FailureShown extends FailedAct {
  readonly held?: true;
}

/**
 * Whether it reaches past this machine: not tried while there is no network.
 * The person's words wait for a leader to be started, here; a clean-up is this
 * machine's but for a remote one's.
 */
export function needsNetwork(act: TaskAct): boolean {
  return act !== "words" && act !== "cleanup";
}

/**
 * After its nth failure in a row; from the last on, always that long. The first
 * is the next pass, so what fails for a moment is over in it, and what stays
 * broken costs a try seldom.
 */
export const RETRY_AFTER_MS: readonly number[] = [
  SWEEP_INTERVAL_MS,
  MINUTE_MS,
  2 * MINUTE_MS,
  5 * MINUTE_MS,
  10 * MINUTE_MS,
  30 * MINUTE_MS,
];

/**
 * Past what passes by itself, about a minute and a half after the first when an
 * act fails at once.
 */
export const REPORT_AFTER_TRIES = 3;

/**
 * An act that takes minutes to fail (a leader that never takes its turn up) is
 * told of on its second failure.
 */
export const REPORT_AFTER_MS = 10 * MINUTE_MS;

export const ACT_WORDS: Readonly<Record<TaskAct, string>> = {
  cleanup: "後片付け",
  leader_turn: "リーダーへの伝達",
  send: "メンバーへの送信",
  read: "カードの読み直し",
  words: "マスターの指示の受け渡し",
  question: "メンバーの質問の取り次ぎ",
  screening: "エスカレーションの代理判断",
  wait_check: "メンバーの長いターンの確認",
};

export interface FailureOf {
  readonly next?: number | undefined;
  readonly card?: GitHubItemId | undefined;
  /** False: the network was away, or just back. */
  readonly counted?: boolean;
}

/**
 * Failed once more at `at`: tried again at `next` where given, else after its
 * spacing.
 */
export function withFailure(
  failed: readonly FailedAct[] | undefined,
  act: TaskAct,
  reason: Reason,
  at: number,
  { next, card, counted = true }: FailureOf = {},
): readonly FailedAct[] {
  const was = failedAct(failed, act);
  const tries = (was?.tries ?? 0) + (counted ? 1 : 0);
  const after = RETRY_AFTER_MS[clamp(tries, 1, RETRY_AFTER_MS.length) - 1]!;
  return [
    ...(failed ?? []).filter((one) => one.act !== act),
    {
      act,
      reason,
      tries,
      since: was === undefined || was.tries === 0 ? at : was.since,
      at,
      next: next ?? at + after,
      ...(card === undefined ? {} : { card }),
    },
  ];
}

export function withoutFailures(
  failed: readonly FailedAct[] | undefined,
  over: (one: FailedAct) => boolean,
): readonly FailedAct[] | undefined {
  const left = (failed ?? []).filter((one) => !over(one));
  return left.length === 0 ? undefined : left;
}

export function failedAct(
  failed: readonly FailedAct[] | undefined,
  act: TaskAct,
): FailedAct | undefined {
  return failed?.find((one) => one.act === act);
}

/**
 * The person's own words that nobody takes are said at once: only they can
 * start someone to take them.
 */
export function needsPerson(one: FailedAct): boolean {
  return (
    one.tries >= (one.act === "words" ? 1 : REPORT_AFTER_TRIES) ||
    (one.tries > 1 && one.at - one.since >= REPORT_AFTER_MS)
  );
}

/** On the person's word: failing once more, it is said again at once. */
export function triedNow(one: FailedAct, now: number): FailedAct {
  return {
    ...one,
    tries: Math.min(
      one.tries,
      one.act === "words" ? 0 : REPORT_AFTER_TRIES - 1,
    ),
    since: one.at,
    next: now,
  };
}

/** The time the network was away is no time of failing. */
export function networkBack(one: FailedAct, now: number): FailedAct {
  return { ...one, since: Math.max(one.since, now) };
}

/** The one failure a task shows and is reported on. */
export function shownFailure(
  failed: readonly FailedAct[] | undefined,
): FailedAct | undefined {
  return [...(failed ?? [])].sort(
    (a, b) =>
      Number(needsPerson(b)) - Number(needsPerson(a)) ||
      b.tries - a.tries ||
      b.at - a.at,
  )[0];
}

/** Undefined too where its time passed by `now` with nobody trying it again. */
export function stillFailing(
  failed: FailedAct | undefined,
  now: number,
): FailedAct | undefined {
  return failed !== undefined &&
    (needsPerson(failed) || passedOn(failed.next, now))
    ? failed
    : undefined;
}

export const HELD_UNTIL_ON = "オンにすると、また伝えます";

export const LEADER_CAN = `Orchestrator を開いて、リーダーが${IT_TAKES_WORDS}止まっているなら起動し直してください。`;

/**
 * Beside the task's state. Its time come and nothing tried it yet: something
 * else holds the task.
 */
export function retryMark(one: FailureShown, now: number): string {
  if (one.held === true) return "オンで再試行";
  return one.next > now ? `再試行 ${clockTime(one.next, now)}` : "再試行待ち";
}

export function retryWords(
  one: FailureShown,
  now: number,
  reader: ReasonReader,
): string {
  const what = `${ACT_WORDS[one.act]}が${one.tries === 0 ? "、ネットワークが切れていたあいだにできませんでした" : ` ${failedInARow(one.tries)}`}`;
  const why = one.reason[reader].replaceAll("\n", " ");
  return one.held === true
    ? `${what}。${HELD_UNTIL_ON}: ${withoutStop(why)}。${LEADER_CAN}`
    : `${what}。${one.next > now ? `${clockTime(one.next, now)} に` : "次の巡回で"}また試します: ${why}`;
}

export function isTaskAct(value: unknown): value is TaskAct {
  return typeof value === "string" && Object.hasOwn(ACT_WORDS, value);
}
