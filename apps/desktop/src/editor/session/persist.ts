/**
 * The session as main keeps it per Workspace (`docs/editor.md`
 * "Persistence", `editor-sessions.json`): tab pages, layouts, the buffer
 * list with paths, numbers and last cursors, each window's cursors and
 * alternate, and the next numbers. Modified text is hot exit's (F12), not
 * this: a restored buffer is unmodified until F12 says otherwise.
 *
 * Parsing checks everything and keeps what is sound: a window whose buffer
 * is gone, a tab page whose layout names a window twice or one that is not
 * there, are dropped; with no tab page left it is the empty editor. Junk is
 * never an error.
 */

import type { CursorPlaces, Pos } from "../core/types";
import { leaf, normalise, windowsOf, type LayoutNode } from "./layout";
import {
  emptySession,
  ok,
  type BufferEntry,
  type BufferNumber,
  type ListContent,
  type PageContent,
  type Effect,
  type Session,
  type Step,
  type TabPage,
  type Win,
  type WindowId,
} from "./model";

/**
 * 2: a container file's buffer says so (`on`). A version-1 session is
 * read (it has none); an older DevHub starts afresh from a version-2 one
 * rather than open a container's path on the machine.
 */
const VERSION = 2;

interface StoredBuffer {
  readonly number: number;
  readonly kind: BufferEntry["kind"];
  readonly path?: string;
  readonly on?: "toolchain";
  readonly listed: boolean;
  readonly lastCursor?: Pos;
  readonly list?: ListContent;
  readonly page?: PageContent;
}

interface StoredWindow {
  readonly id: number;
  readonly buffer: number;
  readonly alternate?: number;
  readonly cursors: readonly {
    readonly buffer: number;
    readonly places: CursorPlaces;
  }[];
}

interface StoredTab {
  readonly id: number;
  readonly layout: LayoutNode;
  readonly current: number;
  readonly previous?: number;
}

export function serializeSession(session: Session): string {
  const buffers: StoredBuffer[] = [...session.buffers.values()]
    .sort((a, b) => a.number - b.number)
    .map((b) => ({
      number: b.number,
      kind: b.kind,
      ...(b.path !== undefined ? { path: b.path } : {}),
      ...(b.on !== undefined ? { on: b.on } : {}),
      listed: b.listed,
      ...(b.lastCursor ? { lastCursor: b.lastCursor } : {}),
      ...(b.list ? { list: b.list } : {}),
      ...(b.page ? { page: b.page } : {}),
    }));
  const windows: StoredWindow[] = [...session.windows.values()].map((w) => ({
    id: w.id,
    buffer: w.buffer,
    ...(w.alternate !== undefined ? { alternate: w.alternate } : {}),
    cursors: [...w.cursorsByBuffer].map(([buffer, places]) => ({
      buffer,
      places,
    })),
  }));
  const tabs: StoredTab[] = session.tabPages.map((t) => ({
    id: t.id,
    layout: t.layout,
    current: t.current,
    ...(t.previous !== undefined ? { previous: t.previous } : {}),
  }));
  return JSON.stringify({
    version: VERSION,
    next: session.next,
    buffers,
    windows,
    tabs,
    currentTab: session.currentTab,
  });
}

// ---- checking --------------------------------------------------------------------------

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

function asPos(v: unknown): Pos | undefined {
  return isObject(v) && isNumber(v.lineNumber) && isNumber(v.column)
    ? { lineNumber: v.lineNumber, column: v.column }
    : undefined;
}

function asList(v: unknown): ListContent | undefined {
  if (!isObject(v) || typeof v.title !== "string" || typeof v.text !== "string")
    return undefined;
  return {
    title: v.title,
    text: v.text,
    ...(isNumber(v.from) ? { from: v.from } : {}),
    ...(typeof v.output === "string" ? { output: v.output } : {}),
    ...(isNumber(v.about) ? { about: v.about } : {}),
  };
}

function asPage(v: unknown): PageContent | undefined {
  if (
    !isObject(v) ||
    typeof v.extension !== "string" ||
    typeof v.title !== "string"
  )
    return undefined;
  return { extension: v.extension, title: v.title };
}

function asPlaces(v: unknown): CursorPlaces | undefined {
  if (!isObject(v) || !Array.isArray(v.cursors) || v.cursors.length === 0) {
    return undefined;
  }
  const cursors = [];
  for (const c of v.cursors) {
    const head = isObject(c) ? asPos(c.head) : undefined;
    const anchor = isObject(c) ? asPos(c.anchor) : undefined;
    if (!head || !anchor) return undefined;
    cursors.push({ head, anchor });
  }
  const primary = v.primary;
  if (
    typeof primary !== "number" ||
    !Number.isInteger(primary) ||
    primary < 0 ||
    primary >= cursors.length
  ) {
    return undefined;
  }
  return { cursors, primary };
}

function asLayout(v: unknown): LayoutNode | undefined {
  if (!isObject(v)) return undefined;
  if (v.kind === "window")
    return isNumber(v.window) ? leaf(v.window) : undefined;
  if ((v.kind !== "row" && v.kind !== "column") || !Array.isArray(v.children)) {
    return undefined;
  }
  const children = [];
  for (const c of v.children) {
    if (!isObject(c)) return undefined;
    const node = asLayout(c.node);
    const size = c.size;
    if (
      !node ||
      typeof size !== "number" ||
      !(size > 0) ||
      !Number.isFinite(size)
    ) {
      return undefined;
    }
    children.push({ node, size });
  }
  if (children.length === 0) return undefined;
  return normalise({ kind: v.kind, children });
}

