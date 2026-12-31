/**
 * The Editor's pickers, opened by its entries (`core/actions/pickers.ts`) and
 * drawn by `Picker.tsx`. What is searched, and in what order it is shown, is
 * `docs/editor.md`, "Finding files and text". The quickfix list itself is
 * later.
 */

import type { LayoutDirection } from "../../../model/layoutPlaces";
import { normalisePath } from "../../../model/pathNames";
import { vimError } from "../../../model/vimErrors";
import { machineFile } from "../../../model/workspaceFile";
import { Listeners } from "../../../model/listeners";
import type { DistributiveOmit } from "../../../model/distributiveOmit";
import { pickerClosed, type PickerStood } from "../../../shell/picker/resume";
import type {
  EditorGrepMatchWire,
  EditorSearchEventWire,
  EditorSearchRequestWire,
} from "../../../ipc/editorFiles";
import type { DocumentSymbol } from "../../../model/languageRequests";
import { listedPlace, listLine } from "../../core/listLine";
import { primaryOf, type Key } from "../../core/types";
import { symbolItems } from "./symbols";
import { editBuffer, listedInOrder } from "../../session/buffers";
import {
  bufferName,
  currentBuffer,
  currentWindow,
  currentWindowId,
  failed,
  isFailed,
  machinePath,
  type Session,
  type SessionStep,
  isModified,
} from "../../session/model";
import type { PageId } from "../../../model/ids";
import { openPath } from "../../session/open";
import { openOutside } from "../openOutside";
import { splitWindow, listBelow } from "../../session/windows";
import type { EditorController } from "../controller";
import {
  endedStatus,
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
import { cutShortWords } from "./fileRow";
import type { ItemPreviewPorts, ItemPreviewTarget } from "./preview";
import type { PickerChoice } from "../../../shell/components/shell/Picker";

/** A `picker:send`'s whole grep, sent from the window `from`. */
interface SentGrep {
  readonly query: GrepQuery;
  readonly ignored: boolean;
  readonly from: PageId;
  readonly matches: EditorGrepMatchWire[];
}

export interface PickerPorts extends Pick<ItemPreviewPorts, "readFile"> {
  search(request: EditorSearchRequestWire): void;
  cancelSearch(id: number): void;
}

export type OpenIn = "window" | LayoutDirection;

export function openIn(
  choice: Pick<PickerChoice, "split" | "alternate">,
): OpenIn {
  return choice.alternate ? "right" : choice.split ? "down" : "window";
}

/**
 * The query and the row are as the one picker last said them: what the resume
 * opens again.
 */
export interface OpenPicker extends PickerStood {
  readonly source: PickerSource;
  readonly items: readonly FoundItem[];
  readonly status: PickerStatus;
  /** A grep looks in what `.gitignore` and its like leave out too. */
  readonly ignored: boolean;
  /** Each opening's own: the one picker starts again from what is here. */
  readonly serial: number;
}

const LOADING: PickerStatus = { loading: true, capped: false };
const DONE: PickerStatus = { loading: false, capped: false };

export class Pickers {
  private now: OpenPicker | undefined;
  private last: OpenPicker | undefined;
  private serial = 0;
  /** The row the one picker is on, by `itemKey`. */
  private activeId: string | undefined;
  /** By `itemKey`, for the list they were made from. */
  private byKey: {
    items: readonly FoundItem[];
    map: Map<string, FoundItem>;
  } = { items: [], map: new Map() };
  /** The open picker's own search; events of another are not its. */
  private search: number | undefined;
  private nextId = 1;
  private readonly listeners = new Listeners<() => void>();
  /** The grep's rows wait for the new search's first answer to replace them. */
  private grepRegex: RegExp | undefined;
  private replacing = false;
  /** The greps sent, by their search, while they run. */
  private readonly sent = new Map<number, SentGrep>();

  constructor(
    private readonly controller: EditorController,
    private readonly ports: PickerPorts,
  ) {}

  get state(): OpenPicker | undefined {
    return this.now;
  }

  get open(): boolean {
    return this.now !== undefined;
  }

  subscribe(listener: () => void): () => void {
    return this.listeners.add(listener);
  }

  get root(): string {
    return this.controller.session.root;
  }

  previewTarget(): ItemPreviewTarget | undefined {
    const item =
      this.activeId === undefined ? undefined : this.item(this.activeId);
    return item && targetOf(this.controller.session, item);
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

  /** The last picker as it was closed. */
  resume(): void {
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
      active: undefined,
      ignored: false,
      serial: ++this.serial,
    });
  }

  /** The one picker's query, once the typing has settled. */
  queried(query: string): void {
    if (!this.now) return;
    this.now = { ...this.now, query };
    if (this.now.source === "grep") this.runGrep();
  }

  setIgnored(ignored: boolean): void {
    if (this.now === undefined || this.now.ignored === ignored) return;
    this.set({ ...this.now, ignored });
    this.runGrep();
  }

  activeChanged(key: string | undefined): void {
    if (key === this.activeId) return;
    this.activeId = key;
    this.changed();
  }

  /** The one picker's field takes the keys again. Set by `Picker.tsx`. */
  focusQuery: () => void = () => undefined;

  /**
   * A key reached the page's listeners while a picker is open: its field had
   * lost the focus. It takes the focus back, and the next key is its.
   */
  strayKey(): void {
    if (this.open) this.focusQuery();
  }

  choose(choice: PickerChoice): void {
    const item = this.item(choice.row.id);
    if (!item) return;
    this.close(choice.query);
    const s = this.controller.session;
    const step = openItem(s, item, openIn(choice));
    if (!isFailed(step)) this.controller.markJump(currentWindowId(s));
    this.controller.runStep(step);
    if (!isFailed(step)) this.controller.focus();
  }

  /** `query`: what it had when it was closed. */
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
    // The window's resume key reopens it too.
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
      case "error":
        this.search = undefined;
        this.set({ ...now, status: endedStatus(event) });
        break;
    }
  }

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

  /** An empty query does nothing. */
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
   * Below the window it was sent from. A picker open by then keeps the window
   * it opens in.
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
      { windowId: from, focus: !this.open },
    );
    this.controller.runStep(step);
    if (isFailed(step)) return;
    // The list is on screen; that it was cut short is not.
    if (capped) this.controller.say(cutShortWords("一致", matches.length));
  }

  /**
   * `<CR>` in normal mode on a line of a result list shows its match in the
   * Editor window last used, as Vim's quickfix does (`switchbuf`'s `uselast`);
   * the list itself is never replaced. True when the key was taken.
   */
  resultKey(key: Key): boolean {
    if (key !== "<CR>" || !this.editorIdle()) return false;
    const s = this.controller.session;
    const win = currentWindow(s);
    const list = s.buffers.get(win.bufferId)?.list;
    if (list === undefined) return false;
    const m = this.controller.current();
    const cursors = m.engine.cursors;
    const head = primaryOf(cursors).head;
    const target = listedPlace(m.model.getLineContent(head.lineNumber));
    if (target === undefined) return false;
    this.controller.runStep(
      openOutside(this.controller, {
        file: target.file,
        at: { lineNumber: target.line, column: target.column },
        beside: win.id,
        side: "up",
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
 * The current window's alternate first (so opening the picker and `<CR>` is
 * `CTRL-^`), then the others by number, the current buffer last.
 */
export function bufferItems(session: Session): FoundItem[] {
  const win = currentWindow(session);
  const listed = listedInOrder(session);
  const rank = (n: number) =>
    n === win.alternate ? 0 : n === win.bufferId ? 2 : 1;
  return listed
    .sort((a, b) => rank(a.number) - rank(b.number))
    .map((b) => ({ b, path: machinePath(b) }))
    .map(({ b, path }) => ({
      kind: "buffer",
      number: b.number,
      name: bufferName(session, b),
      ...(path === undefined ? {} : { path }),
      modified: isModified(b),
    }));
}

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
      ? editBuffer(session, { bufferId: item.number })
      : splitWindow(session, {
          side: split,
          on: { kind: "buffer", bufferId: item.number },
        });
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

/** Undefined for a buffer with no file on the machine. */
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
