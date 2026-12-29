/**
 * How an Agent that has stopped, or is being stopped, is said, wherever it
 * is named: a task's pill, its conversation read as it ended, the Sidebar's row, the list the
 * leader chooses a member from. The act that ends an Agent is 「閉じる」, the
 * state it leaves is 「停止中」; a program (its CLI, a command) is what ends
 * (「終了」) (`docs/ui-glossary.md`).
 */

import { GOES_ON_WITH } from "./noticeWords.js";
import {
  obstacleSaid,
  obstacleYields,
  type ResumeObstacle,
} from "./resumeObstacle.js";

/** The state in a word, for one that is only said to have stopped. */
export const STOPPED_WORD = "停止中";

/** Being closed, and not closed yet. */
export const CLOSING_WORD = "閉じています…";

/** Its program was gone in the middle of a turn, which nobody goes on with (`stoppedAt`). */
export const CUT_WORD = "途中で停止";

/** Its CLI is stopped while it idles, and what starts it again. */
export const ASLEEP_WORD = "スリープ中";
export const ASLEEP_SENTENCE = `${ASLEEP_WORD}: 待機中の CLI を停止しています。次のメッセージで再び動きます。`;

/** The same, with why and what goes on with it. */
export const CUT_SENTENCE = `ターンの途中でプログラムが終了したため${STOPPED_WORD}。会話の${GOES_ON_WITH}`;

/** Whether an Agent's conversation can be gone on with, now that it is closed. */
export interface GoingOn {
  readonly resumable: boolean;
  /** What is in the way of going on with it. */
  readonly obstacle?: ResumeObstacle | undefined;
}

/**
 * Whether 「再開」 is offered: there is a conversation to go on with, and
 * nothing in the way or something the person can take away.
 */
export function resumeOffered(stopped: GoingOn): boolean {
  return stopped.obstacle === undefined
    ? stopped.resumable
    : obstacleYields(stopped.obstacle);
}

export interface StoppedSaid {
  /** Where there is room for a few words. */
  readonly brief: string;
  /** In full, with why it cannot go on and what to do instead. */
  readonly sentence: string;
}

export function stoppedSaid(name: string, stopped: GoingOn): StoppedSaid {
  if (stopped.obstacle !== undefined)
    return {
      brief: `${STOPPED_WORD} · 再開できない`,
      sentence: `${name} は${STOPPED_WORD}で、再開できません。${obstacleSaid(stopped.obstacle)}`,
    };
  return stopped.resumable
    ? {
        brief: `${STOPPED_WORD} · 再開できる`,
        sentence: `${name} は${STOPPED_WORD}です。再開すると会話を続けられます。`,
      }
    : {
        brief: `${STOPPED_WORD} · 続ける会話なし`,
        sentence: `${name} は${STOPPED_WORD}で、続けられる会話がありません。`,
      };
}
