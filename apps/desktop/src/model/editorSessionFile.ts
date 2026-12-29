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

import { isWhole } from "./jsonValue.js";
import type { Pos } from "../../../../packages/extension-api/devhub.js";
import { isRecord, listIn } from "./record.js";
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

/** At least one cursor, and which is the primary. */
interface StoredCursors {
  readonly cursors: readonly {
    readonly head: Pos;
    readonly anchor: Pos;
  }[];
  readonly primary: number;
}

/** How a list buffer of an extension's is drawn; the session file does not keep it. */
export interface ListDrawn {
  readonly language?: string;
  readonly follow?: boolean;
}

/** A list buffer's own text, as it is shown and kept. */
export interface StoredList {
  readonly title: string;
  readonly text: string;
  /** A command's output buffer (`editor/session/output.ts`): the command that made it (`:ls`, `:lsp info`), one buffer per command, its text replaced at each run. */
  readonly output?: string;
  /** An output about one buffer (`:lsp info`'s): that buffer, whose state it follows. */
  readonly about?: number;
}

/**
 * What a buffer of the Editor is. `list`: of no file, its text made with it,
 * read-only, shown by its title. `preview`: the Markdown preview
 * (`docs/editor.md` "Markdown preview"), read-only, drawn by the page from the
 * window it is bound to (`previewOf`). `lspTrace`: the LSP trace
 * (`docs/language-servers.md` "The LSP trace"), read-only, drawn by the page
 * from the hosts' records. `files`: the file tree (`fileTree.ts`), drawn by
 * the page.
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

/** A buffer whose text is the person's: a list's is the session's own, and the preview, the LSP trace and the file tree have none. */
export type WrittenKind = Extract<BufferKind, "file" | "untitled">;

export function isWrittenKind(kind: BufferKind): kind is WrittenKind {
  return kind === "file" || kind === "untitled";
}

export interface StoredBuffer {
  readonly number: number;
  readonly kind: BufferKind;
  /**
   * A `file`'s, its path normalised (`normalisePath`), and no other's. A
   * container file (`container-workspaces.md` "Path mapping") is read, written
   * and polled through the Workspace's toolchain.
   */
  readonly file?: FileRef;
  /** In the buffer list (`:ls`); `:bd` unlists. */
  readonly listed: boolean;
  /** The primary cursor, last known (`:ls`'s `line N`, where a new window starts). */
  readonly lastCursor?: Pos;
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

function asPlaces(v: unknown): StoredCursors | undefined {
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

/** The session `raw` holds; undefined when there is none, or it is no session. */
export function readStored(raw: string | undefined): StoredSession | undefined {
  let parsed: unknown;
  try {
    parsed = raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (
    !isRecord(parsed) ||
    (parsed.version !== EDITOR_SESSION_VERSION &&
      parsed.version !== 2 &&
      parsed.version !== 1)
  )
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
      ...(kind === "preview" && isWhole(b.previewOf, 1)
        ? { previewOf: b.previewOf }
        : {}),
    });
  }
  const windows = new Map<number, StoredWindow>();
  for (const w of listIn(parsed.windows)) {
    if (!isRecord(w) || !isWhole(w.id, 1) || windows.has(w.id)) continue;
    if (!isWhole(w.buffer, 1) || !buffers.has(w.buffer)) continue;
    const cursors = new Map<number, StoredCursors>();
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
      window: Math.max(n.window, ...[...windows.keys()].map((w) => w + 1)),
    },
    buffers: [...buffers.values()],
    windows: [...windows.values()],
  };
}
