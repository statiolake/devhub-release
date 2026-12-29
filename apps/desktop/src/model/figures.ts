/**
 * What DevHub's Markdown renderer draws as a picture: the one list, read by
 * the renderer's registry of previewable kinds (`shell/conversation/
 * previewKinds.ts`) and by the rule that an escalation shows rather than
 * only tells (`escalationVisuals.ts`).
 *
 * A figure is a picture file an answer embeds (`![](shot.png)`), an SVG
 * (a file, or a ```svg block — an ```xml one too when it is one whole
 * `<svg>`), a Mermaid diagram (```mermaid) or a Vega-Lite chart
 * (```vega-lite). The renderer's other kinds (a diff, an HTML page, slides,
 * a Markdown preview) are drawn too, but they are text set out, not a
 * picture of the situation.
 */

import { PICTURE_TYPES, beginsWithSvg } from "./pictures.js";

import { baseName } from "./pathNames.js";

/** Where a chart's data goes: nothing is loaded for one. */
export const CHART_DATA_RULE = "データは `values` に入れる";

export type FigureKindId = "image" | "svg" | "mermaid" | "vega-lite";

export interface FigureKind {
  readonly id: FigureKindId;
  /** Fence info words that may be this kind (lower case). */
  readonly languages: readonly string[];
  /** File extensions that may be this kind (lower case, with the dot). */
  readonly extensions: readonly string[];
  /**
   * Whether `code` is this kind, given the info word it came under
   * (`undefined` for a file, whose extension has already matched).
   */
  readonly accepts: (code: string, word: string | undefined) => boolean;
  /**
   * Whether it is a visual of an escalation (`escalationVisuals.ts`), as well
   * as drawn. Mermaid is drawn and is not one: it places the boxes and arrows
   * itself, so a list put in boxes passes with no thought of what to show.
   */
  readonly shows: boolean;
}

/** Whether `code` is one whole `<svg>` (a prologue and comments before it allowed). */
export function isWholeSvg(code: string): boolean {
  return beginsWithSvg(code) && /<\/svg>\s*$/i.test(code);
}

/** Whether `code` says anything: all a kind without a form of its own asks. */
export const hasText = (code: string) => code.trim() !== "";

/** What the names of the files the renderer sets out as text end in. */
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
 * The fence info words a figure is written under, for the words that name
 * them: those of the kinds an escalation's visual may be (`shows`), or of
 * the kinds that are only drawn.
 */
export function figureFenceWords(shows: boolean): readonly string[] {
  return Object.values(FIGURE_KINDS)
    .filter((kind) => kind.shows === shows)
    .flatMap((kind) => kind.languages.slice(0, 1));
}

/** A fenced block's figure, by its first info word and contents, or `undefined`. */
export function figureOfFence(
  word: string | undefined,
  code: string,
): FigureKindId | undefined {
  if (word === undefined) return undefined;
  return Object.values(FIGURE_KINDS).find(
    (kind) => kind.languages.includes(word) && kind.accepts(code, word),
  )?.id;
}

/**
 * Whether a file is one of `extensions` (`.vl.json`: one may have two dots)
 * by its name; the name before it may not be empty.
 */
export function hasExtension(
  path: string,
  extensions: readonly string[],
): boolean {
  const name = baseName(path).toLowerCase();
  return extensions.some(
    (extension) => name.endsWith(extension) && name.length > extension.length,
  );
}

/** The figure a picture file is by its name: an image or an SVG, or `undefined`. */
export function pictureFileKind(path: string): FigureKindId | undefined {
  return (["image", "svg"] as const).find((id) =>
    hasExtension(path, FIGURE_KINDS[id].extensions),
  );
}
