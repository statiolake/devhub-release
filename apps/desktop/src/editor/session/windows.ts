/**
 * Vim's window commands as pane commands, and the windows the tree makes and
 * ends: `docs/editor.md` "Buffers, windows, tab pages".
 */

import type { BufferStart } from "../../model/editorIds";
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
 * For a place the tree is making (the Editor's port): `on` that, else
 * `from`'s, else a new empty one. It is not current until the tree gives its
 * place the keyboard.
 */
export function openWindow(
  session: Session,
  windowId: PageId,
  args: { readonly from?: PageId; readonly on?: BufferStart },
): SessionStep {
  const from =
    args.from === undefined ? undefined : session.windows.get(args.from);
  const effects: SessionEffect[] = [];
  const ready = readied(
    session,
    args.on ??
      (from === undefined
        ? { kind: "new" }
        : { kind: "buffer", bufferId: from.bufferId }),
    effects,
  );
  const made = addWindow(ready.session, {
    id: windowId,
    bufferId: ready.bufferId,
    ...(from === undefined
      ? {}
      : ready.bufferId !== from.bufferId
        ? { alternate: from.bufferId }
        : from.alternate === undefined
          ? {}
          : { alternate: from.alternate }),
    cursorsByBuffer: new Map(from?.cursorsByBuffer ?? []),
  });
  effects.push({
    type: "openWindow",
    windowId,
    ...(from === undefined ? {} : { from: from.id }),
  });
  return ok(made, effects);
}

/**
 * Beside `window` (default: the current one), `on` that (default: the same
 * buffer). `size`: along the split, in the tree's cells. The tree makes the window
 * (`openWindow`) once the `pane split` lands.
 */
export function splitWindow(
  session: Session,
  args: {
    readonly side: LayoutDirection;
    readonly windowId?: PageId;
    readonly on?: BufferStart;
    readonly size?: number;
    /** True by default. */
    readonly focus?: boolean;
    /** The two panes are one unit. */
    readonly bound?: boolean;
  },
): SessionStep {
  const windowId = args.windowId ?? currentWindowId(session);
  const from = windowOf(session, windowId);
  const effects: SessionEffect[] = [];
  const ready =
    args.on === undefined
      ? { session, bufferId: from.bufferId }
      : readied(session, args.on, effects);
  effects.push(
    pane(
      "split",
      args.side,
      "--of",
      paneOf(windowId),
      "--kind",
      "editor",
      "--buffer",
      String(ready.bufferId),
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
  args: { readonly windowId?: PageId; readonly focus?: boolean } = {},
): { readonly step: SessionStep; readonly bufferId: BufferId } {
  const { session: added, bufferId: buffer } = addList(session, list);
  const on = { kind: "buffer", bufferId: buffer } as const;
  const windowId = args.windowId ?? currentWindowIfAny(session)?.id;
  return {
    bufferId: buffer,
    step:
      windowId === undefined
        ? tabWindow(added, { on })
        : splitWindow(added, {
            side: "down",
            windowId,
            on,
            ...(args.focus === undefined ? {} : { focus: args.focus }),
          }),
  };
}

export function tabWindow(
  session: Session,
  args: {
    readonly on: BufferStart;
    /** True by default. */
    readonly focus?: boolean;
  },
): SessionStep {
  const effects: SessionEffect[] = [];
  const ready = readied(session, args.on, effects);
  effects.push(
    pane(
      "tab",
      "new",
      "--kind",
      "editor",
      "--buffer",
      String(ready.bufferId),
      ...(args.focus === false ? [] : ["--focus"]),
    ),
  );
  return ok(ready.session, effects);
}

export function closeWindow(
  session: Session,
  args: { readonly windowId?: PageId; readonly force?: boolean } = {},
): SessionStep {
  const windowId = args.windowId ?? currentWindowId(session);
  const win = windowOf(session, windowId);
  const force = args.force === true;
  if (bufferOf(session, win.bufferId).writing === true)
    return afterWrites(session, { kind: "closeWindow", windowId, force });
  const refused = force ? undefined : closing(session, [windowId]);
  if (refused !== undefined) return failedUnsaved(session, refused, "close");
  return ok(session, [
    // `--top`: a window opened over something (`devhub <file>` in a
    // terminal) gives its place back to it.
    pane("close", paneOf(windowId), "--top", ...(force ? ["--force"] : [])),
  ]);
}

/** `from`'s buffer, at its cursors, goes to `into`; `from` closes. */
export function moveBuffer(
  session: Session,
  { from, into }: { readonly from: PageId; readonly into: PageId },
): SessionStep {
  const { bufferId: buffer, cursorsByBuffer } = windowOf(session, from);
  const cursors = cursorsByBuffer.get(buffer);
  const shows = editBuffer(
    cursors === undefined
      ? session
      : withWindow(
          session,
          withCursorsIn(windowOf(session, into), buffer, cursors),
        ),
    { bufferId: buffer, windowId: into },
  );
  return andThen(
    andThen(shows, (s) => goToWindow(s, into)),
    (s) => closeWindow(s, { windowId: from }),
  );
}

export function windowsTold(
  session: Session,
): readonly ReturnType<typeof windowTold>[] {
  const root = tidyPath(session.root);
  return [...session.windows.values()].map((win) => {
    const buffer = bufferOf(session, win.bufferId);
    return windowTold(win, { ...buffer, modified: isModified(buffer) }, root);
  });
}

/**
 * The buffer whose changes closing `windows` would lose, by the tree's own
 * rule: asked before the Editor's closes are sent.
 */
export function closing(
  session: Session,
  windowIds: readonly PageId[],
): BufferId | undefined {
  const told = windowsTold(session);
  for (const id of windowIds) {
    const lost = closeLoses(told, id, windowIds);
    if (lost !== undefined) return lost.bufferId;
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
  windowIds: readonly PageId[],
  force: boolean,
): SessionStep {
  const effects: SessionEffect[] = [];
  const left = new Map(session.windows);
  for (const windowId of windowIds) {
    if (!left.delete(windowId)) continue;
    effects.push({ type: "closeWindow", windowId });
  }
  let s: Session = {
    ...session,
    windows: left,
    ...(session.current !== undefined && left.has(session.current)
      ? {}
      : { current: undefined }),
  };
  if (force) {
    for (const windowId of windowIds) {
      const win = session.windows.get(windowId);
      if (win === undefined || isShown(s, win.bufferId)) continue;
      const entry = bufferOf(s, win.bufferId);
      if (isModified(entry)) s = unloaded(s, entry.number, effects);
    }
  }
  return ok(s, effects);
}

/** `place`: the tree is told too. False when it was the tree that said it. */
export function goToWindow(
  session: Session,
  windowId: PageId,
  args: { readonly place?: boolean } = {},
): SessionStep {
  windowOf(session, windowId);
  return ok(
    session.current === windowId ? session : { ...session, current: windowId },
    args.place === false ? [] : [pane("focus", paneOf(windowId))],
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
