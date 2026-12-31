/**
 * What is dropped on an Editor window (`docs/editor.md`, "Files dropped on the
 * Editor"; `docs/page-drops.md`).
 */

import { droppedElsewhere } from "../../model/droppedPaths";
import type { EditorController } from "./controller";
import { machineFile } from "../../model/workspaceFile";
import { listDropped } from "../session/drop";
import {
  bufferIn,
  bufferName,
  currentWindow,
  ok,
  windowOf,
} from "../session/model";
import type { PageId } from "../../model/ids";
import { moveBuffer } from "../session/windows";
import type { WorkspaceId } from "../../model/ids";
import { editorWindowOf, type OpenWay } from "../session/open";
import type { LayoutDirection } from "../../model/layoutPlaces";
import { placeIn } from "../../shell/pane/paneDrop";
import {
  type DroppedEntry,
  type FilesDrag,
  type PageDrop,
  type PageOver,
} from "../../shell/pageDrops/registry";
import { treeRowAt, type FileTree } from "./fileTree/tree";
import { openOutside, type OutsideOpener } from "./openOutside";
import { NamedFailure } from "../../model/failure";
import { operationFailed } from "../../shell/failure";
import { baseName } from "../../model/pathNames";

export interface DropTarget
  extends OutsideOpener,
    Pick<EditorController, "runStep" | "focus" | "sayCannot" | "whenRead"> {}

/**
 * `remote`: the machine of the Workspace when it is not this Mac and the files
 * are this Mac's (a drop from the OS), which it cannot open: refused.
 */
export function carryOutDrop(
  target: DropTarget,
  windowId: PageId,
  entries: readonly DroppedEntry[],
  remote: string | undefined,
  way: OpenWay = "edit",
): void {
  const named = entries.filter((one) => one.path !== "");
  if (named.length === 0) return;
  if (remote !== undefined)
    throw new NamedFailure(
      operationFailed(
        droppedElsewhere(remote, "開けません"),
        named.map((one) => one.path).join("\n"),
      ),
    );
  const files = named.filter((one) => !one.folder).map((one) => one.path);
  const folders = named.filter((one) => one.folder).map((one) => one.path);
  const [first, ...rest] = files;
  const opened = target.runStep(
    listDropped(
      first === undefined
        ? ok(target.session)
        : openOutside(target, {
            file: machineFile(first),
            into: windowId,
            beside: windowId,
            way,
          }),
      rest,
    ),
  );
  target.focus();
  if (folders.length === 0) return;
  // Said once the window that shows the file is there (a new one is a pane
  // the tree answers for) and its file is read: its text arriving would
  // close the float.
  const said = `フォルダは開けません: ${folders.map(baseName).join(", ")}`;
  void opened
    .then(() => target.whenRead(currentWindow(target.session).bufferId))
    .then(() => {
      target.sayCannot(said);
    });
}

/**
 * The side of Editor window `element` files let go open on: the one the pointer
 * is at, as a dragged pane goes (`placeIn`); none: in it. A list or a preview
 * has no sides.
 */
function wayOf(
  target: DropTarget,
  windowId: PageId,
  drag: FilesDrag,
): LayoutDirection | undefined {
  if (editorWindowOf(target.session, windowId) === undefined) return undefined;
  const { x, y, width, height } = drag.element.getBoundingClientRect();
  const at = placeIn(drag, { x, y, width, height });
  return at === undefined || at.middle ? undefined : at.side;
}

/**
 * How Editor window `window` takes files. `showsTree` is read at each drag;
 * `remote`: the Workspace's machine when it is not this Mac.
 */
export function editorWindowDrop(
  target: DropTarget,
  tree: FileTree,
  windowId: PageId,
  showsTree: () => boolean,
  remote: string | undefined,
  workspaceId: WorkspaceId,
): PageDrop {
  /** The Editor window dragged onto this one, where both show text and not the same. */
  const movedHere = ({ dragged }: PageOver): PageId | undefined => {
    if (
      dragged.content.kind !== "editor" ||
      dragged.pageId === undefined ||
      dragged.workspaceId !== workspaceId
    )
      return undefined;
    const from = editorWindowOf(target.session, dragged.pageId);
    const into = editorWindowOf(target.session, windowId);
    return from === undefined ||
      into === undefined ||
      windowOf(target.session, from).bufferId ===
        windowOf(target.session, into).bufferId
      ? undefined
      : from;
  };
  return {
    page: {
      over: (drag) => {
        const from = movedHere(drag);
        return from === undefined
          ? undefined
          : {
              kind: "lands",
              effect: "move",
              mark: drag.element,
              says: `ここに ${bufferName(target.session, bufferIn(target.session, from))} を移す`,
            };
      },
      take: async (drop) => {
        const from = movedHere(drop);
        if (from === undefined) return;
        target.markJump(windowId);
        await target.runStep(
          moveBuffer(target.session, { from, into: windowId }),
        );
        target.focus();
      },
    },
    files: {
      over: (drag) => {
        if (showsTree())
          return tree.dragOver(treeRowAt(drag.target), drag.source, drag.copy);
        const side = wayOf(target, windowId, drag);
        return {
          kind: "lands",
          effect: "copy",
          mark: drag.element,
          ...(side === undefined ? {} : { side }),
        };
      },
      left: () => {
        tree.dragLeft();
      },
      take: async (drop) => {
        if (showsTree()) {
          await tree.dropped(
            treeRowAt(drop.target),
            drop.source,
            drop.copy,
            drop.entries.map((one) => one.path),
          );
          return;
        }
        const side = wayOf(target, windowId, drop);
        carryOutDrop(
          target,
          windowId,
          drop.entries,
          drop.source === "os" ? remote : undefined,
          side ?? "edit",
        );
      },
    },
  };
}
