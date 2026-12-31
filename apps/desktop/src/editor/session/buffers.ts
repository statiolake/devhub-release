/**
 * The buffers and their commands, as Vim computes them: `docs/editor.md`
 * "Buffers, windows, tab pages".
 */

import { ok as found, refused, type Result } from "../../model/result";
import type { BufferStart } from "../../model/editorIds";
import { UNSAVED } from "../../model/editorSession";
import { escapeRegExp } from "../../model/regExp";
import { ringPlace } from "../../model/ringPlace";
import { baseName, normalisePath } from "../../model/pathNames";
import { isWithin, pathMoved } from "../../model/pathWithin";
import { type BufferId, primaryOf, oneCaret } from "../core/types";
import { vimError, coded, type EditorError } from "../../model/vimErrors";
import { cellsOf } from "../core/text";
import { machineFile, sameFile, type FileRef } from "../../model/workspaceFile";
import type { CursorPlaces } from "../core/types";
import type { BufferPlace } from "../core/jumps";
import {
  unloaded,
  afterWrites,
  currentWindowIfAny,
  addEntry,
  bufferName,
  bufferOf,
  currentWindow,
  currentWindowId,
  ensureLoaded,
  failed,
  failedUnsaved,
  isShown,
  machinePath,
  ok,
  andThen,
  beep,
  windowOf,
  windowsShowing,
  withBuffer,
  withWindow,
  type BufferEntry,
  type SessionEffect,
  type ListContent,
  type Session,
  type SessionStep,
  isModified,
  withCursorsIn,
  type WithBuffer,
  type WaitingCommand,
} from "./model";
import type { PageId } from "../../model/ids";

/** `file`, its path normalised: a machine one's may be relative to the root. */
export function fileIn(session: Session, file: FileRef): FileRef {
  const root = file.on === "machine" ? session.root : "/";
  return { on: file.on, path: normalisePath(root, file.path) };
}

/**
 * A machine path and the same path in the container are two files. A path known
 * to reach a buffer's file (`real`, `links`) means that buffer.
 */
export function bufferOfFile(
  session: Session,
  file: FileRef,
): BufferId | undefined {
  const full = fileIn(session, file);
  for (const entry of session.buffers.values()) {
    if (entry.file !== undefined && sameFile(entry.file, full))
      return entry.number;
  }
  for (const { file: own, real, links, number } of session.buffers.values()) {
    if (own?.on !== full.on) continue;
    if (real === full.path || links?.includes(full.path) === true)
      return number;
  }
  return undefined;
}

/** A new one is listed and not loaded. */
export function addBuffer(session: Session, file: FileRef): WithBuffer {
  const found = bufferOfFile(session, file);
  if (found !== undefined) return { session, bufferId: found };
  return addEntry(session, { kind: "file", file: fileIn(session, file) });
}

/**
 * One whose text is loaded, or, where `buffer` is to `become` that file, any: a
 * file has one buffer.
 */
export function hadByAnother(
  session: Session,
  bufferId: BufferId,
  path: string,
  become: boolean,
): boolean {
  const other = bufferOfFile(session, machineFile(path));
  if (other === undefined || other === bufferId) return false;
  return become || bufferOf(session, other).loaded;
}

/**
 * Why nothing may be moved to `path`, if so: a buffer of a file at or under it
 * has unsaved text.
 */
export function unsavedAt(session: Session, path: string): string | undefined {
  for (const entry of session.buffers.values()) {
    const at = machinePath(entry);
    if (at !== undefined && isModified(entry) && isWithin(at, path))
      return `${baseName(at)} には、${UNSAVED}を持つバッファがあります。先にそのバッファを保存するか閉じてください`;
  }
  return undefined;
}

/**
 * The buffers follow a move on the disk of `from` to `to`. Where the buffer at
 * `to` has unsaved text (typed since `unsavedAt` was asked), both stay: the one
 * that moved at its old path, a file that is gone.
 */
