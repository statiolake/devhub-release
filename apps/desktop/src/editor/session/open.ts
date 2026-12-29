/**
 * Opening a file where it is asked for: in a window, in a new place beside
 * it or in a new tab (the layout tree's: `pane` effects). The pickers
 * (`<CR>`, `<C-v>`, `<C-x>`) and `:e` `:sp {file}` `:tabe {file}` come
 * here (`openPath`); every open from outside a window's own commands (the
 * file tree, a result list, a preview's link, a language server, a drop,
 * main's opens) comes to `openChosen`.
 */

import { isWrittenKind } from "../../model/editorSessionFile";
import { oneCaret } from "../core/types";
import type { EditorFileAt } from "../../model/editorFileAt";
import type { Pos } from "../core/types";
import { machineFile, type FileRef } from "../../model/workspaceFile";
import {
  addBuffer,
  bufferOfFile,
  editBuffer,
  fileIn,
  noteCursors,
} from "./buffers";
import {
  windowShowing,
  bufferOf,
  ok,
  andThen,
  windowOf,
  windowsShowing,
  withBuffer,
  withWindow,
  type SessionEffect,
  type Session,
  type SessionStep,
  type WindowId,
  isBlankUntitled,
  withCursorsIn,
} from "./model";
import { goToWindow, splitWindow, tabWindow, type SplitSide } from "./windows";

/**
 * Open `file` (the pickers, `:e`, `:sp {file}`, `:tabe
 * {file}`): in `window` (default: the current one), or in a new place on
 * `split` of it, or in a new tab (`tab`; also when no window is current:
 * the tree has no Editor place). `at` puts the cursor there, and `to`
 * selects the text from it (the
 * `placeCursor` effect too, for a window that showed the buffer already
 * and keeps its engine; a new window starts there, as `window` remembers
 * it for the buffer and the window it is split from is copied). A window on an empty untitled buffer that no
 * other window shows takes the file in that buffer, as Vim's buflist_new
 * reuses it: the number stays, and no `[No Name]` is left behind.
 */
export function openPath(
  session: Session,
  args: {
    /** A container file is one of `:e container:/…` or a server's answer. */
    readonly file: FileRef;
    readonly window?: WindowId;
    readonly split?: SplitSide;
    /** The new place's extent along the split, in the tree's cells (`:{N}sp {file}`). */
    readonly size?: number;
    /** A new place takes the keyboard (default); false: they stay. */
    readonly focus?: boolean;
    readonly tab?: boolean;
    readonly at?: Pos;
    readonly to?: Pos;
  },
): SessionStep {
  // No window to open it in (the tree has no Editor place yet): a new tab.
  const window =
    args.window ??
    (session.current !== undefined && session.windows.has(session.current)
      ? session.current
      : undefined);
  if (window === undefined && args.tab !== true)
    return openPath(session, { ...args, split: undefined, tab: true });
  const existing = bufferOfFile(session, args.file);
  const here =
    window === undefined
      ? undefined
      : bufferOf(session, windowOf(session, window).buffer);
  const { at, to } = args;
  const elsewhere = args.split !== undefined || args.tab === true;
  let step: SessionStep;
  if (
    here !== undefined &&
    existing === undefined &&
    args.split === undefined &&
    args.tab !== true &&
    isBlankUntitled(here) &&
    windowsShowing(session, here.number).length === 1
  ) {
    const effects: SessionEffect[] = here.loaded
      ? [{ type: "unloadBuffer", buffer: here.number, discard: false }]
      : [];
    effects.push({ type: "loadBuffer", buffer: here.number });
    const s = withBuffer(session, {
      number: here.number,
      kind: "file",
      file: fileIn(session, args.file),
      listed: true,
      loaded: true,
    });
    step = ok(s, effects);
  } else {
    const added = addBuffer(session, args.file);
    const s =
      at === undefined || !elsewhere
        ? added.session
        : startAt(added.session, window, added.buffer, at);
    if (args.tab === true) {
      step = tabWindow(s, {
        buffer: added.buffer,
        ...(args.focus === false ? { focus: false } : {}),
      });
    } else if (window === undefined) {
      throw new Error("openPath: no window to open it in");
    } else if (args.split !== undefined) {
      step = splitWindow(s, {
        window,
        side: args.split,
        buffer: added.buffer,
        ...(args.size === undefined ? {} : { size: args.size }),
        ...(args.focus === false ? { focus: false } : {}),
      });
    } else {
      step = editBuffer(s, { window, buffer: added.buffer });
    }
  }
  if (at !== undefined && elsewhere) {
    const buffer = bufferOfFile(step.session, args.file);
    if (buffer !== undefined)
      return andThen(step, (s) =>
        ok(s, [
          {
            type: "placeCursor",
            buffer,
            at,
            ...(to === undefined ? {} : { to }),
          },
        ]),
      );
  }
  if (at === undefined || elsewhere || window === undefined) return step;
  return andThen(step, (s) => placedAt(s, window, at, to));
}

/** `window`'s cursor at `at` in the buffer it shows, the text to `to` selected. */
function placedAt(
  session: Session,
  window: WindowId,
  at: Pos,
  to: Pos | undefined,
): SessionStep {
  return ok(noteCursors(session, window, oneCaret(at)), [
    {
      type: "placeCursor",
      buffer: windowOf(session, window).buffer,
      window,
      at,
      ...(to === undefined ? {} : { to }),
    },
  ]);
}

/** The window that shows `file` already, the current one first. */
export function windowShowingFile(
  session: Session,
  file: FileRef,
): WindowId | undefined {
  return windowShowing(session, bufferOfFile(session, file));
}

