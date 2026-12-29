/**
 * The page's half of the files (`docs/editor.md` "Files on the Workspace's
 * machine"): what the page keeps of each file buffer's disk version, the
 * external-change policy as a pure function of it, and the messages.
 * Main reads, writes and watches (`main/editorHost/files.ts`);
 * `bufferFiles.ts` carries the answers out on the text models.
 *
 * | Buffer     | Disk          | What happens                                              |
 * | ---------- | ------------- | --------------------------------------------------------- |
 * | Unmodified | Changed       | Reloaded at once, as a minimal line diff, one undo step   |
 * | Modified   | Changed       | Conflict (W12): flagged; `:w` refuses, `:w!` overwrites   |
 * | Either     | Deleted       | Gone (E211): kept and marked modified; `:w` writes it back |
 * | Untitled   | —             | Not watched                                               |
 *
 * A container file (`FileRef.on = "toolchain"`) is the same: main
 * reads, writes and polls it through the Workspace's toolchain.
 *
 * What goes wrong is said in DevHub's notices (`notices.ts`), each naming
 * the file: a conflict, a file gone, a read or a write that failed are
 * facts of their buffer (`conflictKey` …), one notice while they hold; a
 * file refused for what it is, or a write refused, is a reply to the
 * command. What went right (written, reloaded) is the status bar's.
 */

import { UNSAVED } from "../../model/editorSession";
import type { Mutable } from "../../model/mutable";
import { withoutFinalLineEnd } from "../core/text";
import type { Conflict } from "../session/model";
import type { BufferId } from "../../model/editorIds";
import { baseName } from "../../model/pathNames";
import { Refusal } from "../../model/refusal";
import { failureWords } from "../../shell/failure";
import type {
  EditorFileReadWire,
  EditorFileWrittenWire,
} from "../../ipc/editorFiles";
import type { NoticeAction, Wording } from "../../model/notice";
import {
  encodingLabel,
  type DecodedText,
  type TextEncoding,
} from "../../model/textEncoding";
import { SETTINGS_SECTION_NAMES } from "../../model/settingsSections.js";

/** A read that opened no file, and why. */
type RefusedRead = Extract<EditorFileReadWire, { kind: "refused" }>;

/** What the page knows of a file buffer's disk version. */
export interface FileState
  extends Mutable<Pick<DecodedText, "encoding" | "bom">> {
  /**
   * `loading`: the read is on its way (the model is an empty stand-in:
   * nothing may be written, and keys wait). `refused`: the file was not
   * opened (binary, in no encoding it reads, unreadable): never written,
   * not even with `!`.
   */
  status:
    | {
        readonly kind: "loading";
        /** The person is asked first whether to read it, so nothing is being read. */
        readonly asking?: true;
      }
    | { readonly kind: "ready" }
    | (RefusedRead & {
        /** What reads it again, as its button says it: absent where the next read would refuse it alike. */
        readonly again?: string;
      });
  /** The hash the buffer was read or last written at; `null`: not on disk (new, or deleted). */
  base: string | null;
  /**
   * Vim's 'endofline' (`editor.end_of_line`): whether the file's last line was ended when
   * it was read. The buffer holds the lines; a final line end ends the
   * last one, it is not a line of its own (`bufferText`).
   */
  eol: boolean;
  /** It was read as no lines at all (an empty file, or none): an empty buffer writes nothing. */
  empty: boolean;
  /** The file was deleted on disk (E211) and the buffer kept: until it is there again. */
  gone?: boolean;
  /**
   * The other encoding the file read in when `editor.fallback_encoding`
   * chose (`EditorFileReadWire.ambiguous`): said until it is read again,
   * its encoding is set, or the person puts the notice away.
   */
  ambiguous?: TextEncoding;
}

export function loadingFile(): FileState {
  return {
    status: { kind: "loading" },
    base: null,
    encoding: "utf-8",
    bom: false,
    eol: true,
    empty: true,
  };
}

