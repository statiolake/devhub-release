/**
 * What is said of an Editor's windows and buffers, by one rule for its page
 * and for main: a buffer's name, what the layout tree is told of a window,
 * what a close would lose. Main says it of a kept session's windows before
 * the Editor's page has started and said them itself
 * (`main/pane/editorPages.ts`).
 */

import { type EditorError, coded } from "./vimErrors.js";
import type { BufferId, WindowId } from "./editorIds.js";
import { readStored, type StoredBuffer } from "./editorSessionFile.js";
import { pathFrom } from "./pathWithin.js";
import { machineFile, type FileRef } from "./workspaceFile.js";

/**
 * The name of a buffer without a file (`bufferTitle`): one so named has
 * nowhere to be written to.
 */
export const NO_NAME = "[無名]";

/** The Markdown preview's name (`:ls`, its window's place). */
export const PREVIEW_NAME = "Markdown プレビュー";
export const LSP_TRACE_NAME = "LSP トレース";
/** The file tree's window's name (`:ls`, its place). */
export const FILES_NAME = "ファイルツリー";

/** How a container file is named (`writtenFile`): `:e container:/etc/hosts`, its buffer's name, its line in a result list. */
export const CONTAINER_PREFIX = "container:";

/** `file` in a line of text, its side with it: its path, a container file's as `:e` takes it. */
export function writtenFile(file: FileRef): string {
  return file.on === "toolchain"
    ? `${CONTAINER_PREFIX}${file.path}`
    : file.path;
}

/** The file `written` names (`writtenFile`); its path as it was written, relative or not. */
export function readFileName(written: string): FileRef {
  return written.startsWith(CONTAINER_PREFIX)
    ? { on: "toolchain", path: written.slice(CONTAINER_PREFIX.length) }
    : machineFile(written);
}

/** What a buffer's name is made from. */
export type TitledBuffer = Pick<StoredBuffer, "kind" | "file"> & {
  readonly list?: { readonly title: string };
};

/**
 * The name `:ls` shows, `:b {name}` matches and a window's place is called:
 * a file relative to `root` when it is under it; a container file as `:e`
 * takes it, `container:/etc/hosts`. `root` is normalised.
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

/** What of a file is lost or kept, in a sentence (`docs/ui-glossary.md`, 未保存). */
export const UNSAVED = "保存していない変更";

/** The files that have some, as a state or a label names them. */
export const UNSAVED_FILES = "未保存のファイル";

/** What a close, a re-read or `:bd` would lose: the one sentence for all of them. */
export function unsavedWords(name: string): string {
  return `"${name}" に${UNSAVED}があります`;
}

/** What Vim numbers a refusal to lose unsaved changes: a close or a re-read's, `:bd`'s. */
export type UnsavedCode = "E37" | "E89";

/**
 * The refusal of a command that would lose the unsaved changes of the buffer
 * `name`, for whoever reads it without the question's buttons (a script, a
 * macro): with how to go on. A close or a re-read is E37, `:bd` E89.
 */
export function unsavedRefusal(name: string, code: UnsavedCode): EditorError {
  return coded(code, `${unsavedWords(name)}（! を付けると変更を破棄します）`);
}

/**
 * What the layout tree is told of window `id` on `buffer`, whoever tells it:
 * the page of its live windows, main of a kept session's. What the place is
 * called is the buffer's name (`bufferTitle`); a container file's, its path
 * after `[コンテナ]`.
 */
export function windowTold(
  id: WindowId,
  buffer: TitledBuffer &
    Pick<StoredBuffer, "number"> & { readonly modified: boolean },
  root: string,
): EditorWindow {
  const { file } = buffer;
  return {
    id,
    label:
      file?.on === "toolchain"
        ? `[コンテナ] ${file.path}`
        : bufferTitle(buffer, root),
    buffer: buffer.number,
    ...(buffer.modified ? { modified: true } : {}),
    ...(buffer.kind === "files" ? { files: true } : {}),
    ...(file === undefined ? {} : { file }),
  };
}

/**
 * `window`, when closing it together with the rest of `closing` would lose
 * its buffer's changes: it is modified and every window showing it closes.
 * Undefined: it may close. The one rule, for the page and for the tree.
 */
export function closeLoses(
  windows: readonly EditorWindow[],
  window: WindowId,
  closing: readonly WindowId[],
): EditorWindow | undefined {
  const one = windows.find((w) => w.id === window);
  if (one?.modified !== true) return undefined;
  const left = windows.some(
    (w) => w.buffer === one.buffer && !closing.includes(w.id),
  );
  return left ? undefined : one;
}

/**
 * The windows of a kept session (`raw`, as the page wrote it), as its page
 * will say them once it has started. `modified`: the buffers hot exit keeps,
 * modified when the page starts again.
 */
export function keptWindows(
  raw: string | undefined,
  root: string,
  modified: ReadonlySet<BufferId>,
): readonly EditorWindow[] {
  const stored = readStored(raw);
  if (stored === undefined) return [];
  const buffers = new Map(stored.buffers.map((one) => [one.number, one]));
  return stored.windows.map(({ id, buffer }) =>
    windowTold(
      id,
      { ...buffers.get(buffer)!, modified: modified.has(buffer) },
      root,
    ),
  );
}

/**
 * One window of an Editor page, as the page says its windows
 * (`tellEditorWindows`): the subject of its place in the Workspace's tree
 * (`main/pane/editorPages.ts`), what the place is called (its buffer's
 * name), and its buffer, by number, with whether it is modified: closing
 * the last windows on a modified buffer is refused.
 */
export interface EditorWindow {
  /** The window's number: the page its place shows. */
  readonly id: WindowId;
  readonly label: string;
  readonly buffer: BufferId;
  readonly modified?: true;
  /** Its buffer's file, on the machine or in the container; absent for a buffer of no file. */
  readonly file?: FileRef;
  /** It shows the file tree (`session/ownBuffers.ts`). */
  readonly files?: true;
}
