/**
 * The find bar's search of a terminal (`find/FindBar.tsx`): asked of the pty
 * host, which has the whole history (`main/ptyHost/ptyFind.ts`), and marked
 * over the cells drawn (`marks.ts`). The match it ends on is DevHub's
 * selection, so it stays seen and is copied as one.
 */

import type { ControlToPage } from "../../../ipc/terminalControl";
import {
  NOTHING_FOUND,
  type FindOptions,
  type FindStatus,
} from "../../../model/find";
import type { FindEngine, FindHears } from "../../find/engine";
import type { HistoryScroll } from "./historyScroll";
import type { TerminalMarks } from "./marks";
import type { ViewPort } from "./viewPort";

export class TerminalFind implements FindEngine {
  readonly #port: ViewPort;
  readonly #marks: TerminalMarks;
  readonly #scroll: HistoryScroll;
  readonly #hears: FindHears;
  readonly #ended: () => void;
  #query = "";
  #options: FindOptions = { caseSensitive: false, word: false };
  #status: FindStatus = NOTHING_FOUND;

  constructor(
    port: ViewPort,
    marks: TerminalMarks,
    scroll: HistoryScroll,
    hears: FindHears,
    ended: () => void,
  ) {
    this.#port = port;
    this.#marks = marks;
    this.#scroll = scroll;
    this.#hears = hears;
    this.#ended = ended;
  }

  setQuery(query: string, options: FindOptions): void {
    this.#query = query;
    this.#options = options;
    this.#status = { ...NOTHING_FOUND, complete: query === "" };
    this.#marks.find(query, options, this.#hears.shown);
    this.#ask();
    this.#hears.changed();
  }

  /** A view is attached: it is asked for what is searched. */
  attached(): void {
    if (this.#query !== "") this.#ask();
  }

  #ask(): void {
    // By rows from here: the display on the screen's first.
    this.#scroll.toRow();
    this.#port.send({
      kind: "find",
      query: this.#query,
      caseSensitive: this.#options.caseSensitive,
      word: this.#options.word,
    });
  }

  step(delta: 1 | -1): void {
    this.#scroll.toRow();
    this.#port.send({ kind: "find-step", delta });
  }

  found(message: Extract<ControlToPage, { readonly kind: "found" }>): void {
    const { total, complete, current } = message;
    this.#status = { total, complete, current: current?.index };
    this.#marks.foundAt(current);
    this.#hears.changed();
  }

  status(): FindStatus {
    return this.#status;
  }

  dispose(): void {
    this.#port.send({
      kind: "find",
      query: "",
      caseSensitive: false,
      word: false,
    });
    this.#marks.findEnded();
    this.#ended();
  }
}
