/**
 * Vim's window commands as pane commands, and the windows the tree makes and
 * ends: `docs/editor.md` "Buffers, windows, tab pages".
 */

import type { BufferId } from "../core/types";
import { isOneOf } from "../../model/oneOf";
import { tidyPath } from "../../model/pathNames";
import type { LayoutDirection } from "../../model/layoutPlaces";
import { closeLoses, windowTold } from "../../model/editorSession";
import { addList, editBuffer, readied } from "./buffers";
import {
  unloaded,
  addWindow,
  andThen,
  afterWrites,
  bufferOf,
  currentWindowId,
  currentWindowIfAny,
  failedUnsaved,
  ok,
  pane,
  paneOf,
  windowOf,
  withCursorsIn,
  withWindow,
  isShown,
  type SessionEffect,
  type Session,
  type SessionStep,
  isModified,
} from "./model";
import type { PageId } from "../../model/ids";
import { Relative } from "../../model/paneCommands";
import { DIRECTIONS } from "../../model/layoutPlaces";

/**
 * For a place the tree is making (the Editor's port): on `buffer`, else
 * `from`'s, else a new empty one. It is not current until the tree gives its
 * place the keyboard.
 */
export function openWindow(
  session: Session,
  window: PageId,
  args: { readonly from?: PageId; readonly buffer?: BufferId | "new" },
): SessionStep {
  const from =
    args.from === undefined ? undefined : session.windows.get(args.from);
  const effects: SessionEffect[] = [];
  const ready = readied(session, args.buffer ?? from?.buffer ?? "new", effects);
  const made = addWindow(ready.session, {
    id: window,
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
    window,
    ...(from === undefined ? {} : { from: from.id }),
  });
  return ok(made, effects);
}

/**
 * Beside `window` (default: the current one), on `buffer` (default: the same
 * one). `size`: along the split, in the tree's cells. The tree makes the window
 * (`openWindow`) once the `pane split` lands.
 */
export function splitWindow(
  session: Session,
  args: {
    readonly side: LayoutDirection;
    readonly window?: PageId;
    readonly buffer?: BufferId | "new";
    readonly size?: number;
    /** True by default. */
    readonly focus?: boolean;
    /** The two panes are one unit. */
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
      args.side,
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

/** As Vim's `:copen` opens one; in a tab of its own with no window. */
export function listBelow(
  session: Session,
  list: Parameters<typeof addList>[1],
  args: { readonly window?: PageId; readonly focus?: boolean } = {},
): { readonly step: SessionStep; readonly buffer: BufferId } {
  const { session: added, buffer } = addList(session, list);
  const window = args.window ?? currentWindowIfAny(session)?.id;
  return {
    buffer,
    step:
      window === undefined
        ? tabWindow(added, { buffer })
        : splitWindow(added, {
            side: "down",
            window,
            buffer,
            ...(args.focus === undefined ? {} : { focus: args.focus }),
          }),
  };
}

export function tabWindow(
  session: Session,
  args: {
    readonly buffer: BufferId | "new";
    /** True by default. */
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

export function closeWindow(
  session: Session,
  args: { readonly window?: PageId; readonly force?: boolean } = {},
): SessionStep {
  const window = args.window ?? currentWindowId(session);
  const win = windowOf(session, window);
  const force = args.force === true;
  if (bufferOf(session, win.buffer).writing === true)
    return afterWrites(session, { kind: "closeWindow", window, force });
  const refused = force ? undefined : closing(session, [window]);
  if (refused !== undefined) return failedUnsaved(session, refused, "close");
  return ok(session, [
    // `--top`: a window opened over something (`devhub <file>` in a
    // terminal) gives its place back to it.
    pane("close", paneOf(window), "--top", ...(force ? ["--force"] : [])),
  ]);
}

/** `from`'s buffer, at its cursors, goes to `into`; `from` closes. */
export function moveBuffer(
  session: Session,
  { from, into }: { readonly from: PageId; readonly into: PageId },
): SessionStep {
  const { buffer, cursorsByBuffer } = windowOf(session, from);
  const cursors = cursorsByBuffer.get(buffer);
  const shows = editBuffer(
    cursors === undefined
      ? session
      : withWindow(
          session,
          withCursorsIn(windowOf(session, into), buffer, cursors),
        ),
    { buffer, window: into },
  );
  return andThen(
    andThen(shows, (s) => goToWindow(s, into)),
    (s) => closeWindow(s, { window: from }),
  );
}

export function windowsTold(
  session: Session,
): readonly ReturnType<typeof windowTold>[] {
  const root = tidyPath(session.root);
  return [...session.windows.values()].map((win) => {
    const buffer = bufferOf(session, win.buffer);
    return windowTold(win, { ...buffer, modified: isModified(buffer) }, root);
  });
}

/**
 * The buffer whose changes closing `windows` would lose, by the tree's own
 * rule: asked before the Editor's closes are sent.
 */
export function closing(
  session: Session,
  windows: readonly PageId[],
): BufferId | undefined {
  const told = windowsTold(session);
  for (const id of windows) {
    const lost = closeLoses(told, id, windows);
    if (lost !== undefined) return lost.buffer;
  }
  return undefined;
}

/**
 * The Editor's port, as the windows' places closed. `force`: a modified buffer
 * no window shows any more is unloaded, its changes dropped. Where the current
 * window went, none is current until the tree says which.
 */
export function closeWindows(
  session: Session,
  windows: readonly PageId[],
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
      if (win === undefined || isShown(s, win.buffer)) continue;
      const entry = bufferOf(s, win.buffer);
      if (isModified(entry)) s = unloaded(s, entry.number, effects);
    }
  }
  return ok(s, effects);
}

/** `place`: the tree is told too. False when it was the tree that said it. */
export function goToWindow(
  session: Session,
  window: PageId,
  args: { readonly place?: boolean } = {},
): SessionStep {
  windowOf(session, window);
  return ok(
    session.current === window ? session : { ...session, current: window },
    args.place === false ? [] : [pane("focus", paneOf(window))],
  );
}

export function focusPane(
  session: Session,
  target: Relative | LayoutDirection,
): SessionStep {
  return ok(session, [
    isOneOf(DIRECTIONS, target) ? pane("go", target) : pane("focus", target),
  ]);
}

export function paneCommand(session: Session, ...words: string[]): SessionStep {
  return ok(session, [pane(...words)]);
}
