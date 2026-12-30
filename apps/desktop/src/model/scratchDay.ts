/**
 * Scratch is today's daily folder, `[scratch] daily`: a path in the one date
 * language DevHub has (`model/dateTemplate.ts`).
 *
 * It has to name *a day*. A path that names no date is one folder forever, and
 * one with `HH` or `mm` in it names a new folder every hour or minute: both are
 * refused rather than quietly producing a Scratch that moves when nobody
 * expects it.
 */

import {
  dateTemplateAmbiguity,
  dateTemplateBracketsBalance,
  expandDateTemplate,
} from "./dateTemplate.js";
import { isAbsoluteOrBelowHome } from "./homePath.js";

export const DEFAULT_SCRATCH_DAILY = "~/junk/YYYYMMDD";

export type ScratchDailyProblem =
  | { readonly kind: "not-a-path" }
  | { readonly kind: "unbalanced-brackets" }
  | { readonly kind: "ambiguous"; readonly segment: string }
  | { readonly kind: "not-one-day" };

export function scratchDailyProblem(
  template: string,
): ScratchDailyProblem | undefined {
  if (template.length === 0 || !isAbsoluteOrBelowHome(template)) {
    return { kind: "not-a-path" };
  }
  if (!dateTemplateBracketsBalance(template)) {
    return { kind: "unbalanced-brackets" };
  }
  const ambiguity = dateTemplateAmbiguity(template);
  if (ambiguity) return { kind: "ambiguous", segment: ambiguity.segment };
  // The same all day long, and a different one tomorrow.
  const morning = new Date(2001, 1, 3, 0, 0, 0);
  const night = new Date(2001, 1, 3, 23, 59, 59);
  const tomorrow = new Date(2001, 1, 4, 0, 0, 0);
  const today = expandDateTemplate(template, morning);
  if (
    expandDateTemplate(template, night) !== today ||
    expandDateTemplate(template, tomorrow) === today
  ) {
    return { kind: "not-one-day" };
  }
  return undefined;
}

/**
 * Today's folder as the setting spells it, `~` still unexpanded. Throws on a
 * value `scratchDailyProblem` would refuse: the settings reader refuses those
 * first, so one arriving here is a broken invariant.
 */
export function scratchDailyPath(template: string, now: Date): string {
  if (scratchDailyProblem(template)) {
    throw new Error(`scratch.daily is not a valid template: ${template}`);
  }
  return expandDateTemplate(template, now);
}

/**
 * Built from the local calendar rather than by adding 24 hours, so a day that
 * is 23 or 25 hours long (a DST change) still ends at its own midnight.
 */
export function nextLocalMidnight(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
}
