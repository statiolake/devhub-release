/**
 * The terminal's cells on screen: one 2D canvas, repainted a dirty row at a
 * time, and what its display shows of it while it scrolls.
 *
 * Thin on purpose — everything about *what* is on the grid is its owner's
 * (`terminal/control/terminalView.ts`). A row is painted as runs of one style:
 * the background filled, the text drawn (characters as wide as a cell as
 * one string, any other in its own cells, so that no glyph a fallback font
 * draws moves what comes after it), then the underline family
 * and strikethrough in the special colour. Ligatures are off
 * (`font-variant-ligatures: none`): a cell grid cannot place a glyph that
 * spans cells it did not ask for.
 *
 * The grid is an opaque canvas (`alpha: false`): every cell's ground is
 * painted, and Chromium sets text with subpixel antialiasing — on macOS,
 * CoreText's font smoothing — only on an opaque canvas. On one with alpha
 * the same text is grayscale and lighter, the thin, hazy look of
 * `-webkit-font-smoothing: antialiased` beside the old terminal (xterm.js
 * draws its glyphs on their ground for the same reason).
 */

import type { Grid, GridChanges, GridView, HlAttr } from "./state";
import { isTail, isWide, type CellSpan } from "./cursorInk";
import { over, parseCssColor, type Rgb } from "../../model/themes/color";
import { reducedMotion } from "../reducedMotion";
import { strokeKinds, strokesFor, type Stroke } from "./strokes";
import {
  glyphKind,
  glyphShapes,
  placeIcon,
  symbolRoom,
  type GlyphBox,
  type GlyphShape,
} from "./glyphs";
import {
  aim,
  drawnRange,
  GLIDE_MS,
  isActive,
  isGliding,
  newScrollView,
  shiftView,
  toRow,
  stepGlide,
  type ScrollView,
} from "./scrollGlide";

