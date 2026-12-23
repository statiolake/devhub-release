/**
 * Return on a question, wherever DevHub asks one (a dialog, a card in a
 * conversation, a question over a page): it takes the question's default
 * answer, and so does `field:submit`.
 *
 * - On a control that Return works by itself (a button, a list to choose
 *   from, a disclosure, a link) it is that control's.
 * - In a field of several lines Return is a new line, and only
 *   `field:submit` answers.
 * - Held down since before the question was here, or since what it answered,
 *   it answers nothing, on a button neither: a key answers once.
 *
 * What the default answer is, and what a surface puts before it (an option
 * Return picks, the first moments a card is on screen), is the surface's.
 */

import { submitsField } from "../../../editor/page/personKeymap";
import { isImeComposing } from "../../../model/ime";

/** The controls Return works by itself. */
const ITS_OWN = "button, select, summary, a[href]";

/**
 * What `event`, pressed with `target` having the keys, does to the question:
 * `answer` takes its default; `held` is taken and does nothing; undefined is
 * no answer, and is left to what has it.
 */
export function answerKey(
  event: KeyboardEvent,
  target: Element,
): "answer" | "held" | undefined {
  if (isImeComposing(event)) return undefined;
  const submits = submitsField(event);
  const plain =
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey;
  if (!submits && !(plain && !target.matches("textarea"))) return undefined;
  if (event.repeat) return "held";
  return target.closest(ITS_OWN) === null ? "answer" : undefined;
}
