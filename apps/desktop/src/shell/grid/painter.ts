/**
 * The grids on screen: one 2D canvas per grid, positioned where its box
 * (`GridBox`) says, repainted a dirty row at a time — tmux's panes, a
 * popup's, a chooser's preview (`terminal/control/`).
 *
 * Thin on purpose — everything about *what* is on a grid is its owner's
 * (`terminal/control/paneGrids.ts`). A row is painted as runs of one style:
 * the background filled, the text drawn (a run of single-width characters
 * as one string, anything wider cell by cell so a CJK glyph from a
 * fallback font still lands on its two cells), then the underline family
 * and strikethrough in the special colour. Ligatures are off
 * (`font-variant-ligatures: none`): a cell grid cannot place a glyph that
 * spans cells it did not ask for.
 *
 * Every grid is an opaque canvas (`alpha: false`): every cell's ground is
 * painted, and Chromium sets text with subpixel antialiasing — on macOS,
 * CoreText's font smoothing — only on an opaque canvas. On one with alpha
 * the same text is grayscale and lighter, the thin, hazy look of
 * `-webkit-font-smoothing: antialiased` beside the old terminal (xterm.js
 * draws its glyphs on their ground for the same reason).
 */

import type { GridBox, GridChanges, GridState, HlAttr } from "./state";
import type { CellSpan } from "./cursorInk";
import { strokesFor, type Stroke, type StrokeKind } from "./strokes";
import {
  glyphKind,
  glyphShapes,
  placeIcon,
  type GlyphBox,
  type Shape,
} from "./glyphs";
import { rowBleed } from "./borders";
import {
  isActive,
  newScrollView,
  shifted,
  step,
  type ScrollView,
} from "./scrollGlide";

export interface FontSpec {
  readonly family: string;
  readonly size: number;
  /**
   * The row as a multiple of the font's line box (`terminal_line_height`),
   * worked out on device pixels as xterm.js does (`cellMetrics`).
   */
  readonly lineHeight: number;
  /**
   * Glyphs drawn bolder (`[appearance] terminal_font_thicken`, Ghostty's
   * `font-thicken`): each run of text is stroked in its own colour over its
   * fill, `thickenWidth` wide. Ink only — the cell, the baseline, the cursor,
   * the underlines and the box-drawing, block and Powerline shapes
   * (`glyphShapes`, geometry on device pixels, as Ghostty's sprites are not
   * thickened either) are the same either way.
   */
  readonly thicken?: boolean;
}
/**
 * The thicken stroke, in device pixels: a stroke widens every edge by half
 * of it, so a stem is this much wider. CoreText's font smoothing, which
 * Ghostty's `font-thicken` turns on, dilates a glyph by about this at the
 * sizes a terminal is set in; a whole device pixel is a bold face.
 */
export const THICKEN_DEVICE_PX = 0.5;

/** The thicken stroke's width in CSS pixels at `dpr`, or 0 when off. */
export function thickenWidth(
  thicken: boolean | undefined,
  dpr: number,
): number {
  return thicken === true ? THICKEN_DEVICE_PX / Math.max(1, dpr) : 0;
}

/** A cell's size, in CSS pixels. */
export interface CellMetrics {
  readonly width: number;
  readonly height: number;
}

export interface Metrics extends CellMetrics {
  readonly baseline: number;
  /** The font's own advance; `width` is it on whole device pixels. */
  readonly advance: number;
  /** The font's ascent plus descent: the cell's height less the leading. */
  readonly textHeight: number;
  /** Where that text box starts in the cell (half the leading). */
  readonly textTop: number;
}

const FALLBACK_FAMILY = `Menlo, "SF Mono", Monaco, "DejaVu Sans Mono", monospace`;

/**
 * The Symbols Nerd Font Mono DevHub bundles (`fonts/`, declared in
 * `grid.css` with a `unicode-range` of the Nerd Font icon code points
 * only). It comes first in every font stack of the grid: it answers for
 * nothing but icons, so the terminal font keeps every other character, and
 * a prompt's or a TUI's icons draw whether a Nerd Font is installed or not.
 */
export const ICON_FAMILY = `"DevHub Nerd Symbols"`;

/**
 * An icon's design box for `placeIcon`: Symbols Nerd Font Mono draws every
 * icon in its em square (advance 1 em, ascent 0.8 em, descent 0.2 em), so an
 * icon whose advance is the em is in it and gets that square; any other
 * font's icon gets its own ink.
 */
export function iconBox(
  m: Pick<
    TextMetrics,
    | "width"
    | "actualBoundingBoxLeft"
    | "actualBoundingBoxRight"
    | "actualBoundingBoxAscent"
    | "actualBoundingBoxDescent"
  >,
  size: number,
): GlyphBox {
  if (Math.abs(m.width - size) <= size * 0.02) {
    return { left: 0, right: size, ascent: size * 0.8, descent: size * 0.2 };
  }
  return {
    left: m.actualBoundingBoxLeft,
    right: m.actualBoundingBoxRight,
    ascent: m.actualBoundingBoxAscent,
    descent: m.actualBoundingBoxDescent,
  };
}

/** A CSS colour (a theme token's value) as 24-bit RGB, or `undefined`. */
export function rgbOfCss(value: string): number | undefined {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx || value.trim() === "") return undefined;
  ctx.fillStyle = "#000001";
  ctx.fillStyle = value.trim();
  const out = ctx.fillStyle;
  if (typeof out !== "string" || !out.startsWith("#") || out === "#000001") {
    return undefined;
  }
  return Number.parseInt(out.slice(1, 7), 16);
}

export function cssColor(rgb: number, alpha = 1): string {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return alpha >= 1
    ? `rgb(${String(r)},${String(g)},${String(b)})`
    : `rgba(${String(r)},${String(g)},${String(b)},${String(alpha)})`;
}

/** `rgb` blended `percent` of the way to `under`. */
export function mixColors(rgb: number, under: number, percent: number): number {
  const t = Math.max(0, Math.min(100, percent)) / 100;
  const channel = (shift: number) => {
    const a = (rgb >> shift) & 0xff;
    const b = (under >> shift) & 0xff;
    return Math.round(a + (b - a) * t) << shift;
  };
  return channel(16) | channel(8) | channel(0);
}

