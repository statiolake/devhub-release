/**
 * A Workspace's kept Editor session as it is written: its shape, and the one
 * reading of it, for the Editor's page, which restores it
 * (`editor/session/persist.ts`), and for main, which reads its windows before
 * a page has started (`keptWindows`, `editorSession.ts`).
 *
 * Reading checks everything and keeps what is sound: a window whose buffer
 * is gone is dropped. Junk is never an error.
 */

import type { CursorPlaces } from "./cursorPlaces.js";
import type { BufferId } from "./editorIds.js";
import { isId, mintId, type PageId } from "./ids.js";
import { jsonIn } from "./jsonValue.js";
import { isWhole } from "./wholeNumber.js";
import { ok, refused, type Result } from "./result.js";
import type { Pos } from "../../../../packages/extension-api/devhub.js";
import { pathMoved } from "./pathWithin.js";
import { isRecord, listIn } from "./record.js";
import { machineFile, type FileRef } from "./workspaceFile.js";
import { isAbsolutePath } from "./pathNames.js";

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
 * The file `stored` names, if it names one; refused when what it says is no
 * file (a path that is not absolute, a side without one).
 */
export function fileOfStored(stored: {
  readonly path?: unknown;
  readonly on?: unknown;
}): Result<FileRef | undefined> {
  const unsound = refused("what it calls its file is none");
  const { path, on } = stored;
  if (path === undefined) return on === undefined ? ok(undefined) : unsound;
  if (typeof path !== "string" || !isAbsolutePath(path)) return unsound;
  if (on === undefined) return ok(machineFile(path));
  return on === "toolchain" ? ok({ on, path }) : unsound;
}

/**
 * 4: a window's id is its page's, and it has a number. 3: no tab pages (the
 * layout tree places the windows). 2: a container file's buffer says so (`on`).
 */
export const EDITOR_SESSION_VERSION = 4;

/**
 * A session of an older DevHub, each window with an id made for it; undefined
 * for one that needs none. Main does it once, as it reads what is kept, and
 * writes it: read twice, a window would be two pages.
 */
export function windowsGivenIds(raw: string): string | undefined {
  const session = jsonIn(raw);
  if (
    !isRecord(session) ||
    !isWhole(session.version, 1) ||
    session.version >= EDITOR_SESSION_VERSION
  )
    return undefined;
  const ids = new Map<unknown, PageId>();
  const windows = listIn(session.windows).flatMap((one) => {
    if (!isRecord(one) || ids.has(one.id)) return [];
    const id = mintId<PageId>();
    ids.set(one.id, id);
    return [{ ...one, id, number: one.id }];
  });
  return JSON.stringify({
    version: EDITOR_SESSION_VERSION,
    next: session.next,
    windows,
    buffers: listIn(session.buffers).map((one) =>
      isRecord(one) && one.previewOf !== undefined
        ? { ...one, previewOf: ids.get(one.previewOf) }
        : one,
    ),
  });
}

export interface StoredList {
  readonly title: string;
  readonly text: string;
  /**
   * The command whose output it is (`:ls`, `:lsp info`): one buffer per
   * command, its text replaced at each run.
   */
  readonly output?: string;
  /** An output about one buffer (`:lsp info`'s): that buffer, whose state it follows. */
  readonly about?: number;
}

/**
 * `list`: of no file, its text made with it, read-only, shown by its title.
 * `preview` (`docs/editor.md`, "Markdown preview"), `lspTrace`
 * (`docs/language-servers.md`, "The LSP trace") and `files` (the file tree) are
 * drawn by the page.
 */
export type BufferKind = (typeof BUFFER_KINDS)[number];

const BUFFER_KINDS = [
  "file",
  "untitled",
  "list",
  "preview",
  "lspTrace",
  "files",
] as const;

/** Its text is the person's. */
export type WrittenKind = Extract<BufferKind, "file" | "untitled">;

export function isWrittenKind(kind: BufferKind): kind is WrittenKind {
  return kind === "file" || kind === "untitled";
}

/** A buffer without a text: its window draws something of its own over the editor, whose nothing is no line to stand on and nothing to search. */
export type DrawnKind = Exclude<BufferKind, WrittenKind | "list">;

export function isDrawnKind(kind: BufferKind): kind is DrawnKind {
  return !isWrittenKind(kind) && kind !== "list";
}

export interface StoredBuffer {
  readonly number: number;
  readonly kind: BufferKind;
  /** A `file`'s, and no other's, its path normalised (`normalisePath`). */
  readonly file?: FileRef;
  /** In the buffer list (`:ls`); `:bd` unlists. */
  readonly listed: boolean;
  /** The primary cursor, last known (`:ls`'s `line N`, where a new window starts). */
  readonly lastCursor?: Pos;
  readonly list?: StoredList;
  /**
   * A `preview`'s: the Editor window whose Markdown buffer it draws. It belongs
   * to no buffer.
   */
  readonly previewOf?: PageId;
}

