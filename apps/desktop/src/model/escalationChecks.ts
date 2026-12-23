/**
 * What may be written in an escalation — a title, a text, answers, links, a
 * note — each checked, or refused with an `EscalationError`; and the same of
 * a value read back from disk.
 */

import { isWebAddress } from "./outsideLinks.js";
import {
  notALink,
  formatDevhubLink,
  isDevhubLink,
  parseDevhubLink,
} from "./devhubLink.js";
import { Refusal } from "./refusal.js";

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

// --- checking ---------------------------------------------------------------

// eslint-disable-next-line no-control-regex -- control characters are the point
const CONTROL = /[\u0000-\u001f\u007f]/u;

export function checkTitle(title: string, what = "エスカレーション"): string {
  const trimmed = title.trim();
  if (trimmed.length === 0) refuse(`${what}には題を付けてください。`);
  if ([...trimmed].length > TITLE_LIMIT)
    refuse(`題は ${String(TITLE_LIMIT)} 文字までにしてください。`);
  if (CONTROL.test(trimmed)) refuse("題は 1 行にしてください。");
  return trimmed;
}

export function checkMarkdown(markdown: string, what = "本文"): string {
  if (markdown.trim().length === 0) refuse(`${what}が空です。書いてください。`);
  if (markdown.length > MARKDOWN_LIMIT)
    refuse(`${what}は ${String(MARKDOWN_LIMIT)} 文字までにしてください。`);
  return markdown.replace(/\s+$/u, "");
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
    if ([...trimmed].length > OPTION_LIMIT)
      refuse(`選択肢は ${String(OPTION_LIMIT)} 文字までにしてください。`);
    if (CONTROL.test(trimmed)) refuse("選択肢は 1 行にしてください。");
    return trimmed;
  });
  if (new Set(checked).size !== checked.length)
    refuse("同じ選択肢が 2 回あります。1 回にしてください。");
  return checked;
}

/**
 * A link: an http(s) URL, or a place inside DevHub (`model/devhubLink.ts`),
 * kept in its canonical spelling. Whether a `devhub:` link's target exists
 * is the command line's to check (`tell/verbs/link.ts`).
 */
function checkLink(link: string): string {
  if (isDevhubLink(link)) {
    const parsed = parseDevhubLink(link);
    if (!parsed.ok)
      refuse(notALink(JSON.stringify(link), parsed.problem).message);
    return formatDevhubLink(parsed.link);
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
  if ([...trimmed].length > LINK_LABEL_LIMIT)
    refuse(
      `リンクのラベルは ${String(LINK_LABEL_LIMIT)} 文字までにしてください。`,
    );
  if (CONTROL.test(trimmed)) refuse("リンクのラベルは 1 行にしてください。");
  return trimmed;
}

export function checkNote(note: string | undefined): string | undefined {
  const trimmed = (note ?? "").trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > NOTE_LIMIT)
    refuse(`メモは ${String(NOTE_LIMIT)} 文字までにしてください。`);
  return trimmed;
}

/**
 * `links` (checked, kept once each, at most `LINKS_MAX`) and their labels,
 * keyed by the stored spelling; only labels of links in the list are kept.
 */
export function checkLinks(
  links: readonly string[],
  labels: Readonly<Record<string, string>> | undefined,
  before: {
    readonly links: readonly string[];
    readonly linkLabels?: Readonly<Record<string, string>>;
  } = { links: [] },
): {
  readonly links: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
} {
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function finiteTime(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    refuse(`${what} is not a time.`);
  return value;
}

export function strings(value: unknown, what: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((one) => typeof one !== "string"))
    refuse(`${what} is not a list of strings.`);
  return value as string[];
}
