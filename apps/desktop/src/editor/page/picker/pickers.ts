/**
 * The pickers: files, the buffers, live
 * grep, and the last picker again, opened by the Editor's entries in normal
 * mode (`core/actions/pickers.ts`: their keys by platform, the Mac's
 * `<D-e>` `<D-t>` `<D-f>` `<D-s>`) through the engine's pickers port
 * (`CommandContext.pickers`, set by `mount.tsx`). While a picker is open it
 * is the one picker (`shell/components/shell/Picker.tsx`), its keys the
 * `picker` place's of the one table: typing edits the query with the
 * command line's input keys, `<C-n> <C-p> <Down> <Up>` move, `<CR>` opens
 * in the current window, `picker:alternate` (`<D-CR>` on the Mac,
 * `<C-CR>` on Windows and Linux) in a split to the right (`:vs`),
 * `picker:split` in one below (`:sp`), `<Esc>` closes.
 *
 * The files come from main's search on the Workspace's machine
 * (`main/editorHost/search.ts`): one search per page, so events of another
 * search id are not this picker's. A closed picker is kept as it was
 * (query, items, the row it was on) for the resume.
 *
 * **Live grep**: each change of the query runs the grep
 * again, `GREP_DEBOUNCE` after the last keystroke (the one picker's pause before
 * `onQueryChange`; the run before it cancelled);
 * the old rows stay until the new search answers. Its rows come as they are
 * found and stand in the order of their paths. What `.gitignore` and its like
 * leave out is not searched unless the picker's scope says so
 * (`setIgnored`, `picker:scope`), which starts off at each opening. `<CR>`
 * opens at the match. `picker:send` (`<D-l>`, `<C-l>`) sends the query as a whole grep to a result list: a
 * read-only buffer of its lines (`core/listLine.ts`) in a split below, in which
 * `<CR>` opens the line's match in the Editor window last used, as Vim's
 * quickfix (`resultKey`). The quickfix list itself is later.
 */

import { normalisePath } from "../../../model/pathNames";
import { vimError } from "../../../model/vimErrors";
import { machineFile } from "../../../model/workspaceFile";
import { Listeners } from "../../../model/listeners";
import type { DistributiveOmit } from "../../../model/distributiveOmit";
import { pickerClosed } from "../../../shell/picker/resume";
import type {
  EditorFileReadWire,
  EditorGrepMatchWire,
  EditorSearchEventWire,
  EditorSearchRequestWire,
} from "../../../ipc/editorFiles";
import type { DocumentSymbol } from "../../../model/languageRequests";
import { listedPlace, listLine } from "../../core/listLine";
import type { Key } from "../../core/types";
import { symbolItems } from "./symbols";
import { editBuffer } from "../../session/buffers";
import {
  bufferName,
  currentBuffer,
  currentWindow,
  currentWindowId,
  failed,
  isFailed,
  type Session,
  type SessionStep,
  type WindowId,
  isModified,
} from "../../session/model";
import { openPath } from "../../session/open";
import { openOutside } from "../openOutside";
import { splitWindow, type SplitSide, listBelow } from "../../session/windows";
import type { EditorController } from "../controller";
import {
  itemKey,
  type FoundItem,
  type PickerSource,
  type PickerStatus,
} from "./model";
import {
  inOrder,
  matcher,
  matchItem,
  parseGrepQuery,
  grepQueryText,
  matchPlace,
  type GrepQuery,
} from "./grep";
import type { ItemPreviewTarget } from "./preview";

/** How long the live grep waits after a keystroke before it searches. */
export const GREP_DEBOUNCE = 120;

/** A `picker:send`'s whole grep: the query, where it was sent from, the matches so far. */
interface SentGrep {
  readonly query: GrepQuery;
  readonly ignored: boolean;
  readonly from: WindowId;
  readonly matches: EditorGrepMatchWire[];
}

export interface PickerPorts {
  search(request: EditorSearchRequestWire): void;
  cancelSearch(id: number): void;
  /** A file of more than `atMost` bytes is not read: it says it is large. */
  readFile(path: string, atMost: number): Promise<EditorFileReadWire>;
}

/** Where a choice opens: this window, or a split on a side of it. */
export type OpenIn = "window" | SplitSide;

/** What a choice's modifiers open in: Command a split to the right (`:vs`), Command with Shift one below (`:sp`). */
export function openIn(choice: {
  readonly split: boolean;
  readonly alternate: boolean;
}): OpenIn {
  return choice.alternate ? "right" : choice.split ? "below" : "window";
}

/**
 * An open picker: its source's candidates and how its search stands, and
 * the query and the row as the one picker last said them (what the resume
 * opens again).
 */
export interface OpenPicker {
  readonly source: PickerSource;
  readonly items: readonly FoundItem[];
  readonly status: PickerStatus;
  readonly query: string;
  /** grep: in what `.gitignore` and its like leave out too. */
  readonly ignored: boolean;
  /** The row the person was on (`itemKey`). */
  readonly active?: string;
  /** Each opening's own: the one picker starts again from what is here. */
  readonly serial: number;
}

