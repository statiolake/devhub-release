/**
 * The mouse over a terminal's cells (docs/terminal-mode.md, "The mouse"):
 * a program that asked for it gets its presses, moves, releases and wheel
 * (`MouseInput`, which the view writes as it asked); else it selects, and
 * the wheel scrolls the view's history, or a full-screen program's text.
 */

import type { MouseButton, MouseInput } from "../../../ipc/terminalControl";
import { WheelLines } from "../../grid/wheelLines";
import { isNotch } from "../../grid/wheelPixels";
import type { TerminalDisplay } from "./display";
import type { TerminalElements } from "./elements";
import type { TerminalMarks } from "./marks";
import { commandHeld } from "../../../model/keyPress";
import type { PointedLinks } from "./pointedLinks";
import {
  extendTo,
  routeMouse,
  type Cell,
  type MouseGesture,
  type MouseRoute,
} from "./selection";
import type { ViewPort } from "./viewPort";

/**
 * Rows of text a program scrolls for one wheel report: what vim, less and
 * most others do. So the wheel moves a program's text about as far as it
 * moves the terminal's own history.
 */
const ROWS_A_REPORT = 3;

/** The button held during a move, by `MouseEvent.buttons`. */
const held = (buttons: number): MouseButton | undefined =>
  buttons & 1 ? 0 : buttons & 4 ? 1 : buttons & 2 ? 2 : undefined;

export class TerminalMouse {
  readonly #input: HTMLTextAreaElement;
  readonly #display: TerminalDisplay;
  readonly #marks: TerminalMarks;
  readonly #links: PointedLinks;
  readonly #port: ViewPort;
  /** A left button held: who has it, and where it was. */
  #leftDrag:
    | {
        readonly route: MouseRoute;
        last: Cell;
        moved: boolean;
      }
    | undefined;
  #motionCell: string | undefined;
  // Over a program that scrolls itself, in steps (`WheelLines`: a tick
  // is at least one, no pixel lost), by its own redraws.
  readonly #wheelLines = new WheelLines();

