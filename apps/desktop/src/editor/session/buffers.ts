/**
 * Buffers (`docs/editor.md` "Buffers, windows, tab pages"; devhubVim's
 * "Buffers"): numbering, the alternate buffer, opening a file in a window,
 * `:ls`, `:b {N|name}`, `:bn` `:bp` `:bf` `:bl`, `CTRL-^`, `:bd` `:bw`, as
 * Vim computes them.
 */

import type { Table, TableRow } from "../core/table";
import { vcolOf } from "../core/text";
import type { CursorPlaces, Pos } from "../core/types";
import {
  addEntry,
  bufferName,
  normalisePath,
  bufferOf,
  currentWindow,
  currentWindowId,
  ensureLoaded,
  failed,
  isShown,
  ok,
  andThen,
  beep,
  windowOf,
  windowsShowing,
  withBuffer,
  withWindow,
  type BufferEntry,
  type BufferNumber,
  type Effect,
  type ListContent,
  type PageContent,
  type Session,
  type Step,
  type WindowId,
} from "./model";
import { closeWindow } from "./windows";

/**
 * The buffer of `path`, if the session has one: the machine's file, or
 * with `on` a container file's. A machine path and the same path in
 * the container are two buffers.
 */
export function bufferForPath(
  session: Session,
  path: string,
  on?: "toolchain",
): BufferNumber | undefined {
  const full = normalisePath(on === undefined ? session.root : "/", path);
  for (const entry of session.buffers.values()) {
    if (entry.kind === "file" && entry.path === full && entry.on === on)
      return entry.number;
  }
  return undefined;
}

/**
 * The buffer of `path` (with `on`, a container file's): the one the session
 * has (the same file is always the same buffer), or a new one, listed and
 * not loaded. A container path is absolute; a machine one may be relative
 * to the root.
 */