const LOADING: PickerStatus = { loading: true, capped: false };
const DONE: PickerStatus = { loading: false, capped: false };

export class Pickers {
  /** The open picker, or `undefined`. */
  private now: OpenPicker | undefined;
  private last: OpenPicker | undefined;
  private serial = 0;
  /** The row the one picker is on, by `itemKey`. */
  private activeId: string | undefined;
  /** The items by `itemKey`, for the list they were made from. */
  private byKey: {
    items: readonly FoundItem[];
    map: Map<string, FoundItem>;
  } = { items: [], map: new Map() };
  /** The open picker's own search. */
  private search: number | undefined;
  private nextId = 1;
  private readonly listeners = new Listeners<() => void>();
  /** grep: the query's regex (a match's length), the debounce, and whether the rows await a new search. */
  private grepRegex: RegExp | undefined;
  private replacing = false;
  /** The greps sent (`picker:send`), by their search, while they run: whatever picker opens meanwhile, each comes to its list. */
  private readonly sent = new Map<number, SentGrep>();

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
    return this.listeners.add(listener);
  }

  /** The Workspace's folder: what the files' paths are relative to. */
  get root(): string {
    return this.controller.session.root;
  }

  /** What the preview shows for the selected item. */
  previewTarget(): ItemPreviewTarget | undefined {
    const item =
      this.activeId === undefined ? undefined : this.item(this.activeId);
    return item && targetOf(this.controller.session, item);
  }

  // ---- opening -------------------------------------------------------------------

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
    if (here.file?.on === "toolchain") {
      // The picker's rows open machine paths.
      this.controller.sayCannot(
        "コンテナ内のファイルのシンボルはまだ一覧できません",
      );
      return;
    }
    const path = here.file?.path;
    if (path === undefined) {
      this.controller.sayCannot(
        "このバッファにはシンボルを一覧するファイルがありません",
      );
      return;
    }
    this.opened("symbols", symbolItems(symbols, path));
  }

  /** The resume (`pickResume`): the last picker as it was closed. */
  resume(): void {
    // Nothing to resume: the key does nothing.
    if (this.last === undefined) return;
    this.activeId = this.last.active;
    this.set({ ...this.last, serial: ++this.serial });
  }

  private opened(
    source: PickerSource,
    items: readonly FoundItem[],
    status: PickerStatus = DONE,
  ): void {
    this.activeId = undefined;
    this.set({
      source,
      items,
      status,
      query: "",
      ignored: false,
      serial: ++this.serial,
    });
  }

  // ---- in the picker ----------------------------------------------------------------

  /** The one picker's query, after its pause: live grep searches it. */
  queried(query: string): void {
    if (!this.now) return;
    this.now = { ...this.now, query };
    if (this.now.source === "grep") this.runGrep();
  }

  /** grep: whether it looks in the ignored files too; the query is searched again. */
  setIgnored(ignored: boolean): void {
    if (this.now === undefined || this.now.ignored === ignored) return;
    this.set({ ...this.now, ignored });
    this.runGrep();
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
    this.controller.runStep(step);
    if (!isFailed(step)) this.controller.focus();
  }

  /** Closed, with the query it had: kept as it was for the resume. */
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

  private item(key: string): FoundItem | undefined {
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

  /** An event of a search of main's: one sent, or this picker's when its id is the one going. */
  searchEvent(event: EditorSearchEventWire): void {
    const sent = this.sent.get(event.id);
    if (sent !== undefined) {
      this.collected(sent, event);
      return;
    }
    if (event.id !== this.search) return;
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
            ...event.paths.map((path): FoundItem => ({ kind: "file", path })),
          ],
        });
        break;
      case "matches": {
        const regex = this.grepRegex;
        this.set({
          ...now,
          items: inOrder([
            ...now.items.filter((item) => item.kind === "match"),
            ...event.matches.map((m) => matchItem(m, regex)),
          ]),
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
    this.startSearch({ kind: "grep", ...query, ignored: now.ignored });
  }

  /**
   * `picker:send`: the query as a whole grep, its matches to a result list. An
   * empty query does nothing (`lib/grep.lua`'s `send_to_rg`).
   */
  send(typed: string): void {
    const now = this.now;
    if (now?.source !== "grep") return;
    const query = parseGrepQuery(typed);
    if (query.pattern.trim() === "") return;
    const from = currentWindowId(this.controller.session);
    this.close(typed);
    const { ignored } = now;
    this.sent.set(this.request({ kind: "grep", ...query, ignored }), {
      query,
      ignored,
      from,
      matches: [],
    });
  }

  private collected(sent: SentGrep, event: EditorSearchEventWire): void {
    switch (event.kind) {
      case "files":
        return;
      case "matches":
        sent.matches.push(...event.matches);
        return;
      case "error":
        this.sent.delete(event.id);
        this.controller.report({
          summary: "検索できませんでした",
          detail: event.message,
        });
        return;
      case "done":
        this.sent.delete(event.id);
        this.showList(sent, event.capped);
        return;
    }
  }

  /**
   * The result list: a read-only buffer in a split below the window it was
   * sent from. A picker open by then keeps the window it opens in.
   */
  private showList(sent: SentGrep, capped: boolean): void {
    const { query, ignored } = sent;
    const matches = inOrder(sent.matches);
    if (matches.length === 0) {
      this.controller.say("一致する結果はありませんでした。");
      return;
    }
    const s = this.controller.session;
    const from = s.windows.has(sent.from) ? sent.from : currentWindowId(s);
    const { step } = listBelow(
      s,
      {
        title: `Grep: ${grepQueryText(query)}${ignored ? " --no-ignore" : ""}`,
        text: matches
          .map((match) => listLine(matchPlace(match), match.text))
          .join("\n"),
      },
      { window: from, focus: !this.open },
    );
    this.controller.runStep(step);
    if (isFailed(step)) return;
    // The list is on screen; that it was cut short is not.
    if (capped)
      this.controller.say(
        `一致が多いため、見つかった順に ${matches.length.toLocaleString()} 件で止めました。`,
      );
  }

  /**
   * A key in a window: `<CR>` in normal mode on a line of a result list
   * shows its match as Vim's quickfix does, in the Editor window last used
   * (`openOutside`), which switches its buffer — a jump there, `CTRL-O`
   * comes back — even when another window shows that file (`switchbuf`'s
   * `uselast`); the list itself is never replaced. With no Editor window
   * in the tab, the window that shows the file, else a new one above the
   * list. True when it was taken.
   */
  resultKey(key: Key): boolean {
    if (key !== "<CR>" || !this.editorIdle()) return false;
    const s = this.controller.session;
    const win = currentWindow(s);
    const list = s.buffers.get(win.buffer)?.list;
    if (list === undefined) return false;
    const m = this.controller.current();
    const cursors = m.engine.cursors;
    const head = cursors.cursors[cursors.primary].head;
    const target = listedPlace(m.model.getLineContent(head.lineNumber));
    if (target === undefined) return false;
    this.controller.runStep(
      openOutside(this.controller, {
        file: target.file,
        at: { lineNumber: target.line, column: target.column },
        beside: win.id,
        side: "above",
      }),
    );
    return true;
  }

  private startSearch(
    request: DistributiveOmit<EditorSearchRequestWire, "id">,
  ): void {
    this.search = this.request(request);
  }

  private request(
    request: DistributiveOmit<EditorSearchRequestWire, "id">,
  ): number {
    const id = this.nextId++;
    this.ports.search({ id, ...request });
    return id;
  }

  private cancelSearch(): void {
    if (this.search === undefined) return;
    this.ports.cancelSearch(this.search);
    this.search = undefined;
  }

  // ---- helpers ------------------------------------------------------------------------

  private editorIdle(): boolean {
    return !this.now && this.controller.current().engine.idle;
  }

  private set(state: OpenPicker): void {
    this.now = state;
    this.changed();
  }

  private changed(): void {
    this.listeners.tell();
  }
}

/**
 * The buffers `pickBuffers` lists: the listed ones, the current window's
 * alternate first (so opening it and `<CR>` is `CTRL-^`), then the others by number,
 * the current buffer last.
 */
export function bufferItems(session: Session): FoundItem[] {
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
      ...(b.file?.on === "machine" ? { path: b.file.path } : {}),
      modified: isModified(b),
    }));
}