/**
 * The session `raw` holds, restored, with the effects that make it live:
 * the windows (every tab page's, so each has an engine; the page makes
 * Monaco editors for the current page's) and the buffers they show. Every
 * buffer starts unloaded and unmodified; restored cursors are clamped to
 * the text by the page. Anything unsound gives the empty editor.
 */
export function parseSession(raw: string | undefined, root: string): Step {
  let parsed: unknown;
  try {
    parsed = raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const fresh = (after?: Session["next"]) => emptySession(root, after);
  if (!isObject(parsed) || (parsed.version !== VERSION && parsed.version !== 1))
    return fresh();
  const n = parsed.next;
  if (
    !isObject(n) ||
    !isNumber(n.buffer) ||
    !isNumber(n.window) ||
    !isNumber(n.tab)
  ) {
    return fresh();
  }
  const buffers = new Map<BufferNumber, BufferEntry>();
  for (const b of Array.isArray(parsed.buffers) ? parsed.buffers : []) {
    if (!isObject(b) || !isNumber(b.number) || buffers.has(b.number)) continue;
    const kind = b.kind;
    if (
      kind !== "file" &&
      kind !== "untitled" &&
      kind !== "page" &&
      kind !== "list" &&
      kind !== "preview" &&
      kind !== "lspTrace"
    ) {
      continue;
    }
    const list = kind === "list" ? asList(b.list) : undefined;
    if (kind === "list" && list === undefined) continue;
    const page = kind === "page" ? asPage(b.page) : undefined;
    if (kind === "page" && page === undefined) continue;
    if (
      kind === "file" &&
      (typeof b.path !== "string" || !b.path.startsWith("/"))
    ) {
      continue;
    }
    if (b.on !== undefined && (b.on !== "toolchain" || kind !== "file"))
      continue;
    const lastCursor = asPos(b.lastCursor);
    buffers.set(b.number, {
      number: b.number,
      kind,
      ...(typeof b.path === "string" ? { path: b.path } : {}),
      ...(b.on === "toolchain" ? { on: "toolchain" as const } : {}),
      listed: b.listed !== false,
      loaded: false,
      modified: false,
      ...(lastCursor ? { lastCursor } : {}),
      ...(list ? { list, readOnly: true } : {}),
      ...(page ? { page, readOnly: true } : {}),
      ...(kind === "preview" || kind === "lspTrace" ? { readOnly: true } : {}),
    });
  }
  const windows = new Map<WindowId, Win>();
  for (const w of Array.isArray(parsed.windows) ? parsed.windows : []) {
    if (!isObject(w) || !isNumber(w.id) || windows.has(w.id)) continue;
    if (!isNumber(w.buffer) || !buffers.has(w.buffer)) continue;
    const cursorsByBuffer = new Map<BufferNumber, CursorPlaces>();
    for (const c of Array.isArray(w.cursors) ? w.cursors : []) {
      const places = isObject(c) ? asPlaces(c.places) : undefined;
      if (
        isObject(c) &&
        isNumber(c.buffer) &&
        buffers.has(c.buffer) &&
        places
      ) {
        cursorsByBuffer.set(c.buffer, places);
      }
    }
    windows.set(w.id, {
      id: w.id,
      buffer: w.buffer,
      ...(isNumber(w.alternate) && buffers.has(w.alternate)
        ? { alternate: w.alternate }
        : {}),
      cursorsByBuffer,
    });
  }
  const placed = new Set<WindowId>();
  const tabPages: TabPage[] = [];
  const storedTabs = Array.isArray(parsed.tabs) ? parsed.tabs : [];
  let currentTab = 0;
  storedTabs.forEach((t, i) => {
    if (!isObject(t) || !isNumber(t.id)) return;
    const layout = asLayout(t.layout);
    if (!layout) return;
    const ids = windowsOf(layout);
    if (
      new Set(ids).size !== ids.length ||
      ids.some((id) => !windows.has(id) || placed.has(id)) ||
      tabPages.some((p) => p.id === t.id)
    ) {
      return;
    }
    ids.forEach((id) => placed.add(id));
    const current =
      isNumber(t.current) && ids.includes(t.current) ? t.current : ids[0];
    const previous =
      isNumber(t.previous) && ids.includes(t.previous) && t.previous !== current
        ? t.previous
        : undefined;
    if (i === parsed.currentTab) currentTab = tabPages.length;
    tabPages.push({
      id: t.id,
      layout,
      current,
      ...(previous !== undefined ? { previous } : {}),
    });
  });
  const next = {
    buffer: Math.max(n.buffer, ...[...buffers.keys()].map((b) => b + 1)),
    window: Math.max(n.window, ...[...windows.keys()].map((w) => w + 1)),
    tab: Math.max(n.tab, ...tabPages.map((t) => t.id + 1)),
  };
  if (tabPages.length === 0) return fresh(next);
  for (const id of [...windows.keys()]) {
    if (!placed.has(id)) windows.delete(id);
  }
  const effects: Effect[] = [];
  const loaded = new Set<BufferNumber>();
  for (const tab of tabPages) {
    for (const id of windowsOf(tab.layout)) {
      const win = windows.get(id) as Win;
      if (!loaded.has(win.buffer)) {
        loaded.add(win.buffer);
        effects.push({ type: "loadBuffer", buffer: win.buffer });
        buffers.set(win.buffer, {
          ...(buffers.get(win.buffer) as BufferEntry),
          loaded: true,
        });
      }
      effects.push({ type: "openWindow", window: id });
    }
  }
  return ok({ root, buffers, windows, tabPages, currentTab, next }, effects);
}
