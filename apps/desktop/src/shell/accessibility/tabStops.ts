/** What Tab goes to in `within`, in its order: not what may not have the keys, nor a roving tabindex's other members (`-1`). */
import { mayHaveKeys } from "../window/focusAt";
export function tabStops(within: Element): HTMLElement[] {
  return [
    ...within.querySelectorAll<HTMLElement>(
      "a[href], button, input, select, textarea, summary, [tabindex]",
    ),
  ].filter(
    (one) =>
      mayHaveKeys(one) &&
      !(one.getAttribute("tabindex") ?? "0").startsWith("-"),
  );
}