/** The step that opens `item`: in the current window, or a split on `where`. */
export function openItem(
  session: Session,
  item: FoundItem,
  where: OpenIn,
): SessionStep {
  const split = where === "window" ? undefined : where;
  if (item.kind === "buffer") {
    if (!session.buffers.has(item.number)) {
      return failed(session, vimError.noBufferNumbered(item.number));
    }
    return split === undefined
      ? editBuffer(session, { buffer: item.number })
      : splitWindow(session, { side: split, buffer: item.number });
  }
  const { line, column } = targetOf(session, item);
  return openPath(session, {
    file: machineFile(item.path),
    ...(split === undefined ? {} : { split }),
    ...(line === undefined || column === undefined
      ? {}
      : { at: { lineNumber: line, column } }),
  });
}

/** Where `item` is, to preview and to open; none: a buffer with no file on the machine. */
function targetOf(
  session: Session,
  item: Exclude<FoundItem, { kind: "buffer" }>,
): ItemPreviewTarget;
function targetOf(
  session: Session,
  item: FoundItem,
): ItemPreviewTarget | undefined;
function targetOf(
  session: Session,
  item: FoundItem,
): ItemPreviewTarget | undefined {
  switch (item.kind) {
    case "file":
      return { path: normalisePath(session.root, item.path) };
    case "buffer":
      return item.path === undefined
        ? undefined
        : {
            path: item.path,
            line: session.buffers.get(item.number)?.lastCursor?.lineNumber,
          };
    case "match":
      return {
        path: normalisePath(session.root, item.path),
        line: item.line,
        column: item.column,
        length: item.length,
      };
    case "symbol":
      return { path: item.path, line: item.line, column: item.column };
  }
}
