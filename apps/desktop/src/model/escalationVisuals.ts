/**
 * An escalation shows, not only tells (`docs/orchestrator.md`, "Pictures,
 * attachments and links"). What a figure is for, and which to make, is said in
 * `figureGuide.ts`.
 *
 * The refusals an Agent's body gets are the Agent's to read and name its CLI:
 * they are in `main/orchestrator/escalationRefusals.ts`. What is here is shown
 * to the person as well.
 */

import type { TextSpan } from "./textParts.js";
import { markdownLabel } from "./markdownLabel.js";
import { namesFile } from "./outsideLinks.js";
import { FIGURE_KINDS, figureOfFence, pictureFileKind } from "./figures.js";
import { cutExtension } from "./pathNames.js";
import { codeRanges, fencedBlocks } from "./markdownCode.js";

export const NO_VISUAL_FLAG = "--no-visual-appropriate";

export const NO_VISUAL_SHOWN = "図なし（出した側が、文や表で足りると判断）";

/** A body DevHub writes itself is held to neither. */
export type VisualRule = "required" | "not-appropriate";

export function visualRule(optedOut: boolean): VisualRule {
  return optedOut ? "not-appropriate" : "required";
}

/** `![alt](target "title")`, `#` before it or not. Not across lines. */
const IMAGE =
  /(#?)!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^\s)]+)(\s+"[^"\n]*")?\s*\)/gu;

/** As the body spells it, `<…>` taken off, decoded. */
function targetOf(raw: string): string {
  const target = raw.startsWith("<") ? raw.slice(1, -1) : raw;
  try {
    return decodeURI(target);
  } catch {
    return target;
  }
}

export interface ImageReference extends TextSpan {
  /** The `#` before it, or nothing. */
  readonly hash: string;
  readonly alt: string;
  readonly target: string;
  /** Its `"title"`, with the blank before it, or nothing. */
  readonly title: string;
}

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

export function imageTargets(markdown: string): readonly string[] {
  return [...imageReferences(markdown)].map((one) => one.target);
}

/**
 * A picture from the web is not drawn unless the person allows it, so it does
 * not count.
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
 * The one way a picture named in words becomes the file it is kept as: an
 * escalation's `--attach` files, the person's pictures with an answer or an
 * instruction. An empty alt takes the picture's `alt`.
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

/** `image` as Markdown again. */
export function imageAt(
  image: Pick<ImageReference, "hash" | "title">,
  alt: string,
  path: string,
): string {
  return `${image.hash}![${alt}](<${path}>${image.title})`;
}

/** None of them can be placed by its name. */
export function sharedNames(names: readonly string[]): readonly string[] {
  return [...new Set(names.filter((name, at) => names.indexOf(name) !== at))];
}

export function pictureReference(
  name: string,
  alt = cutExtension(name)[0],
): string {
  const target = /[\s()<>]/u.test(name) ? `<${name}>` : name;
  return `![${markdownLabel(alt)}](${target})`;
}

/** As an Agent is shown it before it has a picture. */
export const PICTURE_SAMPLE = pictureReference("shot.png", "説明");

/**
 * Names pictures beside those named `taken` and each other: a name as it is,
 * or the first `stem-2.ext`, `stem-3.ext`… not in use, whatever its case:
 * `Shot.png` is `shot.png` on a Mac's disk.
 */
export function pictureNamesBeside(
  taken: Iterable<string>,
): (name: string) => string {
  const used = new Set([...taken].map((one) => one.toLowerCase()));
  return (name) => {
    const [stem, extension] = cutExtension(name);
    let free = name;
    for (let n = 2; used.has(free.toLowerCase()); n += 1)
      free = `${stem}-${String(n)}${extension}`;
    used.add(free.toLowerCase());
    return free;
  };
}

/** Each on a line of its own, at the end. */
export function withPictureReferences(
  text: string,
  names: readonly string[],
): string {
  if (names.length === 0) return text;
  const lines = names.map((name) => pictureReference(name)).join("\n");
  const trimmed = text.trimEnd();
  return trimmed === "" ? `${lines}\n` : `${trimmed}\n\n${lines}\n`;
}

/** Its line goes too, when that is all it held. */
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
 * The composer places each picture as it is attached; this is of one whose
 * reference was taken out.
 */
export function unplacedPicturesRefusal(names: readonly string[]): string {
  return `画像 ${names.join("、")} が本文のどこにも置かれていません。画像は本文の見せたい箇所に置きます: ${names.map((name) => pictureReference(name)).join("、")} を本文に書き戻すか、要らなければ画像を外してから送ってください。`;
}

export function sharedPictureNamesRefusal(names: readonly string[]): string {
  return `同じ名前の画像が複数あります (${names.join("、")})。どれを本文のどこに置くか分からないので、片方を外して付け直してください。`;
}
