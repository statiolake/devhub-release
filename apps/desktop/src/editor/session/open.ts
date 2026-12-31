/**
 * Opening a file: `openPath` for a window's own commands, `openChosen` for
 * every open from outside them.
 */

import type { LayoutDirection } from "../../model/layoutPlaces";
import type { BufferId } from "../../model/editorIds";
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
  currentWindowIfAny,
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
  isBlankUntitled,
  withCursorsIn,
  type WithBuffer,
  bufferIn,
} from "./model";
import type { PageId } from "../../model/ids";
import { goToWindow, splitWindow, tabWindow } from "./windows";

/**
 * In `window` (default: the current one), in a new place on `split` of it, or
 * in a new `tab`, also when no window is current. `at` puts the cursor there
 * and `to` selects the text from it: a `placeCursor` effect too, for a window
 * that showed the buffer already and keeps its engine.
 */
export function openPath(
  session: Session,
  /** `file`: a container's is one of `:e container:/…` or a server's answer. */
  args: Pick<FileOpening, "file" | "at" | "to"> & {
    readonly windowId?: PageId;
    readonly split?: LayoutDirection;
    /** As `splitWindow`'s (`:{N}sp {file}`). */
    readonly size?: number;
    /** As `splitWindow`'s. */
    readonly focus?: boolean;
    readonly tab?: boolean;
  },
): SessionStep {
  const windowId = args.windowId ?? currentWindowIfAny(session)?.id;
  if (windowId === undefined && args.tab !== true)
    return openPath(session, { ...args, split: undefined, tab: true });
  const existing = bufferOfFile(session, args.file);
  const here = windowId === undefined ? undefined : bufferIn(session, windowId);
  const { at, to } = args;
  const elsewhere = args.split !== undefined || args.tab === true;
  let step: SessionStep;
  if (
    here !== undefined &&
    existing === undefined &&
    !elsewhere &&
    isBlankUntitled(here) &&
    windowsShowing(session, here.number).length === 1
  ) {
    const effects: SessionEffect[] = here.loaded
      ? [{ type: "unloadBuffer", bufferId: here.number, discard: false }]
      : [];
    effects.push({ type: "loadBuffer", bufferId: here.number });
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
        : startAt(added.session, windowId, added.bufferId, at);
    if (args.tab === true) {
      step = tabWindow(s, {
        on: { kind: "buffer", bufferId: added.bufferId },
        ...(args.focus === false ? { focus: false } : {}),
      });
    } else if (windowId === undefined) {
      throw new Error("openPath: no window to open it in");
    } else if (args.split !== undefined) {
      step = splitWindow(s, {
        windowId,
        side: args.split,
        on: { kind: "buffer", bufferId: added.bufferId },
        ...(args.size === undefined ? {} : { size: args.size }),
        ...(args.focus === false ? { focus: false } : {}),
      });
    } else {
      step = editBuffer(s, { windowId, bufferId: added.bufferId });
    }
  }
  if (at !== undefined && elsewhere) {
    const buffer = bufferOfFile(step.session, args.file);
    if (buffer !== undefined)
      return andThen(step, (s) =>
        ok(s, [
          {
            type: "placeCursor",
            bufferId: buffer,
            at,
            ...(to === undefined ? {} : { to }),
          },
        ]),
      );
  }
  if (at === undefined || elsewhere || windowId === undefined) return step;
  return andThen(step, (s) => placedAt(s, windowId, at, to));
}

function placedAt(
  session: Session,
  windowId: PageId,
  at: Pos,
  to: Pos | undefined,
): SessionStep {
  return ok(noteCursors(session, windowId, oneCaret(at)), [
    {
      type: "placeCursor",
      bufferId: windowOf(session, windowId).bufferId,
      windowId,
      at,
      ...(to === undefined ? {} : { to }),
    },
  ]);
}

export function windowShowingFile(
  session: Session,
  file: FileRef,
): PageId | undefined {
  return windowShowing(session, bufferOfFile(session, file));
}

/**
 * `window`, when it shows a buffer that holds text: the file tree, a result
 * list, a preview and the LSP trace are pages of their own.
 */
export function editorWindowOf(
  session: Session,
  windowId: PageId | undefined,
): PageId | undefined {
  return windowId !== undefined &&
    session.windows.has(windowId) &&
    isWrittenKind(bufferIn(session, windowId).kind)
    ? windowId
    : undefined;
}

/** As nvim-tree's `api.node.open`: a side is a new window there. */
export type OpenWay = "edit" | LayoutDirection;

export interface FileOpening {
  readonly file: FileRef;
  readonly at?: Pos;
  readonly to?: Pos;
  readonly way?: OpenWay;
  /** With no Editor window: the new one goes on `side` (right) of this one. */
  readonly beside?: PageId;
  readonly side?: LayoutDirection;
  readonly focus?: boolean;
}

/**
 * The one place that decides where: `docs/editor.md`, "Where a file opened from
 * outside goes". The window that shows the file already may be one an open just
 * made, before the tab's panes say so.
 */
export function openChosen(
  session: Session,
  args: FileOpening & { readonly windowId: PageId | undefined },
): SessionStep {
  const opened = {
    file: args.file,
    ...(args.at === undefined ? {} : { at: args.at }),
    ...(args.to === undefined ? {} : { to: args.to }),
  };
  const focus = args.focus !== false;
  const windowId = editorWindowOf(session, args.windowId);
  if (windowId === undefined) {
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
          windowId: beside,
          split: args.side ?? "right",
          focus,
        });
  }
  const way = args.way ?? "edit";
  if (way !== "edit")
    return openPath(session, {
      ...opened,
      windowId,
      split: way,
      focus,
    });
  const shown = openPath(session, { ...opened, windowId });
  return focus ? andThen(shown, (s) => goToWindow(s, windowId)) : shown;
}

/**
 * For a window to be made from `window` (none: a new tab's), which copies where
 * `window` would come back to in the buffer (`openWindow`).
 */
function startAt(
  session: Session,
  windowId: PageId | undefined,
  bufferId: BufferId,
  at: Pos,
): Session {
  const lastCursor = withBuffer(session, {
    ...bufferOf(session, bufferId),
    lastCursor: at,
  });
  if (windowId === undefined) return lastCursor;
  return withWindow(
    lastCursor,
    withCursorsIn(windowOf(session, windowId), bufferId, oneCaret(at)),
  );
}

export function placeOf(
  file: Omit<EditorFileAt, "path">,
): Pick<FileOpening, "at" | "to"> {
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

/** For a window the tree is making for it (`devhub <file>` over a terminal). */
export function fileBufferAt(
  session: Session,
  file: EditorFileAt,
): WithBuffer & Pick<FileOpening, "at" | "to"> {
  const added = addBuffer(session, machineFile(file.path));
  const { at, to } = placeOf(file);
  if (at === undefined) return added;
  return {
    session: startAt(added.session, undefined, added.bufferId, at),
    bufferId: added.bufferId,
    at,
    ...(to === undefined ? {} : { to }),
  };
}
