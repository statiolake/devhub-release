/**
 * The session as main keeps it per Workspace (`docs/editor.md`
 * "Persistence", `editor-sessions.json`): the buffer list with paths,
 * numbers and last cursors, each window's buffer, cursors and alternate,
 * and the next numbers. Where the windows are is the layout tree's, kept
 * with the Workspace; the tree and the windows agree as it reads them
 * (`main/pane/editorPages.ts`). Modified text is hot exit's (F12), not
 * this: a restored buffer is unmodified until F12 says otherwise.
 *
 * Parsing checks everything and keeps what is sound: a window whose buffer
 * is gone is dropped. A session of an older DevHub keeps its buffers and
 * windows; the tab pages it laid them out in are not read (the tree takes
 * in a window it has no place for as a tab of its own). Junk is never an
 * error.
 */

import type { CursorPlaces, Pos } from "../core/types";
import {
  emptySession,
  ok,
  type BufferEntry,
  type BufferNumber,
  type ListContent,
  type Effect,
  type Session,
  type Step,
  type Win,
  type WindowId,
} from "./model";

/**
 * 3: no tab pages (the layout tree places the windows). 2: a container
 * file's buffer says so (`on`). Versions 1 and 2 are read, their tab pages
 * left; an older DevHub starts afresh from a version-3 one.
 */
const VERSION = 3;

interface StoredBuffer {
  readonly number: number;
  readonly kind: BufferEntry["kind"];
  readonly path?: string;
  readonly on?: "toolchain";
  readonly listed: boolean;
  readonly lastCursor?: Pos;
  readonly list?: ListContent;
  readonly previewOf?: number;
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
      ...(b.previewOf !== undefined ? { previewOf: b.previewOf } : {}),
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
  return JSON.stringify({
    version: VERSION,
    next: session.next,
    buffers,
    windows,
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

/**
 * The session `raw` holds, restored, with the effects that make it live:
 * the windows (each has an engine; the page makes Monaco editors for those
 * whose places are on screen) and the buffers they show. Every buffer
 * starts unloaded and unmodified; restored cursors are clamped to the text
 * by the page. Anything unsound gives the empty editor.
 */
export function parseSession(raw: string | undefined, root: string): Step {
  let parsed: unknown;
  try {
    parsed = raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const fresh = (after?: Session["next"]) => emptySession(root, after);
  if (
    !isObject(parsed) ||
    (parsed.version !== VERSION && parsed.version !== 2 && parsed.version !== 1)
  )
    return fresh();
  const n = parsed.next;
  if (!isObject(n) || !isNumber(n.buffer) || !isNumber(n.window)) {
    return fresh();
  }
  const buffers = new Map<BufferNumber, BufferEntry>();
  for (const b of Array.isArray(parsed.buffers) ? parsed.buffers : []) {
    if (!isObject(b) || !isNumber(b.number) || buffers.has(b.number)) continue;
    const kind = b.kind;
    if (
      kind !== "file" &&
      kind !== "untitled" &&
      kind !== "list" &&
      kind !== "preview" &&
      kind !== "lspTrace" &&
      kind !== "files"
    ) {
      continue;
    }
    const list = kind === "list" ? asList(b.list) : undefined;
    if (kind === "list" && list === undefined) continue;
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
      ...(kind === "preview" || kind === "lspTrace" || kind === "files"
        ? { readOnly: true }
        : {}),
      ...(kind === "preview" && isNumber(b.previewOf)
        ? { previewOf: b.previewOf }
        : {}),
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
  const next = {
    buffer: Math.max(n.buffer, ...[...buffers.keys()].map((b) => b + 1)),
    window: Math.max(n.window, ...[...windows.keys()].map((w) => w + 1)),
  };
  const effects: Effect[] = [];
  for (const win of windows.values()) {
    const entry = buffers.get(win.buffer) as BufferEntry;
    if (!entry.loaded) {
      effects.push({ type: "loadBuffer", buffer: win.buffer });
      buffers.set(win.buffer, { ...entry, loaded: true });
    }
    effects.push({ type: "openWindow", window: win.id });
  }
  return ok({ root, buffers, windows, next }, effects);
}