export function addBuffer(
  session: Session,
  path: string,
  on?: "toolchain",
): { readonly session: Session; readonly buffer: BufferNumber } {
  const found = bufferForPath(session, path, on);
  if (found !== undefined) return { session, buffer: found };
  return addEntry(session, {
    kind: "file",
    path: normalisePath(on === undefined ? session.root : "/", path),
    ...(on === undefined ? {} : { on }),
  });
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

/**
 * The buffer of an extension's page: the one the session has (one
 * page buffer per extension), or a new one, read-only.
 */
export function addPage(
  session: Session,
  page: PageContent,
): { readonly session: Session; readonly buffer: BufferNumber } {
  for (const entry of session.buffers.values()) {
    if (entry.kind === "page" && entry.page?.extension === page.extension) {
      return { session, buffer: entry.number };
    }
  }
  return addEntry(session, { kind: "page", page, readOnly: true });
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
  const cursorsByBuffer = new Map(win.cursorsByBuffer);
  cursorsByBuffer.set(win.buffer, cursors);
  const entry = bufferOf(session, win.buffer);
  return withBuffer(withWindow(session, { ...win, cursorsByBuffer }), {
    ...entry,
    lastCursor: cursors.cursors[cursors.primary].head,
  });
}

/** The buffer's text is modified (its model's alternative version id is not the saved one), or not. */
export function setModified(
  session: Session,
  buffer: BufferNumber,
  modified: boolean,
): Session {
  const entry = bufferOf(session, buffer);
  return entry.modified === modified
    ? session
    : withBuffer(session, { ...entry, modified });
}

/** Any other field of a buffer the page knows about (`conflict`, `readOnly`). */
export function updateBuffer(
  session: Session,
  buffer: BufferNumber,
  patch: Partial<Pick<BufferEntry, "conflict" | "readOnly" | "writing">>,
): Session {
  return withBuffer(session, { ...bufferOf(session, buffer), ...patch });
}

// ---- showing a buffer in a window -----------------------------------------------------------

/**
 * `:b N` and every other way a window comes to show `buffer`: it is listed
 * and loaded, and the buffer the window showed becomes its alternate.
 */
export function editBuffer(
  session: Session,
  args: { readonly buffer: BufferNumber; readonly window?: WindowId },
): Step {
  const window = args.window ?? currentWindowId(session);
  const win = windowOf(session, window);
  const effects: Effect[] = [];
  const entry = bufferOf(session, args.buffer);
  let s = entry.listed
    ? session
    : withBuffer(session, { ...entry, listed: true });
  s = ensureLoaded(s, args.buffer, effects);
  if (win.buffer !== args.buffer) {
    s = withWindow(s, { ...win, buffer: args.buffer, alternate: win.buffer });
  }
  return ok(s, effects);
}

/**
 * A jump into another buffer (`CTRL-O` to an entry there, `` `A ``): the
 * window notes its `cursors` in the buffer it shows, so it comes back to
 * them, and shows `buffer` (`editBuffer`) with one cursor at `pos`.
 * A beep when the session has no such buffer (any more).
 */
export function jumpToBuffer(
  session: Session,
  args: {
    readonly window: WindowId;
    readonly cursors: CursorPlaces;
    readonly buffer: BufferNumber;
    readonly pos: Pos;
  },
): Step {
  if (!session.buffers.has(args.buffer)) {
    return beep(session);
  }
  const noted = noteCursors(session, args.window, args.cursors);
  const win = windowOf(noted, args.window);
  const cursorsByBuffer = new Map(win.cursorsByBuffer);
  cursorsByBuffer.set(args.buffer, {
    cursors: [{ head: args.pos, anchor: args.pos }],
    primary: 0,
  });
  return editBuffer(withWindow(noted, { ...win, cursorsByBuffer }), {
    buffer: args.buffer,
    window: args.window,
  });
}

/** `CTRL-^` / `:b#`: the window's alternate buffer (E23 without one). */
export function editAlternate(
  session: Session,
  args: { readonly window?: WindowId } = {},
): Step {
  const window = args.window ?? currentWindowId(session);
  const alternate = windowOf(session, window).alternate;
  if (alternate === undefined || !session.buffers.has(alternate)) {
    return failed(session, "E23: 直前のファイルがありません");
  }
  return editBuffer(session, { window, buffer: alternate });
}

// ---- the list ------------------------------------------------------------------------------

/**
 * The five flag columns of one `:ls` line (`:help :ls`): u, %/#, a/h, -, +;
 * and a sixth, `c`, for a container file alone.
 */
export function bufferFlags(session: Session, entry: BufferEntry): string {
  const win = currentWindow(session);
  return (
    (entry.listed ? " " : "u") +
    (entry.number === win.buffer
      ? "%"
      : entry.number === win.alternate
        ? "#"
        : " ") +
    (isShown(session, entry.number) ? "a" : entry.loaded ? "h" : " ") +
    (entry.readOnly === true ? "-" : " ") +
    (entry.modified ? "+" : " ") +
    (entry.on === "toolchain" ? "c" : "")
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
  const pad = Math.max(1, 40 - vcolOf(head, head.length, 8));
  const line = entry.lastCursor?.lineNumber ?? 0;
  const current = entry.number === currentWindow(session).buffer;
  return `${head}${" ".repeat(pad)}行 ${String(current || entry.loaded ? Math.max(line, 1) : line)}`;
}

/** What a buffer's flags say, in words (`:ls`'s table). */
function bufferState(session: Session, entry: BufferEntry): string {
  const win = currentWindow(session);
  return [
    entry.number === win.buffer
      ? "current"
      : entry.number === win.alternate
        ? "alternate"
        : undefined,
    isShown(session, entry.number)
      ? "shown"
      : entry.loaded
        ? "hidden"
        : undefined,
    entry.modified ? "modified" : undefined,
    entry.readOnly === true ? "read-only" : undefined,
    entry.on === "toolchain" ? "container" : undefined,
    entry.listed ? undefined : "unlisted",
  ]
    .filter((word) => word !== undefined)
    .join(", ");
}

/** `:ls` as a table: number, name, state, line; the current buffer marked. */
export function bufferTable(
  session: Session,
  entries: readonly BufferEntry[],
): Table {
  const win = currentWindow(session);
  const rows = entries.map((entry): TableRow => {
    const line = entry.lastCursor?.lineNumber ?? 0;
    const current = entry.number === win.buffer;
    return {
      cells: [
        String(entry.number),
        bufferName(session, entry),
        { text: bufferState(session, entry), dim: true },
        String(current || entry.loaded ? Math.max(line, 1) : line),
      ],
      ...(current ? { current } : {}),
    };
  });
  return {
    title: "バッファ",
    columns: [
      { label: "No.", align: "end" },
      { label: "名前" },
      { label: "状態" },
      { label: "行", align: "end" },
    ],
    rows,
  };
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
  const win = currentWindow(session);
  return [...session.buffers.values()]
    .filter(
      (b) =>
        (args.bang === true || b.listed) &&
        [...want].every((f) => {
          switch (f) {
            case "+":
              return b.modified;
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
              return b.number === win.buffer;
            case "#":
              return b.number === win.alternate;
            case "c":
              return b.on === "toolchain";
            default:
              return true;
          }
        }),
    )
    .sort((a, b) => a.number - b.number);
}

/** A buffer, or why there is none (a Vim error). */
export type Found =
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
      out += pattern[++i].replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    else out += c.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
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
): Found {
  const a = arg.trim();
  const win = currentWindow(session);
  if (/^\d+$/u.test(a)) {
    const n = Number(a);
    return session.buffers.has(n)
      ? { buffer: n }
      : { error: `E86: バッファ ${String(n)} はありません` };
  }
  if (a === "%") return { buffer: win.buffer };
  if (a === "#") {
    return win.alternate !== undefined && session.buffers.has(win.alternate)
      ? { buffer: win.alternate }
      : { error: "E23: 直前のファイルがありません" };
  }
  const explicitStart = a.startsWith("^");
  const explicitEnd = a.endsWith("$") && !a.endsWith("\\$");
  const body = filePatternBody(
    a.slice(explicitStart ? 1 : 0, explicitEnd ? -1 : undefined),
  );
  const entries = [...session.buffers.values()]
    .filter((b) => b.path !== undefined)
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
        return { error: `E94: ${a} に当たるバッファはありません` };
      }
      const matches = entries.filter(
        (b) =>
          b.listed === listed &&
          (re.test(bufferName(session, b)) || re.test(b.path ?? "")),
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
      : `E94: ${a} に当たるバッファはありません`,
  };
}

