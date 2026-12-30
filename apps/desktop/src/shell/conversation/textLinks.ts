/**
 * The links in a piece of the conversation's text, found by their spelling
 * alone: file paths, GitHub Issue and pull request references, and DevHub's
 * `%N` and `!N`. What counts as one is told in `docs/agent-gui.md`, "File paths
 * are links" and "Issue and pull request references open on GitHub".
 *
 * For paths this is the first of two gates, and the loose one: it says which
 * words *could* name a file, and main says which of those do (`pathLinks.ts`).
 * So this side leans towards asking — a word that is not a file costs one line
 * of a batched `test -f` — and never towards guessing a link itself.
 *
 * Whatever follows a path's position (`src/a.ts:12:const x` in grep's output)
 * is not part of the link, and a trailing `!` is the sentence's as a full stop
 * is.
 */

import type { TextSpan } from "../../model/textParts";
import { linesSelected, type FilePlace } from "../../model/editorFileAt";
import { isWhole } from "../../model/wholeNumber";
import { withoutQuery } from "../../model/urlText";
import {
  type EscalationNumber,
  type TaskNumber,
  typedNumber,
} from "../../model/orchestrationNumbers";
import {
  issueReferencesInWord,
  LINK_WORD,
  type IssueMention,
} from "../../model/issueReferences";
import { isBelowHome } from "../../model/homePath";
import { namesFile, isFileUrl } from "../../model/outsideLinks";
import { positionSuffix } from "../../model/devhubLink";
import type { BoardRef } from "../../model/archive";

export interface PathCandidate {
  /** As written: absolute, `~/…`, or relative to the Agent's directory. */
  readonly path: string;
  readonly range: FilePlace | undefined;
}

/** It covers the position too. */
export interface PathSpan extends PathCandidate, TextSpan {
  readonly kind: "path";
}

export type WrittenIssue = Pick<IssueMention, "repository" | "number">;

export interface IssueSpan extends WrittenIssue, TextSpan {
  readonly kind: "issue";
}

/** Named by DevHub's notation (`docs/orchestrator.md`, "Numbers"). */
export type SigilSpan = TextSpan & BoardRef;

export type TextLinkSpan = PathSpan | IssueSpan | SigilSpan;

/**
 * What a sigil may stand beside is told in `docs/orchestrator.md`, "Numbers".
 * `!` after any letter, CJK included, is the sentence's (`やった!3回`).
 */