export interface FontSpec {
  /** A CSS stack that ends in a generic (`terminalFontStack`). */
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

/** An opaque CSS colour (a theme token's value) as 24-bit RGB, or `undefined`. */
export function rgbOfCss(value: string): number | undefined {
  const color = parseCssColor(value);
  return color === undefined || color.a < 1 ? undefined : numberOf(color);
}

/** A cell's colour is one 24-bit number, as a program's SGR gives it. */
function numberOf({ r, g, b }: Rgb): number {
  const part = (channel: number) => Math.round(channel * 255);
  return (part(r) << 16) | (part(g) << 8) | part(b);
}

function channelsOf(rgb: number): Rgb {
  const part = (shift: number) => ((rgb >> shift) & 0xff) / 255;
  return { r: part(16), g: part(8), b: part(0) };
}

export function cssColor(rgb: number, alpha = 1): string {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return alpha >= 1
    ? `rgb(${String(r)},${String(g)},${String(b)})`
    : `rgba(${String(r)},${String(g)},${String(b)},${String(alpha)})`;
}

/** `rgb` faded `percent` of the way into `under`, the ground it is on. */
export function fadedInto(rgb: number, under: number, percent: number): number {
  const a = 1 - Math.max(0, Math.min(100, percent)) / 100;
  return numberOf(over({ ...channelsOf(rgb), a }, channelsOf(under)));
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
  return `${attr?.italic === true ? "italic " : ""}${attr?.bold === true ? "bold " : ""}${String(spec.size)}px ${ICON_FAMILY}, ${spec.family}`;
}

/** `fontOf` without the icon font: what the cell is measured in. */
function textFontOf(spec: FontSpec): string {
  return `${String(spec.size)}px ${spec.family}`;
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
  if (ctx) ctx.font = textFontOf(spec);
  const m = ctx?.measureText("M");
  return cellMetrics(
    spec,
    {
      // What a face that says nothing of itself is taken to be.
      ascent: m?.fontBoundingBoxAscent || spec.size * 0.8,
      descent: m?.fontBoundingBoxDescent || spec.size * 0.25,
      advance: m?.width ?? spec.size * 0.6,
    },
    dpr,
  );
}

/**
 * `canvas` made `w` by `h` CSS pixels on a screen of `dpr`: whether that
 * changed it. One that did is empty, and has lost its context's state.
 */
function sized(
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
  dpr: number,
): boolean {
  const pw = Math.max(1, Math.ceil(w * dpr));
  const ph = Math.max(1, Math.ceil(h * dpr));
  const width = `${String(w)}px`;
  const height = `${String(h)}px`;
  if (
    canvas.width === pw &&
    canvas.height === ph &&
    canvas.style.width === width &&
    canvas.style.height === height
  )
    return false;
  canvas.width = pw;
  canvas.height = ph;
  canvas.style.width = width;
  canvas.style.height = height;
  return true;
}

/**
 * A small canvas over the grid, `w` by `h` CSS pixels, on a ground of `bg`.
 * The ground is painted whole, so the canvas is opaque and its text is set as
 * the grid's is (subpixel, font smoothing; see the top).
 */
function grounded(
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
  dpr: number,
  bg: number,
): CanvasRenderingContext2D | undefined {
  sized(canvas, w, h, dpr);
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return undefined;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = cssColor(bg);
  ctx.fillRect(0, 0, w, h);
  return ctx;
}

/** How long the display takes to its new place: none with reduced motion. */
const glideMs = () => (reducedMotion() ? 0 : GLIDE_MS);

interface GridCanvas {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
}

/**
 * How the canvas and the ghost stack where they meet, in the scroll port:
 * declared, so that nothing depends on which was put in last.
 */
export const PORT_Z = {
  ghost: 0,
  canvas: 1,
} as const;

/**
 * The grid's scrolling (`scrollGlide.ts`): its display, and the ghost of
 * what was on screen when its view last moved.
 */
interface Scroll {
  readonly view: ScrollView;
  /**
   * The screen's area, clipping what moves in it: the canvas and the ghost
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

/** One face of the font, and what was measured in it. */
interface Face {
  /** As the canvas takes it (`fontOf`). */
  readonly font: string;
  /** Characters' own advances, whichever font draws them (`advanceOf`). */
  readonly advances: Map<string, number>;
  /** Icons' design boxes (`iconBox`). */
  readonly icons: Map<string, GlyphBox>;
}

/**
 * How far, in CSS pixels, a character's advance may be from the font's for
 * it to be drawn in a run with others: nothing to see, over a whole row.
 */
const SAME_ADVANCE = 0.001;

/** Cells of one style in a row: columns `start` to `end` (end excluded). */
interface Run {
  readonly row: number;
  readonly start: number;
  readonly end: number;
  readonly hl: number;
}

export class GridPainter {
  /** The grid's canvas, from the first paint that has a grid. */
  private cells: GridCanvas | undefined;
  /** Its scrolling, while the display is anywhere but on the grid. */
  private scroll: Scroll | undefined;
  private font: FontSpec;
  private metrics: Metrics;
  private dpr: number;
  /** The grid face's cap height, an icon's size: measured once per font. */
  private capHeight: number | undefined;
  /** The row's icons, drawn after its text (`paintText`). */
  private readonly icons: {
    c: string;
    x: number;
    cells: number;
    attr: HlAttr | undefined;
    fg: number;
  }[] = [];
  /** The font's faces, upright and italic, regular and bold (`faceOf`). */
  private readonly faces = new Map<number, Face>();

  constructor(
    private readonly root: HTMLElement,
    /** What is drawn, read as it is at each paint. */
    private readonly view: GridView,
    font: FontSpec,
  ) {
    this.font = font;
    this.dpr = devicePixels(root);
    this.metrics = measureFont(font, this.dpr);
  }

  /**
   * The window moved to a screen of another density, or the region the grid
   * is in was zoomed (the Agent panes' zoom, CSS `zoom`): the cell is
   * measured again, for the canvas to be redrawn at it. Answers whether it had
   * changed.
   */
  syncDevicePixelRatio(): boolean {
    const dpr = devicePixels(this.root);
    if (dpr === this.dpr) return false;
    this.dpr = dpr;
    this.measure();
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
    this.measure();
    return true;
  }

  /** Another font, size or density: nothing measured before holds. */
  private measure(): void {
    this.metrics = measureFont(this.font, this.dpr);
    this.capHeight = undefined;
    this.faces.clear();
  }

  fontSpec(): FontSpec {
    return this.font;
  }

