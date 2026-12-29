/**
 * What DevHub failed to do for a task, and when it does it again
 * (`docs/orchestrator.md`, "A step that failed is tried again").
 *
 * One rule for every act of a task that can fail (`TaskAct`): the failure is
 * kept on the task (`Task.failedActs`), the passes try the act again once its
 * time has come, spaced wider and wider (`RETRY_AFTER_MS`) and without a
 * limit on how often, and the record goes when the act works or is the task's
 * no more. Failing on (`needsPerson`), it is put before the person as the
 * task's own report (`waitReports.ts`), or as the one report of a cause several
 * tasks share (`causeOf`), and tried on all the same.
 *
 * What fails while this machine has no network, or just after it is back,
 * says nothing about the act (`needsNetwork`, `networkWatch.ts`): it is kept
 * and tried again, and not counted.
 *
 * Only what is asked again from the facts each time belongs here: an act
 * done twice must do no harm.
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
  /** What it failed with. */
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

/** A failure as its task says it: on its page, its node, in `task show`, in its report. */
export interface FailureShown extends FailedAct {
  /**
   * The mode keeps it from being tried again until it is on: `next` is no
   * time at which anything happens, and no line names one.
   */
  readonly held?: true;
}

/**
 * Whether act `act` reaches past this machine: not tried while there is no
 * network. The person's words wait for a leader to be started, here; a
 * clean-up is this machine's but for a remote one's.
 */
export function needsNetwork(act: TaskAct): boolean {
  return act !== "words" && act !== "cleanup";
}

/**
 * How long after its nth failure in a row an act is tried again; from the
 * last on, always that long. The passes come every 30 seconds
 * (`SWEEP_INTERVAL_MS`), so what fails for a moment is over in the next one,
 * and what stays broken costs a try every half hour.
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
 * After how many failures in a row the person is told: past what passes by
 * itself, about a minute and a half after the first when an act fails at once.
 */
export const REPORT_AFTER_TRIES = 3;

/**
 * And after how long, when it failed again: an act that takes minutes to fail
 * (a leader that never takes its turn up) is told of on its second failure.
 */
export const REPORT_AFTER_MS = 10 * MINUTE_MS;

/** What each act is called to the person. */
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

/** What a failure is, past its act and its words. */
export interface FailureOf {
  /** Something else carries it on, then. */
  readonly next?: number | undefined;
  /** `FailedAct.card`. */
  readonly card?: GitHubItemId | undefined;
  /** False: the network was away, or just back: kept, not counted. */
  readonly counted?: boolean;
}

/**
 * `failed` with act `act` failed once more at `at`, for `reason`: tried again
 * at `next` where given, else after its spacing.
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

/** `failed` without the acts `over`; undefined: none is left. */
export function withoutFailures(
  failed: readonly FailedAct[] | undefined,
  over: (one: FailedAct) => boolean,
): readonly FailedAct[] | undefined {
  const left = (failed ?? []).filter((one) => !over(one));
  return left.length === 0 ? undefined : left;
}

/** Act `act`'s failure among `failed`. */
export function failedAct(
  failed: readonly FailedAct[] | undefined,
  act: TaskAct,
): FailedAct | undefined {
  return failed?.find((one) => one.act === act);
}

/**
 * Whether the person is told of it. The person's own words that nobody takes
 * are said at once: only they can start someone to take them.
 */
export function needsPerson(one: FailedAct): boolean {
  return (
    one.tries >= (one.act === "words" ? 1 : REPORT_AFTER_TRIES) ||
    (one.tries > 1 && one.at - one.since >= REPORT_AFTER_MS)
  );
}

/** `one` tried again at `now` on the person's word: failing once more, it is said again at once. */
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

/** `one` once the network is back at `now`: the time it was away is no time of failing. */
export function networkBack(one: FailedAct, now: number): FailedAct {
  return { ...one, since: Math.max(one.since, now) };
}

/**
 * The one failure a task shows and is reported on: the one the person is
 * told of first, else the one that failed most often, the latest of them.
 */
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

/** `failed`, unless its time passed by `now` with nobody trying it again. */
export function stillFailing(
  failed: FailedAct | undefined,
  now: number,
): FailedAct | undefined {
  return failed !== undefined &&
    (needsPerson(failed) || passedOn(failed.next, now))
    ? failed
    : undefined;
}

/** When a failure the mode holds goes again (`FailureShown.held`): only a leader turn is held. */
export const HELD_UNTIL_ON = "オンにすると、また伝えます";

/** What the person can do about a leader that does not take its turns. */
export const LEADER_CAN = `Orchestrator を開いて、リーダーが${IT_TAKES_WORDS}止まっているなら起動し直してください。`;

/**
 * The mark of a task with a failed act, beside its state: `再試行 05:18`;
 * its time come, and nothing tried it yet (something else holds the task):
 * `再試行待ち`; held by the mode: `オンで再試行`.
 */
export function retryMark(one: FailureShown, now: number): string {
  if (one.held === true) return "オンで再試行";
  return one.next > now ? `再試行 ${clockTime(one.next, now)}` : "再試行待ち";
}

/** The failure in a line to `reader`: what, how often, why, and when it is tried again; held by the mode, what the person can do too. */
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

/** Whether `value` names an act (`TaskAct`). */
export function isTaskAct(value: unknown): value is TaskAct {
  return typeof value === "string" && Object.hasOwn(ACT_WORDS, value);
}
