/**
 * Windows (`docs/editor.md` "Buffers and windows"; devhubVim's "Windows",
 * "Closing a window and quitting"). A window is the subject of a place of
 * the Workspace's layout tree, owned by it (`docs/decisions/layout.md`,
 * step 4): where it is and which one has the keyboard are the tree's, so
 * what Vim's window commands do to the layout is a pane command here
 * (`pane` effects), the same one `devhub pane` and `<D-q>w` send for every
 * kind of pane. What stays the session's is the window itself: the buffer
 * it shows, its alternate and its cursors.
 *
 * The tree makes a window through the Editor's port (`openWindow`, a place
 * made for one) and ends it through it (`closeWindows`, its place closed).
 * Closing a window leaves its buffer: hidden, as Neovim's default 'hidden'
 * leaves it, so nothing is lost. The one close the Editor refuses is the
 * last window on a modified buffer (`model/editorSession.ts`
 * `closeRefusal`, the tree's port asks it): then the changes would be out
 * of reach, and `!` (`--force`) drops them.
 */

import { closeRefusal, type KeptWindow } from "../../model/editorSession";
import {
  addEntry,
  addWindow,
  bufferName,
  bufferOf,
  currentWindowId,
  ensureLoaded,
  failed,
  ok,
  pane,
  paneOf,
  windowOf,
  windowsShowing,
  withBuffer,
  type BufferNumber,
  type Effect,
  type Session,
  type Step,
  type WindowId,
} from "./model";

/** Where a window goes beside the one it is split from: `:sp` is below, `:vs` right. */
export type Side = "above" | "below" | "left" | "right";

export type Direction = "left" | "down" | "up" | "right";

/** A side as the tree's direction (`pane split <direction>`). */
export function directionOf(side: Side): Direction {
  return side === "above" ? "up" : side === "below" ? "down" : side;
}

/**
 * The buffer a new window shows, made ready: `buffer` (`"new"`: a new
 * empty untitled one), listed and loaded.
 */
function readied(
  session: Session,
  buffer: BufferNumber | "new",
  effects: Effect[],
): { readonly session: Session; readonly buffer: BufferNumber } {
  let s = session;
  let number: BufferNumber;
  if (buffer === "new") {
    const added = addEntry(s, { kind: "untitled" });
    s = added.session;
    number = added.buffer;
  } else number = buffer;
  const entry = bufferOf(s, number);
  if (!entry.listed) s = withBuffer(s, { ...entry, listed: true });
  return { session: ensureLoaded(s, number, effects), buffer: number };
}

/**
 * A window for a place the tree is making (the Editor's port, `make`):
 * showing `buffer`, else `from`'s, else a new empty untitled buffer; with
 * the cursors and the alternate buffer of `from`, the window it was split
 * from, whose view state its editor copies. It is not current until the
 * tree gives its place the keyboard.
 */
export function openWindow(
  session: Session,
  args: { readonly from?: WindowId; readonly buffer?: BufferNumber | "new" },
): { readonly step: Step; readonly window: WindowId } {
  const from =
    args.from === undefined ? undefined : session.windows.get(args.from);
  const effects: Effect[] = [];
  const ready = readied(session, args.buffer ?? from?.buffer ?? "new", effects);
  const made = addWindow(ready.session, {
    buffer: ready.buffer,
    ...(from === undefined
      ? {}
      : ready.buffer !== from.buffer
        ? { alternate: from.buffer }
        : from.alternate === undefined
          ? {}
          : { alternate: from.alternate }),
    cursorsByBuffer: new Map(from?.cursorsByBuffer ?? []),
  });
  effects.push({
    type: "openWindow",
    window: made.window,
    ...(from === undefined ? {} : { from: from.id }),
  });
  return { step: ok(made.session, effects), window: made.window };
}

/**
 * `:sp` `:vs` `:new` `:vne` `CTRL-W s v n`: a new window beside `window`
 * (default: the current one) on `side`, showing `buffer` (default: the
 * same one; `"new"`: a new empty untitled buffer), with the keyboard.
 * `size`: its extent along the split, in the tree's cells (`:{N}sp`). The
 * tree makes it (`openWindow`) once the `pane split` lands.
 */
export function splitWindow(
  session: Session,
  args: {
    readonly side: Side;
    readonly window?: WindowId;
    readonly buffer?: BufferNumber | "new";
    readonly size?: number;
    /** The new window takes the keyboard (default); false: it stays where it is. */
    readonly focus?: boolean;
    /** The new window's pane is bound to `window`'s: the two are one unit. */
    readonly bound?: boolean;
  },
): Step {
  const window = args.window ?? currentWindowId(session);
  const from = windowOf(session, window);
  const effects: Effect[] = [];
  const ready =
    args.buffer === undefined
      ? { session, buffer: from.buffer }
      : readied(session, args.buffer, effects);
  effects.push(
    pane(
      "split",
      directionOf(args.side),
      "--of",
      paneOf(window),
      "--kind",
      "editor",
      "--buffer",
      String(ready.buffer),
      ...(args.focus === false ? [] : ["--focus"]),
      ...(args.bound === true ? ["--bound"] : []),
      ...(args.size === undefined ? [] : ["--size", String(args.size)]),
    ),
  );
  return ok(ready.session, effects);
}