/** What stands for the file of a buffer that has none read: a nameless buffer is written as one. */
export const NO_FILE: Readonly<FileState> = loadingFile();

/**
 * A file's text as its buffer holds it, Vim's way: its lines, the final
 * line end (`\n` or `\r\n`) taken off — it ends the last line, it does
 * not start another — and whether there was one (`editor.end_of_line`).
 */
export function bufferText(text: string): {
  readonly text: string;
  readonly eol: boolean;
  readonly empty: boolean;
} {
  const empty = text === "";
  const held = withoutFinalLineEnd(text);
  return { text: held, eol: empty || held !== text, empty };
}

/**
 * A file's text as the buffer holds it (`bufferText`): its lines, the
 * final line end off, and how it ended noted in `file` (`editor.end_of_line`).
 */
export function takeLines(file: FileState, text: string): string {
  const read = bufferText(text);
  file.eol = read.eol;
  file.empty = read.empty;
  return read.text;
}

/**
 * The text `:w` writes of a buffer holding `value` (Vim's 'eol' and
 * `editor.fix_end_of_line`): every line ended by `lineEnd`, the last one too unless the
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

/** The text that was read of a file, and what it was read as. */
export type ReadText = Extract<EditorFileReadWire, { kind: "text" }>;

/** `file` as `read` found it, and its text as the buffer holds it (`takeLines`). */
export function takeText(file: FileState, read: ReadText): string {
  file.status = { kind: "ready" };
  file.base = read.hash;
  file.encoding = read.encoding;
  file.bom = read.bom;
  file.ambiguous = read.ambiguous;
  file.gone = undefined;
  return takeLines(file, read.text);
}

/** What a change on disk does to a buffer (the table above). */
export type ExternalAction =
  /** Nothing to do: the disk is what the buffer was read at, or it is not ready. */
  | { readonly kind: "none" }
  /** The disk is back to what the buffer was read at: the conflict is gone. */
  | { readonly kind: "settled" }
  | { readonly kind: "reload"; readonly read: ReadText }
  | ({ readonly kind: "conflict" } & Conflict)
  | { readonly kind: "deleted" };

/** The external-change policy (`docs/editor.md`, the table): what `read`, the disk now, does to the buffer. */
export function externalChange(
  file: FileState,
  buffer: { readonly modified: boolean; readonly conflict: boolean },
  read: EditorFileReadWire,
): ExternalAction {
  if (file.status.kind !== "ready") return { kind: "none" };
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
      return { kind: "reload", read };
  }
}

/** The notices' keys of a buffer's facts (`notices.ts`). */
export const conflictKey = (buffer: BufferId): string =>
  `conflict:${String(buffer)}`;
export const goneKey = (buffer: BufferId): string => `gone:${String(buffer)}`;
export const readKey = (buffer: BufferId): string => `read:${String(buffer)}`;
export const writeKey = (buffer: BufferId): string => `write:${String(buffer)}`;
export const unsavedKey = (buffer: BufferId): string =>
  `unsaved:${String(buffer)}`;
export const encodingKey = (buffer: BufferId): string =>
  `encoding:${String(buffer)}`;

/** A file that read as both Shift_JIS and EUC-JP, opened in `chosen`. */
export function ambiguousSummary(
  name: string,
  chosen: TextEncoding,
  other: TextEncoding,
): string {
  return `${name} を ${encodingLabel(chosen)} で開きました。${encodingLabel(other)} としても読めます`;
}

export const AMBIGUOUS_DETAIL = `文字化けしていれば、もう一方で開き直してください。どちらで開くかは、設定の「${SETTINGS_SECTION_NAMES.Editor}」で選べます。`;

/** W12: the file changed on disk while its buffer was changed too. */
export function conflictSummary(name: string): string {
  return `${name} がディスク上で変更されました。エディタにも${UNSAVED}があります`;
}

export const CONFLICT_DETAIL =
  "再読み込み（:e!）するとディスクの内容になります（エディタの変更は u で戻せます）。上書き保存（:w!）するとエディタの内容で書き込みます。";

