/**
 * Opening a file from outside a window's own commands (`docs/editor.md`,
 * "Where a file opened from outside goes"): the file tree, `<CR>` on a
 * result list, a preview's link, a language server's `showDocument`, a
 * file dropped on a window, main's opens (`devhub <file>`, an Agent's, a
 * link). Every one comes here, and only the window it names differs:
 *
 * - `into` — the window a file was dropped on — when it is an Editor
 *   window; else, with no `into`, the Editor window last used
 *   (`textWindow`, the controller's `textCurrent`: back past the tree, a
 *   list, a preview and any pane that is not an Editor window), as Vim's
 *   quickfix and nvim-tree open in the previous window.
 * - Where in it, or beside it, is `openChosen`'s (the session's), the one
 *   place that decides it.
 * - A file shown in that window in place of the one it showed is a jump
 *   there: `CTRL-O` comes back, as after `:e` or `gd`.
 *
 * What is applied, and how its failure is said, stays the caller's.
 */

import {
  isFailed,
  type Session,
  type Step,
  type WindowId,
} from "../session/model";
import { editorWindowOf, openChosen, type OpenWay } from "../session/open";
import type { Side } from "../session/windows";
import type { Pos } from "../core/types";

/** What this needs of the controller. */
export interface OutsideOpener {
  readonly session: Session;
  /** The Editor window last used, in the tab on screen (`EditorController.textWindow`). */
  textWindow(): WindowId | undefined;
  /** An open in `window` from outside a command is a jump: `CTRL-O` there comes back. */
  markJump(window: WindowId): void;
}

/**
 * The step that opens `path` from outside a window's own commands: in
 * `into` when it is an Editor window, else (with no `into`) in the Editor
 * window last used; with neither, beside `beside` (`openChosen`). A
 * switch of the window's buffer is marked as its jump.
 */
export function openOutside(
  target: OutsideOpener,
  args: {
    readonly path: string;
    readonly on?: "toolchain";
    readonly at?: Pos;
    readonly way?: OpenWay;
    /** The window the open is aimed at (a drop's): none, the Editor window last used. */
    readonly into?: WindowId;
    /** With no Editor window: the new one goes on `side` (right) of this one. */
    readonly beside?: WindowId;
    readonly side?: Side;
    /** False: the keys stay where they are (a click in the tree, an Agent's open). */
    readonly focus?: boolean;
  },
): Step {
  const s = target.session;
  const window =
    args.into !== undefined
      ? editorWindowOf(s, args.into)
      : (editorWindowOf(s, target.textWindow()) ??
        editorWindowOf(s, s.current));
  const step = openChosen(s, {
    path: args.path,
    ...(args.on === undefined ? {} : { on: args.on }),
    ...(args.at === undefined ? {} : { at: args.at }),
    ...(args.way === undefined ? {} : { way: args.way }),
    window,
    ...(args.beside === undefined ? {} : { beside: args.beside }),
    ...(args.side === undefined ? {} : { side: args.side }),
    ...(args.focus === undefined ? {} : { focus: args.focus }),
  });
  // The window switches its buffer: a jump, as `:e` is.
  if (
    !isFailed(step) &&
    window !== undefined &&
    (args.way ?? "edit") === "edit"
  )
    target.markJump(window);
  return step;
}
