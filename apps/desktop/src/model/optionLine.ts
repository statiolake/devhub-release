import type { QuestionOption } from "./conversation.js";

/** An answer a question offers, as a line of text: the number it is picked by, what it says and what it means. */
export function optionLine(
  n: number,
  option: Pick<QuestionOption, "label"> &
    Partial<Pick<QuestionOption, "description">>,
): string {
  return `${String(n)}. ${option.label}${option.description ? ` — ${option.description}` : ""}`;
}
