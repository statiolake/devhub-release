/**
 * What is said of an Editor's windows and buffers, by one rule for its page
 * and for main: a buffer's name, what the layout tree is told of a window,
 * what a close would lose. Main says it of a kept session's windows before
 * the Editor's page has started and said them itself
 * (`main/pane/editorPages.ts`).
 */

import { type EditorError, coded } from "./vimErrors.js";
import type { BufferId } from "./editorIds.js";
import type { PageId } from "./ids.js";
import { readStored, type StoredBuffer } from "./editorSessionFile.js";
import { pathFrom } from "./pathWithin.js";
import { machineFile, type FileRef } from "./workspaceFile.js";

/** One so named has nowhere to be written to. */
export const NO_NAME = "[無名]";

export const PREVIEW_NAME = "Markdown プレビュー";
export const LSP_TRACE_NAME = "LSP トレース";
export const FILES_NAME = "ファイルツリー";

/** `:e container:/etc/hosts`. */
export const CONTAINER_PREFIX = "container:";

export function writtenFile(file: FileRef): string {
  return file.on === "toolchain"
    ? `${CONTAINER_PREFIX}${file.path}`
    : file.path;
}

/** Its path as it was written, relative or not. */
export function readFileName(written: string): FileRef {
  return written.startsWith(CONTAINER_PREFIX)
    ? { on: "toolchain", path: written.slice(CONTAINER_PREFIX.length) }
    : machineFile(written);
}

export type TitledBuffer = Pick<StoredBuffer, "kind" | "file"> & {
  readonly list?: { readonly title: string };
};

/**
 * The name `:ls` shows, `:b {name}` matches and a window's place is called.
 * `root` is normalised.
 */
export function bufferTitle(entry: TitledBuffer, root: string): string {
  if (entry.list !== undefined) return entry.list.title;
  if (entry.kind === "preview") return PREVIEW_NAME;
  if (entry.kind === "lspTrace") return LSP_TRACE_NAME;
  if (entry.kind === "files") return FILES_NAME;
  const { file } = entry;
  if (file === undefined) return NO_NAME;
  if (file.on === "toolchain") return writtenFile(file);
  return pathFrom(file.path, root);
}

/** `docs/ui-glossary.md`, 未保存. */
export const UNSAVED = "保存していない変更";

export const UNSAVED_FILES = "未保存のファイル";

export function unsavedWords(name: string): string {
  return `"${name}" に${UNSAVED}があります`;
}

/** Vim's: a close or a re-read is E37, `:bd` E89. */
export type UnsavedCode = "E37" | "E89";

/**
 * For whoever reads it without the question's buttons (a script, a macro): with
 * how to go on.
 */
export function unsavedRefusal(name: string, code: UnsavedCode): EditorError {
  return coded(code, `${unsavedWords(name)}（! を付けると変更を破棄します）`);
}

/** Whoever tells it: the page of its live windows, main of a kept session's. */
export function windowTold(
  { id, number }: Pick<EditorWindow, "id" | "number">,
  buffer: TitledBuffer &
    Pick<StoredBuffer, "number"> & { readonly modified: boolean },
  root: string,
): EditorWindow {
  const { file } = buffer;
  return {
    id,
    number,
    label:
      file?.on === "toolchain"
        ? `[コンテナ] ${file.path}`
        : bufferTitle(buffer, root),
    bufferId: buffer.number,
    ...(buffer.modified ? { modified: true } : {}),
    ...(buffer.kind === "files" ? { files: true } : {}),
    ...(file === undefined ? {} : { file }),
  };
}

/**
 * `window`, when closing it together with the rest of `closing` would lose its
 * buffer's changes: every window showing it closes. The one rule, for the page
 * and for the tree.
 */
export function closeLoses(
  windows: readonly EditorWindow[],
  windowId: PageId,
  closing: readonly PageId[],
): EditorWindow | undefined {
  const one = windows.find((w) => w.id === windowId);
  if (one?.modified !== true) return undefined;
  const left = windows.some(
    (w) => w.bufferId === one.bufferId && !closing.includes(w.id),
  );
  return left ? undefined : one;
}

/**
 * `raw`: as the page wrote it. `modified`: the buffers hot exit keeps, modified
 * when the page starts again.
 */
export function keptWindows(
  raw: string | undefined,
  root: string,
  modified: ReadonlySet<BufferId>,
): readonly EditorWindow[] {
  const stored = readStored(raw);
  if (stored === undefined) return [];
  const buffers = new Map(stored.buffers.map((one) => [one.number, one]));
  return stored.windows.map(({ buffer, ...window }) =>
    windowTold(
      window,
      { ...buffers.get(buffer)!, modified: modified.has(buffer) },
      root,
    ),
  );
}

/** One window of the Editor, a page of its Workspace (`main/pane/editorPages.ts`). */
export interface EditorWindow {
  readonly id: PageId;
  /** What a person calls it (`editor:3`): given once in a session. */
  readonly number: number;
  readonly label: string;
  readonly bufferId: BufferId;
  readonly modified?: true;
  /** Absent for a buffer of no file. */
  readonly file?: FileRef;
  /** It shows the file tree (`session/ownBuffers.ts`). */
  readonly files?: true;
}
