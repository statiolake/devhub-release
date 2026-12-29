/**
 * Buffers (`docs/editor.md` "Buffers, windows, tab pages"): numbering, the alternate buffer, opening a file in a window,
 * `:ls`, `:b {N|name}`, `:bn` `:bp` `:bf` `:bl`, `CTRL-^`, `:bd` `:bw`, as
 * Vim computes them.
 */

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
  type WindowId,
  isModified,
  withCursorsIn,
  type WithBuffer,
  type WaitingCommand,
} from "./model";

/** `file`, its path normalised: a machine one's may be relative to the root. */
export function fileIn(session: Session, file: FileRef): FileRef {
  const root = file.on === "machine" ? session.root : "/";
  return { on: file.on, path: normalisePath(root, file.path) };
}

/**
 * The buffer of `file` (`fileIn`), if the session has one. A machine path
 * and the same path in the container are two files, and two buffers. A path
 * that is known to reach the same file (`real`, `links`) means its buffer.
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

/**
 * The buffer of `file` (`fileIn`): the one the session has (the same file
 * is always the same buffer), or a new one, listed and not loaded.
 */
export function addBuffer(session: Session, file: FileRef): WithBuffer {
  const found = bufferOfFile(session, file);
  if (found !== undefined) return { session, buffer: found };
  return addEntry(session, { kind: "file", file: fileIn(session, file) });
}

/**
 * Whether a buffer other than `buffer` has machine file `path`: one whose
 * text is loaded, or, where `buffer` is to `become` that file, any (a file
 * has one buffer).
 */
export function hadByAnother(
  session: Session,
  buffer: BufferId,
  path: string,
  become: boolean,
): boolean {
  const other = bufferOfFile(session, machineFile(path));
  if (other === undefined || other === buffer) return false;
  return become || bufferOf(session, other).loaded;
}

/**
 * Why nothing may be moved to `path`, if so: a buffer of a file at or under
 * it has unsaved text, and what lands there would be a second buffer of its
 * file. Asked before the disk is touched.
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
 * The buffers follow a move on the disk of `from` to `to`: every machine
 * file's buffer at or under `from` is at or under `to`. A buffer that was
 * there already, with nothing unsaved, is forgotten, and its windows show
 * the one that moved: a file has one buffer. One with unsaved text (typed
 * since `unsavedAt` was asked) stays that file's, and what moved stays at
 * its old path, a file that is gone.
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
 * Buffer `buffer`'s file is `file` from now on (left out: the one it has, no
 * longer where it was read). What named the one before, a link opened or
 * where a link led, names it no more; where this one leads is told when it is
 * read.
 */
export function fileIsNow(
  session: Session,
  buffer: BufferId,
  file?: FileRef,
): Session {
  return withBuffer(session, {
    ...bufferOf(session, buffer),
    ...(file === undefined ? {} : { kind: "file", file }),
    real: undefined,
    links: undefined,
  });
}

/**
 * Buffer `buffer`, just read, is the file at `real`: where another buffer has
 * that file already, the other is the file's one buffer, as in Neovim. The
 * windows that show `buffer` show the other, which its path means from now
 * on, and it is forgotten. The other, or nothing when `buffer` is the only one.
 */
