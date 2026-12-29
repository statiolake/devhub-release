/**
 * An escalation shows, not only tells (`docs/orchestrator.md`, "Pictures,
 * attachments and links"): the body an Agent writes for the master
 * (`escalation new`, `task done`, `escalation edit --body`) carries at least
 * one visual — a screenshot (or any picture file) placed in the body, or a
 * figure drawn from a block in it whose kind counts as one
 * (`FigureKind.shows` in `figures.ts`: ```svg, ```vega-lite, not
 * ```mermaid) — so the master sees the situation at a glance. Words alone
 * are refused, unless the raiser says, with `NO_VISUAL_FLAG`, that words are
 * enough for this one: a choice as good as a figure, since one made to fill
 * the place only costs the master the reading of it. That is recorded and
 * shown to the master. What a figure is for, and which to make, is said in
 * `figureGuide.ts`.
 *
 * And every `--attach`ed file is placed in the body where it belongs, by
 * its file name (`![説明](shot.png)`): nothing is listed under the body.
 *
 * The refusals an Agent's body gets for either rule are the Agent's to
 * read and name its CLI: they are in `main/orchestrator/escalationRefusals.ts`.
 * What is here is shown to the person as well.
 */

import type { TextSpan } from "./textParts.js";
import { markdownLabel } from "./markdownLabel.js";
import { namesFile } from "./outsideLinks.js";
import { FIGURE_KINDS, figureOfFence, pictureFileKind } from "./figures.js";
import { cutExtension } from "./pathNames.js";
import { codeRanges, fencedBlocks } from "./markdownCode.js";

/** The raiser's choice of no visual: words (a table, a quoted output) are enough for this escalation. */
export const NO_VISUAL_FLAG = "--no-visual-appropriate";

/** What the master is shown on an escalation raised with `NO_VISUAL_FLAG`. */
export const NO_VISUAL_SHOWN = "図なし（出した側が、文や表で足りると判断）";

/**
 * How an Agent's body is held to the rule: `required`, checked;
 * `not-appropriate`, the raiser's `NO_VISUAL_FLAG`, recorded. A body
 * DevHub writes itself is held to neither.
 */
export type VisualRule = "required" | "not-appropriate";

/** The rule `NO_VISUAL_FLAG` given or not. */
export function visualRule(optedOut: boolean): VisualRule {
  return optedOut ? "not-appropriate" : "required";
}