export function movedBuffers(
  session: Session,
  from: string,
  to: string,
): SessionStep {
  let step = ok(session);
  for (const entry of session.buffers.values()) {
    const { number, real } = entry;
    if (
      real !== undefined &&
      entry.file?.on === "machine" &&
      isWithin(real, from)
    )
      step = andThen(step, (s) => ok(fileIsNow(s, number)));
    const path = machinePath(entry);
    const moved = path === undefined ? undefined : pathMoved(path, from, to);
    if (moved === undefined) continue;
    const file = machineFile(moved);
    const follow = (s: Session) => ok(fileIsNow(s, number, file));
    step = andThen(step, (s) => {
      const there = bufferOfFile(s, file);
      if (there === undefined || there === number) return follow(s);
      if (isModified(bufferOf(s, there))) return ok(s);
      return andThen(showInstead(s, there, number), follow);
    });
  }
  return step;
}

/**
 * `file` left out: the one it has, no longer where it was read. `real` and
 * `links` named the file before; where this one leads is told when it is read.
 */
export function fileIsNow(
  session: Session,
  bufferId: BufferId,
  file?: FileRef,
): Session {
  return withBuffer(session, {
    ...bufferOf(session, bufferId),
    ...(file === undefined ? {} : { kind: "file", file }),
    real: undefined,
    links: undefined,
  });
}

/**
 * For `buffer`, just read, whose file is at `real`: the other buffer that has
 * that file already, and the step that leaves `buffer` for it. Undefined when
 * there is none.
 */
export function joinBuffer(
  session: Session,
  bufferId: BufferId,
  real: string | undefined,
): { readonly step: SessionStep; readonly into: BufferId } | undefined {
  const entry = bufferOf(session, bufferId);
  const { file } = entry;
  if (file === undefined) return undefined;
  const others = new Map(session.buffers);
  others.delete(bufferId);
  const into = bufferOfFile(
    { ...session, buffers: others },
    { on: file.on, path: real ?? file.path },
  );
  if (into === undefined) return undefined;
  const other = bufferOf(session, into);
  const effects: SessionEffect[] = [];
  const loaded = ensureLoaded(session, into, effects);
  const step = andThen(
    andThen(ok(loaded, effects), (s) => showInstead(s, bufferId, into)),
    (s) =>
      ok(
        withBuffer(s, {
          ...bufferOf(s, into),
          links: [...(other.links ?? []), file.path],
        }),
      ),
  );
  return { step, into };
}

/** `gone` is forgotten. */
function showInstead(
  session: Session,
  gone: BufferId,
  instead: BufferId,
): SessionStep {
  let step = ok(session);
  for (const windowId of windowsShowing(session, gone))
    step = andThen(step, (s) => editBuffer(s, { windowId, bufferId: instead }));
  return andThen(step, (s) => letGo(s, gone, true));
}

export function addUntitled(session: Session): WithBuffer {
  return addEntry(session, { kind: "untitled" });
}

export function addList(session: Session, list: ListContent): WithBuffer {
  return addEntry(session, { kind: "list", list });
}

/** The page puts `text` in the buffer's model. */
export function appendList(
  session: Session,
  bufferId: BufferId,
  text: string,
): Session {
  const entry = session.buffers.get(bufferId);
  if (entry?.list === undefined) return session;
  return withBuffer(session, {
    ...entry,
    list: { ...entry.list, text: entry.list.text + text },
  });
}

// ---- the page tells the session ---------------------------------------------------------

/**
 * At least before anything that leaves the buffer or the window, and before the
 * session is saved.
 */
export function noteCursors(
  session: Session,
  windowId: PageId,
  cursors: CursorPlaces,
): Session {
  const win = windowOf(session, windowId);
  const seen = withCursorsIn(win, win.bufferId, cursors);
  return withBuffer(withWindow(session, seen), {
    ...bufferOf(session, win.bufferId),
    lastCursor: primaryOf(cursors).head,
  });
}

export function updateBuffer(
  session: Session,
  bufferId: BufferId,
  patch: Partial<
    Pick<
      BufferEntry,
      "text" | "conflict" | "readOnly" | "writing" | "real" | "links"
    >
  >,
): Session {
  return withBuffer(session, { ...bufferOf(session, bufferId), ...patch });
}

// ---- showing a buffer in a window -----------------------------------------------------------

