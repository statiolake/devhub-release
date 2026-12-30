/**
 * Which blocks of an answer are drawn as what they say rather than as their
 * source: the one registry of previewable kinds (docs/agent-gui.md, "Previews:
 * diagrams, documents and slides").
 *
 * The order of `PREVIEW_KINDS` is the order they are tried in, so a more
 * particular kind (a Marp deck is Markdown with `marp: true` in its front
 * matter) comes before the general one. The kinds drawn as a picture take their
 * facts from `model/figures.ts`, which the escalation's rule that it shows
 * rather than only tells reads too.
 *
 * Only the facts are here, so that they are read and tested without React;
 * `Preview.tsx` maps each kind to the component that draws it.
 */

import {
  hasExtension,
  type FigureKindId,
  type FigureKind,
  hasText,
} from "../../model/figures";
import { fenceWord } from "../../model/markdownCode";
import { baseName, cutExtension } from "../../model/pathNames";
import { FIGURE_KINDS, TEXT_FILES } from "../../model/figures";
import { isPatch } from "./patch";

export type PreviewKindId =
  | FigureKindId
  | "diff"
  | "html"
  | "marp"
  | "markdown";

export interface PreviewKind extends Omit<FigureKind, "id" | "shows"> {
  readonly id: PreviewKindId;
  /** What the toggle back from the source says. */
  readonly showLabel: string;
  /** Which of the two a settled block is drawn as first. */
  readonly defaultView: "preview" | "source";
  /**
   * Whether this kind draws Markdown inside the conversation's own renderer, so
   * that drawing it again inside itself has to stop somewhere
   * (`MAX_PREVIEW_DEPTH`).
   */
  readonly nests?: boolean;
  /**
   * A file of bytes rather than text (a PNG): drawn from a `data:` URL, with no
   * source to show, and never a fence.
   */
  readonly binary?: boolean;
}

/**
 * How deep a Markdown preview may sit inside another: one deeper is its source,
 * so a document that quotes itself is not drawn forever.
 */
export const MAX_PREVIEW_DEPTH = 2;

const FRONT_MATTER =
  /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u;

export function frontMatter(markdown: string): string | undefined {
  return FRONT_MATTER.exec(markdown)?.[1];
}

export function isMarpDeck(markdown: string): boolean {
  return /^marp[ \t]*:[ \t]*(?:true|"true"|'true')[ \t]*(?:#.*)?$/mu.test(
    frontMatter(markdown) ?? "",
  );
}

const SHOWN_AS_PICTURE = {
  showLabel: "画像を表示",
  defaultView: "preview",
} as const;

export const PREVIEW_KINDS: readonly PreviewKind[] = [
  {
    ...FIGURE_KINDS.image,
    ...SHOWN_AS_PICTURE,
    binary: true,
  },
  {
    ...FIGURE_KINDS.svg,
    ...SHOWN_AS_PICTURE,
  },
  {
    ...FIGURE_KINDS.mermaid,
    showLabel: "図を表示",
    defaultView: "preview",
  },
  {
    id: "diff",
    languages: ["diff", "patch"],
    extensions: TEXT_FILES.diff,
    accepts: isPatch,
    showLabel: "変更を表示",
    defaultView: "preview",
  },
  {
    ...FIGURE_KINDS["vega-lite"],
    showLabel: "グラフを表示",
    defaultView: "preview",
  },
  {
    id: "html",
    languages: ["html", "htm"],
    extensions: TEXT_FILES.html,
    accepts: hasText,
    showLabel: "ページを表示",
    defaultView: "preview",
  },
  {
    id: "marp",
    languages: ["marp", "markdown", "md"],
    extensions: TEXT_FILES.markdown,
    // Under ```marp it is a deck whatever its front matter says; under
    // ```markdown, or as a file, only when it says so itself.
    accepts: (code, word) =>
      word === "marp" ? hasText(code) : isMarpDeck(code),
    showLabel: "スライドを表示",
    defaultView: "preview",
  },
  {
    id: "markdown",
    languages: ["markdown", "md"],
    extensions: TEXT_FILES.markdown,
    accepts: hasText,
    showLabel: "プレビューを表示",
    defaultView: "preview",
    nests: true,
  },
];

/** `undefined`: it is code. `depth`: `PreviewProps.depth`. */
export function previewKindOfFence(
  info: string | undefined,
  code: string,
  depth = 0,
): PreviewKind | undefined {
  const word = fenceWord(info);
  return PREVIEW_KINDS.find(
    (kind) =>
      kind.languages.includes(word) &&
      nestsAt(kind, depth) &&
      kind.accepts(code, word),
  );
}

function nestsAt(kind: PreviewKind, depth: number): boolean {
  return kind.nests !== true || depth < MAX_PREVIEW_DEPTH;
}

/** A path's extension, lower case with its dot: `a/Chart.SVG` → `.svg`. */
export function extensionOf(path: string): string {
  return cutExtension(baseName(path))[1].toLowerCase();
}

export function previewKindsOfPath(path: string): readonly PreviewKind[] {
  return PREVIEW_KINDS.filter((kind) => hasExtension(path, kind.extensions));
}

/** The kind a file of bytes (a PNG) is by its name; `undefined`: it is text, or not drawn. */
export function bytesKindOfPath(path: string): PreviewKind | undefined {
  return previewKindsOfPath(path).find((kind) => kind.binary === true);
}

export function previewKindOfFile(
  path: string,
  text: string,
  depth = 0,
): PreviewKind | undefined {
  return previewKindsOfPath(path).find(
    (kind) => nestsAt(kind, depth) && kind.accepts(text, undefined),
  );
}