function listedInOrder(session: Session): BufferEntry[] {
  return [...session.buffers.values()]
    .filter((b) => b.listed)
    .sort((a, b) => a.number - b.number);
}

/**
 * `:bn [N]` / `:bp [N]` (`]b` `[b`): `by` listed buffers on from the
 * current window's, in number order, round from the last to the first;
 * from an unlisted buffer as if it were in the list. E85 with none listed.
 */
export function stepBuffer(session: Session, by: number): Found {
  const listed = listedInOrder(session);
  if (listed.length === 0) return { error: "E85: バッファがありません" };
  const current = currentWindow(session).buffer;
  let i = listed.findIndex((b) => b.number === current);
  if (i < 0) {
    const after = listed.findIndex((b) => b.number > current);
    const at = after < 0 ? listed.length : after;
    i = by > 0 ? at - 1 : at;
  }
  const n = listed.length;
  return { buffer: listed[(((i + by) % n) + n) % n].number };
}

/** `:bf` / `:bl` (`[B` `]B`): the first / last listed buffer (E85 with none). */
export function edgeBuffer(session: Session, last: boolean): Found {
  const listed = listedInOrder(session);
  if (listed.length === 0) return { error: "E85: バッファがありません" };
  return { buffer: (last ? listed[listed.length - 1] : listed[0]).number };
}

// ---- deleting ----------------------------------------------------------------------------------

/**
 * `:bd[!] N…` (`wipe`: `:bw[!]`), one buffer after another, stopping at the
 * first that fails (the ones before it stay deleted). A modified buffer
 * needs `force`, which drops its changes (E89). Every window that shows it
 * closes, the current one included (`:help :bdelete`: "Any windows for
 * this buffer are closed"); the session's last window stays and shows
 * another buffer: its alternate when it is listed, else the next listed
 * buffer, else the one before, else a new empty one. `:bd` unloads and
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
): Step {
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
): Step {
  const entry = session.buffers.get(buffer);
  if (!entry || (!wipe && !entry.listed && !entry.loaded)) {
    return failed(
      session,
      `E516: ${wipe ? "破棄する" : "削除する"}バッファがありません`,
    );
  }
  if (entry.modified && !force) {
    return failed(
      session,
      `E89: バッファ ${String(buffer)} に保存していない変更があります (! を付けると変更を破棄します)`,
    );
  }
  // Every window that shows it closes, the current one first, as Neovim's
  // `do_buffer()` closes them; the session's last window stays.
  const current = currentWindowId(session);
  const showing = windowsShowing(session, buffer);
  let step = ok(session);
  for (const window of [
    ...showing.filter((w) => w === current),
    ...showing.filter((w) => w !== current),
  ]) {
    step = andThen(step, (s) =>
      s.windows.size > 1 ? closeWindow(s, { window }) : ok(s),
    );
  }
  step = andThen(step, (s) => {
    let t = ok(s);
    for (const window of windowsShowing(s, buffer)) {
      t = andThen(t, (u) => replaceIn(u, window, buffer));
    }
    return t;
  });
  return andThen(step, (s) => {
    const effects: Effect[] = [];
    const e = bufferOf(s, buffer);
    if (e.loaded) {
      effects.push({ type: "unloadBuffer", buffer, discard: e.modified });
    }
    if (!wipe) {
      return ok(
        withBuffer(s, { ...e, listed: false, loaded: false, modified: false }),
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
): Step {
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
