/**
 * The mouse over a terminal's cells (docs/terminal-mode.md, "The mouse"):
 * a program that asked for it gets its presses, moves, releases and wheel
 * (`MouseInput`, which the view writes as it asked); else it selects, and
 * the wheel scrolls the view's history, or a full-screen program's text.
 */

import { sameCell } from "../../../model/terminalSelection";
import type {
  MouseButton,
  ButtonAct,
  MouseDeed,
  MouseInput,
} from "../../../ipc/terminalControl";
import { WheelLines } from "../../grid/wheelLines";
import { isNotch } from "../../grid/wheelPixels";
import type { TerminalDisplay } from "./display";
import type { TerminalElements } from "./elements";
import type { TerminalMarks } from "./marks";
import { commandHeld } from "../../../model/keyPress";
import type { PointedLinks } from "./pointedLinks";
import { extendTo, routeMouse, type Cell, type MouseRoute } from "./selection";
import type { ViewPort } from "./viewPort";

/**
 * Rows of text a program scrolls for one wheel report (`docs/motion.md`,
 * "Scrolling").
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
  #motionCell: Cell | undefined;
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
    did: MouseDeed,
    ctrl = event.ctrlKey,
  ): void {
    const input: MouseInput = {
      x: at.x,
      y: at.y,
      shift: event.shiftKey,
      alt: event.altKey,
      ctrl,
      ...did,
    };
    this.#port.send({ kind: "mouse", input });
  }

  readonly #onLeftMove = (event: MouseEvent): void => {
    const drag = this.#leftDrag;
    if (drag === undefined) return;
    const display = this.#display;
    const marks = this.#marks;
    const inEngine = (cell: typeof drag.last) =>
      marks.inEngine(display.clamped(cell));
    const at = display.cellAt(event);
    if (sameCell(at, drag.last)) return;
    const from = drag.last;
    drag.last = at;
    if (!drag.moved) {
      drag.moved = true;
      if (drag.route === "devhub" && marks.selection === undefined)
        marks.select({
          anchor: inEngine(from),
          head: inEngine(from),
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
        head: inEngine(at),
      });
  };

  readonly #onLeftUp = (event: MouseEvent): void => {
    const drag = this.#leftDrag;
    if (drag === undefined || event.button !== 0) return;
    this.#leftDrag = undefined;
    this.#unfollowLeft();
    const at = this.#display.clamped(this.#display.cellAt(event));
    if (drag.route === "program") {
      this.#tell(event, at, { action: "release", button: 0 });
      return;
    }
    const s = this.#marks.selection;
    if (s === undefined) return;
    // A click on its own selects nothing.
    if (s.unit === "cell" && sameCell(s.anchor, s.head))
      this.#marks.select(undefined);
  };

  #onLeftDown(event: MouseEvent, at: Cell): void {
    if (commandHeld(event) && this.#links.click(event, at)) return;
    const marks = this.#marks;
    const gesture =
      event.detail >= 3 ? "triple" : event.detail === 2 ? "double" : "down";
    const route = this.#routeOf(event);
    if (route === "program") {
      this.#tell(event, at, { action: "press", button: 0 });
    } else if (event.shiftKey && gesture === "down" && marks.selection) {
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
  #other(event: MouseEvent, at: Cell, action: ButtonAct): void {
    const { button } = event;
    if (button !== 1 && button !== 2) return;
    if (button === 1 ? this.#taken() : this.rightIsPrograms(event))
      this.#tell(event, at, { action, button });
  }

  readonly #onHover = (event: MouseEvent): void => {
    if (this.#leftDrag !== undefined) return;
    const at = this.#display.cellAt(event);
    if (!this.#display.inside(at)) {
      this.#links.setHover(undefined);
      return;
    }
    this.#links.setHover({ ...at, plain: commandHeld(event) });
    if (!this.#taken()) return;
    if (this.#motionCell !== undefined && sameCell(at, this.#motionCell))
      return;
    this.#motionCell = at;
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
    // A row for the arrow key a pager gets.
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
      this.#tell(
        event,
        at,
        {
          action: steps < 0 ? "wheel-up" : "wheel-down",
          times,
        },
        // A trackpad's pinch is a wheel with Ctrl nobody holds.
        event.ctrlKey && isNotch(event),
      );
  };

  /** A press of the left button is followed no more. */
  #unfollowLeft(): void {
    window.removeEventListener("mousemove", this.#onLeftMove);
    window.removeEventListener("mouseup", this.#onLeftUp);
  }

  /** What is heard on the window goes; the rest goes with the cells. */
  dispose(): void {
    window.removeEventListener("keydown", this.#onModifier);
    window.removeEventListener("keyup", this.#onModifier);
    this.#unfollowLeft();
  }
}