  /** Bring the canvas in line with the view; repaint what changed. */
  paint(changes: GridChanges): void {
    const { grid } = this.view.state;
    if (!grid) return;
    const cells = (this.cells ??= this.makeCanvas());
    const { canvas } = cells;
    // Made again only when its size changes: the grid's, or its pixels (a
    // font, a device pixel ratio). A repaint of everything (a font that
    // loaded) repaints its rows and keeps it — and keeps a scroll under way.
    const w = grid.width * this.metrics.width;
    const h = grid.height * this.metrics.height;
    const fresh = sized(canvas, w, h, this.dpr);
    if (fresh) {
      this.dropScroll();
    } else if (changes.scrolled !== 0) {
      this.scrolledBy(cells, changes.scrolled);
    }
    const rows =
      fresh || changes.whole
        ? Array.from({ length: grid.height }, (_, row) => row)
        : grid.dirty;
    for (const row of rows) this.paintRow(cells.ctx, grid, row);
    grid.dirty.clear();
    if (this.scroll) this.placeScroll(cells, this.scroll);
    else this.clipToScreen(canvas);
  }

  private makeCanvas(): GridCanvas {
    const canvas = document.createElement("canvas");
    canvas.className = "grid-canvas";
    canvas.style.zIndex = String(PORT_Z.canvas);
    const ctx = canvas.getContext("2d", { alpha: false });
    // Without one the grid is never drawn: said, not left blank.
    if (!ctx)
      throw new Error(
        "the terminal's canvas has no 2D context: the page cannot draw it",
      );
    this.root.append(canvas);
    return { canvas, ctx };
  }

  /**
   * The view moved by `rows`: before the canvas takes the new rows, what is
   * on screen now becomes the ghost (the canvas and the old ghost, as
   * displayed), and the display is measured from the new view.
   */
  private scrolledBy({ canvas }: GridCanvas, rows: number): void {
    // With reduced motion nothing glides: the display is at its rest at
    // once (a wheel's place in the history is still kept).
    if (reducedMotion() && this.scroll?.view.hold !== true) {
      this.dropScroll();
      return;
    }
    const scroll = (this.scroll ??= { view: newScrollView() });
    const { height: ch } = this.metrics;
    this.takeGhost(scroll, canvas);
    // Seen from the frame it lands in (the whole glide is drawn); one coming
    // while the last glides takes it on at its speed or faster (`glideOn`).
    shiftView(
      scroll.view,
      rows,
      ch,
      this.view.rows * ch,
      performance.now(),
      glideMs(),
    );
  }

  /** What the display shows now, drawn into the ghost (`scrolledBy`). */
  private takeGhost(scroll: Scroll, canvas: HTMLCanvasElement): void {
    const make = () => {
      const c = document.createElement("canvas");
      c.className = "grid-canvas grid-scroll-ghost";
      c.style.zIndex = String(PORT_Z.ghost);
      return c;
    };
    const old = scroll.view.ghost !== undefined ? scroll.ghost : undefined;
    const into = old ? (scroll.spare ?? make()) : (scroll.ghost ?? make());
    if (into.width !== canvas.width || into.height !== canvas.height) {
      into.width = canvas.width;
      into.height = canvas.height;
    }
    const ctx = into.getContext("2d");
    if (!ctx) return;
    const dpr = this.dpr;
    const off = Math.round(scroll.view.off * dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, into.width, into.height);
    if (old && scroll.view.ghost !== undefined) {
      ctx.drawImage(old, 0, Math.round(scroll.view.ghost * dpr) - off);
    }
    ctx.drawImage(canvas, 0, -off);
    if (into !== scroll.ghost) {
      if (scroll.ghost) {
        scroll.ghost.remove();
        scroll.spare = scroll.ghost;
      }
      scroll.ghost = into;
    }
  }

  /**
   * Off screen: the canvas gives back its pixels (a canvas of no size holds
   * no backing store) and a glide ends. The canvas stays where it is, and
   * the next `paint` sizes and paints it whole, from the state the owner
   * kept.
   */
  release(): void {
    this.dropScroll();
    if (!this.cells) return;
    this.cells.canvas.width = 0;
    this.cells.canvas.height = 0;
  }

  /** Forget the scrolling: the canvas shows the grid as it is. */
  private dropScroll(): void {
    const { scroll, cells } = this;
    this.scroll = undefined;
    if (!scroll?.port || !cells) return;
    const { canvas } = cells;
    scroll.port.before(canvas);
    canvas.style.transform = "";
    this.clipToScreen(canvas);
    scroll.port.remove();
  }

  /**
   * The grid is taller than the screen (`GridView.below`): it is cut there
   * while the display is on it. Only a moved display, in its port, shows the
   * rows under it.
   */
  private clipToScreen(canvas: HTMLCanvasElement): void {
    const { state, rows } = this.view;
    const extra =
      Math.max(0, (state.grid?.height ?? rows) - rows) * this.metrics.height;
    const clip = extra > 0 ? `inset(0px 0px ${String(extra)}px 0px)` : "";
    if (canvas.style.clipPath !== clip) canvas.style.clipPath = clip;
  }

