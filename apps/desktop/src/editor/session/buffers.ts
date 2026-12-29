/**
 * Buffers (`docs/editor.md` "Buffers, windows, tab pages"): numbering, the alternate buffer, opening a file in a window,
 * `:ls`, `:b {N|name}`, `:bn` `:bp` `:bf` `:bl`, `CTRL-^`, `:bd` `:bw`, as
 * Vim computes them.
 */

import { escapeRegExp } from "../../model/regExp";
import { ringPlace } from "../../model/ringPlace";
import { baseName, normalisePath } from "../../model/pathNames";
import { isWithin, pathMoved } from "../../model/pathWithin";
import { primaryOf, oneCaret } from "../core/types";
import { vimError } from "../../model/vimErrors";
import { cellsOf } from "../core/text";
import { machineFile, sameFile, type FileRef } from "../../model/workspaceFile";
import type { CursorPlaces, Pos } from "../core/types";
import {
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
  type BufferNumber,
  type SessionEffect,
  type ListContent,
  type Session,
  type SessionStep,
  type WindowId,
  isModified,
  withCursorsIn,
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
): BufferNumber | undefined {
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
export function addBuffer(
  session: Session,
  file: FileRef,
): { readonly session: Session; readonly buffer: BufferNumber } {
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
  buffer: BufferNumber,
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
      return `${baseName(at)} には、保存していない変更を持つバッファがあります。先にそのバッファを保存するか閉じてください`;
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
  buffer: BufferNumber,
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
  buffer: BufferNumber,
  real: string | undefined,
): { readonly step: SessionStep; readonly into: BufferNumber } | undefined {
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
  gone: BufferNumber,
  instead: BufferNumber,
): SessionStep {
  let step = ok(session);
  for (const window of windowsShowing(session, gone))
    step = andThen(step, (s) => editBuffer(s, { window, buffer: instead }));
  return andThen(step, (s) =>
    deleteBuffers(s, { buffers: [gone], wipe: true }),
  );
}

/** A new empty untitled buffer (`:enew`, `:new`, `:tabnew`). */
export function addUntitled(session: Session): {
  readonly session: Session;
  readonly buffer: BufferNumber;
} {
  return addEntry(session, { kind: "untitled" });
}

/** A new list buffer (P2's result list): read-only, its text and title its own. */
export function addList(
  session: Session,
  list: ListContent,
): { readonly session: Session; readonly buffer: BufferNumber } {
  return addEntry(session, { kind: "list", list, readOnly: true });
}

/**
 * `text` added at the end of list buffer `buffer`'s (an extension's
 * `listBuffer.append`); the page puts it in the buffer's model.
 */
export function appendList(
  session: Session,
  buffer: BufferNumber,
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
  buffer: BufferNumber,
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
  buffer: BufferNumber | "new",
  effects: SessionEffect[],
): { readonly session: Session; readonly buffer: BufferNumber } {
  let s = session;
  let number: BufferNumber;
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
  args: { readonly buffer: BufferNumber; readonly window?: WindowId },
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
  args: {
    readonly window: WindowId;
    readonly cursors: CursorPlaces;
    readonly buffer: BufferNumber;
    readonly pos: Pos;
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
  buffer: BufferNumber,
  force: boolean,
): SessionStep {
  const entry = bufferOf(session, buffer);
  if (entry.file === undefined)
    return failed(
      session,
      `E141: バッファ ${String(buffer)} には名前がありません`,
    );
  if (entry.readOnly === true && !force)
    return failed(session, vimError.readOnly);
  return ok(session, [{ type: "writeBuffer", buffer, force }]);
}

/** The current window's alternate buffer (`CTRL-^`). */
export function alternateBuffer(session: Session): FoundBuffer {
  const { alternate } = currentWindow(session);
  return alternate === undefined || !session.buffers.has(alternate)
    ? { error: vimError.noAlternateFile }
    : { buffer: alternate };
}

// ---- the list ------------------------------------------------------------------------------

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
 * with `!`; `flags` keep the buffers that have every one of them (`+`
 * modified, `-` `=` not modifiable, `a` shown, `h` hidden, `u` unlisted,
 * `%` current, `#` alternate, `c` a container file).
 */
export function listBuffers(
  session: Session,
  args: { readonly bang?: boolean; readonly flags?: string } = {},
): BufferEntry[] {
  const want = (args.flags ?? "").replace(/\s+/gu, "");
  const win = currentWindowIfAny(session);
  return [...session.buffers.values()]
    .filter(
      (b) =>
        (args.bang === true || b.listed) &&
        [...want].every((f) => {
          switch (f) {
            case "+":
              return isModified(b);
            case "-":
            case "=":
              return b.readOnly === true;
            case "a":
              return isShown(session, b.number);
            case "h":
              return b.loaded && !isShown(session, b.number);
            case "u":
              return !b.listed;
            case "%":
              return b.number === win?.buffer;
            case "#":
              return b.number === win?.alternate;
            case "c":
              return b.file?.on === "toolchain";
            default:
              return true;
          }
        }),
    )
    .sort((a, b) => a.number - b.number);
}

/** A buffer, or why there is none (a Vim error). */
export type FoundBuffer =
  | { readonly buffer: BufferNumber; readonly error?: undefined }
  | { readonly buffer?: undefined; readonly error: string };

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
 * `ignoreCase` is 'fileignorecase' (on for macOS).
 */
export function findBuffer(
  session: Session,
  arg: string,
  options: { readonly ignoreCase?: boolean } = {},
): FoundBuffer {
  const a = arg.trim();
  const win = currentWindow(session);
  if (/^\d+$/u.test(a)) {
    const n = Number(a);
    return session.buffers.has(n)
      ? { buffer: n }
      : { error: vimError.noBufferNumbered(n) };
  }
  if (a === "%") return { buffer: win.buffer };
  if (a === "#") {
    return win.alternate !== undefined && session.buffers.has(win.alternate)
      ? { buffer: win.alternate }
      : { error: vimError.noAlternateFile };
  }
  const explicitStart = a.startsWith("^");
  const explicitEnd = a.endsWith("$") && !a.endsWith("\\$");
  const body = filePatternBody(
    a.slice(explicitStart ? 1 : 0, explicitEnd ? -1 : undefined),
  );
  const entries = [...session.buffers.values()]
    .filter((b) => b.file !== undefined)
    .sort((x, y) => x.number - y.number);
  let ambiguous = false;
  for (const listed of [true, false]) {
    for (let attempt = 0; attempt <= 3; attempt++) {
      const start = explicitStart || (attempt & 1) === 1;
      const end = explicitEnd || attempt >= 2;
      let re: RegExp;
      try {
        re = new RegExp(
          `${start ? "^" : ""}${body}${end ? "$" : ""}`,
          options.ignoreCase === true ? "iu" : "u",
        );
      } catch {
        return { error: vimError.noMatchingBuffer(a) };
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
      ? `E93: ${a} に当たるバッファが複数あります`
      : vimError.noMatchingBuffer(a),
  };
}

export function listedInOrder(session: Session): BufferEntry[] {
  return [...session.buffers.values()]
    .filter((b) => b.listed)
    .sort((a, b) => a.number - b.number);
}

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
 * buffer).
 */
export function deleteBuffers(
  session: Session,
  args: {
    readonly buffers: readonly BufferNumber[];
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
  buffer: BufferNumber,
  force: boolean,
  wipe: boolean,
): SessionStep {
  const entry = session.buffers.get(buffer);
  if (!entry || (!wipe && !entry.listed && !entry.loaded)) {
    return failed(session, vimError.noBufferToClose(wipe));
  }
  if (isModified(entry) && !force) {
    return failedUnsaved(session, buffer, "close", "E89");
  }
  // Every window that shows it shows another buffer: its place stays
  // (a place closes by the tree's close rule, `:q`).
  let step: SessionStep = ok(session);
  for (const window of windowsShowing(session, buffer)) {
    step = andThen(step, (s) => replaceIn(s, window, buffer));
  }
  return andThen(step, (s) => {
    const effects: SessionEffect[] = [];
    const e = bufferOf(s, buffer);
    if (e.loaded) {
      effects.push({ type: "unloadBuffer", buffer, discard: isModified(e) });
    }
    if (!wipe) {
      return ok(
        withBuffer(s, {
          ...bufferOf(fileIsNow(s, buffer), buffer),
          listed: false,
          loaded: false,
          text: undefined,
        }),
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
  gone: BufferNumber,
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
