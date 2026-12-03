/**
 * The pickers (`docs/editor-tasks.md` Wave P, P1): files (`<C-e>`), the
 * buffers (`<C-t>`), and the last picker again (`<C-s>`), in normal mode
 * with nothing pending: the dotfiles' keys, which replace Vim's there
 * (`CTRL-E` scrolls in Vim; U1 leaves it to Wave P).
 *
 * The keys are the page's, taken before the engine (`fromEditor`), as the
 * file tree's `<C-b>` is: opening a picker is not a command of a window,
 * and the session port reaches no page UI. While a picker is open its
 * query's input has the keys (`Picker.tsx`): typing edits the query with
 * the command line's input keys, `<C-n> <C-p> <Down> <Up>` move, `<CR>`
 * opens in the current window, `<C-v>` in a split to the left (`:vs`),
 * `<C-x>` in one above (`:sp`), `<Esc>` closes.
 *
 * The files come from main's search on the Workspace's machine (P0,
 * `main/editorHost/search.ts`): one search per page, so events of another
 * search id are not this picker's. A closed picker is kept as it was
 * (query, items, selection) for `<C-s>`.
 *
 * **Live grep** (P2, `<C-f>`): each change of the query runs P0's grep
 * again, 120 ms after the last keystroke (the run before it cancelled);
 * the old rows stay until the new search answers. `<CR>` opens at the
 * match. `<C-q>` sends the query as a whole grep to a result list: a
 * read-only buffer of `rg --vimgrep` lines in a split below, in which
 * `<CR>` opens the line's match in the window the list was sent from
 * (`resultKey`). The quickfix list itself is later.
 */

import type {
  EditorFileReadWire,
  EditorGrepMatchWire,
  EditorSearchEventWire,
  EditorSearchRequestWire,
} from "../../../ipc/contract";
import type { DocumentSymbol } from "../../core/languageFeatures";
import type { Key } from "../../core/types";
import { symbolItems } from "./symbols";
import { addList, editBuffer } from "../../session/buffers";
import {
  andThen,
  bufferName,
  currentBuffer,
  currentWindow,
  currentWindowId,
  isFailed,
  normalisePath,
  type Session,
  type Step,
  type WindowId,
} from "../../session/model";
import { openPath } from "../../session/open";
import { goToWindow, splitWindow, type Side } from "../../session/windows";
import type { EditorController } from "../controller";
import {
  addItems,
  moveSelection,
  restartItems,
  openPicker,
  selectedItem,
  setQuery,
  setStatus,
  type PickerItem,
  type PickerSource,
  type PickerState,
} from "./model";
import {
  matcher,
  matchItem,
  parseGrepQuery,
  resultLine,
  resultListText,
  type GrepQuery,
} from "./grep";
import type { PreviewTarget } from "./preview";

/** How long the live grep waits after a keystroke before it searches. */
const GREP_DEBOUNCE = 120;

/** `<C-q>`'s whole grep: its search, the query, where it was sent from, the matches so far. */
interface Collecting {
  readonly id: number;
  readonly query: GrepQuery;
  readonly from: WindowId;
  readonly matches: EditorGrepMatchWire[];
}

export interface PickerPorts {
  search(request: EditorSearchRequestWire): void;
  cancelSearch(id: number): void;
  /** A file of more than `atMost` bytes is not read: it says it is large. */
  readFile(path: string, atMost: number): Promise<EditorFileReadWire>;
}

/** Where `<CR>`, `<C-v>` and `<C-x>` open. */
export type OpenIn = "window" | Side;

/** The keys a picker takes for itself; any other edits the query. */
export const PICKER_KEYS: ReadonlyMap<
  Key,
  "down" | "up" | "close" | "send" | OpenIn
> = new Map([
  ["<C-n>", "down"],
  ["<Down>", "down"],
  ["<C-p>", "up"],
  ["<Up>", "up"],
  ["<CR>", "window"],
  ["<C-v>", "left"],
  ["<C-x>", "above"],
  ["<Esc>", "close"],
  ["<C-c>", "close"],
  ["<C-q>", "send"],
]);

/** The keys of normal mode that open a picker. */
const OPENERS: ReadonlyMap<Key, PickerSource | "resume"> = new Map([
  ["<C-e>", "files"],
  ["<C-f>", "grep"],
  ["<C-t>", "buffers"],
  ["<C-s>", "resume"],
]);