/** `![alt](target "title")`, `#` before it or not. Not across lines. */
const IMAGE =
  /(#?)!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^\s)]+)(\s+"[^"\n]*")?\s*\)/gu;

/** An image reference's target, as the body spells it (`<…>` taken off, decoded). */
function targetOf(raw: string): string {
  const target = raw.startsWith("<") ? raw.slice(1, -1) : raw;
  try {
    return decodeURI(target);
  } catch {
    return target;
  }
}

/** An image reference in a text, as it is written there. */
export interface ImageReference extends TextSpan {
  /** The `#` before it, or nothing. */
  readonly hash: string;
  readonly alt: string;
  readonly target: string;
  /** Its `"title"`, with the blank before it, or nothing. */
  readonly title: string;
}

/** The image references of `markdown` outside code, in order. */
export function* imageReferences(markdown: string): Generator<ImageReference> {
  const code = codeRanges(markdown);
  for (const match of markdown.matchAll(IMAGE)) {
    const start = match.index;
    if (code.some(([from, to]) => start >= from && start < to)) continue;
    yield {
      start,
      end: start + match[0].length,
      hash: match[1]!,
      alt: match[2]!,
      target: targetOf(match[3]!),
      title: match[4] ?? "",
    };
  }
}

/** The image references outside code: each target, as spelled. */
export function imageTargets(markdown: string): readonly string[] {
  return [...imageReferences(markdown)].map((one) => one.target);
}

/**
 * Whether `markdown` carries a visual: a picture file of this machine
 * placed in it (a picture from the web is not drawn unless the person
 * allows it, so it does not count), or a figure block of a kind that counts
 * as one (`FigureKind.shows`).
 */
export function hasVisual(markdown: string): boolean {
  if (
    imageTargets(markdown).some(
      (target) => namesFile(target) && pictureFileKind(target) !== undefined,
    )
  )
    return true;
  for (const { closed, language, text } of fencedBlocks(markdown)) {
    if (!closed) continue;
    const figure = figureOfFence(language.toLowerCase(), text);
    if (figure !== undefined && FIGURE_KINDS[figure].shows) return true;
  }
  return false;
}

/** The attached files' names (`--attach`) the body does not place, in order. */
export function unreferencedAttachments(
  markdown: string,
  names: readonly string[],
): readonly string[] {
  const placed = new Set(imageTargets(markdown));
  return names.filter((name) => !placed.has(name));
}

// ---- placing pictures by name ----------------------------------------------

/**
 * `markdown` with each image reference outside code that names a placed
 * picture by its file name pointed at its copy (`<path>`); an empty alt
 * takes the picture's `alt`. The one way a picture named in words becomes
 * the file it is kept as: an escalation's `--attach` files, the person's
 * pictures with an answer or an instruction.
 */
export function pointReferences(
  markdown: string,
  placed: readonly {
    readonly name: string;
    readonly path: string;
    readonly alt?: string;
  }[],
): string {
  let out = "";
  let last = 0;
  for (const image of imageReferences(markdown)) {
    const one = placed.find((each) => each.name === image.target);
    if (one === undefined) continue;
    const alt =
      image.alt.trim() === "" ? markdownLabel(one.alt ?? "") : image.alt;
    out += markdown.slice(last, image.start) + imageAt(image, alt, one.path);
    last = image.end;
  }
  return out + markdown.slice(last);
}

/** `image` as Markdown again, with `alt` for its words, naming the file at `path`. */
export function imageAt(
  image: Pick<ImageReference, "hash" | "title">,
  alt: string,
  path: string,
): string {
  return `${image.hash}![${alt}](<${path}>${image.title})`;
}

/** The names among `names` more than one picture has: none can be placed by it. */
export function sharedNames(names: readonly string[]): readonly string[] {
  return [...new Set(names.filter((name, at) => names.indexOf(name) !== at))];
}

/** How a picture is placed in words by its file name: `![name](name)`, or with `alt` as its words. */
export function pictureReference(
  name: string,
  alt = name.replace(/\.[^.]*$/u, ""),
): string {
  const target = /[\s()<>]/u.test(name) ? `<${name}>` : name;
  return `![${markdownLabel(alt)}](${target})`;
}

/** `name`, or the first `stem-2.ext`, `stem-3.ext`… not in `taken`. */
export function uniquePictureName(
  name: string,
  taken: ReadonlySet<string>,
): string {
  if (!taken.has(name)) return name;
  const [stem, extension] = cutExtension(name);
  for (let n = 2; ; n += 1) {
    const next = `${stem}-${String(n)}${extension}`;
    if (!taken.has(next)) return next;
  }
}

/** `text` with a reference to each of `names` added on a line of its own at its end. */
export function withPictureReferences(
  text: string,
  names: readonly string[],
): string {
  if (names.length === 0) return text;
  const lines = names.map((name) => pictureReference(name)).join("\n");
  const trimmed = text.trimEnd();
  return trimmed === "" ? `${lines}\n` : `${trimmed}\n\n${lines}\n`;
}

/** `text` without its references to the picture `name` (its line too, when that is all it held). */
export function withoutPictureReference(text: string, name: string): string {
  let out = "";
  let last = 0;
  for (const image of imageReferences(text)) {
    if (image.target !== name) continue;
    out += text.slice(last, image.start);
    last = image.end;
  }
  out += text.slice(last);
  return out.replace(/\n[ \t]*\n(?:[ \t]*\n)+/gu, "\n\n").trimStart();
}

/**
 * The person's refusal of pictures their words do not place, naming each
 * and how (the composer places each as it is attached; this is one whose
 * reference was taken out).
 */
export function unplacedPicturesRefusal(names: readonly string[]): string {
  return `画像 ${names.join("、")} が本文のどこにも置かれていません。画像は本文の見せたい箇所に置きます: ${names.map((name) => pictureReference(name)).join("、")} を本文に書き戻すか、要らなければ画像を外してから送ってください。`;
}

/** The person's refusal of pictures that share a name: none of them can be placed by it. */
export function sharedPictureNamesRefusal(names: readonly string[]): string {
  return `同じ名前の画像が複数あります (${names.join("、")})。どれを本文のどこに置くか分からないので、片方を外して付け直してください。`;
}
