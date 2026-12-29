/**
 * What a terminal surface draws: the view's frames as cells (the grid
 * painter, `grid/painter.ts`), the cursor and an IME's preedit on them, at
 * the size and density the surface has. And what is where on it: the cell
 * under the pointer, the rows a selection or a link is read from.
 *
 * Every change waits for the next animation frame and is painted in it with
 * the others that came (`schedule`); a frame painted is acknowledged to the
 * pty host (`FrameAcks`). Where the display is in the history is
 * `historyScroll.ts`'s.
 */

import { screenDensity } from "../../cssZoom";
import { defaultsOf } from "./terminalView";
import type { Size } from "../../../model/geometry";
import { failureText } from "../../../model/failure";
import { startupMark } from "../../startupMarks";
import { pageKeyTrace } from "../../keyTrace";
import {
  GridPainter,
  cssColor,
  fontOf,
  type FontSpec,
  movedUp,
} from "../../grid/painter";
import { cellFontOf } from "../../grid/cellFont";
import { NO_CHANGES, type GridChanges } from "../../grid/state";
import { inkSpan, isWide } from "../../grid/cursorInk";
import { MAX_CELLS, type TerminalSize, cellsHeld } from "../../../ipc/terminal";
import type { ControlToPage } from "../../../ipc/terminalControl";
import type { TerminalSurfaceProps } from "../TerminalSurface";
import type { TerminalColors } from "./colors";
import type { TerminalElements } from "./elements";
import { FrameAcks } from "./frameAcks";
import { GridFit } from "./gridFit";
import { HistoryScroll } from "./historyScroll";
import { TerminalPreedit } from "./preedit";
import { cellIn } from "../../../model/terminalSelection";
import { gridRows, type Cell, type Rows } from "./selection";
import {
  applyView,
  newTerminalView,
  setMarks,
  type ViewMarks,
  type TerminalView,
} from "./terminalView";
import type { ViewPort } from "./viewPort";
import type { TerminalSays } from "./terminalController";

/** What the component was last given, read as it is when it is needed. */
export interface LiveProps {
  readonly current: {
    readonly hidden: boolean;
    /** Its machine does not answer (`TerminalSurfaceProps.silent`). */
    readonly silent: boolean;
    readonly appearance: TerminalSurfaceProps["appearance"];
    readonly colors: TerminalColors;
    /** Its pane's items of the right-click menu (`TerminalSurfaceProps.menu`). */
    readonly menu?: TerminalSurfaceProps["menu"] | undefined;
  };
}

/** Every row painted again. */
const WHOLE: GridChanges = { whole: true, scrolled: 0 };

/** `cellsHeld`, within what a terminal may have. */
const cellsIn = (room: number): number => Math.min(MAX_CELLS, cellsHeld(room));

export class TerminalDisplay {
  readonly view: TerminalView;
  /** The view's history under the wheel. */
  readonly scroll: HistoryScroll;
  /**
   * An IME's preedit and the textarea: at the cursor the terminal will
   * have once the commits before it are echoed (`preedit.ts`).
   */
  readonly preedit: TerminalPreedit;
  readonly #elements: TerminalElements;
  readonly #live: LiveProps;
  readonly #port: ViewPort;
  readonly #setDrawFailure: TerminalSays["setDrawFailure"];
  readonly #painter: GridPainter;
  readonly #gridFit: GridFit<TerminalSize>;
  readonly #observer: ResizeObserver;
  readonly #acks = new FrameAcks();
  #pendingChanges: GridChanges[] = [];
  #frameRequested = false;
  /** The last frame threw: what it said is shown (`drawFailure`). */
  #drawFailed = false;
  #stopDensity = () => {};
  #disposed = false;

