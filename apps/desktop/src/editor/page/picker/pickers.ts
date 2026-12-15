/**
 * The pickers (`docs/editor-tasks.md` Wave P, P1): files (`<D-e>`), the
 * buffers (`<D-t>`), live grep (`<D-f>`), and the last picker again (`<D-s>`), in normal mode
 * with nothing pending: the dotfiles' keys, which replace Vim's there
 * (`CTRL-E` scrolls in Vim; U1 leaves it to Wave P).
 *
 * The keys are the page's, taken before the engine (`fromEditor`), as the
 * file tree's `<C-b>` is: opening a picker is not a command of a window,
 * and the session port reaches no page UI. While a picker is open it is
 * the one picker (`shell/components/shell/Picker.tsx`), its keys the one
 * table's: typing edits the query with the command line's input keys,
 * `<C-n> <C-p> <Down> <Up>` move, `<CR>` opens in the current window,
 * `<D-CR>` in a split to the right (`:vs`),
 * `<D-S-CR>` in one below (`:sp`), `<Esc>`
 * closes.
 *
 * The files come from main's search on the Workspace's machine (P0,
 * `main/editorHost/search.ts`): one search per page, so events of another
 * search id are not this picker's. A closed picker is kept as it was
 * (query, items, the row it was on) for `<D-s>`.
 *
 * **Live grep** (P2, `<D-f>`): each change of the query runs P0's grep
 * again, 120 ms after the last keystroke (the one picker's pause before
 * `onQueryChange`; the run before it cancelled);
 * the old rows stay until the new search answers. `<CR>` opens at the
 * match. `<D-l>` sends the query as a whole grep to a result list: a
 * read-only buffer of `rg --vimgrep` lines in a split below, in which
 * `<CR>` opens the line's match in the window the list was sent from
 * (`resultKey`). The quickfix list itself is later.
 */

import { pickerClosed } from "../../../shell/picker/resume";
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
  itemKey,
  type PickerItem,
  type PickerSource,
  type PickerStatus,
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
export const GREP_DEBOUNCE = 120;

/** `<D-l>`'s whole grep: its search, the query, where it was sent from, the matches so far. */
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

/** What a choice's modifiers open in: Command a split to the right (`:vs`), Command with Shift one below (`:sp`). */
export function openIn(choice: {
  readonly split: boolean;
  readonly alternate: boolean;
}): OpenIn {
  return choice.alternate ? "right" : choice.split ? "below" : "window";
}

/**
 * An open picker: its source's candidates and how its search stands, and
 * the query and the row as the one picker last said them (what `<C-s>`
 * opens again).
 */
export interface OpenPicker {
  readonly source: PickerSource;
  readonly items: readonly PickerItem[];
  readonly status: PickerStatus;
  readonly query: string;
  /** The row the person was on (`itemKey`). */
  readonly active?: string;
  /** Each opening's own: the one picker starts again from what is here. */
  readonly serial: number;
}

const LOADING: PickerStatus = { loading: true, capped: false };
const DONE: PickerStatus = { loading: false, capped: false };

/** The keys of normal mode that open a picker. */
const OPENERS: ReadonlyMap<Key, PickerSource | "resume"> = new Map([
  ["<D-e>", "files"],
  ["<D-f>", "grep"],
  ["<D-t>", "buffers"],
  ["<D-s>", "resume"],
]);

export class Pickers {
  /** The open picker, or `undefined`. */
  private now: OpenPicker | undefined;
  private last: OpenPicker | undefined;
  private serial = 0;
  /** The row the one picker is on, by `itemKey`. */
  private activeId: string | undefined;
  /** The items by `itemKey`, for the list they were made from. */
  private byKey: {
    items: readonly PickerItem[];
    map: Map<string, PickerItem>;
  } = { items: [], map: new Map() };
  private search: number | undefined;
  private nextId = 1;
  private readonly listeners = new Set<() => void>();
  /** grep: the query's regex (a match's length), the debounce, and whether the rows await a new search. */
  private grepRegex: RegExp | undefined;
  private replacing = false;
  /** `<D-l>`'s whole grep, while it runs. */
  private collecting: Collecting | undefined;

  constructor(
    private readonly controller: EditorController,
    private readonly ports: PickerPorts,
  ) {}

  // ---- what the view reads ---------------------------------------------------------