/** A style's colours on the default ones, `reverse` applied. */
export function resolveColors(
  attr: HlAttr | undefined,
  defaults: { foreground: number; background: number; special: number },
): { fg: number; bg: number; sp: number } {
  let fg = attr?.foreground ?? defaults.foreground;
  let bg = attr?.background ?? defaults.background;
  if (attr?.reverse === true) [fg, bg] = [bg, fg];
  return { fg, bg, sp: attr?.special ?? fg };
}

export function fontOf(spec: FontSpec, attr?: HlAttr): string {
  return `${attr?.italic === true ? "italic " : ""}${attr?.bold === true ? "bold " : ""}${String(spec.size)}px ${ICON_FAMILY}, ${spec.family ? `${spec.family}, ${FALLBACK_FAMILY}` : FALLBACK_FAMILY}`;
}

/** `fontOf` without the icon font: what the cell is measured in. */
function textFontOf(spec: FontSpec): string {
  return `${String(spec.size)}px ${spec.family ? `${spec.family}, ${FALLBACK_FAMILY}` : FALLBACK_FAMILY}`;
}

/**
 * The cell, on whole device pixels, from the font's line box (`ascent` and
 * `descent`, as the canvas reports them) and `advance`. A cell that starts
 * between two device pixels is a cell whose text the compositor resamples,
 * which is blur on a Retina screen. `advance` is the font's own, which the
 * painter spreads to the cell's width with `letterSpacing`.
 *
 * The row is xterm.js' (`WebglRenderer`): the line box on whole device
 * pixels, times `lineHeight`, floored — Source Code Pro 12 at 1.1 and
 * `devicePixelRatio` 2 is 30 × 1.1 = 33 device pixels, 16.5 px. (Rounding the
 * extra to whole css pixels first, as a `linespace` of `round(12 × 0.1)` = 1
 * did, made the same row 32 — every line half a pixel closer than the
 * terminal it replaced.) The leading is shared above and below the line box,
 * its top rounded to a device pixel, so the text is centred in the row as
 * xterm.js centres it. xterm.js then draws on the `ideographic` baseline at
 * the box's bottom, which for Source Code Pro is 2 px under where the font
 * puts its own (`alphabetic`) baseline: that, not the leading, is why text
 * in the old terminal sat low, and here sits where the font says.
 */
export function cellMetrics(
  spec: FontSpec,
  font: { ascent: number; descent: number; advance: number },
  dpr = 1,
): Metrics {
  const box = Math.ceil((font.ascent + font.descent) * dpr);
  const height = Math.max(box, Math.floor(box * Math.max(1, spec.lineHeight)));
  const top = Math.round((height - box) / 2);
  return {
    width: Math.max(1, Math.round(font.advance * dpr)) / dpr,
    height: height / dpr,
    baseline: Math.round(top + font.ascent * dpr) / dpr,
    advance: font.advance,
    textHeight: font.ascent + font.descent,
    textTop: top / dpr,
  };
}

export function measureFont(spec: FontSpec, dpr = 1): Metrics {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) {
    return cellMetrics(
      spec,
      {
        ascent: spec.size * 0.8,
        descent: spec.size * 0.25,
        advance: spec.size * 0.6,
      },
      dpr,
    );
  }
  ctx.font = textFontOf(spec);
  const m = ctx.measureText("M");
  return cellMetrics(
    spec,
    {
      ascent: m.fontBoundingBoxAscent || spec.size * 0.8,
      descent: m.fontBoundingBoxDescent || spec.size * 0.25,
      advance: m.width,
    },
    dpr,
  );
}

interface GridCanvas {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** How far the canvas reaches past the grid's cells (`Bleed`). */
  bleed: Bleed;
}

/**
 * How far a grid's canvas reaches past its cells on each side, in CSS
 * pixels: the half cell of a border beside it (`setGridReach`), where each
 * of its rows goes on in the ground of its cell on that edge.
 */
export interface Bleed {
  readonly l: number;
  readonly r: number;
  readonly t: number;
  readonly b: number;
}

const NO_BLEED: Bleed = { l: 0, r: 0, t: 0, b: 0 };

/**
 * Where each part of a level stacks inside it: declared, so that nothing
 * depends on which element happened to be appended last. A level is one
 * element per `GridBox.z` (`GridPainter.level`). Inside it a pane's ground
 * (out to the borders beside it), a picture under the grids (a pane's last
 * picture as it leaves, `controlMotion.ts`), then the grids (a canvas, or a
 * grid's scroll port).
 */
export const PART_Z = {
  pane: 0,
  shadow: 1,
  grid: 3,
} as const;
/** Inside a grid's scroll port: the canvas over the ghost, where they meet. */
export const PORT_Z = {
  ghost: 0,
  canvas: 1,
} as const;
/**
 * A moving pane's elements (`GridPainter.motionGroup`): `outer` in the
 * level, `clipA` cutting left and top, `clipB` right and bottom, `content`
 * holding the grid's parts; `edges` beside the clips, for the lines the
 * pane draws on its own edges while it moves.
 */
export interface MotionGroup {
  readonly outer: HTMLDivElement;
  readonly clipA: HTMLDivElement;
  readonly clipB: HTMLDivElement;
  readonly content: HTMLDivElement;
  readonly edges: HTMLDivElement;
}

/** A motion group's elements, empty (`GridPainter.motionGroup`). */
function makeMotionGroup(): MotionGroup {
  const make = (className: string) => {
    const el = document.createElement("div");
    el.className = className;
    return el;
  };
  const group = {
    outer: make("grid-motion"),
    clipA: make("grid-motion-clip"),
    clipB: make("grid-motion-clip"),
    content: make("grid-motion-content"),
    edges: make("grid-motion-edges"),
  };
  group.clipB.append(group.content);
  group.clipA.append(group.clipB);
  group.outer.append(group.clipA, group.edges);
  return group;
}