/** Listed and loaded, as a buffer that a window shows is. */
export function readied(
  session: Session,
  start: BufferStart,
  effects: SessionEffect[],
): WithBuffer {
  let s = session;
  let number: BufferId;
  if (start.kind === "new") {
    const added = addUntitled(s);
    s = added.session;
    number = added.bufferId;
  } else number = start.bufferId;
  const entry = bufferOf(s, number);
  if (!entry.listed) s = withBuffer(s, { ...entry, listed: true });
  return { session: ensureLoaded(s, number, effects), bufferId: number };
}

/**
 * Every way a window comes to show `buffer`. The one it showed becomes its
 * alternate.
 */
export function editBuffer(
  session: Session,
  args: { readonly bufferId: BufferId; readonly windowId?: PageId },
): SessionStep {
  const windowId = args.windowId ?? currentWindowId(session);
  const win = windowOf(session, windowId);
  const effects: SessionEffect[] = [];
  let s = readied(
    session,
    { kind: "buffer", bufferId: args.bufferId },
    effects,
  ).session;
  if (win.bufferId !== args.bufferId) {
    s = withWindow(s, {
      ...win,
      bufferId: args.bufferId,
      alternate: win.bufferId,
    });
  }
  return ok(s, effects);
}

/**
 * The window notes its `cursors` in the buffer it shows, so it comes back to
 * them. `opened`: a place opened (a definition), not one of the person's own
 * jumps back (`CTRL-O`, `` `A ``).
 */
export function jumpToBuffer(
  session: Session,
  args: BufferPlace & {
    readonly windowId: PageId;
    readonly cursors: CursorPlaces;
    readonly opened?: true;
  },
): SessionStep {
  if (!session.buffers.has(args.bufferId)) {
    return beep(session);
  }
  const noted = noteCursors(session, args.windowId, args.cursors);
  const { bufferId: buffer, windowId: window, pos } = args;
  const back = withCursorsIn(windowOf(noted, window), buffer, oneCaret(pos));
  const shown = editBuffer(withWindow(noted, back), {
    bufferId: buffer,
    windowId: window,
  });
  return args.opened === true
    ? andThen(shown, (s) =>
        ok(s, [
          { type: "placeCursor", bufferId: buffer, windowId: window, at: pos },
        ]),
      )
    : shown;
}

export function writeOwnFile(
  session: Session,
  bufferId: BufferId,
  force: boolean,
): SessionStep {
  const entry = bufferOf(session, bufferId);
  if (entry.file === undefined)
    return failed(
      session,
      coded("E141", `バッファ ${String(bufferId)} には名前がありません`),
    );
  if (entry.readOnly === true && !force)
    return failed(session, vimError.readOnly(bufferName(session, entry)));
  return ok(session, [{ type: "writeBuffer", bufferId, force }]);
}

/**
 * `:e` and `:reopen`. A write under way is waited for, so what is read is what
 * was written.
 */
export function reloadOwnFile(
  session: Session,
  args: Omit<Extract<WaitingCommand, { readonly kind: "reload" }>, "kind">,
): SessionStep {
  const { force, ...read } = args;
  const entry = bufferOf(session, read.bufferId);
  if (entry.file === undefined) return failed(session, vimError.noFileName);
  if (entry.writing === true)
    return afterWrites(session, { kind: "reload", ...read, force });
  if (isModified(entry) && !force)
    return failedUnsaved(session, read.bufferId, "reopen");
  return ok(session, [{ type: "reloadBuffer", ...read }]);
}

export function alternateBuffer(session: Session): FoundBuffer {
  const { alternate } = currentWindow(session);
  return alternate === undefined || !session.buffers.has(alternate)
    ? refused(vimError.noAlternateFile)
    : found(alternate);
}

// ---- the list ------------------------------------------------------------------------------

const BUFFER_FLAGS: ReadonlySet<string> = new Set("u%#ah-+c");

/**
 * The five flag columns of one `:ls` line (`:help :ls`), and a sixth, `c`, for
 * a container file alone.
 */
export function bufferFlags(session: Session, entry: BufferEntry): string {
  const win = currentWindowIfAny(session);
  return (
    (entry.listed ? " " : "u") +
    (entry.number === win?.bufferId
      ? "%"
      : entry.number === win?.alternate
        ? "#"
        : " ") +
    (isShown(session, entry.number) ? "a" : entry.loaded ? "h" : " ") +
    (entry.readOnly === true ? "-" : " ") +
    (isModified(entry) ? "+" : " ") +
    (entry.file?.on === "toolchain" ? "c" : "")
  );
}

