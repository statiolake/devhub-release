/**
 * What an Agent or the `devhub` command is answered of a task, escalation or
 * trouble that is not there to act on. The person is told `NOT_HELD_SHOWN`.
 *
 * Pure.
 */

import {
  closedLine,
  closedReading,
  closedRef,
  type Closed,
  type Numbered,
} from "./archive.js";

/**
 * The answer to a write that names a closed one: what it was, that it is
 * read only and nothing changed, and where to read it. New work goes in a
 * new task.
 */
export function closedRefusal(one: Closed): string {
  return `${closedLine(one)}。閉じたものは読むだけで、何も変えていません (${closedReading(one)})。${one.kind === "task" ? `続きの作業は新しいタスクにしてください: 'task new'。` : ""}`;
}

/**
 * Why nothing is done with one that closed and left no record: it closed
 * before there was an archive, or its line is among those that do not read
 * (`unread`: that in words, or "").
 */
export function unrecordedRefusal(one: Numbered, unread: string): string {
  return `${closedRef(one)} は閉じていて、アーカイブにありません${unread}。何も変えていません (DevHub がアーカイブを持つ前に閉じました)。'devhub --tell ${one.kind} list' で確かめてください。`;
}

/** Why nothing is done with a number no task, escalation or trouble ever had. */
export function unknownRefusal(one: Numbered): string {
  return `${closedRef(one)} はありません。'devhub --tell ${one.kind} list' で番号を確かめてください。`;
}
