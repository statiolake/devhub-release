/**
 * What an Agent or the `devhub` command is answered of a task, escalation or
 * trouble that is not there to act on. The person is told `NOT_HELD_SHOWN`.
 */

import { raisedRef } from "./raised.js";
import type { TroubleNumber } from "./orchestrationNumbers.js";
import {
  closedLine,
  closedReading,
  closedRef,
  type Closed,
  type KeptLabel,
} from "./archive.js";

/** Held by its id and gone since, with no record of it left. */
export const GONE_REFUSAL =
  "それはもう閉じていて、記録も残っていません。何も変えていません。今あるものは、'devhub --tell task list' と 'devhub --tell escalation list' で確かめてください。";

/** The answer to a write that names a closed one. */
export function closedRefusal(one: Closed): string {
  return `${closedLine(one)}。閉じたものは読むだけで、何も変えていません (${closedReading(one)})。${one.kind === "task" ? `続きの作業は新しいタスクにしてください: 'task new'。` : ""}`;
}

/**
 * Why nothing is done with one that closed and left no record: it closed
 * before there was an archive, or its line is among those that do not read
 * (`unread`: that in words, or "").
 */
export function unrecordedRefusal(one: KeptLabel, unread: string): string {
  return `${closedRef(one)} は閉じていて、アーカイブにありません${unread}。何も変えていません (DevHub がアーカイブを持つ前に閉じました)。'devhub --tell ${one.kind} list' で確かめてください。`;
}

export function unknownRefusal(one: KeptLabel): string {
  return `${closedRef(one)} はありません。'devhub --tell ${one.kind} list' で番号を確かめてください。${one.kind === "escalation" ? `困りごと ${raisedRef({ kind: "trouble", number: one.number as number as TroubleNumber })} は別の記録です (trouble show ${String(one.number)}、trouble list)。` : ""}`;
}
