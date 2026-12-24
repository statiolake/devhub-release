/**
 * Windows (`docs/editor.md` "Buffers, windows, tab pages"). A window is the subject of a place of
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
 * `closeLoses`, the tree's port asks it): then the changes would be out
 * of reach, and `!` (`--force`) drops them.
 */

import { normalisePath } from "../../model/pathNames";
import type { LayoutDirection } from "../../model/layoutPlaces";
import { closeLoses, windowTold } from "../../model/editorSession";
import { addList } from "./buffers";
import {
  addEntry,
  addWindow,
  bufferOf,
  currentWindowId,
  currentWindowIfAny,
  ensureLoaded,
  failedUnsaved,
  ok,
  pane,
  paneOf,
  windowOf,
  windowsShowing,
  withBuffer,
  type BufferNumber,
  type SessionEffect,
  type Session,
  type SessionStep,
  type WindowId,
  isModified,
} from "./model";

/** Where a window goes beside the one it is split from: `:sp` is below, `:vs` right. */
export type SplitSide = "above" | "below" | "left" | "right";

/** A side as the tree's direction (`pane split <direction>`). */
export function directionOf(side: SplitSide): LayoutDirection {
  return side === "above" ? "up" : side === "below" ? "down" : side;
}

/** The tree's direction as a side: `directionOf` the other way. */
export function sideOf(direction: LayoutDirection): SplitSide {
  return direction === "up"
    ? "above"
    : direction === "down"
      ? "below"
      : direction;
}

/**
 * The buffer a new window shows, made ready: `buffer` (`"new"`: a new
 * empty untitled one), listed and loaded.
 */
function readied(
  session: Session,
  buffer: BufferNumber | "new",
  effects: SessionEffect[],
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
): { readonly step: SessionStep; readonly window: WindowId } {
  const from =
    args.from === undefined ? undefined : session.windows.get(args.from);
  const effects: SessionEffect[] = [];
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
    readonly side: SplitSide;
    readonly window?: WindowId;
    readonly buffer?: BufferNumber | "new";
    readonly size?: number;
    /** The new window takes the keyboard (default); false: it stays where it is. */
    readonly focus?: boolean;
    /** The new window's pane is bound to `window`'s: the two are one unit. */
    readonly bound?: boolean;
  },
): SessionStep {
  const window = args.window ?? currentWindowId(session);
  const from = windowOf(session, window);
  const effects: SessionEffect[] = [];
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
 * A new list buffer (`addList`) shown below `window` (default: the one with
 * the keyboard), as Vim's `:copen` is; in a tab of its own with no window.
 */
export function listBelow(
  session: Session,
  list: Parameters<typeof addList>[1],
  args: { readonly window?: WindowId; readonly focus?: boolean } = {},
): { readonly step: SessionStep; readonly buffer: BufferNumber } {
  const { session: added, buffer } = addList(session, list);
  const window = args.window ?? currentWindowIfAny(session)?.id;
  return {
    buffer,
    step:
      window === undefined
        ? tabWindow(added, { buffer })
        : splitWindow(added, {
            side: "below",
            window,
            buffer,
            ...(args.focus === undefined ? {} : { focus: args.focus }),
          }),
  };
}

/**
 * `:tabnew` `:tabe {file}` `:tab split`: a new tab of the tree with a
 * window on `buffer` (`"new"`: a new empty untitled one), with the keyboard.
 */
export function tabWindow(
  session: Session,
  args: {
    readonly buffer: BufferNumber | "new";
    /** False: the new tab's window does not take the keys (an Agent's open). */
    readonly focus?: boolean;
  },
): SessionStep {
  const effects: SessionEffect[] = [];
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
): SessionStep {
  const window = args.window ?? currentWindowId(session);
  const win = windowOf(session, window);
  const writing = bufferOf(session, win.buffer).writing === true;
  const refused = args.force === true ? undefined : closing(session, [window]);
  if (refused !== undefined && !writing) return failedUnsaved(session, refused);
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

/** The session's windows as the layout tree is told them. */
export function windowsTold(
  session: Session,
): readonly ReturnType<typeof windowTold>[] {
  const root = normalisePath("/", session.root);
  return [...session.windows.values()].map((win) => {
    const buffer = bufferOf(session, win.buffer);
    return windowTold(
      win.id,
      { ...buffer, modified: isModified(buffer) },
      root,
    );
  });
}

/**
 * The buffer whose changes closing `windows` would lose, by the tree's one
 * rule (`closeLoses`), asked before the Editor's own closes are sent: so a
 * refused `:q` or `CTRL-W q` is the Editor's unsaved question (E37,
 * 保存して閉じる / 破棄して閉じる), as Vim checks `:q` itself. The tree
 * asks the same rule of every other close (its pointer, the CLI).
 */
export function closing(
  session: Session,
  windows: readonly WindowId[],
): BufferNumber | undefined {
  const told = windowsTold(session);
  const ids = windows.map(String);
  for (const id of ids) {
    const lost = closeLoses(told, id, ids);
    if (lost !== undefined) return lost.buffer;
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
): SessionStep {
  const effects: SessionEffect[] = [];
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
      if (!entry.loaded || !isModified(entry)) continue;
      effects.push({
        type: "unloadBuffer",
        buffer: entry.number,
        discard: true,
      });
      s = withBuffer(s, { ...entry, loaded: false, text: undefined });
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
): SessionStep {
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
  target: FocusTarget | LayoutDirection,
): SessionStep {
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
export function paneCommand(session: Session, ...words: string[]): SessionStep {
  return ok(session, [pane(...words)]);
}