  /**
   * The canvas and the ghost where the display is: moved by `off`, clipped
   * to the screen.
   */
  private placeScroll({ canvas }: GridCanvas, scroll: Scroll): void {
    const { view, ghost } = scroll;
    if (!isActive(view)) {
      this.dropScroll();
      return;
    }
    const { height: ch } = this.metrics;
    // On whole device pixels, as every frame after it is (`stepGlide`): the
    // frame a shift lands in is placed from the glide as it is, between.
    const snap = (v: number) => Math.round(v * this.dpr) / this.dpr;
    const range = drawnRange(view, this.view.below * ch);
    const off = snap(Math.min(range.hi, Math.max(range.lo, view.off)));
    let { port } = scroll;
    if (!port) {
      port = scroll.port = document.createElement("div");
      port.className = "grid-scroll-port";
      canvas.before(port);
      port.append(canvas);
    }
    port.style.width = canvas.style.width;
    port.style.height = `${String(this.view.rows * ch)}px`;
    canvas.style.clipPath = "";
    canvas.style.transform = off === 0 ? "" : `translateY(${String(-off)}px)`;
    if (!ghost) return;
    if (ghost.parentElement !== port) port.append(ghost);
    if (view.ghost === undefined) {
      ghost.style.display = "none";
      return;
    }
    ghost.style.display = "";
    ghost.style.width = canvas.style.width;
    ghost.style.height = canvas.style.height;
    ghost.style.transform = `translateY(${String(snap(view.ghost) - off)}px)`;
  }

  /** Whether the display is moving on its own (a glide). */
  get scrolling(): boolean {
    return this.scroll !== undefined && isGliding(this.scroll.view);
  }

  /** Where the display goes to rest, in pixels from the grid as it is. */
  get scrollRest(): number {
    return this.scroll?.view.rest ?? 0;
  }

  /** How far the display is from the grid, in pixels. */
  get scrollOffset(): number {
    return this.scroll?.view.off ?? 0;
  }

  /**
   * The display to rest `rest` pixels from the grid as it is: a place in the
   * history, kept as the view moves (`scrollGlide.ts`'s `aim`). `follow`:
   * there at once (a trackpad); else it glides there (a notch), at once with
   * reduced motion. Drawn by the next `scrollFrame`.
   */
  aimScroll(rest: number, follow: boolean): void {
    if (!this.scroll && rest === 0) return;
    const { view } = (this.scroll ??= { view: newScrollView() });
    aim(view, rest, follow, performance.now(), glideMs());
  }

  /** The display to rest on the grid's first row, wherever its view goes (a key's scroll). */
  scrollToRow(): void {
    if (!this.scroll) return;
    toRow(this.scroll.view, performance.now(), glideMs());
  }

  /** One frame of the scrolling: the display moved. Answers whether it is still moving. */
  scrollFrame(): boolean {
    const { scroll, cells } = this;
    if (!scroll || !cells) return false;
    stepGlide(
      scroll.view,
      performance.now(),
      this.dpr,
      this.view.below * this.metrics.height,
    );
    this.placeScroll(cells, scroll);
    return isGliding(scroll.view);
  }

  /**
   * The cursor's ink (`cursorInk.ts`): `span`'s cells drawn as
   * their rows draw them (`paintRun`: each cell's face, the grid's
   * baseline and cell, box drawing and icons as shapes) in the cursor's
   * colours — `fg` for the text on a ground of `bg` — so each character
   * sits on exactly the pixels it has in the grid. The owner places the
   * canvas on those cells and cuts it by the cursor's shape; nothing of the
   * text is drawn in the cursor itself.
   */
  paintCursorInk(
    canvas: HTMLCanvasElement,
    span: CellSpan,
    fg: number,
    bg: number,
  ): void {
    const { width: cw, height: ch } = this.metrics;
    const { grid } = this.view.state;
    const cols = Math.max(1, span.col1 - span.col0);
    const ctx = grounded(canvas, cols * cw, ch, this.dpr, bg);
    if (ctx === undefined || grid === undefined) return;
    ctx.translate(-span.col0 * cw, 0);
    this.paintText(ctx, grid, this.runsOf(grid, span), 0, fg);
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
    const ctx = grounded(canvas, w, ch, this.dpr, bg);
    if (ctx === undefined) return;
    ctx.fillStyle = cssColor(fg);
    const face = this.faceOf(undefined);
    ctx.font = face.font;
    ctx.textBaseline = "alphabetic";
    ctx.letterSpacing = "0px";
    for (const c of layout.chars) {
      this.paintCellText(ctx, face, c.ch, c.col * cw, baseline, c.cells);
    }
    ctx.strokeStyle = cssColor(fg);
    for (const stroke of strokesFor(
      "underline",
      0,
      layout.cells * cw,
      0,
      ch,
      baseline,
      this.font.size,
      this.dpr,
    ))
      this.paintStroke(ctx, stroke);
    ctx.fillRect(layout.cells * cw, 0, 2, ch);
  }