  get state(): OpenPicker | undefined {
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
    const item =
      this.activeId === undefined ? undefined : this.item(this.activeId);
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
   * A key typed in a window: `<D-e>` `<D-t>` `<D-f>` `<D-s>` open a picker when the
   * window is in normal mode with nothing pending (no count, no operator,
   * no question of `:s///c`), no command line. True when it was taken.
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
      this.opened("buffers", bufferItems(this.controller.session));
      return;
    }
    if (source === "grep") {
      this.opened("grep", []);
      return;
    }
    this.opened(source, [], LOADING);
    this.startSearch({ kind: "files" });
  }

  /** `gO`: the buffer's symbols (`symbols.ts`), the current window's. */
  showSymbols(symbols: readonly DocumentSymbol[]): void {
    this.cancelSearch();
    const here = currentBuffer(this.controller.session);
    if (here.on === "toolchain") {
      // The picker's rows open machine paths.
      this.controller.sayCannot(
        "コンテナ内のファイルのシンボルはまだ一覧できません",
      );
      return;
    }
    const path = here.path;
    if (path === undefined) {
      this.controller.sayCannot(
        "このバッファにはシンボルを一覧するファイルがありません",
      );
      return;
    }
    this.opened("symbols", symbolItems(symbols, path));
  }

  /** `<C-s>`: the last picker as it was closed. */
  resume(): void {
    // Nothing to resume: the key does nothing.
    if (this.last === undefined) return;
    this.activeId = this.last.active;
    this.set({ ...this.last, serial: ++this.serial });
  }

  private opened(
    source: PickerSource,
    items: readonly PickerItem[],
    status: PickerStatus = DONE,
  ): void {
    this.activeId = undefined;
    this.set({ source, items, status, query: "", serial: ++this.serial });
  }

  // ---- in the picker ----------------------------------------------------------------

  /** The one picker's query, after its pause: live grep searches it. */
  queried(query: string): void {
    if (!this.now) return;
    this.now = { ...this.now, query };
    if (this.now.source === "grep") this.runGrep();
  }

  /** The row the one picker is on: the preview follows it. */
  activeChanged(key: string | undefined): void {
    if (key === this.activeId) return;
    this.activeId = key;
    this.changed();
  }

  /** The field of the one picker takes the keys again (`Picker.tsx` sets it). */
  focusQuery: () => void = () => undefined;

  /**
   * A key that reached the page's listeners while a picker is open (its
   * field had lost the focus): the field takes the focus back, and the
   * next key is its.
   */
  strayKey(): void {
    if (this.open) this.focusQuery();
  }

  /** A row chosen: opened where its modifiers say, and the picker closed. */
  choose(choice: {
    readonly id: string;
    readonly split: boolean;
    readonly alternate: boolean;
    readonly query: string;
  }): void {
    const item = this.item(choice.id);
    if (!item) return;
    this.close(choice.query);
    const s = this.controller.session;
    const step = openItem(s, item, openIn(choice));
    if (!isFailed(step)) this.controller.markJump(currentWindowId(s));
    this.controller.apply(step);
    if (step.error !== undefined) this.controller.stepFailed(step.error);
    else if (step.message !== undefined) this.controller.say(step.message);
    if (!isFailed(step)) this.controller.focus();
  }

  /** Closed, with the query it had: kept as it was for `<C-s>`. */
  close(query?: string): void {
    if (!this.now) return;
    this.replacing = false;
    this.cancelSearch();
    const now = this.now;
    this.last = {
      ...now,
      query: query ?? now.query,
      ...(this.activeId === undefined ? {} : { active: this.activeId }),
      status: now.status.loading
        ? { ...now.status, loading: false }
        : now.status,
    };
    this.now = undefined;
    // The window's resume key reopens it too (`shell/picker/resume.ts`).
    pickerClosed(() => {
      this.resume();
    });
    this.changed();
    this.controller.focus();
  }

  private item(key: string): PickerItem | undefined {
    const items = this.now?.items ?? [];
    if (this.byKey.items !== items) {
      this.byKey = {
        items,
        map: new Map(items.map((item) => [itemKey(item), item])),
      };
    }
    return this.byKey.map.get(key);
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
      this.now = { ...this.now, items: [] };
    }
    const now = this.now;
    switch (event.kind) {
      case "files":
        this.set({
          ...now,
          items: [
            ...now.items,
            ...event.paths.map((path): PickerItem => ({ kind: "file", path })),
          ],
        });
        break;
      case "matches": {
        const regex = this.grepRegex;
        this.set({
          ...now,
          items: [
            ...now.items,
            ...event.matches.map((m) => matchItem(m, regex)),
          ],
        });
        break;
      }
      case "done":
        this.search = undefined;
        this.set({
          ...now,
          status: {
            loading: false,
            capped: event.capped,
            ...(event.warning === undefined ? {} : { warning: event.warning }),
          },
        });
        break;
      case "error":
        this.search = undefined;
        this.set({
          ...now,
          status: { loading: false, capped: false, error: event.message },
        });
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
      this.set({ ...now, items: [], status: DONE });
      return;
    }
    this.grepRegex = matcher(query.pattern);
    this.replacing = true;
    this.set({ ...now, status: LOADING });
    this.startSearch({ kind: "grep", ...query });
  }

  /**
   * `<D-l>`: the query as a whole grep, its matches to a result list. An
   * empty query does nothing (`lib/grep.lua`'s `send_to_rg`).
   */
  send(typed: string): void {
    const now = this.now;
    if (now?.source !== "grep") return;
    const query = parseGrepQuery(typed);
    if (query.pattern.trim() === "") return;
    const from = currentWindowId(this.controller.session);
    this.close(typed);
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
        this.controller.report({
          summary: "検索できませんでした",
          detail: event.message,
        });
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
      this.controller.say("一致する結果はありませんでした。");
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
      if (step.error !== undefined) this.controller.stepFailed(step.error);
      return;
    }
    // The list is on screen; that it was cut short is not.
    if (capped)
      this.controller.say(
        `一致が多いため、最初の ${String(matches.length)} 件だけを表示しています。`,
      );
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
        : openPath(s, { path: target.path, split: "below", at });
    // The jump is the window's the match opens in: `CTRL-O` there comes back.
    if (!isFailed(step)) this.controller.markJump(into ?? win.id);
    this.controller.apply(step);
    if (step.error !== undefined) this.controller.stepFailed(step.error);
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
      engine.awaitedLine === undefined
    );
  }

  private set(state: OpenPicker): void {
    this.now = state;
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

/**
 * The buffers `<D-t>` lists: the listed ones, the current window's
 * alternate first (so `<D-t><CR>` is `CTRL-^`), then the others by number,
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
        error: `E86: バッファ ${String(item.number)} はありません`,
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
