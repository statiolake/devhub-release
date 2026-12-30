/**
 * A Marp deck, drawn on demand as one picture a slide (docs/agent-gui.md,
 * "Slides (Marp)", which says what keeps it safe).
 *
 * Neither Marp's HTML nor its CSS ever becomes markup in this page: each slide
 * is a standalone SVG, drawn as an image. The PDF is printed by main, from the
 * same markup (`ipc/slides.ts`).
 */

import type { Undrawn } from "./diagramSvg";
import type { Size } from "../../model/geometry";
import { errorLine, SVG_NS, tooLargeToDraw } from "./diagramSvg";
import { KeptDrawings } from "./kept";
import { Library } from "./library";
import { svgSays } from "./svgSays";

export const MAX_MARP_SOURCE = 200_000;

export interface MarpDeck {
  readonly slides: readonly string[];
  /** A slide's size in CSS pixels: 1280×720 unless the deck says `size:`. */
  readonly size: Size;
  /** The deck as one document, a slide a page, for `saveSlidesPdf`. */
  readonly printHtml: string;
}

export type MarpResult =
  | { readonly ok: true; readonly deck: MarpDeck }
  | Undrawn;

/**
 * No HTML, no script, nothing fetched (`unicode: false`: an emoji is its
 * character, not an image from a CDN).
 */
export const MARP_OPTIONS = {
  html: false,
  script: false,
  emoji: { shortcode: true, unicode: false },
  minifyCSS: true,
  inlineSVG: true,
} as const;

const library = new Library(() => import("@marp-team/marp-core"));

const XHTML_NS = "http://www.w3.org/1999/xhtml";

/** `css` without the rules that would fetch: `@import` of a theme's fonts. */
export function offlineCss(css: string): string {
  return css.replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;]*;/giu, "");
}

function sizeOf(slide: Element): Size {
  const { box } = svgSays((name) => slide.getAttribute(name));
  return box ?? { width: 1280, height: 720 };
}

/**
 * One slide of Marp's inline-SVG output as a picture of its own: the deck's
 * container (`div.marpit`, which every rule of its CSS is scoped to) holding
 * the CSS and that one slide, inside an SVG of the slide's size.
 */
export function slideSvg(slide: Element, css: string, size: Size): string {
  const document = slide.ownerDocument;
  const root = document.createElementNS(SVG_NS, "svg");
  root.setAttribute("width", String(size.width));
  root.setAttribute("height", String(size.height));
  root.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
  const object = document.createElementNS(SVG_NS, "foreignObject");
  object.setAttribute("width", String(size.width));
  object.setAttribute("height", String(size.height));
  const container = document.createElementNS(XHTML_NS, "div");
  container.setAttribute("class", "marpit");
  const style = document.createElementNS(XHTML_NS, "style");
  style.textContent = css;
  container.append(style, slide.cloneNode(true));
  object.append(container);
  root.append(object);
  return new XMLSerializer().serializeToString(root);
}

const SLIDE = "div.marpit>svg[data-marpit-svg]";

export function printHtmlOf(html: string, css: string, size: Size): string {
  const page = `${size.width}px ${size.height}px`;
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<style>@page{size:${page};margin:0}html,body{margin:0;padding:0;background:transparent}`,
    `${SLIDE}{display:block;width:${size.width}px;height:${size.height}px;break-after:page}`,
    `${SLIDE}:last-child{break-after:auto}</style>`,
    `<style>${css.replace(/<\/style/giu, "<\\/style")}</style>`,
    `</head><body>${html}</body></html>`,
  ].join("");
}

/** What Marp made of a deck, as slides: the step after rendering, testable alone. */
export function deckOf(html: string, rawCss: string): MarpResult {
  const css = offlineCss(rawCss);
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const slides = [...parsed.querySelectorAll(SLIDE)];
  if (slides.length === 0) {
    return { ok: false, error: "スライドがありません。" };
  }
  const size = sizeOf(slides[0]!);
  return {
    ok: true,
    deck: {
      slides: slides.map((slide) => slideSvg(slide, css, sizeOf(slide))),
      size,
      printHtml: printHtmlOf(html, css, size),
    },
  };
}

const decks = new KeptDrawings<MarpResult>(16);

async function draw(source: string): Promise<MarpResult> {
  if (source.length > MAX_MARP_SOURCE) {
    return {
      ok: false,
      error: tooLargeToDraw("スライド", `${source.length} 文字`),
    };
  }
  const { Marp } = await library.get();
  const { html, css } = new Marp(MARP_OPTIONS).render(source);
  return deckOf(html, css);
}

/** Never rejects. */
export function renderMarp(source: string): Promise<MarpResult> {
  return decks.render(
    source,
    () =>
      draw(source).catch(
        (error: unknown): MarpResult => ({
          ok: false,
          error: errorLine(error),
        }),
      ),
    (result) => !result.ok && library.unloaded,
  );
}

export function drawnMarp(source: string): MarpResult | undefined {
  return decks.drawn(source);
}
