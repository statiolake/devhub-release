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
}

const SVG_ROOT =
  /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i;

/** Whether `code` is one whole `<svg>` (a prologue and comments before it allowed). */
export function isWholeSvg(code: string): boolean {
  return SVG_ROOT.test(code) && /<\/svg>\s*$/i.test(code);
}

const hasText = (code: string) => code.trim() !== "";

export const FIGURE_KINDS: Readonly<Record<FigureKindId, FigureKind>> = {
  image: {
    id: "image",
    languages: [],
    extensions: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif"],
    accepts: () => true,
  },
  mermaid: {
    id: "mermaid",
    languages: ["mermaid"],
    extensions: [".mmd", ".mermaid"],
    accepts: hasText,
  },
  svg: {
    id: "svg",
    languages: ["svg", "xml"],
    extensions: [".svg"],
    accepts: (code) => isWholeSvg(code),
  },
  "vega-lite": {
    id: "vega-lite",
    languages: ["vega-lite", "vegalite", "vl"],
    extensions: [".vl.json", ".vega-lite.json"],
    accepts: hasText,
  },
};

/** The fence info words a figure is written under, for the words that name them. */
export const FIGURE_FENCE_WORDS: readonly string[] = Object.values(
  FIGURE_KINDS,
).flatMap((kind) => kind.languages.slice(0, 1));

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

/** The figure a picture file is by its name: an image or an SVG, or `undefined`. */
export function pictureFileKind(path: string): FigureKindId | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return (["image", "svg"] as const).find((id) =>
    FIGURE_KINDS[id].extensions.some(
      (extension) => name.endsWith(extension) && name.length > extension.length,
    ),
  );
}
