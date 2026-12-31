/**
 * The page's half of the files (`docs/editor.md` "Files on the Workspace's
 * machine"): what it keeps of each file buffer's disk version, the
 * external-change policy as a pure function of it, and the words of what goes
 * wrong. `bufferFiles.ts` carries it out on the text models.
 */

import type { monaco } from "../monaco/load";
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

type RefusedRead = Extract<EditorFileReadWire, { kind: "refused" }>;

export interface FileState
  extends Mutable<Pick<DecodedText, "encoding" | "bom">> {
  /**
   * `loading`: the model is an empty stand-in, so nothing may be written, and
   * keys wait. `refused`: the file is never written, not even with `!`.
   */
  status:
    | {
        readonly kind: "loading";
        /** The person is asked first, so nothing is being read. */
        readonly asking?: true;
      }
    | { readonly kind: "ready" }
    | (RefusedRead & {
        /**
         * What reads it again, as its button says it: absent where the next
         * read would refuse it alike.
         */
        readonly again?: string;
      });
  /** The hash the buffer was read or last written at; `null`: not on disk (new, or deleted). */
  base: string | null;
  /**
   * Vim's 'endofline' (`editor.end_of_line`): whether the file's last line was
   * ended when it was read. The buffer never holds that line end
   * (`bufferText`).
   */
  eol: boolean;
  /** It was read as no lines at all (an empty file, or none). */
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

/** A nameless buffer is written as one that has no file read. */
export const NO_FILE: Readonly<FileState> = loadingFile();

/**
 * A file's text as its buffer holds it, Vim's way: the final line end (`\n` or
 * `\r\n`) ends the last line and does not start another, so it is taken off.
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

export function takeLines(file: FileState, text: string): string {
  const read = bufferText(text);
  file.eol = read.eol;
  file.empty = read.empty;
  return read.text;
}

/**
 * The text `:w` writes of a buffer holding `value` (Vim's 'eol' and 'fixeol').
 * A buffer read as no lines and still empty writes nothing.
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

export type ReadText = Extract<EditorFileReadWire, { kind: "text" }>;

export function takeText(file: FileState, read: ReadText): string {
  file.status = { kind: "ready" };
  file.base = read.hash;
  file.encoding = read.encoding;
  file.bom = read.bom;
  file.ambiguous = read.ambiguous;
  file.gone = undefined;
  return takeLines(file, read.text);
}

export type ExternalAction =
  /** The disk is what the buffer was read at, or the buffer is not ready. */
  | { readonly kind: "none" }
  /** The disk is back to what the buffer was read at: the conflict is gone. */
  | { readonly kind: "settled" }
  | { readonly kind: "reload"; readonly read: ReadText }
  | ({ readonly kind: "conflict" } & Conflict)
  | { readonly kind: "deleted" };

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

export const conflictKey = (bufferId: BufferId): string =>
  `conflict:${String(bufferId)}`;
export const goneKey = (bufferId: BufferId): string =>
  `gone:${String(bufferId)}`;
export const readKey = (bufferId: BufferId): string =>
  `read:${String(bufferId)}`;
export const writeKey = (bufferId: BufferId): string =>
  `write:${String(bufferId)}`;
export const unsavedKey = (bufferId: BufferId): string =>
  `unsaved:${String(bufferId)}`;
export const encodingKey = (bufferId: BufferId): string =>
  `encoding:${String(bufferId)}`;

export function ambiguousSummary(
  name: string,
  chosen: TextEncoding,
  other: TextEncoding,
): string {
  return `${name} を ${encodingLabel(chosen)} で開きました。${encodingLabel(other)} としても読めます`;
}

export const AMBIGUOUS_DETAIL = `文字化けしていれば、もう一方で開き直してください。どちらで開くかは、設定の「${SETTINGS_SECTION_NAMES.Editor}」で選べます。`;

/** Said for Vim's W12. */
export function conflictSummary(name: string): string {
  return `${name} がディスク上で変更されました。エディタにも${UNSAVED}があります`;
}

export const CONFLICT_DETAIL =
  "再読み込み（:e!）するとディスクの内容になります（エディタの変更は u で戻せます）。上書き保存（:w!）するとエディタの内容で書き込みます。";

/** Said for Vim's E211. */
export function goneSummary(name: string): string {
  return `${name} はディスク上から削除されました`;
}

export const GONE_DETAIL =
  "エディタの内容は残っています。保存するとファイルを書き戻します。";

/** Said for Vim's E212: the machine failed, or permissions. */
export function writeFailedSummary(name: string): string {
  return `${name} を保存できませんでした`;
}

/** The failed write with why, and what writes it all the same. */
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

/** Said for Vim's E949. */
export function changedSummary(name: string): string {
  return `${name} を保存しませんでした: ディスク上で変更されています`;
}

export const changedNotice = (
  name: string,
): Required<Pick<Wording, "summary" | "detail">> => ({
  summary: changedSummary(name),
  detail:
    "エディタの内容で上書きするには :w!、ディスクの内容を読み込むには :e! を使ってください。",
});

/** After `:w >>` only the reading before it is out of date. */
export const APPEND_DETAIL =
  "もう一度実行すると、いまの内容の終わりに追加します。";

/** A file's text, or why it was not opened. */
export type Shown =
  | { readonly kind: "model"; readonly model: monaco.editor.ITextModel }
  | { readonly kind: "unopened"; readonly file: UnopenedFile };

/** A file that was not opened, as it is said where its text would be. */
export interface UnopenedFile extends Wording {
  readonly again?: NoticeAction;
}

/**
 * A file refused for what it is (a directory, binary, too large, the person
 * said no) is told apart from a read that itself failed (the machine, the
 * connection).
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

export function readingWords(path: string): string {
  return `${baseName(path)} を読み込み中…`;
}

export const STILL_READING = "まだ読み込み中です";

function refusedWhy(file: FileState | undefined): string | undefined {
  return file?.status.kind === "refused" ? file.status.reason : undefined;
}

export interface ReadWaiter {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

export function hearRead(file: FileState | undefined, one: ReadWaiter): void {
  const why = refusedWhy(file);
  if (why === undefined) one.resolve();
  else one.reject(new Refusal(why));
}
/** No answer came: the file's machine is gone, or the connection. */
export const failedRead = (error: unknown): RefusedRead => ({
  kind: "refused",
  reason: failureWords(error),
  failed: true,
});

export function unwritable(file: FileState): string | undefined {
  if (file.status.kind === "loading") return STILL_READING;
  const why = refusedWhy(file);
  if (why !== undefined) return `開かれていません（${why}）`;
  return undefined;
}

/** A list told to main only when it changed. */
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
