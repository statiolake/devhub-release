/**
 * How an Agent that has stopped, or is being stopped, is said, wherever it is
 * named. The words are `docs/ui-glossary.md`'s.
 */

import { GOES_ON_WITH } from "./noticeWords.js";
import {
  obstacleSaid,
  obstacleYields,
  type ResumeObstacle,
} from "./resumeObstacle.js";

export const STOPPED_WORD = "停止中";

export const CLOSING_WORD = "閉じています…";

/** Its program was gone in the middle of a turn, which nobody goes on with (`stoppedAt`). */
export const CUT_WORD = "途中で停止";

export const ASLEEP_WORD = "スリープ中";
export const ASLEEP_SENTENCE = `${ASLEEP_WORD}: 待機中の CLI を停止しています。次のメッセージで再び動きます。`;

export const CUT_SENTENCE = `ターンの途中でプログラムが終了したため${STOPPED_WORD}。会話の${GOES_ON_WITH}`;

/** Whether an Agent's conversation can be gone on with, now that it is closed. */
export interface GoingOn {
  readonly resumable: boolean;
  readonly obstacle?: ResumeObstacle | undefined;
}

/** Whether 「再開」 is offered. */
export function resumeOffered(stopped: GoingOn): boolean {
  return stopped.obstacle === undefined
    ? stopped.resumable
    : obstacleYields(stopped.obstacle);
}

export interface StoppedSaid {
  readonly brief: string;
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