export interface StoredWindow {
  readonly id: PageId;
  readonly number: number;
  readonly buffer: BufferId;
  readonly alternate?: BufferId;
  readonly cursors: readonly {
    readonly buffer: BufferId;
    readonly places: CursorPlaces;
  }[];
}

export interface StoredSession {
  readonly next: {
    readonly buffer: BufferId;
    /** Its number. */
    readonly window: number;
  };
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

function asPos(v: unknown): Pos | undefined {
  return isRecord(v) && isWhole(v.lineNumber, 1) && isWhole(v.column, 1)
    ? { lineNumber: v.lineNumber, column: v.column }
    : undefined;
}

function asList(v: unknown): StoredList | undefined {
  if (!isRecord(v) || typeof v.title !== "string" || typeof v.text !== "string")
    return undefined;
  return {
    title: v.title,
    text: v.text,
    ...(typeof v.output === "string" ? { output: v.output } : {}),
    ...(isWhole(v.about, 1) ? { about: v.about } : {}),
  };
}

function asPlaces(v: unknown): CursorPlaces | undefined {
  if (!isRecord(v) || !Array.isArray(v.cursors) || v.cursors.length === 0) {
    return undefined;
  }
  const cursors = [];
  for (const c of v.cursors) {
    const head = isRecord(c) ? asPos(c.head) : undefined;
    const anchor = isRecord(c) ? asPos(c.anchor) : undefined;
    if (!head || !anchor) return undefined;
    cursors.push({ head, anchor });
  }
  const primary = v.primary;
  if (!isWhole(primary, 0) || primary >= cursors.length) {
    return undefined;
  }
  return { cursors, primary };
}

/** A container's own paths stay. */
export function fileMoved(file: FileRef, from: string, to: string): FileRef {
  const path =
    file.on === "machine" ? pathMoved(file.path, from, to) : undefined;
  return path === undefined ? file : machineFile(path);
}

export function storedMoved(raw: string, from: string, to: string): string {
  const session = readStored(raw);
  if (session === undefined) return raw;
  return storedText({
    ...session,
    buffers: session.buffers.map((buffer) =>
      buffer.file === undefined
        ? buffer
        : { ...buffer, file: fileMoved(buffer.file, from, to) },
    ),
  });
}

/** Undefined when there is none, or it is no session. */
export function readStored(raw: string | undefined): StoredSession | undefined {
  const parsed = raw === undefined ? undefined : jsonIn(raw);
  if (!isRecord(parsed) || parsed.version !== EDITOR_SESSION_VERSION)
    return undefined;
  const n = parsed.next;
  if (!isRecord(n) || !isWhole(n.buffer, 1) || !isWhole(n.window, 1))
    return undefined;
  const buffers = new Map<number, StoredBuffer>();
  for (const b of listIn(parsed.buffers)) {
    if (!isRecord(b) || !isWhole(b.number, 1) || buffers.has(b.number))
      continue;
    const kind = BUFFER_KINDS.find((one) => one === b.kind);
    if (kind === undefined) continue;
    const list = kind === "list" ? asList(b.list) : undefined;
    if (kind === "list" && list === undefined) continue;
    const named = fileOfStored(b);
    if (named.kind === "refused") continue;
    const file = named.value;
    if ((file !== undefined) !== (kind === "file")) continue;
    const lastCursor = asPos(b.lastCursor);
    buffers.set(b.number, {
      number: b.number,
      kind,
      ...(file === undefined ? {} : { file }),
      listed: b.listed !== false,
      ...(lastCursor ? { lastCursor } : {}),
      ...(list ? { list } : {}),
      ...(kind === "preview" && isId<PageId>(b.previewOf)
        ? { previewOf: b.previewOf }
        : {}),
    });
  }
  const windows = new Map<PageId, StoredWindow>();
  for (const w of listIn(parsed.windows)) {
    if (!isRecord(w) || !isId<PageId>(w.id) || windows.has(w.id)) continue;
    if (!isWhole(w.number, 1)) continue;
    if (!isWhole(w.buffer, 1) || !buffers.has(w.buffer)) continue;
    const cursors = new Map<number, CursorPlaces>();
    for (const c of listIn(w.cursors)) {
      const places = isRecord(c) ? asPlaces(c.places) : undefined;
      if (
        isRecord(c) &&
        isWhole(c.buffer, 1) &&
        buffers.has(c.buffer) &&
        places
      ) {
        cursors.set(c.buffer, places);
      }
    }
    windows.set(w.id, {
      id: w.id,
      number: w.number,
      buffer: w.buffer,
      ...(isWhole(w.alternate, 1) && buffers.has(w.alternate)
        ? { alternate: w.alternate }
        : {}),
      cursors: [...cursors].map(([buffer, places]) => ({ buffer, places })),
    });
  }
  return {
    next: {
      buffer: Math.max(n.buffer, ...[...buffers.keys()].map((b) => b + 1)),
      window: Math.max(
        n.window,
        ...[...windows.values()].map((w) => w.number + 1),
      ),
    },
    buffers: [...buffers.values()],
    windows: [...windows.values()],
  };
}