/** E211: the file was deleted on disk; the buffer keeps the text. */
export function goneSummary(name: string): string {
  return `${name} はディスク上から削除されました`;
}

export const GONE_DETAIL =
  "エディタの内容は残っています。保存するとファイルを書き戻します。";

/** E212: a write that failed (the machine, permissions). */
export function writeFailedSummary(name: string): string {
  return `${name} を保存できませんでした`;
}

/** The same, with why, and what writes it all the same. */
export function unwrittenNotice(
  name: string,
  failed: Extract<EditorFileWrittenWire, { kind: "failed" }>,
): Required<Pick<Wording, "summary" | "detail">> {
  return {
    summary: writeFailedSummary(name),
    detail:
      failed.unversioned === true
        ? `${failed.reason}。変更を調べずに上書きするには :w! を使ってください`
        : failed.reason,
  };
}

/** E949: the file is not what the buffer was read at; the write was refused. */
export function changedSummary(name: string): string {
  return `${name} を保存しませんでした: ディスク上で変更されています`;
}

/** The same, with what may be done. */
export const changedNotice = (
  name: string,
): Required<Pick<Wording, "summary" | "detail">> => ({
  summary: changedSummary(name),
  detail:
    "エディタの内容で上書きするには :w!、ディスクの内容を読み込むには :e! を使ってください。",
});

/** The same, of a file appended to (`:w >>`): only the reading before it is out of date. */
export const APPEND_DETAIL =
  "もう一度実行すると、いまの内容の終わりに追加します。";

/** A file that was not opened, as it is said where its text would be. */
export interface UnopenedFile extends Wording {
  /** Reads it again, where that may go otherwise. */
  readonly again?: NoticeAction;
}

/**
 * What is said of the file `name` that was not opened: one refused for what
 * it is (a directory, binary, too large, the person said no) is told apart
 * from a read that itself failed (the machine, the connection).
 */
export function unopenedOf(
  name: string,
  read: RefusedRead,
  again?: NoticeAction,
): UnopenedFile {
  return {
    summary:
      read.failed === true
        ? `${name} を読み込めませんでした`
        : `${name} を開いていません`,
    detail: read.reason,
    ...(again === undefined ? {} : { again }),
  };
}

/** What stands in the place of the text of `path` while it is read. */
export function readingWords(path: string): string {
  return `${baseName(path)} を読み込み中…`;
}

/** What is said of a buffer whose file is still being read. */
export const STILL_READING = "まだ読み込み中です";

/** Why the read of `file` was refused, in words; `undefined` when it was not. */
function refusedWhy(file: FileState | undefined): string | undefined {
  return file?.status.kind === "refused" ? file.status.reason : undefined;
}

/** Who waits for a file to be read. */
export interface ReadWaiter {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

/** `one` waited for the read of `file`, which is over: it hears how it went. */
export function hearRead(file: FileState | undefined, one: ReadWaiter): void {
  const why = refusedWhy(file);
  if (why === undefined) one.resolve();
  else one.reject(new Refusal(why));
}
/** A read whose answer did not come (its machine gone, the connection): a read that failed, with why. */
export const failedRead = (error: unknown): RefusedRead => ({
  kind: "refused",
  reason: failureWords(error),
  failed: true,
});

/** Why a buffer cannot be written now, or `undefined` when it can. */
export function unwritable(file: FileState): string | undefined {
  if (file.status.kind === "loading") return STILL_READING;
  const why = refusedWhy(file);
  if (why !== undefined) return `開かれていません（${why}）`;
  return undefined;
}

/** A list told to main only when it changed (the followed files, the modified buffers). */
export class Told<T> {
  private last: string | undefined;

  constructor(private readonly tell: (list: readonly T[]) => void) {}

  set(list: readonly T[]): void {
    const key = JSON.stringify(list);
    if (key === this.last) return;
    this.last = key;
    this.tell(list);
  }
}