const SIGIL =
  /(?:(?<![A-Za-z0-9_/.&@#%!-])(?<task>%)|(?<![\p{L}\p{N}_/.&@#%!-])!)(?<digits>[1-9]\d*)(?![\p{L}\p{N}_])/gu;

export function sigilSpans(text: string): readonly SigilSpan[] {
  return [...text.matchAll(SIGIL)].flatMap((match): readonly SigilSpan[] => {
    const digits = match.groups!["digits"]!;
    const at = { start: match.index, end: match.index + match[0].length };
    if (match.groups!["task"] !== undefined) {
      const number = typedNumber<TaskNumber>(digits);
      return number === undefined ? [] : [{ kind: "task", number, ...at }];
    }
    const number = typedNumber<EscalationNumber>(digits);
    return number === undefined ? [] : [{ kind: "escalation", number, ...at }];
  });
}

/** A letter of a script a sentence runs on in with no space: Japanese, Chinese, Korean. */
const CJK_LETTER =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** A file name that runs on into a CJK sentence: up to its extension. */
const RUN_ON = new RegExp(
  `^.*?\\.[A-Za-z0-9]{1,12}(?=${CJK_LETTER.source})`,
  "u",
);

/** `:12`, `:12:5`, `:12-20`, `#L12`, `#L12-L20`, at the start of what follows a path. */
const POSITION =
  /^(?::(?<line>\d+)(?:(?<sep>[:-])(?<second>\d+))?|#L(?<gLine>\d+)(?:-L(?<gTo>\d+))?)/u;

const FILE_NAME = /^\.?[\w@+.-]*[A-Za-z][\w@+.-]*\.[A-Za-z0-9]{1,12}$/u;

/**
 * In order, none overlapping. `sigils`: also `%N` and `!N`, in an Agent's prose
 * alone (`docs/orchestrator.md`, "Numbers").
 */
export function linkSpans(
  text: string,
  options: { readonly sigils?: boolean } = {},
): readonly TextLinkSpan[] {
  const spans: TextLinkSpan[] = [];
  for (const match of text.matchAll(LINK_WORD)) {
    const word = match[0];
    if (word.includes("://")) continue;
    const refs: TextLinkSpan[] = [
      ...issueSpans(word, match.index),
      ...(options.sigils === true
        ? sigilSpans(word).map((one) => ({
            ...one,
            start: one.start + match.index,
            end: one.end + match.index,
          }))
        : []),
    ].sort((a, b) => a.start - b.start);
    if (refs.length > 0) {
      spans.push(...refs);
      continue;
    }
    const path = pathSpanOf(word, match.index);
    if (path !== undefined) spans.push(path);
  }
  return spans;
}

function issueSpans(word: string, start: number): readonly IssueSpan[] {
  return issueReferencesInWord(word, start).map((one) => ({
    kind: "issue",
    repository: one.repository,
    number: one.number,
    start: one.start,
    end: one.end,
  }));
}

/** Where what follows a path in `text` begins (`POSITION`): the end where nothing does. */
function positionAt(text: string): number {
  const at = text.search(/:|#L\d/u);
  return at === -1 ? text.length : at;
}

function pathSpanOf(word: string, start: number): PathSpan | undefined {
  const cut = positionAt(word);
  let path = word.slice(0, cut);
  let rest = word.slice(cut);
  if (CJK_LETTER.test(path) && !/\.[A-Za-z0-9]{1,12}$/u.test(path)) {
    const named = RUN_ON.exec(path)?.[0];
    if (named !== undefined) {
      path = named;
      rest = "";
    }
  }
  const position = POSITION.exec(rest);
  const range = rangeOf(position);
  if (range === undefined) path = path.replace(/[.!]+$/u, "");
  if (!isCandidate(path)) return undefined;
  const covered =
    range === undefined ? path.length : cut + (position?.[0].length ?? 0);
  return { kind: "path", path, range, start, end: start + covered };
}

function rangeOf(position: RegExpExecArray | null): FilePlace | undefined {
  if (position === null) return undefined;
  const groups: Partial<Record<string, string>> = position.groups ?? {};
  const line = Number(groups["line"] ?? groups["gLine"]);
  if (!isWhole(line, 1)) return undefined;
  const to = Number(
    groups["gTo"] ?? (groups["sep"] === "-" ? groups["second"] : NaN),
  );
  if (Number.isInteger(to)) {
    return to > line ? linesSelected(line, to) : { line, column: 1 };
  }
  const column = groups["sep"] === ":" ? Number(groups["second"]) : 1;
  return { line, column: column >= 1 ? column : 1 };
}

const namesNoFile = (path: string): boolean =>
  path === "" || path.endsWith("/");

function isCandidate(path: string): boolean {
  if (namesNoFile(path) || path.startsWith("-")) return false;
  if (path.startsWith("~") && !isBelowHome(path)) return false;
  if (path.includes("/")) return /[A-Za-z0-9_]/u.test(path);
  return FILE_NAME.test(path);
}

/**
 * The file a Markdown link's target names (`docs/agent-gui.md`, "Markdown links
 * to files"). `undefined` for a URL (any other scheme, `//host`) and for an
 * anchor.
 *
 * Unlike a word in prose, a link's target is a path because the Agent wrote it
 * as one, so it needs no spelling to look like one: only main's gate applies.
 */
export function pathOfHref(href: string): PathCandidate | undefined {
  let target = href.trim();
  if (isFileUrl(target)) {
    try {
      const url = new URL(target);
      target = decodeURIComponent(url.pathname) + url.hash;
    } catch {
      return undefined;
    }
  } else if (!namesFile(target)) {
    return undefined;
  } else {
    try {
      target = decodeURIComponent(target);
    } catch {
      // A stray `%` is the name's own.
    }
  }
  if (target === "" || target.startsWith("#")) return undefined;
  const cut = positionAt(target);
  const path = withoutQuery(target.slice(0, cut));
  if (namesNoFile(path)) return undefined;
  const position = POSITION.exec(target.slice(cut));
  return {
    path,
    range: rangeOf(position),
  };
}

/** The column a place says; none for the first, which is where its line begins. */
export const columnSaid = (range: FilePlace): number | undefined =>
  range.column === 1 ? undefined : range.column;

/** `path`, and `range` after it as a text spells it: `:12`, `:12:5`, `:12-20`. */
export function pathWithRange(
  path: string,
  range: FilePlace | undefined,
): string {
  if (range === undefined) return path;
  return range.end === undefined
    ? path + positionSuffix(range.line, columnSaid(range))
    : `${path}:${String(range.line)}-${String(range.end.line)}`;
}
