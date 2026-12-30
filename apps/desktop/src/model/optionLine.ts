import type { QuestionOption } from "./conversation.js";

export function optionLine(
  n: number,
  option: Pick<QuestionOption, "label"> &
    Partial<Pick<QuestionOption, "description">>,
): string {
  return `${String(n)}. ${option.label}${option.description ? ` — ${option.description}` : ""}`;
}