/**
 * As Vim prints it (`buflist_list`): line 0 when never known, at least 1 for a
 * loaded or current buffer.
 */
export function formatBufferLine(session: Session, entry: BufferEntry): string {
  const head = `${String(entry.number).padStart(3)}${bufferFlags(session, entry)} "${bufferName(session, entry)}"`;
  // Column 40 on screen: a wide character (a Japanese name) takes two.
  const pad = Math.max(1, 40 - cellsOf(head, 8));
  const line = entry.lastCursor?.lineNumber ?? 0;
  const current = entry.number === currentWindowIfAny(session)?.bufferId;
  return `${head}${" ".repeat(pad)}行 ${String(current || entry.loaded ? Math.max(line, 1) : line)}`;
}

/**
 * `flags` keep the buffers that have every one of them. What is no flag is
 * passed over.
 */
export function listBuffers(
  session: Session,
  args: { readonly bang?: boolean; readonly flags?: string } = {},
): BufferEntry[] {
  const want = [...(args.flags ?? "")]
    .map((flag) => (flag === "=" ? "-" : flag))
    .filter((flag) => BUFFER_FLAGS.has(flag));
  const unlisted = args.bang === true || want.includes("u");
  return buffersInOrder(session).filter((b) => {
    const flags = bufferFlags(session, b);
    return (unlisted || b.listed) && want.every((flag) => flags.includes(flag));
  });
}

export type FoundBuffer = Result<BufferId, EditorError>;

/** A file pattern as Vim's `file_pat_to_reg_pat` reads it. */
function filePatternBody(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") out += ".*";
    else if (c === "?") out += ".";
    else if (c === "\\" && i + 1 < pattern.length)
      out += escapeRegExp(pattern[++i]);
    else out += escapeRegExp(c);
  }
  return out;
}

export const numberedBuffer = (session: Session, n: number): FoundBuffer =>
  session.buffers.has(n) ? found(n) : refused(vimError.noBufferNumbered(n));

/**
 * As Vim's `buflist_findpat`: a pattern is tried on each file buffer's name and
 * full path in four ways (anywhere, at the start, at the end, the whole name)
 * until exactly one listed buffer matches. The unlisted ones count only where
 * no listed one matched at all.
 */
export function findBuffer(session: Session, arg: string): FoundBuffer {
  const win = currentWindow(session);
  if (/^\d+$/u.test(arg)) return numberedBuffer(session, Number(arg));
  if (arg === "%") return found(win.bufferId);
  if (arg === "#") return alternateBuffer(session);
  const explicitStart = arg.startsWith("^");
  const explicitEnd = arg.endsWith("$") && !arg.endsWith("\\$");
  const body = filePatternBody(
    arg.slice(explicitStart ? 1 : 0, explicitEnd ? -1 : undefined),
  );
  const entries = buffersInOrder(session).filter((b) => b.file !== undefined);
  let ambiguous = false;
  for (const listed of [true, false]) {
    for (let attempt = 0; attempt <= 3; attempt++) {
      const start = explicitStart || (attempt & 1) === 1;
      const end = explicitEnd || attempt >= 2;
      let re: RegExp;
      try {
        re = new RegExp(`${start ? "^" : ""}${body}${end ? "$" : ""}`, "u");
      } catch {
        return refused(vimError.noMatchingBuffer(arg));
      }
      const matches = entries.filter(
        (b) =>
          b.listed === listed &&
          (re.test(bufferName(session, b)) || re.test(b.file?.path ?? "")),
      );
      if (matches.length === 1) return found(matches[0].number);
      // once more than one matched, it stays ambiguous unless a later try finds one (buflist_findpat's -2)
      ambiguous = ambiguous || matches.length > 1;
    }
    if (ambiguous) break;
  }
  return refused(
    ambiguous
      ? coded("E93", `${arg} に当たるバッファが複数あります`)
      : vimError.noMatchingBuffer(arg),
  );
}

