/**
 * The terminal's history under the wheel (docs/terminal-mode.md, "The
 * wheel"): where the view is in it, the pixels the wheel moved it by, the
 * lines asked of the view for them and not painted yet, and the frames that
 * carry the display to its rest (`wheelPixels.ts`, `scrollGlide.ts`).
 *
 * The view itself is the pty host's (`PtyView`): it is asked to move by
 * whole rows, and says with each frame where it is.
 */

import { pageKeyTrace } from "../../keyTrace";
import type { GridPainter } from "../../grid/painter";
import {
  wheelAim,
  WheelKind,
  wheelPixels,
  WheelsOwed,
} from "../../grid/wheelPixels";
import type { ControlToPage, VtFrame } from "../../../ipc/terminalControl";
import { keepView, takeView } from "../../window/keptViews";
import type { ViewPort } from "./viewPort";

/** The drawn grid the history is scrolled in (`TerminalDisplay`). */
export interface ScrolledGrid {
  readonly painter: GridPainter;
  /** Paint the frames that came and wait for theirs. */
  readonly paintWaiting: () => void;
  /** The display moved over the grid: what stands on its text follows it. */
  readonly followDisplay: () => void;
}

export class HistoryScroll {
  readonly #surfaceKey: string;
  readonly #grid: ScrolledGrid;
  readonly #port: ViewPort;
  /** The wheel's lines asked of the view, not yet painted (`wheelPixels.ts`). */
  readonly #owed = new WheelsOwed();
  /** Wheels the frames received took, painted with them (`VtFrame.wheels`). */
  #unpaintedWheels = 0;
  #viewTop = 0;
  /** Rows of the history under the screen (`VtFrame.back`): 0 at the bottom. */
  #viewBack = 0;
  /**
   * Where this surface's view was scrolled back to when its region last
   * went (`keptViews.ts`): its first row among the engine's, put back once
   * the new view's first frame says where it is.
   */
  #backTo: number | undefined;
  // The wheel over the view's own history, in pixels (`wheelPixels.ts`):
  // a trackpad followed to the pixel, a notch gliding at least a row,
  // each resting where it ends. The pixels of a frame's events are put
  // together and taken in the frame (`requestTick`).
  #wheelPx = 0;
  #wheelNotched = false;
  /** A trackpad's movement or a wheel's, by its first event (`WheelKind`). */
  readonly #wheelKind = new WheelKind();
  #tickRequested = false;
  #disposed = false;

  constructor(surfaceKey: string, grid: ScrolledGrid, port: ViewPort) {
    this.#surfaceKey = surfaceKey;
    this.#grid = grid;
    this.#port = port;
    this.#backTo = takeView<number>(`terminal:${surfaceKey}`);
  }

  /**
   * The screen's first row among the engine's (`VtFrame.top`): a screen
   * row plus this is the engine's.
   */
  get viewTop(): number {
    return this.#viewTop;
  }

  /** Rows of the history under the screen: 0 at the bottom. */
  get viewBack(): number {
    return this.#viewBack;
  }

  /** A new view is being attached: it owes no wheel of the last. */
  newView(): void {
    this.#owed.reset();
    this.#unpaintedWheels = 0;
    this.toRow();
  }

  /** The display lands on a row: the screen's first, not between two. */
  toRow(): void {
    this.#grid.painter.scrollToRow();
  }

  /**
   * A key, text or a paste brings the view down to where the program writes
   * (`PtyView`): the display lands on that row, not between two.
   */
  typed(): void {
    if (this.#viewBack > 0 || this.#grid.painter.scrollRest !== 0) {
      this.toRow();
      this.requestTick();
    }
  }

  /**
   * The view's history moved by `lines` (`wheel`), counted until a painted
   * frame says it took them (`WheelsOwed`, `VtFrame.wheels`).
   */
  sendWheel(lines: number): void {
    if (!this.#port.attached() || lines === 0) return;
    this.#owed.ask(lines);
    this.#port.send({ kind: "wheel", lines });
  }

  /** A frame came: the wheels it took are painted with it. */
  received(frame: VtFrame): void {
    this.#unpaintedWheels += frame.wheels ?? 0;
  }

  /** The frames received are painted. */
  painted(): void {
    this.#owed.took(this.#unpaintedWheels);
    this.#unpaintedWheels = 0;
    // At the bottom nothing is under the screen to rest on.
    if (this.#viewBack === 0 && this.#grid.painter.scrollRest > 0) {
      this.toRow();
      this.requestTick();
    }
  }

  /**
   * After a message: where the view is now, as its frame says it. Answers
   * whether the view moved.
   */
  after(message: ControlToPage): boolean {
    const top = message.kind === "pane" ? message.frame.top : undefined;
    const moved = top !== undefined && top !== this.#viewTop;
    if (top !== undefined) this.#viewTop = top;
    if (message.kind === "pane" && message.frame.back !== undefined)
      this.#viewBack = message.frame.back;
    // The view scrolled back when its region went: put back on the same
    // row of the history, the output since then under it.
    if (top !== undefined && this.#backTo !== undefined) {
      const lines = this.#backTo - top;
      this.#backTo = undefined;
      if (lines !== 0) this.sendWheel(lines);
    }
    return moved;
  }

  /** The grid's glide, a frame at a time until it rests. */
  requestTick(): void {
    if (this.#tickRequested) return;
    this.#tickRequested = true;
    requestAnimationFrame(() => {
      this.#tickRequested = false;
      if (this.#disposed) return;
      this.#applyWheel();
      const moving = this.#grid.painter.scrollFrame();
      this.#grid.followDisplay();
      if (moving) this.requestTick();
    });
  }

  /** The wheel turned over the history of a screen of `rows` rows. */
  wheel(event: WheelEvent, rows: number): void {
    const delta = {
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      // Chromium's notch count (`WheelDelta`).
      wheelDeltaY: (event as { wheelDeltaY?: number }).wheelDeltaY,
    };
    const notch = this.#wheelKind.notch(delta, event.timeStamp);
    // The wheel is in the window's pixels, the grid's rests in its own.
    const { painter } = this.#grid;
    const zoom = painter.zoom();
    this.#wheelPx +=
      wheelPixels(
        delta,
        notch,
        painter.cell().height * zoom,
        Math.max(1, rows),
      ) / zoom;
    if (notch) this.#wheelNotched = true;
    this.requestTick();
  }

  #applyWheel(): void {
    if (this.#wheelPx === 0) return;
    const px = this.#wheelPx;
    const follow = !this.#wheelNotched;
    this.#wheelPx = 0;
    this.#wheelNotched = false;
    // Measured from the grid as painted: frames that came are painted
    // first, so the rows, the rest and what is owed agree.
    this.#grid.paintWaiting();
    const { painter } = this.#grid;
    const aimed = wheelAim(
      painter.scrollRest,
      px,
      { top: this.#viewTop, back: this.#viewBack },
      this.#owed.owed,
      painter.cell().height,
    );
    if (aimed.lines !== 0) {
      pageKeyTrace.add("page", `wheel ${String(aimed.lines)} lines sent`);
      this.sendWheel(aimed.lines);
    }
    painter.aimScroll(aimed.rest, follow);
  }

  /**
   * The surface goes. Scrolled back: where, for the region made again (its
   * Workspace's pages discarded, `main/shell/livePages.ts`).
   */
  dispose(): void {
    this.#disposed = true;
    keepView(
      `terminal:${this.#surfaceKey}`,
      this.#backTo ?? (this.#viewBack > 0 ? this.#viewTop : undefined),
    );
  }
}