export function joinBuffer(
  session: Session,
  buffer: BufferId,
  real: string | undefined,
): { readonly step: SessionStep; readonly into: BufferId } | undefined {
  const entry = bufferOf(session, buffer);
  const { file } = entry;
  if (file === undefined) return undefined;
  const others = new Map(session.buffers);
  others.delete(buffer);
  const into = bufferOfFile(
    { ...session, buffers: others },
    { on: file.on, path: real ?? file.path },
  );
  if (into === undefined) return undefined;
  const other = bufferOf(session, into);
  const effects: SessionEffect[] = [];
  const loaded = ensureLoaded(session, into, effects);
  const step = andThen(
    andThen(ok(loaded, effects), (s) => showInstead(s, buffer, into)),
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

/** The windows that show `gone` show `instead`, and `gone` is forgotten. */
function showInstead(
  session: Session,
  gone: BufferId,
  instead: BufferId,
): SessionStep {
  let step = ok(session);
  for (const window of windowsShowing(session, gone))
    step = andThen(step, (s) => editBuffer(s, { window, buffer: instead }));
  return andThen(step, (s) => letGo(s, gone, true));
}

/** A new empty untitled buffer (`:enew`, `:new`, `:tabnew`). */
export function addUntitled(session: Session): WithBuffer {
  return addEntry(session, { kind: "untitled" });
}

/** A new list buffer (P2's result list): read-only, its text and title its own. */
export function addList(session: Session, list: ListContent): WithBuffer {
  return addEntry(session, { kind: "list", list });
}

/**
 * `text` added at the end of list buffer `buffer`'s (an extension's
 * `listBuffer.append`); the page puts it in the buffer's model.
 */
export function appendList(
  session: Session,
  buffer: BufferId,
  text: string,
): Session {
  const entry = session.buffers.get(buffer);
  if (entry?.list === undefined) return session;
  return withBuffer(session, {
    ...entry,
    list: { ...entry.list, text: entry.list.text + text },
  });
}

// ---- the page tells the session ---------------------------------------------------------

/**
 * Where `window`'s cursors are in the buffer it shows. The page notes them
 * after each command (at least before anything that leaves the buffer or
 * the window, and before the session is saved).
 */
export function noteCursors(
  session: Session,
  window: WindowId,
  cursors: CursorPlaces,
): Session {
  const win = windowOf(session, window);
  const seen = withCursorsIn(win, win.buffer, cursors);
  return withBuffer(withWindow(session, seen), {
    ...bufferOf(session, win.buffer),
    lastCursor: primaryOf(cursors).head,
  });
}

/** What the page knows of a buffer: its text, once made, and what became of its file (`conflict`, `readOnly`). */
export function updateBuffer(
  session: Session,
  buffer: BufferId,
  patch: Partial<
    Pick<
      BufferEntry,
      "text" | "conflict" | "readOnly" | "writing" | "real" | "links"
    >
  >,
): Session {
  return withBuffer(session, { ...bufferOf(session, buffer), ...patch });
}

// ---- showing a buffer in a window -----------------------------------------------------------

/**
 * The buffer a window shows, made ready: `buffer` (`"new"`: a new
 * empty untitled one), listed and loaded.
 */
export function readied(
  session: Session,
  buffer: BufferId | "new",
  effects: SessionEffect[],
): WithBuffer {
  let s = session;
  let number: BufferId;
  if (buffer === "new") {
    const added = addUntitled(s);
    s = added.session;
    number = added.buffer;
  } else number = buffer;
  const entry = bufferOf(s, number);
  if (!entry.listed) s = withBuffer(s, { ...entry, listed: true });
  return { session: ensureLoaded(s, number, effects), buffer: number };
}

/**
 * `:b N` and every other way a window comes to show `buffer`: it is listed
 * and loaded, and the buffer the window showed becomes its alternate.
 */
export function editBuffer(
  session: Session,
  args: { readonly buffer: BufferId; readonly window?: WindowId },
): SessionStep {
  const window = args.window ?? currentWindowId(session);
  const win = windowOf(session, window);
  const effects: SessionEffect[] = [];
  let s = readied(session, args.buffer, effects).session;
  if (win.buffer !== args.buffer) {
    s = withWindow(s, { ...win, buffer: args.buffer, alternate: win.buffer });
  }
  return ok(s, effects);
}

/**
 * A jump into another buffer (`CTRL-O` to an entry there, `` `A ``): the
 * window notes its `cursors` in the buffer it shows, so it comes back to
 * them, and shows `buffer` (`editBuffer`) with one cursor at `pos`.
 * A beep when the session has no such buffer (any more). `opened`: a place
 * opened (a definition), not one of the person's own jumps back.
 */
export function jumpToBuffer(
  session: Session,
  args: BufferPlace & {
    readonly window: WindowId;
    readonly cursors: CursorPlaces;
    readonly opened?: true;
  },
): SessionStep {
  if (!session.buffers.has(args.buffer)) {
    return beep(session);
  }
  const noted = noteCursors(session, args.window, args.cursors);
  const { buffer, window, pos } = args;
  const back = withCursorsIn(windowOf(noted, window), buffer, oneCaret(pos));
  const shown = editBuffer(withWindow(noted, back), {
    buffer,
    window,
  });
  return args.opened === true
    ? andThen(shown, (s) =>
        ok(s, [{ type: "placeCursor", buffer, window, at: pos }]),
      )
    : shown;
}

/**
 * Write `buffer` to its own file, as `:w` in a window on it does: an
 * untitled one is E141, a read-only one E45 unless `force`.
 */
export function writeOwnFile(
  session: Session,
  buffer: BufferId,
  force: boolean,
): SessionStep {
  const entry = bufferOf(session, buffer);
  if (entry.file === undefined)
    return failed(
      session,
      coded("E141", `バッファ ${String(buffer)} には名前がありません`),
    );
  if (entry.readOnly === true && !force)
    return failed(session, vimError.readOnly(bufferName(session, entry)));
  return ok(session, [{ type: "writeBuffer", buffer, force }]);
}

/**
 * `:e[!]` and `:reopen[!]`: `buffer`'s file read again, in `encoding` where
 * one is said. E37 for a modified buffer without `force`; a write of it
 * under way is waited for, so what is read is what was written.
 */
export function reloadOwnFile(
  session: Session,
  args: Omit<Extract<WaitingCommand, { readonly kind: "reload" }>, "kind">,
): SessionStep {
  const { force, ...read } = args;
  const entry = bufferOf(session, read.buffer);
  if (entry.file === undefined) return failed(session, vimError.noFileName);
  if (entry.writing === true)
    return afterWrites(session, { kind: "reload", ...read, force });
  if (isModified(entry) && !force)
    return failedUnsaved(session, read.buffer, "reopen");
  return ok(session, [{ type: "reloadBuffer", ...read }]);
}

/** The current window's alternate buffer (`CTRL-^`). */
export function alternateBuffer(session: Session): FoundBuffer {
  const { alternate } = currentWindow(session);
  return alternate === undefined || !session.buffers.has(alternate)
    ? { error: vimError.noAlternateFile }
    : { buffer: alternate };
}

// ---- the list ------------------------------------------------------------------------------

const BUFFER_FLAGS: ReadonlySet<string> = new Set("u%#ah-+c");

/**
 * The five flag columns of one `:ls` line (`:help :ls`): u, %/#, a/h, -, +;
 * and a sixth, `c`, for a container file alone.
 */
export function bufferFlags(session: Session, entry: BufferEntry): string {
  const win = currentWindowIfAny(session);
  return (
    (entry.listed ? " " : "u") +
    (entry.number === win?.buffer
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
 * One `:ls` line as Vim prints it (buflist_list): `%3d%c%c%c%c%c "%s"`,
 * padded to column 40, then `行 N` (0 when never known, at least 1 for a
 * loaded or current buffer).
 */
export function formatBufferLine(session: Session, entry: BufferEntry): string {
  const head = `${String(entry.number).padStart(3)}${bufferFlags(session, entry)} "${bufferName(session, entry)}"`;
  // Column 40 on screen: a wide character (a Japanese name) takes two.
  const pad = Math.max(1, 40 - cellsOf(head, 8));
  const line = entry.lastCursor?.lineNumber ?? 0;
  const current = entry.number === currentWindowIfAny(session)?.buffer;
  return `${head}${" ".repeat(pad)}行 ${String(current || entry.loaded ? Math.max(line, 1) : line)}`;
}

/**
 * `:ls[!] [flags]`: the buffers in number order, the unlisted ones only
 * with `!` or the flag `u`; `flags` keep the buffers whose line has every
 * one of them (`bufferFlags`; `=` is `-` too, and what is no flag keeps all).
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

/** A buffer, or why there is none (a Vim error). */
export type FoundBuffer =
  | { readonly buffer: BufferId; readonly error?: undefined }
  | { readonly buffer?: undefined; readonly error: EditorError };

/** Vim's file pattern as a regexp body (`*` any text, `?` one character, `\` quotes), as file_pat_to_reg_pat. */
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

/**
 * The buffer `:b {arg}` (`:bd {arg}`) means, as Vim's buflist_findpat: a
 * number is that buffer (E86), `%` the current one, `#` the alternate one
 * (E23), anything else a file pattern matched against each file buffer's
 * name and full path in four tries (anywhere, at the start, at the end, the
 * whole name) until exactly one listed buffer matches; the unlisted ones
 * only when no listed one matched at all. More than one is E93, none E94.
 */
export function findBuffer(session: Session, arg: string): FoundBuffer {
  const win = currentWindow(session);
  if (/^\d+$/u.test(arg)) {
    const n = Number(arg);
    return session.buffers.has(n)
      ? { buffer: n }
      : { error: vimError.noBufferNumbered(n) };
  }
  if (arg === "%") return { buffer: win.buffer };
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
        return { error: vimError.noMatchingBuffer(arg) };
      }
      const matches = entries.filter(
        (b) =>
          b.listed === listed &&
          (re.test(bufferName(session, b)) || re.test(b.file?.path ?? "")),
      );
      if (matches.length === 1) return { buffer: matches[0].number };
      // once more than one matched, it stays ambiguous unless a later try finds one (buflist_findpat's -2)
      ambiguous = ambiguous || matches.length > 1;
    }
    if (ambiguous) break;
  }
  return {
    error: ambiguous
      ? coded("E93", `${arg} に当たるバッファが複数あります`)
      : vimError.noMatchingBuffer(arg),
  };
}

export const buffersInOrder = (session: Session): BufferEntry[] =>
  [...session.buffers.values()].sort((a, b) => a.number - b.number);

export const listedInOrder = (session: Session): BufferEntry[] =>
  buffersInOrder(session).filter((b) => b.listed);

/**
 * `:bn [N]` / `:bp [N]` (`]b` `[b`): `by` listed buffers on from the
 * current window's, in number order, round from the last to the first;
 * from an unlisted buffer as if it were in the list. E85 with none listed.
 */
export function stepBuffer(session: Session, by: number): FoundBuffer {
  const listed = listedInOrder(session);
  if (listed.length === 0) return { error: vimError.noBuffer };
  const current = currentWindow(session).buffer;
  let i = listed.findIndex((b) => b.number === current);
  if (i < 0) {
    const after = listed.findIndex((b) => b.number > current);
    const at = after < 0 ? listed.length : after;
    i = by > 0 ? at - 1 : at;
  }
  return { buffer: listed[ringPlace(i + by, listed.length)].number };
}

/** `:bf` / `:bl` (`[B` `]B`): the first / last listed buffer (E85 with none). */
export function edgeBuffer(session: Session, last: boolean): FoundBuffer {
  const listed = listedInOrder(session);
  if (listed.length === 0) return { error: vimError.noBuffer };
  return { buffer: (last ? listed[listed.length - 1] : listed[0]).number };
}

// ---- deleting ----------------------------------------------------------------------------------

/**
 * `:bd[!] N…` (`wipe`: `:bw[!]`), one buffer after another, stopping at the
 * first that fails (the ones before it stay deleted). A modified buffer
 * needs `force`, which drops its changes (E89). Every window that shows it
 * shows another buffer: its alternate when it is listed, else the next
 * listed buffer, else the one before, else a new empty one. Unlike Vim
 * (`:help :bdelete`: "Any windows for this buffer are closed") no window
 * closes: windows are the layout tree's places, which close by its one
 * close rule (`:q`, `pane close`), not as a buffer goes. `:bd` unloads and
 * unlists the buffer and keeps its number and last cursor; `:bw` forgets it.
 * E516 when the buffer is already deleted (`:bd` of an unlisted, unloaded
 * buffer). One a write of is under way goes once that has landed.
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
  buffer: BufferId,
  force: boolean,
  wipe: boolean,
): SessionStep {
  const entry = session.buffers.get(buffer);
  if (!entry || (!wipe && !entry.listed && !entry.loaded)) {
    return failed(session, vimError.noBufferToClose(wipe));
  }
  if (entry.writing === true)
    return afterWrites(session, { kind: "delete", buffer, wipe, force });
  if (isModified(entry) && !force) {
    return failedUnsaved(session, buffer, "close", "E89");
  }
  return letGo(session, buffer, wipe);
}

/** `buffer` unloaded and unlisted, or with `wipe` forgotten, whatever it holds. */
function letGo(session: Session, buffer: BufferId, wipe: boolean): SessionStep {
  // Every window that shows it shows another buffer: its place stays
  // (a place closes by the tree's close rule, `:q`).
  let step: SessionStep = ok(session);
  for (const window of windowsShowing(session, buffer)) {
    step = andThen(step, (s) => replaceIn(s, window, buffer));
  }
  return andThen(step, (s) => {
    const effects: SessionEffect[] = [];
    const gone = unloaded(s, buffer, effects);
    if (!wipe) {
      return ok(
        withBuffer(gone, { ...bufferOf(gone, buffer), listed: false }),
        effects,
      );
    }
    effects.push({ type: "wipeBuffer", buffer });
    const buffers = new Map(s.buffers);
    buffers.delete(buffer);
    const windows = new Map(
      [...s.windows].map(([id, win]) => {
        const cursorsByBuffer = new Map(win.cursorsByBuffer);
        cursorsByBuffer.delete(buffer);
        return [
          id,
          {
            ...win,
            alternate: win.alternate === buffer ? undefined : win.alternate,
            cursorsByBuffer,
          },
        ];
      }),
    );
    return ok({ ...s, buffers, windows }, effects);
  });
}

/** `window` shows another buffer than `gone`, for `:bd`. */
function replaceIn(
  session: Session,
  window: WindowId,
  gone: BufferId,
): SessionStep {
  const win = windowOf(session, window);
  const listed = listedInOrder(session).filter((b) => b.number !== gone);
  const alternate =
    win.alternate !== undefined && win.alternate !== gone
      ? session.buffers.get(win.alternate)
      : undefined;
  const next =
    alternate?.listed === true
      ? alternate
      : (listed.find((b) => b.number > gone) ?? listed.at(-1));
  if (next) return editBuffer(session, { window, buffer: next.number });
  const added = addUntitled(session);
  return editBuffer(added.session, { window, buffer: added.buffer });
}