  private paintRow(
    ctx: CanvasRenderingContext2D,
    grid: Grid,
    row: number,
  ): void {
    const { width: cw, height: ch } = this.metrics;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const y = row * ch;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, y, grid.width * cw, ch);
    ctx.clip();
    ctx.clearRect(0, y, grid.width * cw, ch);
    const runs = this.runsOf(grid, { row, col0: 0, col1: grid.width });
    // Every ground first, then the shapes over them, then the text: no
    // run's ground covers the text of the run before it.
    for (const run of runs) this.paintGround(ctx, run, y);
    this.paintText(ctx, grid, runs, y);
    ctx.restore();
  }

  /** `span`'s cells in runs of one style. */
  private runsOf(grid: Grid, { row, col0, col1 }: CellSpan): Run[] {
    const base = row * grid.width;
    const runs: Run[] = [];
    let start = col0;
    while (start < col1) {
      const hl = grid.hls[base + start];
      let end = start + 1;
      while (end < col1 && grid.hls[base + end] === hl) end += 1;
      runs.push({ row, start, end, hl });
      start = end;
    }
    return runs;
  }

  /**
   * A row's text over its grounds, its top at `y`: in each run's colours, or
   * in `ink` (the cursor's).
   */
  private paintText(
    ctx: CanvasRenderingContext2D,
    grid: Grid,
    runs: readonly Run[],
    y: number,
    ink?: number,
  ): void {
    this.icons.length = 0;
    for (const run of runs) this.paintRun(ctx, grid, run, y, ink);
    // After the whole row: an icon may reach into the blank cell after it,
    // which a later run is.
    for (const icon of this.icons) {
      ctx.fillStyle = cssColor(icon.fg);
      this.paintIcon(ctx, icon.c, icon.x, y, icon.cells, icon.attr);
    }
    this.icons.length = 0;
  }