  constructor(
    surfaceKey: string,
    elements: TerminalElements,
    live: LiveProps,
    port: ViewPort,
    setDrawFailure: TerminalSays["setDrawFailure"],
  ) {
    this.#elements = elements;
    this.#live = live;
    this.#port = port;
    this.#setDrawFailure = setDrawFailure;
    // The cell is the terminal font's (`cellFont.ts`).
    const view = newTerminalView(live.current.colors);
    this.view = view;
    const { appearance } = live.current;
    const painter = new GridPainter(
      elements.grids,
      view,
      cellFontOf(appearance),
    );
    this.#painter = painter;
    this.scroll = new HistoryScroll(
      surfaceKey,
      {
        painter,
        paintWaiting: () => {
          if (this.#pendingChanges.length > 0) this.#paint();
        },
        followDisplay: () => {
          this.#followDisplay();
        },
      },
      port,
    );
    this.preedit = new TerminalPreedit({
      input: elements.input,
      canvas: elements.preedit,
      cell: () => this.cell(),
      paint: (canvas, layout) => {
        painter.paintPreedit(
          canvas,
          layout,
          view.state.defaults.foreground,
          view.state.defaults.background,
        );
      },
      send: (text) => port.send({ kind: "text", text }),
      font: () => fontOf(painter.fontSpec()),
      now: () => performance.now(),
      later: (run, ms) => {
        window.setTimeout(() => {
          if (!this.#disposed) run();
        }, ms);
      },
    });
    this.#gridFit = new GridFit(
      () => this.#measure(),
      () => port.attached() && !live.current.hidden,
      ({ cols, rows }) => port.send({ kind: "resize", cols, rows }),
    );
    this.#observer = new ResizeObserver(() => {
      this.#refit();
    });
    this.#observer.observe(elements.host);
    this.#watchDensity();
  }

  // ---- the size -----------------------------------------------------------

  cell(): Size {
    return this.#painter.cell();
  }

  /** The cell in the window's pixels, as boxes and the pointer are (`cssZoom`). */
  windowCell(): Size {
    const { width, height } = this.cell();
    const zoom = this.#painter.zoom();
    return { width: width * zoom, height: height * zoom };
  }

  #measure(): TerminalSize {
    const rect = this.#elements.host.getBoundingClientRect();
    const { width, height } = this.windowCell();
    return {
      cols: cellsIn(rect.width / width),
      rows: cellsIn(rect.height / height),
      pixelWidth: Math.round(rect.width),
      pixelHeight: Math.round(rect.height),
    };
  }

  /**
   * A new view is being attached: it numbers its frames from 1
   * (`FrameAcks`), and owes no wheel of the last.
   */
  newView(): void {
    this.#acks.reset();
    this.scroll.newView();
  }

  /** The size a view is attached at, which tells it the size. */
  attaching(): TerminalSize {
    return this.#gridFit.attaching();
  }

  /** The view is attached. */
  attached(): void {
    // Frames it sent and this page drew while its answer was on the way.
    this.#ackDrawn();
    // And the size, if it changed meanwhile (`gridFit.ts`).
    this.#gridFit.fit();
  }

  /**
   * A density that moved — another screen, or the Agent panes' zoom, CSS
   * `zoom` on their region and so part of their device pixels
   * (`model/terminalZoom.ts`): the cell measured again on the new device
   * pixels, the cells drawn again in it. Asked before every fit as well
   * as on the change, so a fit never counts cells of the old density.
   */
  #syncDensity(): void {
    if (!this.#painter.syncDevicePixelRatio()) return;
    this.schedule(WHOLE);
  }

  #watchDensity(): void {
    const query = matchMedia(`(resolution: ${String(screenDensity())}dppx)`);
    const changed = () => {
      if (this.#disposed) return;
      this.#syncDensity();
      this.#refit();
      this.#watchDensity();
    };
    query.addEventListener("change", changed, { once: true });
    this.#stopDensity = () => {
      query.removeEventListener("change", changed);
    };
  }

  #refit(): void {
    if (this.#live.current.hidden) return;
    this.#syncDensity();
    this.#gridFit.fit();
  }

  // ---- the frames ---------------------------------------------------------

  /** A frame of the view's came. */
  received(message: Extract<ControlToPage, { kind: "pane" }>): void {
    this.#acks.received(message.seq);
    this.scroll.received(message.frame);
    // A scroll's way back from the view, for `debug keys`: the wheel's
    // round trip is read off the rings' times.
    if (message.frame.scrolled !== undefined)
      pageKeyTrace.add(
        "page",
        `frame ${String(message.seq)} scrolled ${String(message.frame.scrolled)} received`,
      );
  }

  /** The view's news, drawn in the next frame. */
  apply(message: ControlToPage): void {
    this.schedule(applyView(this.view, message));
  }

  /** What DevHub draws over the cells of its own (`marks.ts`). */
  mark(marks: ViewMarks): void {
    setMarks(this.view, marks);
    this.schedule(NO_CHANGES);
  }

  schedule(changes: GridChanges): void {
    this.#pendingChanges.push(changes);
    if (this.#frameRequested) return;
    this.#frameRequested = true;
    requestAnimationFrame(() => {
      const scrolled = this.#pendingChanges.some(
        (changes) => changes.scrolled !== 0,
      );
      this.#paint();
      if (scrolled) pageKeyTrace.add("page", "scrolled frame painted");
      // A scroll's frame is stepped once more at least: a display that
      // follows lets its snapshot go there (`scrollGlide.ts`, `step`).
      if (scrolled || this.#painter.scrolling) this.scroll.requestTick();
    });
  }

  /** The frames drawn, acknowledged to the pty host (`FrameAcks`). */
  #ackDrawn(): void {
    const seq = this.#acks.drawn(this.#port.attached());
    if (seq !== undefined) this.#port.send({ kind: "ack", seq });
  }

  /**
   * A frame: drawn, then acknowledged, however the drawing ended. A frame
   * that throws is not drawn, but the next one can be; left unacknowledged,
   * there would be none.
   */
  #paint(): void {
    this.#frameRequested = false;
    if (this.#disposed) return;
    try {
      this.#drawFrame();
      if (this.#drawFailed) {
        this.#drawFailed = false;
        this.#setDrawFailure(undefined);
      }
    } catch (failure: unknown) {
      // Said over the terminal, not left a blank one; and thrown on, to
      // the console.
      this.#drawFailed = true;
      this.#setDrawFailure(failureText(failure));
      throw failure;
    } finally {
      this.#ackDrawn();
    }
  }

  #drawFrame(): void {
    const { view } = this;
    const changes = this.#pendingChanges;
    this.#pendingChanges = [];
    // Off screen nothing is drawn: the view keeps the state, and coming
    // on screen paints it whole (`show`).
    if (changes.length === 0 || this.#live.current.hidden) return;
    const { width, height } = this.cell();
    this.#painter.paint({
      whole: changes.some((c) => c.whole),
      scrolled: changes.reduce((rows, c) => rows + c.scrolled, 0),
    });
    this.scroll.painted();
    if (view.state.grid !== undefined) startupMark(`terminal:first-paint`);
    const { host } = this.#elements;
    host.style.setProperty("--control-cell", `${String(width)}px`);
    host.style.setProperty("--control-row", `${String(height)}px`);
    this.#drawCursor(width, height);
    if (this.preedit.ime.preedit !== "") this.preedit.place();
  }

  #drawCursor(width: number, height: number): void {
    const { view } = this;
    const { cursor, ink, inkCanvas } = this.#elements;
    const at = view.cursor;
    if (at === undefined || !at.visible) {
      cursor.style.display = "none";
      return;
    }
    cursor.style.display = "";
    cursor.dataset.shape = String(at.shape);
    const { grid } = view.state;
    const wide = grid !== undefined && isWide(grid, at.x, at.y);
    // The program's colour (OSC 12) or the theme's; the character in a
    // block in the theme's `cursor_text`.
    const { cursor: themeCursor, cursorText } = this.#live.current.colors;
    const color = at.color ?? themeCursor;
    cursor.style.setProperty("--control-cursor", cssColor(color));
    cursor.style.left = `${String(at.x * width)}px`;
    cursor.style.top = `${String(at.y * height)}px`;
    cursor.style.width = `${String(width * (wide ? 2 : 1))}px`;
    cursor.style.height = `${String(height)}px`;
    if (at.shape === 1 && grid !== undefined) {
      const span = inkSpan(grid, at.x, at.y);
      if (span) {
        this.#painter.paintCursorInk(inkCanvas, span, cursorText, color);
        // The ink's element is on the grid's first cell, its canvas on the
        // span's.
        inkCanvas.style.left = `${String(span.col0 * width)}px`;
        inkCanvas.style.top = `${String(span.row * height)}px`;
        ink.style.left = `${String(-at.x * width)}px`;
        ink.style.top = `${String(-at.y * height)}px`;
      }
      inkCanvas.style.display = span ? "" : "none";
    }
    this.#followDisplay();
    // The textarea, and a preedit, on it: or past the commits it has
    // not drawn yet (`preedit.ts`).
    this.preedit.cursorSeen({
      x: at.x,
      y: at.y,
      cols: view.cols,
      rows: view.rows,
    });
  }

  /**
   * The cursor and a preedit on their text while the grid's display is
   * moved from it (a glide, a rest between rows): moved as the canvas is.
   */
  #followDisplay(): void {
    const { cursor, preedit } = this.#elements;
    const off = this.#painter.scrollOffset;
    const t = movedUp(off);
    if (cursor.style.transform !== t) cursor.style.transform = t;
    if (preedit.style.transform !== t) preedit.style.transform = t;
  }

  /** Off screen it holds no pixels (`GridPainter.release`). */
  hide(): void {
    const { inkCanvas } = this.#elements;
    this.#painter.release();
    inkCanvas.width = 0;
    inkCanvas.height = 0;
  }

  /**
   * Painted whole in the frame that shows it, from the view this page
   * kept; what changed while it was hidden comes after, from the pty
   * host.
   */
  show(): void {
    this.#pendingChanges.push(WHOLE);
    this.#paint();
    this.#refit();
  }

  /**
   * A theme, or the first colours: painted in the frame that changes the
   * rest of the window. What the terminal names by the palette comes after,
   * from the pty host.
   */
  colors(c: TerminalColors): void {
    const { view } = this;
    view.colors = c;
    view.state.defaults = defaultsOf(c);
    this.#pendingChanges.push(WHOLE);
    this.#paint();
  }

  /** An edited setting or a zoom: the cells again at the new size. */
  font(spec: FontSpec): void {
    if (!this.#painter.setFont(spec)) return;
    this.schedule(WHOLE);
    this.#refit();
  }

  // ---- what is where ------------------------------------------------------

  /**
   * The cell under the pointer, not clamped: past an edge is outside. In
   * the grid's rows where its display is (`scrollOffset`: resting between
   * rows, the row under the screen shows at its foot).
   */
  cellAt(event: MouseEvent): Cell {
    const rect = this.#elements.grids.getBoundingClientRect();
    const { width, height } = this.windowCell();
    return {
      x: Math.floor((event.clientX - rect.left) / width),
      y: Math.floor(
        (event.clientY - rect.top + this.#windowScrollOffset()) / height,
      ),
    };
  }

  #windowScrollOffset(): number {
    return this.#painter.scrollOffset * this.#painter.zoom();
  }

  /** Where the cells from `start` to `end`, both whole, are in the window. */
  rectOf(start: Cell, end: Cell): DOMRect {
    const rect = this.#elements.grids.getBoundingClientRect();
    const { width, height } = this.windowCell();
    const off = this.#windowScrollOffset();
    return new DOMRect(
      rect.left + start.x * width,
      rect.top + start.y * height - off,
      (end.x - start.x + 1) * width,
      (end.y - start.y + 1) * height,
    );
  }

  /** The grid's rows the display shows, from its first: the screen's, and one under it while it rests between rows. */
  #shownRows(): number {
    const { view } = this;
    const off = this.#painter.scrollOffset;
    const below = off > 0 ? Math.ceil(off / this.cell().height) : 0;
    return view.rows + Math.min(view.below, below);
  }

  inside(at: Cell): boolean {
    return (
      at.x >= 0 &&
      at.y >= 0 &&
      at.x < this.view.cols &&
      at.y < this.#shownRows()
    );
  }

  clamped(at: Cell): Cell {
    return cellIn(at, { width: this.view.cols, height: this.#shownRows() });
  }

  /** The grid's rows: the screen's and those under it the engine drew (`VtFrame.below`). */
  rows(): Rows | undefined {
    const { view } = this;
    const { grid } = view.state;
    if (grid === undefined) return undefined;
    const r = gridRows(grid, view.wrapped);
    return { ...r, height: Math.min(r.height, view.rows + view.below) };
  }

  /** The screen's rows alone: the scrollback mode's. */
  screen(): Rows | undefined {
    const r = this.rows();
    return r === undefined
      ? undefined
      : { ...r, height: Math.min(r.height, this.view.rows) };
  }

  dispose(): void {
    this.#disposed = true;
    this.scroll.dispose();
    this.#observer.disconnect();
    this.#stopDensity();
  }
}
