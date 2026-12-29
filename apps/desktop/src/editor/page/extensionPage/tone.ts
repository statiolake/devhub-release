/**
 * What a `Role` is drawn in on a page: the one table for a row, a paragraph, a
 * table's row, a toolbar's text, a badge and a view's mark. A severity or a
 * change is one of the severities, what is added, marked or told the accent;
 * a hint is the text's own colour.
 */

import type { Role } from "../../../../../../packages/extension-api/devhub";

/** The tone of a flag (`.mac-flag`'s `data-tone`). */
export type FlagTone = "danger" | "warning";

interface Tone {
  /** The token of its colour. */
  readonly color: string;
  /** The flag a badge of it is. */
  readonly flag?: FlagTone;
}

const ERROR: Tone = { color: "var(--severity-error)", flag: "danger" };
const WARNING: Tone = { color: "var(--severity-warning)", flag: "warning" };
const ACCENT: Tone = { color: "var(--accent)" };

export const TONES: Readonly<Record<Role, Tone>> = {
  error: ERROR,
  removed: ERROR,
  warning: WARNING,
  changed: WARNING,
  info: ACCENT,
  accent: ACCENT,
  added: ACCENT,
  hint: { color: "var(--primary)" },
};

/** The style of an element with `tone`; one with none is drawn as it is. */
export const toneStyle = (
  tone: Role | undefined,
): { readonly color: string } | undefined =>
  tone === undefined ? undefined : { color: TONES[tone].color };