/**
 * A grid's scrolling (`scrollGlide.ts`): its display, and the ghost of what
 * was on screen when its view last moved.
 */
interface ScrollSlot {
  readonly view: ScrollView;
  /**
   * The grid's area, clipping what moves in it: the canvas and the ghost
   * are moved inside it by transforms only, which the compositor does
   * without painting anything again.
   */
  port?: HTMLDivElement;
  ghost?: HTMLCanvasElement;
  spare?: HTMLCanvasElement;
}

/**
 * Device pixels per CSS pixel of `element`: the screen's, times the zoom the
 * element is drawn at (`currentCSSZoom`: the Agent panes' zoom is CSS `zoom`
 * on their region), so a zoomed grid is drawn at its own density rather than
 * scaled up from the screen's.
 */
export function devicePixels(element: Element): number {
  const zoom = (element as { currentCSSZoom?: number }).currentCSSZoom;
  return (
    (window.devicePixelRatio || 1) *
    (zoom !== undefined && Number.isFinite(zoom) && zoom > 0 ? zoom : 1)
  );
}

export class GridPainter {
  private readonly canvases = new Map<number, GridCanvas>();
  /** One stacking element per `GridBox.z`, by z (`PART_Z`). */
  private readonly levels = new Map<number, HTMLDivElement>();
  /** Each grid's pane while it moves (`motionGroup`), by grid. */
  private readonly motion = new Map<number, MotionGroup>();
  /** Where each part of a grid's was put, to move it into its group and back. */
  private readonly parts = new Map<
    HTMLElement,
    { z: number; part: keyof typeof PART_Z; grid: number }
  >();
  /** Each scrolling grid's display, by grid. */
  private readonly scrolls = new Map<number, ScrollSlot>();
  /**
   * The grids whose scrolls the owner says (`GridChanges.scrolled`): tmux's
   * panes in copy mode, with the glide each one's shift takes.
   */
  private readonly shiftedGrids = new Map<number, number>();
  private font: FontSpec;
  private metrics: Metrics;
  /** How far each grid's canvas reaches past its cells (`setGridReach`). */
  private gridReach: ReadonlyMap<number, Bleed> = new Map();
  /** Grounds of panes (`placeGrounds`), by key. */
  private readonly grounds = new Map<number, HTMLDivElement>();
  private dpr: number;
  /** The grid face's cap height: an icon's size. */
  private capHeight = 0;
  /** The row's icons, drawn after its backgrounds (`paintRow`). */
  private readonly icons: {
    c: string;
    x: number;
    cells: number;
    attr: HlAttr | undefined;
    fg: number;
  }[] = [];
  /** Icons' design boxes, by font and character (`iconBox`). */
  private readonly inks = new Map<string, GlyphBox>();

  constructor(
    private readonly root: HTMLElement,
    font: FontSpec,
  ) {
    this.font = font;
    this.dpr = devicePixels(root);
    this.metrics = measureFont(font, this.dpr);
  }

  /**
   * The window moved to a screen of another density, or the region the grid
   * is in was zoomed (the Agent panes' zoom, CSS `zoom`): the cell is
   * measured again and every canvas redrawn at it. Answers whether it had
   * changed.
   */
  syncDevicePixelRatio(): boolean {
    const dpr = devicePixels(this.root);
    if (dpr === this.dpr) return false;
    this.dpr = dpr;
    this.metrics = measureFont(this.font, dpr);
    return true;
  }

  cell(): Metrics {
    return this.metrics;
  }

  setFont(font: FontSpec): boolean {
    if (
      font.family === this.font.family &&
      font.size === this.font.size &&
      font.lineHeight === this.font.lineHeight &&
      (font.thicken === true) === (this.font.thicken === true)
    ) {
      return false;
    }
    this.font = font;
    this.metrics = measureFont(font, this.dpr);
    return true;
  }

  fontSpec(): FontSpec {
    return this.font;
  }

  /**
   * The element everything at stacking order `z` is drawn in: its own
   * stacking context, so its parts stack by `PART_Z` and every level stacks
   * by its z, whatever their order in the page.
   */
  private level(z: number): HTMLDivElement {
    let el = this.levels.get(z);
    if (!el) {
      el = document.createElement("div");
      el.className = "grid-level";
      el.style.zIndex = String(z);
      el.dataset.z = String(z);
      this.levels.set(z, el);
      this.root.append(el);
    }
    return el;
  }

  /**
   * `el` as part `part` of level `z`, moved there if it was elsewhere; a
   * part of `grid`'s while that grid's pane moves, in its motion group
   * (`motionGroup`) instead, in the same order.
   */
  private put(
    el: HTMLElement,
    z: number,
    part: keyof typeof PART_Z,
    grid?: number,
  ): void {
    const group = grid === undefined ? undefined : this.motion.get(grid);
    const parent = group === undefined ? this.level(z) : group.content;
    if (group !== undefined && group.outer.parentElement !== this.level(z))
      this.level(z).append(group.outer);
    if (el.parentElement !== parent) parent.append(el);
    el.style.zIndex = String(PART_Z[part]);
    if (grid !== undefined) this.parts.set(el, { z, part, grid });
  }

  /**
   * A grid's pane while it moves (`docs/pane-motion.md`): its parts — its
   * ground, its canvas or scroll port, what the page lays over it — in one
   * element that the surface moves by transforms only. Two nested clips the
   * surface's size cut its left and top, then its right and bottom; the
   * content inside carries the parts, still placed in the surface's pixels.
   * Made at a transition's start, let go at its end (`endMotion`): at rest
   * the parts are in their level as ever.
   */
  motionGroup(grid: number, z: number): MotionGroup {
    let group = this.motion.get(grid);
    if (group === undefined) {
      group = makeMotionGroup();
      this.motion.set(grid, group);
      this.level(z).append(group.outer);
      for (const [el, at] of this.parts) {
        if (!el.isConnected) this.parts.delete(el);
        else if (at.grid === grid && el.parentElement === this.levels.get(at.z))
          this.put(el, at.z, at.part, grid);
      }
    }
    return group;
  }

