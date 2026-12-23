/**
 * Mermaid itself: the library, loaded the first time a diagram asks, and
 * one drawing at a time in DevHub's colours.
 *
 * Run where the drawing is made: in the window, in the diagrams frame
 * (`mermaidFrame.ts`), off the window's thread; in place where there is no
 * such frame (the phone's page, vitest's document). `mermaid.ts` is the
 * conversation's side of it.
 *
 * `securityLevel: "strict"`: Mermaid encodes the text it is given, runs its
 * output through DOMPurify and binds no click handlers. Labels are SVG text
 * (`htmlLabels: false`), so the picture needs no HTML to draw. What comes
 * back is drawn as an image (`diagramSvg.ts`), never put in a page as markup.
 */

import type { Mermaid, MermaidConfig } from "mermaid";
import { MAX_MERMAID_SOURCE, MAX_SVG_OUTPUT, errorLine } from "./diagramSvg";
import { paintedOn } from "../../model/themes/color";
import type { DiagramTheme } from "./diagramTheme";

/** Mermaid's SVG as it made it, or why there is none. */
export type MermaidSvg =
  | { readonly ok: true; readonly svg: string }
  | {
      readonly ok: false;
      readonly error: string;
      /** The library would not load: the next drawing tries again. */
      readonly unloaded?: true;
    };

let library: Promise<Mermaid> | undefined;

function loadMermaid(): Promise<Mermaid> {
  if (library === undefined) {
    library = import("mermaid").then((module) => module.default);
    // A chunk that would not load is not kept: the next block tries again.
    library.catch(() => {
      library = undefined;
    });
  }
  return library;
}

/** Mermaid's `base` theme, in DevHub's colours. */
export function mermaidConfig(theme: DiagramTheme): MermaidConfig {
  const node = paintedOn(theme.accent, theme.background, 0.14);
  const nodeBorder = paintedOn(theme.accent, theme.background, 0.6);
  const note = paintedOn(theme.waiting, theme.background, 0.14);
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    htmlLabels: false,
    maxTextSize: MAX_MERMAID_SOURCE,
    maxEdges: 500,
    theme: "base",
    fontFamily: theme.fontFamily,
    themeVariables: {
      darkMode: theme.scheme === "dark",
      background: theme.background,
      fontFamily: theme.fontFamily,
      fontSize: "14px",
      primaryColor: node,
      primaryTextColor: theme.ink,
      primaryBorderColor: nodeBorder,
      secondaryColor: theme.wash,
      secondaryTextColor: theme.ink,
      secondaryBorderColor: theme.lineStrong,
      tertiaryColor: theme.sunken,
      tertiaryTextColor: theme.ink,
      tertiaryBorderColor: theme.line,
      lineColor: theme.secondary,
      textColor: theme.ink,
      titleColor: theme.ink,
      mainBkg: node,
      nodeBorder,
      nodeTextColor: theme.ink,
      clusterBkg: theme.wash,
      clusterBorder: theme.lineStrong,
      edgeLabelBackground: theme.background,
      noteBkgColor: note,
      noteTextColor: theme.ink,
      noteBorderColor: paintedOn(theme.waiting, theme.background, 0.5),
      actorBkg: node,
      actorBorder: nodeBorder,
      actorTextColor: theme.ink,
      actorLineColor: theme.lineStrong,
      signalColor: theme.ink,
      signalTextColor: theme.ink,
      labelBoxBkgColor: node,
      labelBoxBorderColor: nodeBorder,
      labelTextColor: theme.ink,
      loopTextColor: theme.ink,
      activationBkgColor: theme.wash,
      activationBorderColor: theme.lineStrong,
      sequenceNumberColor: theme.accentInk,
    },
  };
}

/** One drawing at a time: Mermaid's configuration is one global. */
let queue: Promise<unknown> = Promise.resolve();
let configured: string | undefined;
let drawn = 0;

/**
 * `source` drawn by Mermaid under `theme`: its SVG as Mermaid made it, or the
 * line that says why there is none. Never rejects.
 */
export function drawMermaidSvg(
  source: string,
  theme: DiagramTheme,
): Promise<MermaidSvg> {
  const result = queue.then(
    () => draw(source, theme),
    () => draw(source, theme),
  );
  const settled = result.catch(
    (error: unknown): MermaidSvg => ({ ok: false, error: errorLine(error) }),
  );
  queue = settled;
  return settled;
}

async function draw(source: string, theme: DiagramTheme): Promise<MermaidSvg> {
  let mermaid: Mermaid;
  try {
    mermaid = await loadMermaid();
  } catch (error) {
    return { ok: false, error: errorLine(error), unloaded: true };
  }
  const config = mermaidConfig(theme);
  const key = JSON.stringify(config);
  if (configured !== key) {
    mermaid.initialize(config);
    configured = key;
  }
  const id = `devhub-mermaid-${++drawn}`;
  try {
    const { svg } = await mermaid.render(id, source);
    if (svg.length > MAX_SVG_OUTPUT)
      return {
        ok: false,
        error: `図が大きすぎて描画できません（${svg.length} 文字の SVG）。`,
      };
    return { ok: true, svg };
  } catch (error) {
    return { ok: false, error: errorLine(error) };
  } finally {
    // What Mermaid measured in, should it have left it.
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  }
}
