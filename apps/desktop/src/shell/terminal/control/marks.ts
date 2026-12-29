/**
 * What DevHub draws over the terminal's cells: its own selection
 * (`selection.ts`; docs/terminal-mode.md, "The mouse"), the scrollback
 * mode's cursor and selection, which are that selection too
 * (`scrollMode.ts`), what the find bar found (`find.ts`), and the underline of the link under the pointer
 * (`pointedLinks.ts`). Never a DOM selection.
 */

import { rowsOfRange } from "../../../model/terminalSelection";
import type { ControlToPage } from "../../../ipc/terminalControl";
import { foundOnRows, type FoundAt } from "../../../model/terminalFind";
import type { FindOptions } from "../../../model/find";
import type { FindHears } from "../../find/engine";
import { surfaceBridge } from "../surfaceBridge";
import type { TerminalDisplay } from "./display";
import { type CellLink } from "./links";
import {
  scrollModeKey,
  scrollModeSelection,
  SCROLL_TO_END,
  startScrollMode,
  terminalMode,
  type ScrollMode,
  type ScrollStep,
  type TerminalMode,
} from "./scrollMode";
import {
  onScreen,
  selectedText,
  selectionSpans,
  type Cell,
  type Selection,
} from "./selection";
import type { ViewPort } from "./viewPort";

export class TerminalMarks {
  readonly #input: HTMLTextAreaElement;
  readonly #display: TerminalDisplay;
  readonly #port: ViewPort;
  readonly #setMode: (mode: TerminalMode) => void;
  readonly #openFind: () => void;
  readonly #offScrollMode: () => void;
  /**
   * DevHub's selection (`selection.ts`), in the engine's rows: a screen
   * row plus `viewTop`, the screen's first (`VtFrame.top`). It stays on
   * its text however the view moves, and is copied whole from the pty
   * host (`copy`), what left the screen too.
   */
  #selection: Selection | undefined;
  /** What of the selection is on the screen, as it was last drawn. */
  #selected = "";
  /** The scrollback mode, while the terminal is in it. */
  #scrollMode: ScrollMode | undefined;
  /** What the find bar searches, while it does: what of it is on the screen is marked. */
  #finding:
    | {
        readonly query: string;
        readonly options: FindOptions;
        readonly shown: FindHears["shown"];
      }
    | undefined;
  /** Its current match, in the engine's rows. */
  #found: FoundAt | undefined;
  /** A match just made current, until it is on screen. */
  #coming: FoundAt | undefined;
  /** The link under the pointer, underlined. */
  #hover: CellLink | undefined;