  /** Every pane at rest: the parts back in their levels, the groups gone. */
  endMotion(): void {
    if (this.motion.size === 0) return;
    const groups = [...this.motion.values()];
    this.motion.clear();
    for (const [el, at] of this.parts) {
      if (!el.isConnected) this.parts.delete(el);
      else if (groups.some((g) => el.parentElement === g.content))
        this.put(el, at.z, at.part, at.grid);
    }
    for (const g of groups) g.outer.remove();
    this.dropEmptyLevels();
  }

  /**
   * A copy of a grid's picture as it is drawn now, at its CSS size: what a
   * pane showed before its grid was resized, for the rows that leave it
   * as it moves (`docs/pane-motion.md`).
   */
  picture(
    grid: number,
    region?: { x: number; y: number; w: number; h: number },
  ): HTMLCanvasElement | undefined {
    const entry = this.canvases.get(grid);
    if (entry === undefined || entry.width < 0) return undefined;
    const source = entry.canvas;
    const { bleed } = entry;
    // In the grid's own pixels: its bleed left out.
    const given = region ?? {
      x: 0,
      y: 0,
      w: parseFloat(source.style.width) - bleed.l - bleed.r,
      h: parseFloat(source.style.height) - bleed.t - bleed.b,
    };
    const r = { ...given, x: given.x + bleed.l, y: given.y + bleed.t };
    const d = this.dpr;
    const copy = document.createElement("canvas");
    copy.width = Math.max(1, Math.round(r.w * d));
    copy.height = Math.max(1, Math.round(r.h * d));
    copy.style.width = `${String(r.w)}px`;
    copy.style.height = `${String(r.h)}px`;
    copy
      .getContext("2d")
      ?.drawImage(
        source,
        Math.round(r.x * d),
        Math.round(r.y * d),
        copy.width,
        copy.height,
        0,
        0,
        copy.width,
        copy.height,
      );
    return copy;
  }

  /** Levels nothing is drawn in any more. */
  private dropEmptyLevels(): void {
    for (const [z, el] of this.levels) {
      if (el.childElementCount === 0) {
        el.remove();
        this.levels.delete(z);
      }
    }
  }

  /** Bring every canvas in line with the state; repaint what changed. */
  paint(
    state: GridState,
    changes: GridChanges,
    boxes: readonly GridBox[],
    forceAll: boolean,
  ): void {
    const onScreen = new Set(boxes.map((box) => box.grid));
    for (const [id, canvas] of this.canvases) {
      if (!state.grids.has(id)) {
        canvas.canvas.remove();
        this.canvases.delete(id);
      } else if (!onScreen.has(id)) {
        canvas.canvas.style.display = "none";
      }
    }
    for (const id of this.scrolls.keys()) {
      if (!onScreen.has(id)) this.dropScroll(id);
    }
    for (const box of boxes) {
      const grid = state.grids.get(box.grid);
      if (!grid) continue;
      let entry = this.canvases.get(box.grid);
      let fresh = false;
      if (!entry) {
        const canvas = document.createElement("canvas");
        canvas.className = "grid-canvas";
        const ctx = canvas.getContext("2d", { alpha: false });
        // Without one the grid is never drawn: said, not left blank.
        if (!ctx)
          throw new Error(
            `grid ${String(box.grid)}'s canvas has no 2D context: the page cannot draw it`,
          );
        entry = { canvas, ctx, width: -1, height: -1, bleed: NO_BLEED };
        this.canvases.set(box.grid, entry);
        fresh = true;
      }
      const { canvas } = entry;
      // In its level; a grid scrolling in pixels is in its port, which is.
      const port = this.scrolls.get(box.grid)?.port;
      if (port?.isConnected === true && canvas.parentElement === port)
        this.put(port, box.z, "grid", box.grid);
      else this.put(canvas, box.z, "grid", box.grid);
      const bleed = this.gridReach.get(box.grid) ?? NO_BLEED;
      canvas.style.display = "";
      canvas.style.left = `${String(box.col * this.metrics.width - bleed.l)}px`;
      canvas.style.top = `${String(box.row * this.metrics.height - bleed.t)}px`;
      // Made again only when its size changes: the grid's, its bleed, or
      // its pixels (a font, a device pixel ratio). A repaint of everything
      // (a font that loaded) repaints its rows and keeps it — and keeps a
      // scroll under way.
      const w = grid.width * this.metrics.width + bleed.l + bleed.r;
      const h = grid.height * this.metrics.height + bleed.t + bleed.b;
      const pw = Math.max(1, Math.ceil(w * this.dpr));
      const ph = Math.max(1, Math.ceil(h * this.dpr));
      const bleedChanged =
        entry.bleed.l !== bleed.l ||
        entry.bleed.r !== bleed.r ||
        entry.bleed.t !== bleed.t ||
        entry.bleed.b !== bleed.b;
      if (
        entry.width !== grid.width ||
        entry.height !== grid.height ||
        bleedChanged ||
        canvas.width !== pw ||
        canvas.height !== ph ||
        canvas.style.width !== `${String(w)}px` ||
        canvas.style.height !== `${String(h)}px` ||
        fresh
      ) {
        canvas.width = pw;
        canvas.height = ph;
        canvas.style.width = `${String(w)}px`;
        canvas.style.height = `${String(h)}px`;
        entry.width = grid.width;
        entry.height = grid.height;
        entry.bleed = bleed;
        fresh = true;
      }
      const scrolled = changes.scrolled.get(box.grid) ?? 0;
      const smooth = this.shiftedGrids.has(box.grid);
      if (!smooth || fresh) this.dropScroll(box.grid);
      else if (scrolled !== 0) this.scrolledBy(box, entry, scrolled);
      const rows =
        fresh || forceAll
          ? Array.from({ length: grid.height }, (_, row) => row)
          : [...grid.dirty];
      for (const row of rows) this.paintRow(entry, state, box, row);
      grid.dirty.clear();
      if (smooth) this.placeScroll(box);
    }
    this.dropEmptyLevels();
  }

