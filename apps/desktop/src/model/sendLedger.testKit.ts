/** What the tests ask of the account a fold keeps (`SendLedger`). */

import { isDeepStrictEqual } from "node:util";
import { sendAccountOf, type SendAccount } from "./sendLedger.js";
import type { TranscriptFold } from "./transcriptFold.js";

/**
 * Whether `fold`'s account, kept a step at a time (`SendLedger`), is the one
 * its transcript gives read whole (`sendAccountOf`): every settlement, the
 * messages taken in any order.
 */
export function ledgerProblems(fold: TranscriptFold): string[] {
  const plain = (account: SendAccount) => ({
    ...account,
    taken: [...account.taken].sort(),
  });
  const kept = plain(fold.account());
  const whole = plain(sendAccountOf(fold.current));
  return isDeepStrictEqual(kept, whole)
    ? []
    : [
        `the account kept, ${JSON.stringify(kept)}, is not the transcript's, ${JSON.stringify(whole)}`,
      ];
}