  constructor(
    { grids, input }: TerminalElements,
    display: TerminalDisplay,
    marks: TerminalMarks,
    links: PointedLinks,
    port: ViewPort,
  ) {
    this.#input = input;
    this.#display = display;
    this.#marks = marks;
    this.#links = links;
    this.#port = port;
    grids.addEventListener("mousedown", this.#onMouseDown);
    grids.addEventListener("mouseup", this.#onMouseUp);
    grids.addEventListener("mousemove", this.#onHover);
    grids.addEventListener("mouseleave", this.#onHoverLeave);
    window.addEventListener("keydown", this.#onModifier);
    window.addEventListener("keyup", this.#onModifier);
    grids.addEventListener("wheel", this.#onWheel, { passive: false });
  }

  /** A right button pressed with these keys is the program's, not the menu's. */
  rightIsPrograms(event: MouseEvent): boolean {
    return this.#routeOf(event) === "program";
  }

  /** Whether the left button held is making DevHub's selection. */
  get selecting(): boolean {
    return this.#leftDrag?.route === "devhub";
  }

  /** The program asked for the mouse. */
  #taken(): boolean {
    return this.#display.view.modes?.mouse === true;
  }

  /** Whose a press is: with these keys held, DevHub's though the program asked. */
  #routeOf(event: MouseEvent) {
    return routeMouse({
      forced: event.shiftKey || event.altKey,
      reports: this.#taken(),
    });
  }

  /** What the person did at `at`, to the program. */
  #tell(
    event: MouseEvent,
    at: Cell,
    did:
      | { action: "press" | "release"; button: MouseButton }
      | { action: "move"; button: MouseButton | undefined }
      | { action: "wheel-up" | "wheel-down"; times: number; ctrl: boolean },
  ): void {
    const input: MouseInput = {
      x: at.x,
      y: at.y,
      shift: event.shiftKey,
      alt: event.altKey,
      ctrl: event.ctrlKey,
      ...did,
    };
    this.#port.send({ kind: "mouse", input });
  }

  readonly #onLeftMove = (event: MouseEvent): void => {
    const drag = this.#leftDrag;
    if (drag === undefined) return;
    const display = this.#display;
    const marks = this.#marks;
    const at = display.cellAt(event);
    if (at.x === drag.last.x && at.y === drag.last.y) return;
    const from = drag.last;
    drag.last = at;
    if (!drag.moved) {
      drag.moved = true;
      if (drag.route === "devhub" && marks.selection === undefined)
        marks.select({
          anchor: marks.inEngine(display.clamped(from)),
          head: marks.inEngine(display.clamped(from)),
          unit: "cell",
        });
    }
    if (drag.route === "program") {
      this.#tell(event, display.clamped(at), { action: "move", button: 0 });
      return;
    }
    if (marks.selection !== undefined)
      marks.select({
        ...marks.selection,
        head: marks.inEngine(display.clamped(at)),
      });
  };

  readonly #onLeftUp = (event: MouseEvent): void => {
    const drag = this.#leftDrag;
    if (drag === undefined || event.button !== 0) return;
    this.#leftDrag = undefined;
    window.removeEventListener("mousemove", this.#onLeftMove);
    window.removeEventListener("mouseup", this.#onLeftUp);
    const at = this.#display.clamped(this.#display.cellAt(event));
    if (drag.route === "program") {
      this.#tell(event, at, { action: "release", button: 0 });
      return;
    }
    const s = this.#marks.selection;
    if (s === undefined) return;
    // A click on its own selects nothing.
    if (s.unit === "cell" && s.anchor.x === s.head.x && s.anchor.y === s.head.y)
      this.#marks.select(undefined);
  };

  #onLeftDown(event: MouseEvent, at: Cell): void {
    if (commandHeld(event) && this.#links.click(event, at)) return;
    const marks = this.#marks;
    const gesture: MouseGesture =
      event.detail >= 3 ? "triple" : event.detail === 2 ? "double" : "down";
    const route = this.#routeOf(event);
    if (route === "program") {
      this.#tell(event, at, { action: "press", button: 0 });
    } else if (event.shiftKey && gesture === "down" && marks.selection) {
      // Shift-click extends the selection there is.
      marks.select(extendTo(marks.selection, marks.inEngine(at)));
    } else if (gesture === "down") {
      marks.select(undefined);
    } else {
      marks.select({
        anchor: marks.inEngine(at),
        head: marks.inEngine(at),
        unit: gesture === "double" ? "word" : "line",
      });
    }
    this.#leftDrag = {
      route,
      last: at,
      // A double or triple click's drag goes on by its words or lines.
      moved: gesture !== "down",
    };
    window.addEventListener("mousemove", this.#onLeftMove);
    window.addEventListener("mouseup", this.#onLeftUp);
  }

  readonly #onMouseDown = (event: MouseEvent): void => {
    event.preventDefault();
    this.#input.focus();
    const at = this.#display.cellAt(event);
    if (!this.#display.inside(at)) return;
    if (event.button === 0) {
      this.#onLeftDown(event, at);
      return;
    }
    this.#other(event, at, "press");
  };

  readonly #onMouseUp = (event: MouseEvent): void => {
    // A left button held is followed to its release (`onLeftUp`).
    if (event.button === 0 && this.#leftDrag !== undefined) return;
    const at = this.#display.cellAt(event);
    if (this.#display.inside(at)) this.#other(event, at, "release");
  };

  /** The middle or right button; the side ones are Back and Forward, never a program's. */
  #other(event: MouseEvent, at: Cell, action: "press" | "release"): void {
    const { button } = event;
    if (button !== 1 && button !== 2) return;
    if (button === 1 ? this.#taken() : this.rightIsPrograms(event))
      this.#tell(event, at, { action, button });
  }

  // The pointer over the cells: a link under it underlined (a plain URL
  // only with Cmd held), and a program that takes the mouse told of each
  // cell it comes to.
  readonly #onHover = (event: MouseEvent): void => {
    if (this.#leftDrag !== undefined) return;
    const at = this.#display.cellAt(event);
    if (!this.#display.inside(at)) {
      this.#links.setHover(undefined);
      return;
    }
    this.#links.setHover({ ...at, plain: commandHeld(event) });
    if (!this.#taken()) return;
    const key = `${String(at.x)}:${String(at.y)}`;
    if (key === this.#motionCell) return;
    this.#motionCell = key;
    this.#tell(event, at, { action: "move", button: held(event.buttons) });
  };

  readonly #onHoverLeave = (): void => {
    this.#links.leave();
  };

  readonly #onModifier = (event: KeyboardEvent): void => {
    this.#links.modifierMoved(event);
  };

  readonly #onWheel = (event: WheelEvent): void => {
    const { view } = this.#display;
    const at = this.#display.cellAt(event);
    if (!this.#display.inside(at)) return;
    event.preventDefault();
    if (event.deltaY === 0) return;
    const taken = this.#taken();
    if (!taken && view.modes?.alternateScreen !== true) {
      this.#display.scroll.wheel(event, view.rows);
      return;
    }
    // A program scrolls itself, by its own steps and in its own redraws: a
    // few rows for a report, a row for the arrow key a pager gets.
    const unit = taken ? ROWS_A_REPORT : 1;
    const page = Math.max(1, view.rows / unit);
    const steps = this.#wheelLines.lines(
      event.deltaY,
      event.deltaMode,
      this.#display.windowCell().height * unit,
      page,
      event.timeStamp,
    );
    // At most a screen's worth for one event: a flick is many events.
    const times = Math.min(Math.abs(steps), Math.ceil(page));
    if (times > 0)
      this.#tell(event, at, {
        action: steps < 0 ? "wheel-up" : "wheel-down",
        times,
        // A trackpad's pinch is a wheel with Ctrl nobody holds.
        ctrl: event.ctrlKey && isNotch(event),
      });
  };

  /** What is heard on the window goes; the rest goes with the cells. */
  dispose(): void {
    window.removeEventListener("keydown", this.#onModifier);
    window.removeEventListener("keyup", this.#onModifier);
    window.removeEventListener("mousemove", this.#onLeftMove);
    window.removeEventListener("mouseup", this.#onLeftUp);
  }
}
