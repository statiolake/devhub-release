/**
 * What may be written in an escalation — a title, a text, answers, links, a
 * note — each checked, or refused with an `EscalationError`; and the same of
 * a value read back from disk.
 */

import { type Id, isId } from "./ids.js";
import { isNumbered } from "./orchestrationNumbers.js";
import { finiteNumber } from "./jsonValue.js";
import { isStringList } from "./record.js";
import { isWebAddress } from "./outsideLinks.js";
import {
  notALink,
  formatDevhubLink,
  isDevhubLink,
  parseDevhubLink,
} from "./devhubLink.js";
import { Refusal } from "./refusal.js";
import { lineProblem, textLength, tooLongWords } from "./textLimits.js";

/** Limits, checked at every door (the CLI, the socket, the page, the file). */
export const TITLE_LIMIT = 200;
export const MARKDOWN_LIMIT = 200_000;
const OPTION_LIMIT = 200;
export const OPTIONS_MAX = 8;
const LINKS_MAX = 16;
const LINK_LABEL_LIMIT = 120;
const NOTE_LIMIT = 2_000;
export const RECOMMENDATION_LIMIT = 2_000;

export class EscalationError extends Refusal {
  override readonly name = "EscalationError";
}

export function refuse(message: string): never {
  throw new EscalationError(message);
}

function within(what: string, text: string, limit: number): void {
  if (textLength(text) > limit) refuse(tooLongWords(what, limit));
}

function oneLineWithin(what: string, text: string, limit: number): void {
  const problem = lineProblem(what, text, limit);
  if (problem !== undefined) refuse(problem);
}

/** The id of a stored record, called `where`. */
/** Its id and the number it is called by, as they are stored; refused where either is none. */
export function identityFrom<I extends Id, N extends number>(
  { id, number }: Readonly<Record<string, unknown>>,
  where: string,
): { readonly id: I; readonly number: N } {
  if (!isId<I>(id)) refuse(`${where}'s id is none.`);
  if (!isNumbered(number))
    refuse(`${where}'s number is not a positive whole number.`);
  return { id, number: number as N };
}

export function checkTitle(title: string, what = "エスカレーション"): string {
  const trimmed = title.trim();
  if (trimmed.length === 0) refuse(`${what}には題を付けてください。`);
  oneLineWithin("題", trimmed, TITLE_LIMIT);
  return trimmed;
}

export function checkMarkdown(markdown: string, what = "本文"): string {
  if (markdown.trim().length === 0) refuse(`${what}が空です。書いてください。`);
  within(what, markdown, MARKDOWN_LIMIT);
  return markdown.trimEnd();
}

export function checkOptions(
  options: readonly string[] | undefined,
): readonly string[] | undefined {
  if (options === undefined || options.length === 0) return undefined;
  if (options.length > OPTIONS_MAX)
    refuse(`選択肢は ${String(OPTIONS_MAX)} 個までにしてください。`);
  const checked = options.map((option) => {
    const trimmed = option.trim();
    if (trimmed.length === 0)
      refuse("空の選択肢があります。書くか外してください。");
    oneLineWithin("選択肢", trimmed, OPTION_LIMIT);
    return trimmed;
  });
  if (new Set(checked).size !== checked.length)
    refuse("同じ選択肢が 2 回あります。1 回にしてください。");
  return checked;
}

/**
 * Kept in its canonical spelling. Whether a `devhub:` link's target exists is
 * the command line's to check (`tell/verbs/link.ts`).
 */
function checkLink(link: string): string {
  if (isDevhubLink(link)) {
    const parsed = parseDevhubLink(link);
    if (parsed.kind === "refused")
      refuse(notALink(JSON.stringify(link), parsed.refusal).message);
    return formatDevhubLink(parsed.value);
  }
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    refuse(`${JSON.stringify(link)} は URL ではありません。`);
  }
  if (!isWebAddress(url))
    refuse(
      `リンクは http(s) の URL か devhub: リンクにしてください (${JSON.stringify(link)} ではなく)。`,
    );
  return url.toString();
}

function checkLinkLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed === "") refuse("リンクのラベルが空です。書くか外してください。");
  oneLineWithin("リンクのラベル", trimmed, LINK_LABEL_LIMIT);
  return trimmed;
}

export function checkNote(note: string | undefined): string | undefined {
  const trimmed = (note ?? "").trim();
  if (trimmed === "") return undefined;
  within("メモ", trimmed, NOTE_LIMIT);
  return trimmed;
}

export interface LabelledLinks {
  /** Issues, pull requests, documents: `https://` or `devhub:` links. */
  readonly links: readonly string[];
  /** By the link as stored. */
  readonly linkLabels?: Readonly<Record<string, string>>;
}

export function checkLinks(
  links: readonly string[],
  labels: Readonly<Record<string, string>> | undefined,
  before: LabelledLinks = { links: [] },
): LabelledLinks {
  const all = [...before.links];
  for (const one of links.map(checkLink)) if (!all.includes(one)) all.push(one);
  if (all.length > LINKS_MAX)
    refuse(`リンクは ${String(LINKS_MAX)} 個までにしてください。`);
  const next: Record<string, string> = { ...before.linkLabels };
  for (const [link, label] of Object.entries(labels ?? {})) {
    const stored = checkLink(link);
    if (!all.includes(stored))
      refuse(
        `${JSON.stringify(link)} にラベルがありますが、リンクにありません。--link で付けてください。`,
      );
    next[stored] = checkLinkLabel(label);
  }
  return Object.keys(next).length === 0
    ? { links: all }
    : { links: all, linkLabels: next };
}

// --- on disk ------------------------------------------------------------------

export function finiteTime(value: unknown, what: string): number {
  const time = finiteNumber(value);
  if (time === undefined || time < 0) refuse(`${what} is not a time.`);
  return time;
}

export function strings(value: unknown, what: string): readonly string[] {
  if (value === undefined) return [];
  if (!isStringList(value)) refuse(`${what} is not a list of strings.`);
  return value as string[];
}
