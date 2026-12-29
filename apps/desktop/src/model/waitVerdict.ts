/**
 * How a task's member waits, as the watch judged it (`waitWatch.ts`,
 * docs/orchestrator.md, "Members: illegal waiting"): read off its turn,
 * never kept with the task.
 */

import type { AgentId } from "./ids.js";

/**
 * Every verdict; the check answers with one, in capitals (`waitPrompt`).
 *
 * - `background`, `foreground`: it waits as it must not, on background work
 *   or in a running call.
 * - `needed`: it waits, and rightly: on something that ends by itself and
 *   that its work needs. Left alone, and looked at again.
 */
export const WAIT_VERDICTS = [
  "background",
  "foreground",
  "needed",
  "progress",
  "unclear",
] as const;
export type WaitVerdict = (typeof WAIT_VERDICTS)[number];

/** The verdicts that it waits as it must not. */
export type OnlyWaits = Extract<WaitVerdict, "background" | "foreground">;

/** A verdict on one Agent. */
export interface WaitJudged {
  readonly verdict: WaitVerdict;
  readonly agentId: AgentId;
  readonly at: number;
  /**
   * A BACKGROUND or FOREGROUND verdict on a running turn: DevHub
   * interrupted it (its background work is never stopped).
   */
  readonly interrupted?: true;
}

/**
 * It in words, as a command that shows the task says it: 「待機判定: BACKGROUND
 * 10:12 — 番を中断」. `clock`: the time as the reader writes it.
 */
export function waitJudgedWords(
  judged: WaitJudged,
  clock: (at: number) => string,
): string {
  const interrupted = judged.interrupted === true ? " — 番を中断" : "";
  return `待機判定: ${judged.verdict.toUpperCase()} ${clock(judged.at)}${interrupted}`;
}

/** How long a turn, or background work, stands before it is looked at: the least between two checks of a member. */
export const WAIT_CHECK_MS = 10 * 60_000;