export class Pickers {
  /** The open picker, or `undefined`. */
  private now: PickerState | undefined;
  private last: PickerState | undefined;
  private search: number | undefined;
  private nextId = 1;
  private readonly listeners = new Set<() => void>();
  /** grep: the query's regex (a match's length), the debounce, and whether the rows await a new search. */
  private grepRegex: RegExp | undefined;
  private grepTimer: ReturnType<typeof setTimeout> | undefined;
  private replacing = false;
  /** `<C-q>`'s whole grep, while it runs. */
  private collecting: Collecting | undefined;

  constructor(
    private readonly controller: EditorController,
    private readonly ports: PickerPorts,
  ) {}

  // ---- what the view reads ---------------------------------------------------------

  get state(): PickerState | undefined {
    return this.now;
  }

  get open(): boolean {
    return this.now !== undefined;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The Workspace's folder: what the files' paths are relative to. */
  get root(): string {
    return this.controller.session.root;
  }

  /** What the preview shows for the selected item. */
  previewTarget(): PreviewTarget | undefined {
    const item = this.now && selectedItem(this.now);
    if (!item) return undefined;
    const s = this.controller.session;
    switch (item.kind) {
      case "file":
        return { path: normalisePath(s.root, item.path) };
      case "buffer": {
        if (item.path === undefined) return undefined;
        const entry = s.buffers.get(item.number);
        return { path: item.path, line: entry?.lastCursor?.lineNumber };
      }
      case "match":
        return {
          path: normalisePath(s.root, item.path),
          line: item.line,
          column: item.column,
          length: item.length,
        };
      case "symbol":
        return { path: item.path, line: item.line, column: item.column };
    }
  }

  // ---- opening -------------------------------------------------------------------

  /**
   * A key typed in a window: `<C-e>` `<C-t>` `<C-s>` open a picker when the
   * window is in normal mode with nothing pending (no count, no operator,
   * no question of `:s///c`), no command line and no pager. True when it was taken.
   */
  fromEditor(key: Key): boolean {
    const opener = OPENERS.get(key);
    if (opener === undefined || !this.editorIdle()) return false;
    if (opener === "resume") this.resume();
    else this.show(opener);
    return true;
  }

  show(source: PickerSource): void {
    this.cancelSearch();
    if (source === "buffers") {
      this.set(openPicker("buffers", bufferItems(this.controller.session)));
      return;
    }
    if (source === "grep") {
      this.set(openPicker("grep"));
      return;
    }
    this.set(openPicker(source, [], { loading: true }));
    this.startSearch({ kind: "files" });
  }

  /** `gO`: the buffer's symbols (`symbols.ts`), the current window's. */
  showSymbols(symbols: readonly DocumentSymbol[]): void {
    this.cancelSearch();
    const here = currentBuffer(this.controller.session);
    if (here.on === "toolchain") {
      // The picker's rows open machine paths (left by CW6).
      this.controller.say(
        "E: the symbols of a container file are not listed yet",
        true,
      );
      return;
    }
    const path = here.path;
    if (path === undefined) {
      this.controller.say(
        "E: this buffer has no file to list symbols of",
        true,
      );
      return;
    }
    this.set(openPicker("symbols", symbolItems(symbols, path)));
  }

  /** `<C-s>`: the last picker as it was closed. */
  resume(): void {
    if (this.last === undefined) {
      this.controller.say("No picker to resume", true);
      return;
    }
    this.set(this.last);
  }

  // ---- in the picker ----------------------------------------------------------------

  setQuery(query: string): void {
    if (!this.now) return;
    const before = this.now.query;
    this.set(setQuery(this.now, query));
    if (this.now.source === "grep" && query !== before) {
      clearTimeout(this.grepTimer);
      this.grepTimer = setTimeout(() => {
        this.grepTimer = undefined;
        this.runGrep();
      }, GREP_DEBOUNCE);
    }
  }

  /** A picker key (`PICKER_KEYS`); false for any other. */
  key(key: Key): boolean {
    const action = PICKER_KEYS.get(key);
    if (action === undefined || !this.now) return false;
    if (action === "down") this.set(moveSelection(this.now, 1));
    else if (action === "up") this.set(moveSelection(this.now, -1));
    else if (action === "close") this.close();
    else if (action === "send") this.send();
    else this.accept(action);
    return true;
  }

  /** The query's input takes the keys again (`Picker.tsx` sets it). */
  focusQuery: () => void = () => undefined;

  /**
   * A key that reached the page's listeners while a picker is open (the
   * query's input had lost the focus): a picker key does its work, and the
   * input takes the focus back.
   */
  strayKey(key: Key): void {
    this.key(key);
    if (this.open) this.focusQuery();
  }

  /** Move the selection by `by` rows (the wheel, a page). */
  move(by: number): void {
    if (this.now) this.set(moveSelection(this.now, by));
  }

  /** Select row `index` (a click). */
  select(index: number): void {
    if (this.now) this.set(moveSelection(this.now, index - this.now.selected));
  }

  /** Open the selected item where `where` says, and close. */
  accept(where: OpenIn): void {
    const state = this.now;
    if (!state) return;
    const item = selectedItem(state);
    if (!item) return;
    this.close();
    const s = this.controller.session;
    const step = openItem(s, item, where);
    if (!isFailed(step)) this.controller.markJump(currentWindowId(s));
    this.controller.apply(step);
    if (step.error !== undefined) this.controller.say(step.error, true);
    else if (step.message !== undefined)
      this.controller.say(step.message, false);
    if (!isFailed(step)) this.controller.focus();
  }

  close(): void {
    if (!this.now) return;
    clearTimeout(this.grepTimer);
    this.grepTimer = undefined;
    this.replacing = false;
    this.cancelSearch();
    this.last = this.now.status.loading
      ? setStatus(this.now, { ...this.now.status, loading: false })
      : this.now;
    this.now = undefined;
    this.changed();
    this.controller.focus();
  }

  // ---- the search ---------------------------------------------------------------------

  /** An event of main's search: this picker's, when its id is the one going. */
  searchEvent(event: EditorSearchEventWire): void {
    if (event.id !== this.search) return;
    if (this.collecting?.id === event.id) {
      this.collected(event);
      return;
    }
    if (!this.now) return;
    if (this.replacing && (event.kind === "matches" || event.kind === "done")) {
      this.replacing = false;
      this.now = restartItems(this.now);
    }
    switch (event.kind) {
      case "files":
        this.set(
          addItems(
            this.now,
            event.paths.map((path): PickerItem => ({ kind: "file", path })),
          ),
        );
        break;
      case "matches": {
        const regex = this.grepRegex;
        this.set(
          addItems(
            this.now,
            event.matches.map((m) => matchItem(m, regex)),
          ),
        );
        break;
      }
      case "done":
        this.search = undefined;
        this.set(
          setStatus(this.now, {
            loading: false,
            capped: event.capped,
            ...(event.warning === undefined ? {} : { warning: event.warning }),
          }),
        );
        break;
      case "error":
        this.search = undefined;
        this.set(
          setStatus(this.now, {
            loading: false,
            capped: false,
            error: event.message,
          }),
        );
        break;
    }
  }

  /** grep: the query's search, the one before it cancelled; an empty pattern lists nothing. */
  private runGrep(): void {
    const now = this.now;
    if (now?.source !== "grep") return;
    this.cancelSearch();
    const query = parseGrepQuery(now.query);
    if (query.pattern === "") {
      this.replacing = false;
      this.set(setStatus(restartItems(now), { loading: false, capped: false }));
      return;
    }
    this.grepRegex = matcher(query.pattern);
    this.replacing = true;
    this.set(setStatus(now, { loading: true, capped: false }));
    this.startSearch({ kind: "grep", ...query });
  }

  /**
   * `<C-q>`: the query as a whole grep, its matches to a result list. An
   * empty query does nothing (`lib/grep.lua`'s `send_to_rg`).
   */
  private send(): void {
    const now = this.now;
    if (now?.source !== "grep") return;
    const query = parseGrepQuery(now.query);
    if (query.pattern.trim() === "") return;
    const from = currentWindowId(this.controller.session);
    this.close();
    const id = this.startSearch({ kind: "grep", ...query });
    this.collecting = { id, query, from, matches: [] };
  }

  private collected(event: EditorSearchEventWire): void {
    const collecting = this.collecting;
    if (!collecting) return;
    switch (event.kind) {
      case "files":
        return;
      case "matches":
        collecting.matches.push(...event.matches);
        return;
      case "error":
        this.collecting = undefined;
        this.search = undefined;
        this.controller.say(event.message, true);
        return;
      case "done":
        this.collecting = undefined;
        this.search = undefined;
        this.showList(collecting, event.capped);
        return;
    }
  }

  /** The result list: a read-only buffer in a split below the window it was sent from. */
  private showList(sent: Collecting, capped: boolean): void {
    const { matches, query } = sent;
    if (matches.length === 0) {
      this.controller.say("No results found", false);
      return;
    }
    const s = this.controller.session;
    const from = s.windows.has(sent.from) ? sent.from : currentWindowId(s);
    const glob = query.glob === undefined ? "" : ` -g ${query.glob}`;
    const added = addList(s, {
      title: `Grep: ${query.pattern}${glob}`,
      text: resultListText(matches),
      from,
    });
    const step = splitWindow(added.session, {
      side: "below",
      window: from,
      buffer: added.buffer,
    });
    this.controller.apply(step);
    if (isFailed(step)) {
      if (step.error !== undefined) this.controller.say(step.error, true);
      return;
    }
    const count = `${String(matches.length)}${capped ? "+" : ""}`;
    this.controller.say(`rg ${query.pattern}${glob}: ${count} matches`, false);
  }

  /**
   * A key in a window: `<CR>` in normal mode on a line of a result list
   * opens its match in the window the list was sent from (or, when that
   * one went, in a split above the list). True when it was taken.
   */
  resultKey(key: Key): boolean {
    if (key !== "<CR>" || !this.editorIdle()) return false;
    const s = this.controller.session;
    const win = currentWindow(s);
    const list = s.buffers.get(win.buffer)?.list;
    if (list === undefined) return false;
    const from = list.from;
    const m = this.controller.current();
    const cursors = m.engine.cursors;
    const head = cursors.cursors[cursors.primary].head;
    const target = resultLine(m.model.getLineContent(head.lineNumber));
    if (target === undefined) return false;
    const at = { lineNumber: target.line, column: target.column };
    const into = from !== undefined && s.windows.has(from) ? from : undefined;
    const step =
      into !== undefined
        ? andThen(
            openPath(s, { path: target.path, window: into, at }),
            (next) => goToWindow(next, into),
          )
        : openPath(s, { path: target.path, split: "above", at });
    // The jump is the window's the match opens in: `CTRL-O` there comes back.
    if (!isFailed(step)) this.controller.markJump(into ?? win.id);
    this.controller.apply(step);
    if (step.error !== undefined) this.controller.say(step.error, true);
    return true;
  }

  private startSearch(
    request:
      | { readonly kind: "files" }
      | {
          readonly kind: "grep";
          readonly pattern: string;
          readonly glob?: string;
        },
  ): number {
    const id = this.nextId++;
    this.search = id;
    this.ports.search({ id, ...request });
    return id;
  }

  private cancelSearch(): void {
    if (this.search === undefined) return;
    this.collecting = undefined;
    this.ports.cancelSearch(this.search);
    this.search = undefined;
  }

  // ---- helpers ------------------------------------------------------------------------

  private editorIdle(): boolean {
    if (this.now) return false;
    const engine = this.controller.current().engine;
    return (
      engine.mode === "normal" &&
      !engine.pending &&
      engine.question === undefined &&
      engine.awaitedLine === undefined &&
      this.controller.chrome().pager === undefined
    );
  }

  private set(state: PickerState): void {
    this.now = state;
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

/**
 * The buffers `<C-t>` lists: the listed ones, the current window's
 * alternate first (so `<C-t><CR>` is `CTRL-^`), then the others by number,
 * the current buffer last.
 */
export function bufferItems(session: Session): PickerItem[] {
  const win = currentWindow(session);
  const listed = [...session.buffers.values()]
    .filter((b) => b.listed)
    .sort((a, b) => a.number - b.number);
  const rank = (n: number) =>
    n === win.alternate ? 0 : n === win.buffer ? 2 : 1;
  return listed
    .sort((a, b) => rank(a.number) - rank(b.number))
    .map((b) => ({
      kind: "buffer",
      number: b.number,
      name: bufferName(session, b),
      // A container file has no machine path to preview.
      ...(b.path === undefined || b.on !== undefined ? {} : { path: b.path }),
      modified: b.modified,
    }));
}

/** The step that opens `item`: in the current window, or a split on `where`. */
export function openItem(
  session: Session,
  item: PickerItem,
  where: OpenIn,
): Step {
  const split = where === "window" ? undefined : where;
  if (item.kind === "buffer") {
    if (!session.buffers.has(item.number)) {
      return {
        session,
        effects: [],
        error: `E86: Buffer ${String(item.number)} does not exist`,
      };
    }
    return split === undefined
      ? editBuffer(session, { buffer: item.number })
      : splitWindow(session, { side: split, buffer: item.number });
  }
  const at =
    item.kind === "match" || item.kind === "symbol"
      ? { lineNumber: item.line, column: item.column }
      : undefined;
  return openPath(session, {
    path: item.path,
    ...(split === undefined ? {} : { split }),
    ...(at === undefined ? {} : { at }),
  });
}
