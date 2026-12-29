/**
 * What of a Markdown text is code, as CommonMark has it: fenced blocks and
 * inline spans. A fence is three or more backticks or tildes at the start of
 * a line (up to three spaces in), closed by a line of the same character, at
 * least as long and with nothing after it; one never closed runs to the end.
 *
 * Pure: no DOM, no Node.
 */
import { blankText } from "./blankText.js";

export interface Fence {
  readonly marker: "`" | "~";
  readonly length: number;
  /** What follows it on its line: the block's language, and what else is said of it. */
  readonly info: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** The fence `line` opens where no other is open; undefined: none. */
export function fenceOpening(line: string): Fence | undefined {
  const match = FENCE.exec(line);
  if (!match) return undefined;
  const run = match[1]!;
  const marker = run[0] as Fence["marker"];
  const info = match[2]!.trim();
  // A backtick fence's info string cannot contain a backtick: it is a span.
  if (marker === "`" && info.includes("`")) return undefined;
  return { marker, length: run.length, info };
}

/** Whether `line` closes `open`. */
export function fenceCloses(line: string, open: Fence): boolean {
  const match = FENCE.exec(line);
  if (!match) return false;
  const run = match[1]!;
  return (
    run[0] === open.marker &&
    run.length >= open.length &&
    match[2]!.trim() === ""
  );
}

/** What a fence's info string names first, as written; `""` for nothing. */
export function fenceName(info: string | undefined): string {
  return info?.trim().split(/\s+/u, 1)[0] ?? "";
}

/** The same as it is looked up by, in lower case: ```Mermaid title → `mermaid`. */
export function fenceWord(info: string | undefined): string {
  return fenceName(info).toLowerCase();
}

/** `text` as a fenced block, its fence longer than any run in it: nothing in it ends the block. */
export function fencedCode(text: string, language = ""): string {
  const runs = [...text.matchAll(/`{3,}/gu)].map(([run]) => run.length);
  const fence = "`".repeat(
    runs.reduce((most, one) => Math.max(most, one), 2) + 1,
  );
  return `${fence}${language}\n${text}\n${fence}`;
}

/** An address in a text, up to its last letter, digit or slash. */
const ADDRESS = /(?<![A-Za-z0-9])https?:\/\/[^\s\\`<>|$[\]]*[A-Za-z0-9/]/gu;

/**
 * Plain text (a message is no Markdown: `__init__`, `list[str]`, a line that
 * starts `- ` or `1.`) as Markdown that shows it as it is, line by line.
 * Brackets are written as character references: the drawing reads a backslash
 * before one as math's delimiter (`mathDelimiters.ts`). An address is a
 * link by itself (`<https://…>`), where a backslash would be part of it.
 * Blanks round the whole go: a last newline would leave its backslash in
 * sight, and a first indent would make the text code.
 */
export function plainMarkdown(plain: string): string {
  const text = plain.trim();
  let out = "";
  let from = 0;
  for (const { 0: address, index } of text.matchAll(ADDRESS)) {
    out += `${marksPlain(text.slice(from, index))}<${address}>`;
    from = index + address.length;
  }
  return (out + marksPlain(text.slice(from)))
    .replace(/^([ \t]*)([-+=:])/gmu, "$1\\$2")
    .replace(/^([ \t]*\d+)(?=[.)])/gmu, "$1\\")
    .replace(/\n/gu, "\\\n");
}

function marksPlain(text: string): string {
  return text
    .replace(/[\\`*_<>#|~&$]/gu, (c) => `\\${c}`)
    .replace(/\[/gu, "&#91;")
    .replace(/\]/gu, "&#93;");
}

export interface FencedBlock {
  /** Where its opening line starts, and where its last line ends (its newline after it). */
  readonly from: number;
  readonly to: number;
  /** The first word of the opening line, as written: `""` for none. */
  readonly language: string;
  readonly text: string;
  readonly closed: boolean;
}

/** The fenced blocks of `markdown`, in order. */
export function fencedBlocks(markdown: string): readonly FencedBlock[] {
  const blocks: FencedBlock[] = [];
  let open:
    | (Fence & { readonly from: number; readonly text: number })
    | undefined;
  const add = (textEnd: number, to: number, closed: boolean) => {
    if (open === undefined) return;
    blocks.push({
      from: open.from,
      to,
      language: fenceName(open.info),
      text: markdown.slice(open.text, Math.max(open.text, textEnd)),
      closed,
    });
    open = undefined;
  };
  for (let from = 0; from <= markdown.length; ) {
    const newline = markdown.indexOf("\n", from);
    const to = newline < 0 ? markdown.length : newline;
    const line = markdown.slice(from, to);
    if (open === undefined) {
      const fence = fenceOpening(line);
      if (fence !== undefined) open = { ...fence, from, text: to + 1 };
    } else if (fenceCloses(line, open)) add(from - 1, to, true);
    from = to + 1;
  }
  add(markdown.length, markdown.length, false);
  return blocks;
}

const INLINE = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/gu;

/** The stretches of `markdown` that are code: fenced blocks, then inline spans. */
export function codeRanges(
  markdown: string,
): readonly (readonly [number, number])[] {
  const fences = fencedBlocks(markdown).map(
    ({ from, to }) => [from, to] as const,
  );
  const spans = [...blanked(markdown, fences).matchAll(INLINE)].map(
    (match) => [match.index, match.index + match[0].length] as const,
  );
  return [...fences, ...spans];
}

/** `markdown` with its code blank, each line and place where it was. */
export function withoutCode(markdown: string): string {
  return blanked(markdown, codeRanges(markdown));
}

function blanked(
  text: string,
  ranges: readonly (readonly [number, number])[],
): string {
  let out = text;
  for (const [from, to] of ranges)
    out = out.slice(0, from) + blankText(out.slice(from, to)) + out.slice(to);
  return out;
}