export const buffersInOrder = (session: Session): BufferEntry[] =>
  [...session.buffers.values()].sort((a, b) => a.number - b.number);

export const listedInOrder = (session: Session): BufferEntry[] =>
  buffersInOrder(session).filter((b) => b.listed);

/** From an unlisted buffer, as if it were in the list. */
export function stepBuffer(session: Session, by: number): FoundBuffer {
  const listed = listedInOrder(session);
  if (listed.length === 0) return refused(vimError.noBuffer);
  const current = currentWindow(session).bufferId;
  let i = listed.findIndex((b) => b.number === current);
  if (i < 0) {
    const after = listed.findIndex((b) => b.number > current);
    const at = after < 0 ? listed.length : after;
    i = by > 0 ? at - 1 : at;
  }
  return found(listed[ringPlace(i + by, listed.length)].number);
}

export function edgeBuffer(session: Session, last: boolean): FoundBuffer {
  const listed = listedInOrder(session);
  if (listed.length === 0) return refused(vimError.noBuffer);
  return found((last ? listed[listed.length - 1] : listed[0]).number);
}

// ---- deleting ----------------------------------------------------------------------------------

/**
 * One after another, stopping at the first that fails: the ones before it stay
 * deleted.
 */
export function deleteBuffers(
  session: Session,
  args: {
    readonly buffers: readonly BufferId[];
    readonly force?: boolean;
    readonly wipe?: boolean;
  },
): SessionStep {
  let step = ok(session);
  for (const buffer of args.buffers) {
    step = andThen(step, (s) =>
      deleteOne(s, buffer, args.force === true, args.wipe === true),
    );
  }
  return step;
}

function deleteOne(
  session: Session,
  bufferId: BufferId,
  force: boolean,
  wipe: boolean,
): SessionStep {
  const entry = session.buffers.get(bufferId);
  if (!entry || (!wipe && !entry.listed && !entry.loaded)) {
    return failed(session, vimError.noBufferToClose(wipe));
  }
  if (entry.writing === true)
    return afterWrites(session, { kind: "delete", bufferId, wipe, force });
  if (isModified(entry) && !force) {
    return failedUnsaved(session, bufferId, "close", "E89");
  }
  return letGo(session, bufferId, wipe);
}

/** Whatever it holds. `wipe`: forgotten, not only unloaded and unlisted. */
function letGo(
  session: Session,
  bufferId: BufferId,
  wipe: boolean,
): SessionStep {
  let step: SessionStep = ok(session);
  for (const windowId of windowsShowing(session, bufferId)) {
    step = andThen(step, (s) => replaceIn(s, windowId, bufferId));
  }
  return andThen(step, (s) => {
    const effects: SessionEffect[] = [];
    const gone = unloaded(s, bufferId, effects);
    if (!wipe) {
      return ok(
        withBuffer(gone, { ...bufferOf(gone, bufferId), listed: false }),
        effects,
      );
    }
    effects.push({ type: "wipeBuffer", bufferId });
    const buffers = new Map(s.buffers);
    buffers.delete(bufferId);
    const windows = new Map(
      [...s.windows].map(([id, win]) => {
        const cursorsByBuffer = new Map(win.cursorsByBuffer);
        cursorsByBuffer.delete(bufferId);
        return [
          id,
          {
            ...win,
            alternate: win.alternate === bufferId ? undefined : win.alternate,
            cursorsByBuffer,
          },
        ];
      }),
    );
    return ok({ ...s, buffers, windows }, effects);
  });
}

function replaceIn(
  session: Session,
  windowId: PageId,
  gone: BufferId,
): SessionStep {
  const win = windowOf(session, windowId);
  const listed = listedInOrder(session).filter((b) => b.number !== gone);
  const alternate =
    win.alternate !== undefined && win.alternate !== gone
      ? session.buffers.get(win.alternate)
      : undefined;
  const next =
    alternate?.listed === true
      ? alternate
      : (listed.find((b) => b.number > gone) ?? listed.at(-1));
  if (next) return editBuffer(session, { windowId, bufferId: next.number });
  const added = addUntitled(session);
  return editBuffer(added.session, { windowId, bufferId: added.bufferId });
}
