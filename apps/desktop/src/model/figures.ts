/**
 * What DevHub's Markdown renderer draws as a picture: the one list, read by the
 * renderer's registry of previewable kinds
 * (`shell/conversation/previewKinds.ts`) and by the rule that an escalation
 * shows rather than only tells (`escalationVisuals.ts`).
 *
 * The renderer's other kinds (a diff, an HTML page, slides, a Markdown preview)
 * are drawn too, but they are text set out, not a picture of the situation.
 */

import { PICTURE_TYPES, beginsWithSvg } from "./pictures.js";

import { baseName } from "./pathNames.js";

export const CHART_DATA_RULE = "データは `values` に入れる";

export type FigureKindId = "image" | "svg" | "mermaid" | "vega-lite";

export interface FigureKind {
  readonly id: FigureKindId;
  /** Info words that may be this kind (lower case). */
  readonly languages: readonly string[];
  /** Those that may be this kind (lower case, with the dot). */
  readonly extensions: readonly string[];
  /**
   * `word`: the info word `code` came under, `undefined` for a file, whose
   * extension has already matched.
   */
  readonly accepts: (code: string, word: string | undefined) => boolean;
  /**
   * A visual of an escalation (`escalationVisuals.ts`), as well as drawn.
   * `docs/orchestrator.md` says why Mermaid is none.
   */
  readonly shows: boolean;
}

/** A prologue and comments before it are allowed. */
export function isWholeSvg(code: string): boolean {
  return beginsWithSvg(code) && /<\/svg>\s*$/i.test(code);
}

/** All a kind without a form of its own asks. */
export const hasText = (code: string) => code.trim() !== "";

/** Of a file an embed cannot draw. */
export const NOT_DRAWN = "は DevHub が描画できる種類のファイルではありません";

/** The endings of the files the renderer sets out as text. */
export const TEXT_FILES = {
  markdown: [".md", ".markdown"],
  diff: [".diff", ".patch"],
  html: [".html", ".htm"],
} as const;

export const FIGURE_KINDS: Readonly<Record<FigureKindId, FigureKind>> = {
  image: {
    id: "image",
    languages: [],
    // An SVG is a kind of its own: its code may be in a fence.
    extensions: Object.keys(PICTURE_TYPES).filter((end) => end !== ".svg"),
    accepts: () => true,
    shows: true,
  },
  mermaid: {
    id: "mermaid",
    languages: ["mermaid"],
    extensions: [".mmd", ".mermaid"],
    accepts: hasText,
    shows: false,
  },
  svg: {
    id: "svg",
    languages: ["svg", "xml"],
    extensions: [".svg"],
    accepts: (code) => isWholeSvg(code),
    shows: true,
  },
  "vega-lite": {
    id: "vega-lite",
    languages: ["vega-lite", "vegalite", "vl"],
    extensions: [".vl.json", ".vega-lite.json"],
    accepts: hasText,
    shows: true,
  },
};

/**
 * Those of the kinds an escalation's visual may be (`shows`), or of the kinds
 * that are only drawn.
 */
export function figureFenceWords(shows: boolean): readonly string[] {
  return Object.values(FIGURE_KINDS)
    .filter((kind) => kind.shows === shows)
    .flatMap((kind) => kind.languages.slice(0, 1));
}

/** What a fenced block draws, by its first info word and contents. */
export function figureOfFence(
  word: string | undefined,
  code: string,
): FigureKindId | undefined {
  if (word === undefined) return undefined;
  return Object.values(FIGURE_KINDS).find(
    (kind) => kind.languages.includes(word) && kind.accepts(code, word),
  )?.id;
}

export function hasExtension(
  path: string,
  extensions: readonly string[],
): boolean {
  const name = baseName(path).toLowerCase();
  return extensions.some(
    (extension) => name.endsWith(extension) && name.length > extension.length,
  );
}

export function pictureFileKind(path: string): FigureKindId | undefined {
  return (["image", "svg"] as const).find((id) =>
    hasExtension(path, FIGURE_KINDS[id].extensions),
  );
}