/**
 * `window`, when it is an Editor window: one there that shows a buffer
 * that holds text — not the file tree's, a result list's, a preview's or
 * the LSP trace's, which are pages of their own.
 */
export function editorWindowOf(
  session: Session,
  window: WindowId | undefined,
): WindowId | undefined {
  return window !== undefined &&
    session.windows.has(window) &&
    isWrittenKind(bufferOf(session, windowOf(session, window).buffer).kind)
    ? window
    : undefined;
}

/**
 * How a file opened from outside a window's own commands is shown, as
 * nvim-tree's `api.node.open` has it: `edit` in the Editor window, which
 * switches the buffer it shows; a side in a new window there.
 */
export type OpenWay = "edit" | SplitSide;

/** A file opened from outside a window's own commands (`openChosen`). */
export interface FileOpening {
  readonly file: FileRef;
  readonly at?: Pos;
  readonly to?: Pos;
  readonly way?: OpenWay;
  /** With no Editor window: the new one goes on `side` (right) of this one. */
  readonly beside?: WindowId;
  readonly side?: SplitSide;
  /** False: the keys stay where they are (a click in the tree, an Agent's open). */
  readonly focus?: boolean;
}

/**
 * Open `file` from outside a window's own commands — the file
 * tree, a result list's `<CR>`, a preview's link, a language server's
 * `showDocument`, a file dropped on a window, main's opens — the one place
 * that decides where (`page/openOutside.ts` names the window). A page
 * mounted in a pane is never replaced by another (`docs/decisions/layout.md`,
 * "A pane's page is never replaced"); an Editor window is one page that
 * shows one buffer at a time, so showing another there is that page's own
 * doing, as `:e` and `gd` are:
 *
 * - `window` an Editor window (`editorWindowOf`; the one last used, or the
 *   one a file was dropped on): `edit` shows the file there (`openPath`; an
 *   empty untitled buffer is taken in place), even when another window
 *   shows it already — Vim's `switchbuf` default, `uselast`;
 *   `vsplit` / `split` a new window right of / below it;
 * - with none: the window that shows the file already (the one an open
 *   just made, before the tab's panes say so), else a new window on `side`
 *   (right) of `beside` — never in its place, whatever it shows — else a
 *   new tab.
 *
 * `at` puts the cursor there, and `to` selects the text from it. `focus` false: the keys stay where they are
 * (a click in the tree, an Agent's open, a server that does not ask for
 * them).
 */
export function openChosen(
  session: Session,
  args: FileOpening & { readonly window: WindowId | undefined },
): SessionStep {
  const opened = {
    file: args.file,
    ...(args.at === undefined ? {} : { at: args.at }),
    ...(args.to === undefined ? {} : { to: args.to }),
  };
  const focus = args.focus !== false;
  const window = editorWindowOf(session, args.window);
  if (window === undefined) {
    const shown = windowShowingFile(session, args.file);
    if (shown !== undefined) {
      const there = focus ? goToWindow(session, shown) : ok(session, []);
      const at = args.at;
      return at === undefined
        ? there
        : andThen(there, (s) => placedAt(s, shown, at, args.to));
    }
    const beside =
      args.beside !== undefined && session.windows.has(args.beside)
        ? args.beside
        : undefined;
    return beside === undefined
      ? openPath(session, { ...opened, tab: true, focus })
      : openPath(session, {
          ...opened,
          window: beside,
          split: args.side ?? "right",
          focus,
        });
  }
  const way = args.way ?? "edit";
  if (way !== "edit")
    return openPath(session, {
      ...opened,
      window,
      split: way,
      focus,
    });
  const shown = openPath(session, { ...opened, window });
  return focus ? andThen(shown, (s) => goToWindow(s, window)) : shown;
}

/**
 * `buffer`'s cursor at `at` for a window to be made from `window` (none:
 * a new tab's): the buffer's last known one, and where `window` would come
 * back to in it, which the new window copies (`openWindow`).
 */
function startAt(
  session: Session,
  window: WindowId | undefined,
  buffer: number,
  at: Pos,
): Session {
  const lastCursor = withBuffer(session, {
    ...bufferOf(session, buffer),
    lastCursor: at,
  });
  if (window === undefined) return lastCursor;
  return withWindow(
    lastCursor,
    withCursorsIn(windowOf(session, window), buffer, oneCaret(at)),
  );
}

/** Where a file main opens is opened at, of its 1-based line and column. */
export function placeOf(file: Omit<EditorFileAt, "path">): {
  readonly at?: Pos;
  readonly to?: Pos;
} {
  if (file.line === undefined) return {};
  const pos = (line: number, column: number): Pos => ({
    lineNumber: Math.max(1, line),
    column: Math.max(1, column),
  });
  return {
    at: pos(file.line, file.column ?? 1),
    ...(file.end === undefined
      ? {}
      : { to: pos(file.end.line, file.end.column) }),
  };
}

/**
 * The buffer of the file `path` for a window the tree is making for it
 * (`devhub <file>` over a terminal): the one it has, else a new one; with
 * `line` (and `column`), where a new window on it starts, and with `end` what
 * it selects.
 */
export function fileBufferAt(
  session: Session,
  file: EditorFileAt,
): {
  readonly session: Session;
  readonly buffer: number;
  readonly at?: Pos;
  readonly to?: Pos;
} {
  const added = addBuffer(session, machineFile(file.path));
  const { at, to } = placeOf(file);
  if (at === undefined) return added;
  return {
    session: startAt(added.session, undefined, added.buffer, at),
    buffer: added.buffer,
    at,
    ...(to === undefined ? {} : { to }),
  };
}