  /** Rectangles and paths from `glyphShapes`, in the foreground. */
  private paintShapes(
    ctx: CanvasRenderingContext2D,
    shapes: readonly GlyphShape[],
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
    const { font, icons } = this.faceOf(attr);
    ctx.font = font;
    ctx.letterSpacing = "0px";
    let box = icons.get(c);
    if (!box) {
      box = iconBox(ctx.measureText(c), this.font.size);
      icons.set(c, box);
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
   * `most`: condensed to that width.
   */
  private ink(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    scale = 1,
    most?: number,
  ): void {
    ctx.fillText(text, x, y, most);
    const width = thickenWidth(this.font.thicken, this.dpr);
    if (width === 0) return;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = width / scale;
    ctx.lineJoin = "round";
    ctx.strokeText(text, x, y, most);
    ctx.lineJoin = "miter";
  }

  /** `capHeight`, measured the first time an icon asks. */
  private capHeightOf(ctx: CanvasRenderingContext2D): number {
    if (this.capHeight === undefined) {
      ctx.font = this.faceOf(undefined).font;
      this.capHeight = ctx.measureText("H").actualBoundingBoxAscent;
    }
    return this.capHeight;
  }

  /** A run's background. */
  private paintGround(
    ctx: CanvasRenderingContext2D,
    run: Run,
    y: number,
  ): void {
    const { width: cw, height: ch } = this.metrics;
    const { state } = this.view;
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

  /** The face a style's text is in. */
  private faceOf(attr: HlAttr | undefined): Face {
    const key = (attr?.italic === true ? 1 : 0) + (attr?.bold === true ? 2 : 0);
    let face = this.faces.get(key);
    if (!face) {
      const font = fontOf(this.font, attr);
      face = { font, advances: new Map(), icons: new Map() };
      this.faces.set(key, face);
    }
    return face;
  }

  /**
   * How wide `text` is in `face`, the context's font, by whichever font has
   * the character.
   */
  private advanceOf(
    ctx: CanvasRenderingContext2D,
    face: Face,
    text: string,
  ): number {
    let advance = face.advances.get(text);
    if (advance === undefined) {
      const spacing = ctx.letterSpacing;
      ctx.letterSpacing = "0px";
      advance = ctx.measureText(text).width;
      ctx.letterSpacing = spacing;
      face.advances.set(text, advance);
    }
    return advance;
  }

  /**
   * A character in its own cells: a wide one centred on its two by its
   * advance, preserving the font's side bearings, and one wider than it may
   * be (`most`) condensed to that.
   */
  private paintCellText(
    ctx: CanvasRenderingContext2D,
    face: Face,
    text: string,
    x: number,
    baseline: number,
    cells: number,
    most = cells * this.metrics.width,
  ): void {
    const advance = this.advanceOf(ctx, face, text);
    if (cells === 2) x += Math.max(0, most - advance) / 2;
    this.ink(ctx, text, x, baseline, 1, advance > most ? most : undefined);
  }

  /** A run's text, glyphs and lines, over the grounds. */
  private paintRun(
    ctx: CanvasRenderingContext2D,
    grid: Grid,
    { row, start, end, hl }: Run,
    y: number,
    ink: number | undefined,
  ): void {
    const { width: cw, height: ch, baseline, advance } = this.metrics;
    const { chars, hls, width: rowWidth } = grid;
    const { state } = this.view;
    const base = row * rowWidth;
    const attr = state.hl.get(hl);
    const colors = resolveColors(attr, state.defaults);
    const { bg, sp } = colors;
    const fg = ink ?? colors.fg;
    const x0 = start * cw;
    const x1 = end * cw;
    ctx.fillStyle = cssColor(fg);
    const face = this.faceOf(attr);
    ctx.font = face.font;
    ctx.textBaseline = "alphabetic";
    // A run is one string; the gap between the font's advance and the
    // cell's (whole device pixels) is spread between its letters, so every
    // glyph still starts on its cell.
    ctx.letterSpacing = `${String(cw - this.metrics.advance)}px`;
    // A symbol followed by a blank cell of the same background gets both
    // cells, as Ghostty, kitty and WezTerm give it: prompts and TUIs put a
    // space after their icons, and one squeezed into one cell is half the
    // size its font draws it.
    const roomAt = (col: number, cells: number): number => {
      const next = base + col + 1;
      const roomy =
        cells === 1 &&
        col + 1 < rowWidth &&
        chars[next] === " " &&
        resolveColors(state.hl.get(hls[next]), state.defaults).bg === bg;
      return roomy ? 2 : cells;
    };
    let text = "";
    let textStart = start;
    const flush = () => {
      if (text.trim().length > 0)
        this.ink(ctx, text, textStart * cw, y + baseline);
      text = "";
    };
    for (let col = start; col < end; col += 1) {
      const c = chars[base + col] ?? " ";
      if (isTail(grid, col, row)) continue;
      const wide = isWide(grid, col, row);
      const kind = glyphKind(c);
      const simple =
        kind === undefined &&
        c.length === 1 &&
        c.charCodeAt(0) < 0x2e80 &&
        !wide &&
        Math.abs(this.advanceOf(ctx, face, c) - advance) < SAME_ADVANCE;
      if (simple) {
        if (text.length === 0) textStart = col;
        text += c;
      } else {
        flush();
        const cells = wide ? 2 : 1;
        const shapes =
          kind === undefined
            ? undefined
            : glyphShapes(
                c,
                { x: col * cw, y, w: cells * cw, h: ch },
                this.dpr,
                this.font.size,
              );
        if (shapes !== undefined) {
          this.paintShapes(ctx, shapes, fg);
        } else if (kind === "icon") {
          this.icons.push({
            c,
            x: col * cw,
            cells: roomAt(col, cells),
            attr,
            fg,
          });
        } else if (c.trim().length > 0) {
          ctx.letterSpacing = "0px";
          this.paintCellText(
            ctx,
            face,
            c,
            col * cw,
            y + baseline,
            cells,
            wide ? undefined : symbolRoom(roomAt(col, cells), cw),
          );
          ctx.letterSpacing = `${String(cw - this.metrics.advance)}px`;
        }
        textStart = col + 1;
      }
    }
    flush();
    ctx.letterSpacing = "0px";
    if (attr !== undefined) {
      for (const kind of strokeKinds(attr)) {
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