  constructor(
    surfaceKey: string,
    input: HTMLTextAreaElement,
    display: TerminalDisplay,
    port: ViewPort,
    setMode: (mode: TerminalMode) => void,
    openFind: () => void,
  ) {
    this.#input = input;
    this.#display = display;
    this.#port = port;
    this.#setMode = setMode;
    this.#openFind = openFind;
    this.#offScrollMode = surfaceBridge().onTerminalScrollMode((key) => {
      if (key !== surfaceKey || this.#scrollMode !== undefined) return;
      const r = display.screen();
      if (r === undefined) return;
      // By rows from here: the display on the screen's first.
      display.scroll.toRow();
      display.scroll.requestTick();
      // What was being composed is let go: the program is not typed to now.
      display.preedit.event({ type: "reset" });
      this.#scrollMode = startScrollMode(display.view.cursor, r);
      this.#showScrollMode();
    });
  }

  get selection(): Selection | undefined {
    return this.#selection;
  }

  get hover(): CellLink | undefined {
    return this.#hover;
  }

  /** Whether the terminal is in the scrollback mode, which takes every key. */
  get inScrollMode(): boolean {
    return this.#scrollMode !== undefined;
  }

  /** A cell of the screen in the engine's rows. */
  inEngine(at: Cell): Cell {
    return { x: at.x, y: at.y + this.#display.scroll.viewTop };
  }

  #textOf(s: Selection): string {
    const r = this.#display.rows();
    return r === undefined
      ? ""
      : selectedText(onScreen(s, this.#display.scroll.viewTop), r);
  }

  #drawMarks(): void {
    const r = this.#display.rows();
    const { viewTop } = this.#display.scroll;
    const spans = ({ start, end }: FoundAt, top: number) =>
      r === undefined
        ? []
        : selectionSpans(
            onScreen({ anchor: start, head: end, unit: "cell" }, top),
            r,
          );
    this.#display.mark({
      found:
        this.#finding !== undefined && r !== undefined
          ? foundOnRows(r, this.#finding.query, this.#finding.options).flatMap(
              (each) => spans(each, 0),
            )
          : [],
      current: this.#found === undefined ? [] : spans(this.#found, viewTop),
      selection:
        this.#selection !== undefined && r !== undefined
          ? selectionSpans(onScreen(this.#selection, viewTop), r)
          : [],
      underline:
        this.#hover !== undefined && r !== undefined
          ? [...rowsOfRange(this.#hover, r.width)]
          : [],
    });
  }

  select(next: Selection | undefined): void {
    this.#selection = next;
    this.#selected = next === undefined ? "" : this.#textOf(next);
    this.#drawMarks();
  }

  underline(link: CellLink | undefined): void {
    this.#hover = link;
    this.#drawMarks();
  }

  /** The find bar's query: its matches on the screen are marked from now on. */
  find(query: string, options: FindOptions, shown: FindHears["shown"]): void {
    this.#finding = query === "" ? undefined : { query, options, shown };
    this.#found = undefined;
    this.#drawMarks();
  }

  /** The find bar's current match, as the pty host says it. */
  foundAt(at: FoundAt | undefined): void {
    const was = this.#found?.start;
    this.#found = at;
    if (at !== undefined && (was?.x !== at.start.x || was.y !== at.start.y))
      this.#coming = at;
    this.#toMatch();
    this.#drawMarks();
  }

  /** The find bar closed: the match it was on is the selection. */
  findEnded(): void {
    const at = this.#found;
    this.#finding = undefined;
    this.#found = undefined;
    this.#coming = undefined;
    if (at === undefined || this.inScrollMode) this.#drawMarks();
    else this.select({ anchor: at.start, head: at.end, unit: "cell" });
  }

  /** After a message: the matches are where the rows are now. */
  findAfter(): void {
    if (this.#finding === undefined) return;
    this.#toMatch();
    this.#drawMarks();
  }

  /**
   * The match just made current is on screen: the bar keeps clear of it, and
   * the scrollback mode's cursor is on it.
   */
  #toMatch(): void {
    const at = this.#coming;
    const r = this.#display.screen();
    if (at === undefined || r === undefined) return;
    const { viewTop } = this.#display.scroll;
    const { x } = at.start;
    const y = at.start.y - viewTop;
    // The view is still on its way to it.
    if (y < 0 || y >= r.height) return;
    this.#coming = undefined;
    this.#finding?.shown(
      // One that wraps is as wide as the terminal.
      at.end.y === at.start.y
        ? this.#display.rectOf({ x, y }, { x: at.end.x, y })
        : this.#display.rectOf(
            { x: 0, y },
            { x: r.width - 1, y: at.end.y - viewTop },
          ),
    );
    if (this.#scrollMode === undefined) return;
    this.#scrollMode = { ...this.#scrollMode, cursor: { x, y } };
    this.#showScrollMode();
  }

  /** The end of the history again, out of the scrollback mode. */
  toEnd(): void {
    this.#scrollModeStep({ scroll: SCROLL_TO_END });
    this.#display.scroll.requestTick();
  }

  /** Cmd+C (Ctrl+Shift+C on Linux): DevHub's selection. */
  copySelection(): void {
    // Read in the pty host from every row the engine keeps, so the rows
    // the view scrolled past are copied as well; the text comes back as
    // `clipboard`.
    if (this.#selection !== undefined)
      this.#port.send({ kind: "copy", selection: this.#selection });
  }

  // The scrollback mode (`scrollMode.ts`, `terminal_scroll_mode`): its
  // cursor and selection are DevHub's selection; leaving it shows the
  // end of the history again.
  #showScrollMode(): void {
    const scrollMode = this.#scrollMode;
    // It takes keys, not text: an input method composes nothing in a
    // read-only field, so with one on, `j` is `j` here too.
    this.#input.readOnly = scrollMode !== undefined;
    this.#setMode(terminalMode(scrollMode));
    this.select(
      scrollMode === undefined
        ? undefined
        : scrollModeSelection(scrollMode, this.#display.scroll.viewTop),
    );
  }

  #scrollModeStep(step: ScrollStep): void {
    if (step.copy === true) this.copySelection();
    if (step.scroll !== undefined) {
      // By lines: the display lands on the row the mode moved to.
      this.#display.scroll.toRow();
      this.#display.scroll.sendWheel(step.scroll);
    }
    this.#scrollMode = step.mode;
    this.#showScrollMode();
    if (step.find === true) this.#openFind();
  }

  /** A key in the scrollback mode. */
  scrollModeKey(event: KeyboardEvent): void {
    const mode = this.#scrollMode;
    if (mode === undefined) return;
    const r = this.#display.screen();
    this.#scrollModeStep(
      r === undefined
        ? {}
        : scrollModeKey(
            mode,
            { key: event.key, ctrl: event.ctrlKey },
            r,
            this.#display.scroll.viewTop,
          ),
    );
  }

  /**
   * After a message in the scrollback mode: the cursor stays on screen and
   * the text under it changes as the view moves, so the mode draws itself
   * anew. `moved`: whether the view did.
   */
  scrollModeAfter(message: ControlToPage, moved: boolean): void {
    if (message.kind === "layout" || this.#display.rows() === undefined)
      this.#scrollModeStep({});
    else if (moved) this.#showScrollMode();
  }

  /**
   * After a message: a selection stays on its text however the view
   * moved, being in the engine's rows (`viewTop`); one whose text the
   * program rewrote, or whose terminal changed size, is gone (a prompt
   * redrawn with the same text keeps it). `dragging`: the person is making
   * it, and it stays theirs.
   */
  selectionAfter(
    message: ControlToPage,
    moved: boolean,
    dragging: boolean,
  ): void {
    if (this.#selection !== undefined && !dragging) {
      const gone =
        message.kind === "layout" ||
        (message.kind === "pane" &&
          !moved &&
          this.#textOf(this.#selection) !== this.#selected);
      if (gone) this.select(undefined);
    }
    // Moved: other rows of it are on the screen now, drawn where they are.
    if (this.#selection !== undefined && moved) this.select(this.#selection);
  }

  dispose(): void {
    this.#offScrollMode();
  }
}
