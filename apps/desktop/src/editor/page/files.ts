/**
 * The page's half of the files (`docs/editor.md` "Files on the Workspace's
 * machine"): what the page keeps of each file buffer's disk version, the
 * external-change policy as a pure function of it, and the messages.
 * Main reads, writes and watches (`main/editorHost/files.ts`); the
 * controller (`controller.ts`) carries the answers out on the text models.
 *
 * | Buffer     | Disk          | What happens                                              |
 * | ---------- | ------------- | --------------------------------------------------------- |
 * | Unmodified | Changed       | Reloaded at once, as a minimal line diff, one undo step   |
 * | Modified   | Changed       | Conflict (W12): flagged; `:w` says E949, `:w!` overwrites |
 * | Either     | Deleted       | E211: kept and marked modified; `:w` writes it back       |
 * | Untitled   | —             | Not watched                                               |
 *
 * A container file (CW6, `FileRef.on = "toolchain"`) is the same: main
 * reads, writes and polls it through the Workspace's toolchain.
 */

import type {
  EditorFileReadWire,
  EditorFileWrittenWire,
  FileRef,
} from "../../ipc/contract";

/** A `FileRef` as one string (`machine:/a`, `toolchain:/usr/lib/x.rs`), for a list told only when it changes. */
export function fileKey(file: FileRef): string {
  return `${file.on}:${file.path}`;
}

/** The `FileRef` a `fileKey` is of. */
export function fileOfKey(key: string): FileRef {
  const at = key.indexOf(":");
  const on = key.slice(0, at);
  if (on !== "machine" && on !== "toolchain")
    throw new Error(`editor page: ${key} is not a file's key`);
  return { on, path: key.slice(at + 1) };
}

/** What the page knows of a file buffer's disk version. */
export interface FileState {
  /**
   * `loading`: the read is on its way (the model is an empty stand-in:
   * nothing may be written, and keys wait). `refused`: the file was not
   * opened (binary, not UTF-8, unreadable): never written, not even with `!`.
   */
  status: "loading" | "ready" | "refused";
  /** The hash the buffer was read or last written at; `null`: not on disk (new, or deleted). */
  base: string | null;
  bom: boolean;
  /**
   * Vim's 'endofline' ('eol'): whether the file's last line was ended when
   * it was read. The buffer holds the lines; a final line end ends the
   * last one, it is not a line of its own (`bufferText`).
   */
  eol: boolean;
  /** It was read as no lines at all (an empty file, or none): an empty buffer writes nothing. */
  empty: boolean;
  /** Why it was refused. */
  reason?: string;
}

export function loadingFile(): FileState {
  return { status: "loading", base: null, bom: false, eol: true, empty: true };
}

/**
 * A file's text as its buffer holds it, Vim's way: its lines, the final
 * line end (`\n` or `\r\n`) taken off — it ends the last line, it does
 * not start another — and whether there was one ('eol').
 */
export function bufferText(text: string): {
  readonly text: string;
  readonly eol: boolean;
  readonly empty: boolean;
} {
  const empty = text === "";
  if (text.endsWith("\r\n"))
    return { text: text.slice(0, -2), eol: true, empty };
  if (text.endsWith("\n")) return { text: text.slice(0, -1), eol: true, empty };
  return { text, eol: empty, empty };
}

/**
 * The text `:w` writes of a buffer holding `value` (Vim's 'eol' and
 * 'fixeol'): every line ended by `lineEnd`, the last one too unless the
 * file had no final line end ('noeol') and 'nofixeol' keeps it so. A buffer
 * read as no lines and still empty writes nothing.
 */
export function writtenText(
  value: string,
  lineEnd: string,
  file: Pick<FileState, "eol" | "empty">,
  fixeol: boolean,
): string {
  if (value === "" && file.empty) return "";
  return file.eol || fixeol ? value + lineEnd : value;
}

/** What a change on disk does to a buffer (the table above). */
export type ExternalAction =
  /** Nothing to do: the disk is what the buffer was read at, or it is not ready. */
  | { readonly kind: "none" }
  /** The disk is back to what the buffer was read at: the conflict is gone. */
  | { readonly kind: "settled" }
  | {
      readonly kind: "reload";
      readonly text: string;
      readonly bom: boolean;
      readonly hash: string;
    }
  | { readonly kind: "conflict"; readonly diskHash: string }
  | { readonly kind: "deleted" };

/** The external-change policy (`docs/editor.md`, the table): what `read`, the disk now, does to the buffer. */
export function externalChange(
  file: FileState,
  buffer: { readonly modified: boolean; readonly conflict: boolean },
  read: EditorFileReadWire,
): ExternalAction {
  if (file.status !== "ready") return { kind: "none" };
  switch (read.kind) {
    case "absent":
      return file.base === null ? { kind: "none" } : { kind: "deleted" };
    case "refused":
      // It is no longer a text DevHub opens: kept as it is, as a conflict.
      return { kind: "conflict", diskHash: `refused:${read.reason}` };
    case "large":
      // Main reads a followed file whatever its size; a read that was not
      // is not a version of the file.
      throw new Error("editor page: a change on disk came as a large file");
    case "text":
      if (read.hash === file.base)
        return buffer.conflict ? { kind: "settled" } : { kind: "none" };
      if (buffer.modified) return { kind: "conflict", diskHash: read.hash };
      return {
        kind: "reload",
        text: read.text,
        bom: read.bom,
        hash: read.hash,
      };
  }
}

/** The lines Vim counts in a text: a final line end ends the last line, it does not start one. */
export function lineCount(text: string): number {
  if (text === "") return 0;
  const breaks = text.match(/\n/gu)?.length ?? 0;
  return text.endsWith("\n") ? breaks : breaks + 1;
}

/** `"name" [New] 3L, 42B written`, as Vim says it (`[noeol]` without a final line end). */
export function writtenMessage(
  name: string,
  written: Extract<EditorFileWrittenWire, { kind: "written" }>,
  text: string,
): string {
  const flags = [
    ...(written.created ? ["[New]"] : []),
    ...(text !== "" && !text.endsWith("\n") ? ["[noeol]"] : []),
  ];
  return `"${name}" ${flags.map((f) => `${f} `).join("")}${String(lineCount(text))}L, ${String(written.bytes)}B written`;
}

export const E949 = "E949: File changed while writing";

export function writeFailedMessage(reason: string): string {
  return `E212: Can't open file for writing: ${reason}`;
}

export function reloadedMessage(name: string): string {
  return `"${name}" reloaded`;
}

export function conflictMessage(name: string): string {
  return `W12: Warning: File "${name}" has changed and the buffer was changed in DevHub as well`;
}

export function goneMessage(name: string): string {
  return `E211: File "${name}" no longer available`;
}

export function refusedMessage(name: string, reason: string): string {
  return `"${name}" ${reason}`;
}

/** Why a buffer cannot be written now, or `undefined` when it can. */
export function unwritable(file: FileState): string | undefined {
  if (file.status === "loading")
    return "E212: Can't open file for writing: it is still being read";
  if (file.status === "refused")
    return `E212: Can't open file for writing: it was not opened (${file.reason ?? "refused"})`;
  return undefined;
}

/** A list told to main only when it changed (the followed files, the modified buffers). */
export class Told {
  private last: string | undefined;

  constructor(private readonly tell: (list: readonly string[]) => void) {}

  set(list: readonly string[]): void {
    const key = JSON.stringify(list);
    if (key === this.last) return;
    this.last = key;
    this.tell(list);
  }
}
