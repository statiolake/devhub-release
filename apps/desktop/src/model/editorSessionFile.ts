/**
 * A Workspace's kept Editor session as it is written: its shape, and the one
 * reading of it, for the Editor's page, which restores it
 * (`editor/session/persist.ts`), and for main, which reads its windows before
 * a page has started (`keptWindows`, `editorSession.ts`).
 *
 * Reading checks everything and keeps what is sound: a window whose buffer
 * is gone is dropped. A session of an older DevHub keeps its buffers and
 * windows; the tab pages it laid them out in are not read (the tree takes
 * in a window it has no place for as a tab of its own). Junk is never an
 * error.
 */

import { machineFile, type FileRef } from "./workspaceFile.js";

/**
 * A file as what is kept on disk names it (this file, a hot exit's backup):
 * without `on`, the machine's.
 */
export interface StoredFile {
  readonly path?: string;
  readonly on?: "toolchain";
}

export function storedFile(file: FileRef | undefined): StoredFile {
  if (file === undefined) return {};
  return file.on === "machine"
    ? { path: file.path }
    : { path: file.path, on: file.on };
}

/**
 * The file `stored` names: undefined when it names none, "unsound" when
 * what it says is no file (a path that is not absolute, a side without one).
 */
export function fileOfStored(stored: {
  readonly path?: unknown;
  readonly on?: unknown;
}): FileRef | "unsound" | undefined {
  const { path, on } = stored;
  if (path === undefined) return on === undefined ? undefined : "unsound";
  if (typeof path !== "string" || !path.startsWith("/")) return "unsound";
  if (on === undefined) return machineFile(path);
  return on === "toolchain" ? { on, path } : "unsound";
}

/**
 * 3: no tab pages (the layout tree places the windows). 2: a container
 * file's buffer says so (`on`). Versions 1 and 2 are read, their tab pages
 * left; an older DevHub starts afresh from a version-3 one.
 */
export const EDITOR_SESSION_VERSION = 3;

interface StoredPos {
  readonly lineNumber: number;
  readonly column: number;
}

/** At least one cursor, and which is the primary. */
interface StoredCursors {
  readonly cursors: readonly {
    readonly head: StoredPos;
    readonly anchor: StoredPos;
  }[];
  readonly primary: number;
}

interface StoredList {
  readonly title: string;
  readonly text: string;
  readonly output?: string;
  readonly about?: number;
}

/** What a buffer of the Editor is (`BufferEntry.kind`, `editor/session/model.ts`). */
export type BufferKind = (typeof BUFFER_KINDS)[number];

const BUFFER_KINDS = [
  "file",
  "untitled",
  "list",
  "preview",
  "lspTrace",
  "files",
] as const;

/** A buffer whose text is the person's: a list's is the session's own, and the preview, the LSP trace and the file tree have none. */
export type WrittenKind = Extract<BufferKind, "file" | "untitled">;

export function isWrittenKind(kind: BufferKind): kind is WrittenKind {
  return kind === "file" || kind === "untitled";
}

export interface StoredBuffer {
  readonly number: number;
  readonly kind: BufferKind;
  /** A `file`'s, and no other's. */
  readonly file?: FileRef;
  readonly listed: boolean;
  readonly lastCursor?: StoredPos;
  readonly list?: StoredList;
  readonly previewOf?: number;
}

export interface StoredWindow {
  readonly id: number;
  readonly buffer: number;
  readonly alternate?: number;
  readonly cursors: readonly {
    readonly buffer: number;
    readonly places: StoredCursors;
  }[];
}

export interface StoredSession {
  /** The numbers the next buffer and window get. */
  readonly next: { readonly buffer: number; readonly window: number };
  readonly buffers: readonly StoredBuffer[];
  readonly windows: readonly StoredWindow[];
}

export function storedText(session: StoredSession): string {
  return JSON.stringify({
    version: EDITOR_SESSION_VERSION,
    ...session,
    buffers: session.buffers.map(({ number, kind, file, ...rest }) => ({
      number,
      kind,
      ...storedFile(file),
      ...rest,
    })),
  });
}

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

function asPos(v: unknown): StoredPos | undefined {
  return isObject(v) && isNumber(v.lineNumber) && isNumber(v.column)
    ? { lineNumber: v.lineNumber, column: v.column }
    : undefined;
}

function asList(v: unknown): StoredList | undefined {
  if (!isObject(v) || typeof v.title !== "string" || typeof v.text !== "string")
    return undefined;
  return {
    title: v.title,
    text: v.text,
    ...(typeof v.output === "string" ? { output: v.output } : {}),
    ...(isNumber(v.about) ? { about: v.about } : {}),
  };
}

function asPlaces(v: unknown): StoredCursors | undefined {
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

/** The session `raw` holds; undefined when there is none, or it is no session. */
export function readStored(raw: string | undefined): StoredSession | undefined {
  let parsed: unknown;
  try {
    parsed = raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (
    !isObject(parsed) ||
    (parsed.version !== EDITOR_SESSION_VERSION &&
      parsed.version !== 2 &&
      parsed.version !== 1)
  )
    return undefined;
  const n = parsed.next;
  if (!isObject(n) || !isNumber(n.buffer) || !isNumber(n.window))
    return undefined;
  const buffers = new Map<number, StoredBuffer>();
  for (const b of Array.isArray(parsed.buffers) ? parsed.buffers : []) {
    if (!isObject(b) || !isNumber(b.number) || buffers.has(b.number)) continue;
    const kind = BUFFER_KINDS.find((one) => one === b.kind);
    if (kind === undefined) continue;
    const list = kind === "list" ? asList(b.list) : undefined;
    if (kind === "list" && list === undefined) continue;
    const file = fileOfStored(b);
    if (file === "unsound" || (file !== undefined) !== (kind === "file"))
      continue;
    const lastCursor = asPos(b.lastCursor);
    buffers.set(b.number, {
      number: b.number,
      kind,
      ...(file === undefined ? {} : { file }),
      listed: b.listed !== false,
      ...(lastCursor ? { lastCursor } : {}),
      ...(list ? { list } : {}),
      ...(kind === "preview" && isNumber(b.previewOf)
        ? { previewOf: b.previewOf }
        : {}),
    });
  }
  const windows = new Map<number, StoredWindow>();
  for (const w of Array.isArray(parsed.windows) ? parsed.windows : []) {
    if (!isObject(w) || !isNumber(w.id) || windows.has(w.id)) continue;
    if (!isNumber(w.buffer) || !buffers.has(w.buffer)) continue;
    const cursors = new Map<number, StoredCursors>();
    for (const c of Array.isArray(w.cursors) ? w.cursors : []) {
      const places = isObject(c) ? asPlaces(c.places) : undefined;
      if (
        isObject(c) &&
        isNumber(c.buffer) &&
        buffers.has(c.buffer) &&
        places
      ) {
        cursors.set(c.buffer, places);
      }
    }
    windows.set(w.id, {
      id: w.id,
      buffer: w.buffer,
      ...(isNumber(w.alternate) && buffers.has(w.alternate)
        ? { alternate: w.alternate }
        : {}),
      cursors: [...cursors].map(([buffer, places]) => ({ buffer, places })),
    });
  }
  return {
    next: {
      buffer: Math.max(n.buffer, ...[...buffers.keys()].map((b) => b + 1)),
      window: Math.max(n.window, ...[...windows.keys()].map((w) => w + 1)),
    },
    buffers: [...buffers.values()],
    windows: [...windows.values()],
  };
}