  /**
   * A grid's view moved by `rows`: before its canvas takes the new rows,
   * what is on screen now becomes the ghost (the canvas and the old ghost,
   * as displayed), and the display is measured from the new view. With
   * reduced motion nothing glides.
   */
  private scrolledBy(box: GridBox, entry: GridCanvas, rows: number): void {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.dropScroll(box.grid);
      return;
    }
    let slot = this.scrolls.get(box.grid);
    if (!slot) {
      slot = { view: newScrollView() };
      this.scrolls.set(box.grid, slot);
    }
    const { height: ch } = this.metrics;
    this.takeGhost(slot, entry);
    // A pane's scroll glides in its own time, seen from the frame it lands
    // in (the whole glide is drawn); one coming while the last glides takes
    // it on at its speed or faster (`glideOn`).
    shifted(
      slot.view,
      rows,
      ch,
      box.height * ch,
      performance.now(),
      this.shiftedGrids.get(box.grid),
    );
  }

  /** What the grid shows now, drawn into its ghost (`scrolledBy`). */
  private takeGhost(slot: ScrollSlot, entry: GridCanvas): void {
    const { canvas } = entry;
    const make = () => {
      const c = document.createElement("canvas");
      c.className = "grid-canvas grid-scroll-ghost";
      return c;
    };
    const old = slot.view.ghost !== undefined ? slot.ghost : undefined;
    const into = old ? (slot.spare ?? make()) : (slot.ghost ?? make());
    if (into.width !== canvas.width || into.height !== canvas.height) {
      into.width = canvas.width;
      into.height = canvas.height;
    }
    const ctx = into.getContext("2d");
    if (!ctx) return;
    const dpr = this.dpr;
    const off = Math.round(slot.view.off * dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, into.width, into.height);
    if (old && slot.view.ghost !== undefined) {
      ctx.drawImage(old, 0, Math.round(slot.view.ghost * dpr) - off);
    }
    ctx.drawImage(canvas, 0, -off);
    if (into !== slot.ghost) {
      if (slot.ghost) {
        slot.ghost.remove();
        slot.spare = slot.ghost;
      }
      slot.ghost = into;
    }
    if (into.parentElement !== canvas.parentElement) {
      // Beside the canvas, hidden, until `placeScroll` has it in the port:
      // never a frame of it outside the grid.
      if (!canvas.parentElement?.classList.contains("grid-scroll-port"))
        into.style.display = "none";
      canvas.before(into);
    }
  }

  /** Forget a grid's scrolling: its canvas shows the grid as it is. */
  private dropScroll(grid: number): void {
    const slot = this.scrolls.get(grid);
    if (!slot) return;
    slot.ghost?.remove();
    this.scrolls.delete(grid);
    const entry = this.canvases.get(grid);
    if (entry && slot.port) {
      const { canvas } = entry;
      slot.port.before(canvas);
      canvas.style.zIndex = String(PART_Z.grid);
      canvas.style.transform = "";
      canvas.style.left = slot.port.dataset.left ?? "0px";
      canvas.style.top = slot.port.dataset.top ?? "0px";
    }
    slot.port?.remove();
  }

  /**
   * The canvas and the ghost where the display is: moved by `off`, clipped
   * to the grid's area.
   */
  private placeScroll(box: GridBox): void {
    const slot = this.scrolls.get(box.grid);
    const entry = this.canvases.get(box.grid);
    if (!slot || !entry) return;
    const { canvas } = entry;
    const view = slot.view;
    if (!isActive(view)) {
      this.dropScroll(box.grid);
      return;
    }
    const { width: cw, height: ch } = this.metrics;
    // On whole device pixels, as every frame after it is (`step`): the
    // frame a shift lands in is placed from the glide as it is, between.
    const snap = (v: number) => Math.round(v * this.dpr) / this.dpr;
    const off = snap(view.off);
    let port = slot.port;
    if (!port) {
      port = document.createElement("div");
      port.className = "grid-scroll-port";
      slot.port = port;
    }
    if (canvas.parentElement !== port) {
      canvas.before(port);
      port.append(canvas);
    }
    // The ghost is the grid's last view: it is in the port, under the
    // canvas, cut where the grid is.
    if (slot.ghost && slot.ghost.parentElement !== port)
      canvas.before(slot.ghost);
    const left = `${String(box.col * cw - entry.bleed.l)}px`;
    const top = `${String(box.row * ch)}px`;
    port.dataset.left = left;
    port.dataset.top = top;
    port.style.left = left;
    port.style.top = top;
    port.style.width = canvas.style.width;
    port.style.height = `${String(box.height * ch)}px`;
    port.style.zIndex = String(PART_Z.grid);
    port.style.display = canvas.style.display;
    // In the port: the canvas over the ghost, where they meet.
    canvas.style.zIndex = String(PORT_Z.canvas);
    canvas.style.left = "0px";
    canvas.style.top = "0px";
    canvas.style.transform = off === 0 ? "" : `translateY(${String(-off)}px)`;
    const ghost = slot.ghost;
    if (ghost && view.ghost !== undefined) {
      ghost.style.display = "";
      ghost.style.zIndex = String(PORT_Z.ghost);
      ghost.style.left = "0px";
      ghost.style.top = "0px";
      ghost.style.width = canvas.style.width;
      ghost.style.height = canvas.style.height;
      ghost.style.transform = `translateY(${String(snap(view.ghost) - off)}px)`;
    } else if (ghost) {
      ghost.style.display = "none";
    }
  }

  /**
   * The grids whose scrolls the owner says, and how long each one's shift
   * glides (`shiftedGrids`).
   */
  setShiftedGrids(grids: ReadonlyMap<number, number>): void {
    for (const grid of this.shiftedGrids.keys())
      if (!grids.has(grid)) this.dropScroll(grid);
    this.shiftedGrids.clear();
    for (const [grid, ms] of grids) this.shiftedGrids.set(grid, ms);
  }

  /** Whether any grid's display is away from its grid (moving, or held). */
  get scrolling(): boolean {
    return this.scrolls.size > 0;
  }

  /** How far a grid's display is from the grid, in pixels. */
  scrollOffset(grid: number): number {
    return this.scrolls.get(grid)?.view.off ?? 0;
  }

  /**
   * One frame of every grid's scrolling: the displays moved. Answers
   * whether any is still moving.
   */
  scrollFrame(boxes: readonly GridBox[]): boolean {
    const now = performance.now();
    let moving = false;
    for (const [grid, slot] of [...this.scrolls]) {
      const box = boxes.find((b) => b.grid === grid);
      if (!box) {
        this.dropScroll(grid);
        continue;
      }
      step(slot.view, now, this.metrics.height, this.dpr);
      this.placeScroll(box);
      if (this.scrolls.has(grid)) moving = true;
    }
    return moving;
  }

  /**
   * How far each grid's canvas reaches past its cells: to the hairline on
   * each side (`Bleed`).
   */
  setGridReach(reach: ReadonlyMap<number, Bleed>): void {
    this.gridReach = reach;
  }

  /** A row's grounds continued into its canvas's bleed (`rowBleed`). */
  private paintBleed(
    ctx: CanvasRenderingContext2D,
    state: GridState,
    grid: {
      readonly width: number;
      readonly height: number;
      readonly hls: ArrayLike<number>;
    },
    row: number,
    bleed: Bleed,
  ): void {
    if (bleed.l <= 0 && bleed.r <= 0 && bleed.t <= 0 && bleed.b <= 0) return;
    const base = row * grid.width;
    for (const r of rowBleed(
      grid.width,
      grid.height,
      row,
      this.metrics,
      bleed,
    )) {
      const attr = state.hl.get(grid.hls[base + r.col] ?? 0);
      ctx.fillStyle = cssColor(resolveColors(attr, state.defaults).bg);
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
  }

  /**
   * The panes' grounds, in CSS pixels, each under its grid in level `z`,
   * reaching into the border beside it.
   */
  placeGrounds(
    grounds: readonly {
      readonly key: number;
      readonly z: number;
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly colour: number;
      /** The grid whose pane it is: in its motion group while it moves. */
      readonly grid?: number;
    }[],
  ): void {
    const keep = new Set<number>();
    for (const g of grounds) {
      keep.add(g.key);
      let el = this.grounds.get(g.key);
      if (!el) {
        el = document.createElement("div");
        el.className = "grid-pane";
        this.grounds.set(g.key, el);
      }
      this.put(el, g.z, "pane", g.grid);
      el.style.left = `${String(g.x)}px`;
      el.style.top = `${String(g.y)}px`;
      el.style.width = `${String(g.w)}px`;
      el.style.height = `${String(g.h)}px`;
      el.style.background = cssColor(g.colour);
    }
    for (const [key, el] of this.grounds) {
      if (keep.has(key)) continue;
      el.remove();
      this.grounds.delete(key);
    }
  }

  /**
   * The cursor's ink (`cursorInk.ts`): `span`'s cells of a grid drawn as
   * their rows draw them (`paintRun`: each cell's face, the grid's
   * baseline and cell, box drawing and icons as shapes) in the cursor's
   * colours — `fg` for the text on a ground of `bg` — so each character
   * sits on exactly the pixels it has in the grid. The owner places the
   * canvas on those cells and cuts it by the cursor's shape; nothing of the
   * text is drawn in the cursor itself.
   */
  paintCursorInk(
    canvas: HTMLCanvasElement,
    state: GridState,
    gridId: number,
    span: CellSpan,
    fg: number,
    bg: number,
  ): void {
    const { width: cw, height: ch, baseline } = this.metrics;
    const grid = state.grids.get(gridId);
    const cols = Math.max(1, span.col1 - span.col0);
    const rows = Math.max(1, span.row1 - span.row0);
    const w = Math.ceil(cols * cw * this.dpr);
    const h = Math.ceil(rows * ch * this.dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvas.style.width = `${String(cols * cw)}px`;
    canvas.style.height = `${String(rows * ch)}px`;
    // Its ground is painted whole: opaque, so its text is set as the
    // grid's is (subpixel, font smoothing; see the top).
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = cssColor(bg);
    ctx.fillRect(0, 0, cols * cw, rows * ch);
    if (grid === undefined) return;
    ctx.translate(-span.col0 * cw, 0);
    this.icons.length = 0;
    const end = Math.min(span.col1, grid.width);
    for (let row = span.row0; row < span.row1; row += 1) {
      if (row < 0 || row >= grid.height) continue;
      const base = row * grid.width;
      const y = (row - span.row0) * ch;
      // In runs of one highlight, as the row is drawn: each cell's face.
      let col = Math.max(0, span.col0);
      while (col < end) {
        const hl = grid.hls[base + col] ?? 0;
        let stop = col + 1;
        while (stop < end && (grid.hls[base + stop] ?? 0) === hl) stop += 1;
        this.paintRun(
          ctx,
          state,
          grid.chars,
          grid.hls,
          grid.width,
          base,
          col,
          stop,
          hl,
          y,
          baseline,
          fg,
        );
        col = stop;
      }
      for (const icon of this.icons) {
        ctx.fillStyle = cssColor(icon.fg);
        this.paintIcon(ctx, icon.c, icon.x, y, icon.cells, icon.attr);
      }
      this.icons.length = 0;
    }
  }

  /**
   * An IME's preedit, drawn as the grid draws text: the grid's font, its
   * baseline and cell, each character on its cells (`preeditLayout`), so the
   * composition sits where the committed text will; underlined across its
   * cells as the grid underlines, a bar after it for the caret.
   */
  paintPreedit(
    canvas: HTMLCanvasElement,
    layout: {
      readonly chars: readonly { ch: string; col: number; cells: number }[];
      readonly cells: number;
    },
    fg: number,
    bg: number,
  ): void {
    const { width: cw, height: ch, baseline } = this.metrics;
    const w = Math.max(1, layout.cells) * cw + 2;
    canvas.width = Math.max(1, Math.ceil(w * this.dpr));
    canvas.height = Math.max(1, Math.ceil(ch * this.dpr));
    canvas.style.width = `${String(w)}px`;
    canvas.style.height = `${String(ch)}px`;
    // Its ground is painted whole: opaque, so its text is set as the
    // grid's is (subpixel, font smoothing; see the top).
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = cssColor(bg);
    ctx.fillRect(0, 0, w, ch);
    ctx.fillStyle = cssColor(fg);
    ctx.font = fontOf(this.font);
    ctx.textBaseline = "alphabetic";
    ctx.letterSpacing = "0px";
    for (const c of layout.chars) {
      this.paintCellText(ctx, c.ch, c.col * cw, baseline, c.cells);
    }
    ctx.strokeStyle = cssColor(fg);
    ctx.lineWidth = 1;
    const uy = baseline + 2.5;
    ctx.beginPath();
    ctx.moveTo(0, uy);
    ctx.lineTo(layout.cells * cw, uy);
    ctx.stroke();
    ctx.fillRect(layout.cells * cw, 0, 2, ch);
  }

  private paintRow(
    entry: GridCanvas,
    state: GridState,
    box: GridBox,
    row: number,
  ): void {
    const grid = state.grids.get(box.grid);
    if (!grid || row >= grid.height) return;
    const { ctx } = entry;
    const { width: cw, height: ch, baseline } = this.metrics;
    const { bleed } = entry;
    ctx.setTransform(
      this.dpr,
      0,
      0,
      this.dpr,
      bleed.l * this.dpr,
      bleed.t * this.dpr,
    );
    const y = row * ch;
    this.paintBleed(ctx, state, grid, row, bleed);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, grid.width * cw, ch);
    ctx.clip();
    ctx.clearRect(0, y, grid.width * cw, ch);
    const base = row * grid.width;
    this.icons.length = 0;
    const runs: { start: number; end: number; hl: number }[] = [];
    let col = 0;
    while (col < grid.width) {
      const hl = grid.hls[base + col] ?? 0;
      let end = col + 1;
      while (end < grid.width && grid.hls[base + end] === hl) end += 1;
      runs.push({ start: col, end, hl });
      col = end;
    }
    // Every ground first, then the shapes over them, then the text: no
    // run's ground covers the text of the run before it.
    for (const run of runs) this.paintGround(ctx, state, run, y);
    for (const run of runs) {
      this.paintRun(
        ctx,
        state,
        grid.chars,
        grid.hls,
        grid.width,
        base,
        run.start,
        run.end,
        run.hl,
        y,
        baseline,
      );
    }
    // After every background of the row: an icon may reach into the blank
    // cell after it, which a later run would otherwise paint over.
    for (const icon of this.icons) {
      ctx.fillStyle = cssColor(icon.fg);
      this.paintIcon(ctx, icon.c, icon.x, y, icon.cells, icon.attr);
    }
    this.icons.length = 0;
    ctx.restore();
  }

  /** Rectangles and paths from `glyphShapes`, in the foreground. */
  private paintShapes(
    ctx: CanvasRenderingContext2D,
    shapes: readonly Shape[],
    fg: number,
  ): void {
    ctx.save();
    ctx.fillStyle = cssColor(fg);
    ctx.strokeStyle = cssColor(fg);
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    for (const shape of shapes) {
      if (shape.kind === "rect") {
        ctx.globalAlpha = shape.alpha ?? 1;
        ctx.fillRect(shape.x, shape.y, shape.w, shape.h);
        ctx.globalAlpha = 1;
        continue;
      }
      ctx.beginPath();
      for (const op of shape.path) {
        if (op[0] === "M") ctx.moveTo(op[1], op[2]);
        else if (op[0] === "L") ctx.lineTo(op[1], op[2]);
        else if (op[0] === "T") ctx.arcTo(op[1], op[2], op[3], op[4], op[5]);
        else if (op[0] === "E")
          ctx.ellipse(op[1], op[2], op[3], op[4], 0, op[5], op[6]);
        else ctx.closePath();
      }
      if (shape.kind === "fill") ctx.fill();
      else {
        ctx.lineWidth = shape.lineWidth ?? 1;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /**
   * A Nerd Font icon in the bundled symbols font first, put in its cells —
   * two when it is wide or a blank follows it — as Ghostty puts it
   * (`placeIcon`).
   */
  private paintIcon(
    ctx: CanvasRenderingContext2D,
    c: string,
    x: number,
    y: number,
    cells: number,
    attr: HlAttr | undefined,
  ): void {
    const { width: cw, height: ch, textHeight, textTop } = this.metrics;
    const capHeight = this.capHeightOf(ctx);
    const font = fontOf(this.font, attr);
    ctx.font = font;
    ctx.letterSpacing = "0px";
    const key = `${font}\u0000${c}`;
    let box = this.inks.get(key);
    if (!box) {
      box = iconBox(ctx.measureText(c), this.font.size);
      this.inks.set(key, box);
    }
    const at = placeIcon(c.codePointAt(0) ?? 0, box, {
      x,
      y,
      cellWidth: cw,
      cellHeight: ch,
      cells,
      faceTop: textTop,
      faceHeight: textHeight,
      capHeight,
      align: "first",
    });
    ctx.save();
    ctx.translate(at.x, at.y);
    ctx.scale(at.sx, at.sy);
    this.ink(ctx, c, 0, 0, Math.sqrt(Math.abs(at.sx * at.sy)) || 1);
    ctx.restore();
  }

  /**
   * Text in the grid's face, in the current fill: filled, and with
   * `thicken` stroked over in the same colour (`thickenWidth`; `scale` is
   * the transform's, which the stroke's width would otherwise take too).
   * The stroke's join is round: a miter would spike at a glyph's corners.
   */
  private ink(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    scale = 1,
  ): void {
    ctx.fillText(text, x, y);
    const width = thickenWidth(this.font.thicken, this.dpr);
    if (width === 0) return;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = width / scale;
    ctx.lineJoin = "round";
    ctx.strokeText(text, x, y);
    ctx.lineJoin = "miter";
  }

  /** The grid font's capital height, measured once per font. */
  private capHeightOf(ctx: CanvasRenderingContext2D): number {
    if (this.capHeight === 0) {
      ctx.font = fontOf(this.font, undefined);
      this.capHeight = ctx.measureText("H").actualBoundingBoxAscent;
    }
    return this.capHeight;
  }

  /** Fonts arrived (the icon font, the terminal font): icon fits are measured again. */
  fontsLoaded(): void {
    this.inks.clear();
    this.capHeight = 0;
  }

  /** A run's background. */
  private paintGround(
    ctx: CanvasRenderingContext2D,
    state: GridState,
    run: { readonly start: number; readonly end: number; readonly hl: number },
    y: number,
  ): void {
    const { width: cw, height: ch } = this.metrics;
    const { bg } = resolveColors(state.hl.get(run.hl), state.defaults);
    ctx.fillStyle = cssColor(bg);
    ctx.fillRect(run.start * cw, y, (run.end - run.start) * cw, ch);
  }

  /** One stroke of `strokesFor`, in the current stroke style. */
  private paintStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
    ctx.lineWidth = stroke.width;
    ctx.lineCap = stroke.round ? "round" : "butt";
    ctx.beginPath();
    if (stroke.points) {
      stroke.points.forEach(([px, py], i) => {
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
    } else if (stroke.y !== undefined) {
      const x0 = stroke.x0 ?? 0;
      ctx.setLineDash(stroke.dash ? [...stroke.dash] : []);
      ctx.lineDashOffset = stroke.dash ? x0 : 0;
      ctx.moveTo(x0, stroke.y);
      ctx.lineTo(stroke.x1 ?? x0, stroke.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = "butt";
  }

  /** Place wide text by its advance, preserving the font's side bearings. */
  private paintCellText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    baseline: number,
    cells: number,
  ): void {
    if (cells === 2) {
      const spare = cells * this.metrics.width - ctx.measureText(text).width;
      x += Math.max(0, spare / 2);
    }
    this.ink(ctx, text, x, baseline);
  }

  /** A run's text, glyphs and lines, over the grounds. */
  private paintRun(
    ctx: CanvasRenderingContext2D,
    state: GridState,
    chars: readonly string[],
    hls: ArrayLike<number>,
    rowWidth: number,
    base: number,
    start: number,
    end: number,
    hl: number,
    y: number,
    baseline: number,
    /** The text's colour instead of the highlight's (the cursor's). */
    ink?: number,
  ): void {
    const { width: cw, height: ch } = this.metrics;
    const attr = state.hl.get(hl);
    const colors = resolveColors(attr, state.defaults);
    const { bg, sp } = colors;
    const fg = ink ?? colors.fg;
    const x0 = start * cw;
    const x1 = end * cw;
    ctx.fillStyle = cssColor(fg);
    ctx.font = fontOf(this.font, attr);
    ctx.textBaseline = "alphabetic";
    // A run is one string; the gap between the font's advance and the
    // cell's (whole device pixels) is spread between its letters, so every
    // glyph still starts on its cell.
    ctx.letterSpacing = `${String(cw - this.metrics.advance)}px`;
    let text = "";
    let textStart = start;
    const flush = () => {
      if (text.trim().length > 0)
        this.ink(ctx, text, textStart * cw, y + baseline);
      text = "";
    };
    for (let col = start; col < end; col += 1) {
      const c = chars[base + col] ?? " ";
      if (c === "") continue;
      const wide = col + 1 < rowWidth && chars[base + col + 1] === "";
      const kind = glyphKind(c);
      const simple =
        kind === undefined &&
        c.length === 1 &&
        c.charCodeAt(0) < 0x2e80 &&
        !wide;
      if (simple) {
        if (text.length === 0) textStart = col;
        text += c;
      } else {
        flush();
        const cells = wide ? 2 : 1;
        const shapes =
          kind === "box" || kind === "block" || kind === "powerline"
            ? glyphShapes(
                c,
                { x: col * cw, y, w: cells * cw, h: ch },
                this.dpr,
                this.font.size,
              )
            : undefined;
        if (shapes !== undefined) {
          this.paintShapes(ctx, shapes, fg);
        } else if (kind === "icon") {
          // An icon followed by a blank cell of the same background gets
          // both cells, as Ghostty, kitty and WezTerm give it: prompts and
          // TUIs put a space after their icons, and a Mono icon squeezed
          // into one cell is half the size the Nerd Font draws it.
          const next = base + col + 1;
          const roomy =
            !wide &&
            col + 1 < rowWidth &&
            chars[next] === " " &&
            resolveColors(state.hl.get(hls[next] ?? 0), state.defaults).bg ===
              bg;
          this.icons.push({
            c,
            x: col * cw,
            cells: roomy ? 2 : cells,
            attr,
            fg,
          });
        } else if (c.trim().length > 0) {
          ctx.letterSpacing = "0px";
          this.paintCellText(ctx, c, col * cw, y + baseline, cells);
          ctx.letterSpacing = `${String(cw - this.metrics.advance)}px`;
        }
        textStart = col + 1;
      }
    }
    flush();
    ctx.letterSpacing = "0px";
    if (
      attr?.underline ||
      attr?.undercurl ||
      attr?.underdouble ||
      attr?.underdotted ||
      attr?.underdashed ||
      attr?.strikethrough
    ) {
      const kinds: StrokeKind[] = [];
      if (attr.undercurl) kinds.push("undercurl");
      else if (attr.underdouble) kinds.push("underdouble");
      else if (attr.underdotted) kinds.push("underdotted");
      else if (attr.underdashed) kinds.push("underdashed");
      else if (attr.underline) kinds.push("underline");
      if (attr.strikethrough) kinds.push("strikethrough");
      for (const kind of kinds) {
        ctx.strokeStyle = cssColor(kind === "strikethrough" ? fg : sp);
        for (const stroke of strokesFor(
          kind,
          x0,
          x1,
          y,
          ch,
          baseline,
          this.font.size,
          this.dpr,
        )) {
          this.paintStroke(ctx, stroke);
        }
      }
    }
  }
}
