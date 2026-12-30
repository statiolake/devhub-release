/**
 * Return on a question (`docs/design-language.md`, "The order of answers"): a
 * key held down answers nothing, on a button neither.
 *
 * What the default answer is, and what a surface puts before it (an option
 * Return picks, the first moments a card is on screen), is the surface's.
 */

import { isAlone } from "../../../model/keyPress";
import { submitsField } from "../../../editor/page/personKeymap";
import { isImeComposing } from "../../../model/ime";

/** The controls Return works by itself. */
const ITS_OWN = "button, select, summary, a[href]";

/**
 * `answer` takes the question's default; `held` is taken and does nothing;
 * undefined is left to what has `event`, with `target` having the keys.
 */
export function answerKey(
  event: KeyboardEvent,
  target: Element,
): "answer" | "held" | undefined {
  if (isImeComposing(event)) return undefined;
  const submits = submitsField(event);
  const plain = event.key === "Enter" && isAlone(event);
  if (!submits && !(plain && !target.matches("textarea"))) return undefined;
  if (event.repeat) return "held";
  return target.closest(ITS_OWN) === null ? "answer" : undefined;
}