/**
 * `:tabnew` `:tabe {file}` `:tab split`: a new tab of the tree with a
 * window on `buffer` (`"new"`: a new empty untitled one), with the keyboard.
 */
export function tabWindow(
  session: Session,
  args: {
    readonly buffer: BufferNumber | "new";
    /** False: the new tab's window does not take the keys (an Agent's open, #335). */
    readonly focus?: boolean;
  },
): Step {
  const effects: Effect[] = [];
  const ready = readied(session, args.buffer, effects);
  effects.push(
    pane(
      "tab",
      "new",
      "--kind",
      "editor",
      "--buffer",
      String(ready.buffer),
      ...(args.focus === false ? [] : ["--focus"]),
    ),
  );
  return ok(ready.session, effects);
}

/**
 * `:q` `:close` `CTRL-W q c` (`force`: `:q!` `ZQ`), and `:wq` `:x` `ZZ`
 * after their write: close `window`'s place (default: the current one's),
 * through the one close rule. A write of its buffer on its way closes it
 * once the write has landed, and not if it failed.
 */
export function closeWindow(
  session: Session,
  args: { readonly window?: WindowId; readonly force?: boolean } = {},
): Step {
  const window = args.window ?? currentWindowId(session);
  const win = windowOf(session, window);
  const writing = bufferOf(session, win.buffer).writing === true;
  const refused = args.force === true ? undefined : closing(session, [window]);
  if (refused !== undefined && !writing) return failed(session, refused);
  if (writing) {
    return ok(session, [
      {
        type: "quitAfterWrites",
        all: false,
        window,
        force: args.force === true,
      },
    ]);
  }
  return ok(session, [
    // `--top`: a window opened over something (`devhub <file>` in a
    // terminal) gives its place back to it.
    pane(
      "close",
      paneOf(window),
      "--top",
      ...(args.force === true ? ["--force"] : []),
    ),
  ]);
}

/**
 * Why closing `windows` would lose changes, by the tree's one rule
 * (`closeRefusal`), asked before the Editor's own closes are sent: so a
 * refused `:q` or `CTRL-W q` is the Editor's unsaved question (E37,
 * 保存して閉じる / 破棄して閉じる), as Vim checks `:q` itself. The tree
 * asks the same rule of every other close (its pointer, the CLI).
 */
export function closing(
  session: Session,
  windows: readonly WindowId[],
): string | undefined {
  const kept: KeptWindow[] = [...session.windows.values()].map((win) => {
    const entry = bufferOf(session, win.buffer);
    return {
      id: String(win.id),
      label: bufferName(session, entry),
      buffer: entry.number,
      ...(entry.modified ? { modified: true as const } : {}),
    };
  });
  const ids = windows.map(String);
  for (const id of ids) {
    const refused = closeRefusal(kept, id, ids);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

/**
 * The windows' places closed (the Editor's port, `end`): the windows go,
 * their buffers hidden. With `force` a modified buffer no window shows any
 * more is unloaded, its changes dropped (`:q!`). A window the tree closed
 * that was current leaves no current window until the tree says which.
 */
export function closeWindows(
  session: Session,
  windows: readonly WindowId[],
  force: boolean,
): Step {
  const effects: Effect[] = [];
  const left = new Map(session.windows);
  for (const window of windows) {
    if (!left.delete(window)) continue;
    effects.push({ type: "closeWindow", window });
  }
  let s: Session = {
    ...session,
    windows: left,
    ...(session.current !== undefined && left.has(session.current)
      ? {}
      : { current: undefined }),
  };
  if (force) {
    for (const window of windows) {
      const win = session.windows.get(window);
      if (win === undefined || windowsShowing(s, win.buffer).length > 0)
        continue;
      const entry = bufferOf(s, win.buffer);
      if (!entry.loaded || !entry.modified) continue;
      effects.push({
        type: "unloadBuffer",
        buffer: entry.number,
        discard: true,
      });
      s = withBuffer(s, { ...entry, loaded: false, modified: false });
    }
  }
  return ok(s, effects);
}

/**
 * `window` is current now. From the tree (its place has the keyboard), or
 * from a step that brings a window back (a click, `:b` of a buffer shown,
 * a preview's): then `place` says so to the tree as well.
 */
export function goToWindow(
  session: Session,
  window: WindowId,
  args: { readonly place?: boolean } = {},
): Step {
  windowOf(session, window);
  return ok(
    session.current === window ? session : { ...session, current: window },
    args.place === false ? [] : [pane("focus", paneOf(window))],
  );
}

/** Where `CTRL-W w W t b p` goes, as a pane selector (`pane focus`). */
export type FocusTarget = "next" | "prev" | "first" | "last" | "back";

/** `CTRL-W w W t b p`, `CTRL-W h j k l`: the keyboard to that place. */
export function focusPane(
  session: Session,
  target: FocusTarget | Direction,
): Step {
  return ok(session, [
    target === "left" ||
    target === "right" ||
    target === "up" ||
    target === "down"
      ? pane("go", target)
      : pane("focus", target),
  ]);
}

/** A pane command about the current window's place, as it is. */
export function paneCommand(session: Session, ...words: string[]): Step {
  return ok(session, [pane(...words)]);
}
