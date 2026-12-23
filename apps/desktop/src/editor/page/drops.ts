/**
 * What is dropped on an Editor window (`docs/editor.md`, "Files dropped on
 * the Editor"; `docs/page-drops.md`): each window is a page, and declares
 * its handling under its page's key (`editorWindowDrop`, by `mount.tsx`)
 * with the document's one router (`shell/pageDrops/router.ts`), which says
 * what could not be done as the window's page notice.
 *
 * - **An Editor window** opens what is dropped as it is, in place (never a
 *   copy): the first file in that window, switching its buffer as `:e` does
 *   (a jump there), with the keys (`openOutside`, the road every open from
 *   outside takes); a result list, a preview or the LSP trace is a page
 *   never replaced, so the file goes to the window that shows it, else a
 *   new window right of it. The rest become listed buffers (`listDropped`).
 *   While dragging, the window is outlined (the router's drop mark). Near
 *   a side of the window the file opens in a new window there, as a pane
 *   dragged by its grip goes, and that half is what is outlined.
 * - **The paths**: the OS's are this Mac's (`webUtils.getPathForFile`). A
 *   Workspace on another machine (SSH, Tailscale) cannot open them: refused,
 *   saying why, and nothing else is done. A row dragged from the file tree
 *   is a file of the Workspace's, wherever it is, and opens.
 * - **A folder** is not opened: said at the cursor of the window it was
 *   dropped on (the feedback's "where it happened"); the files beside it
 *   still open. A file outside the Workspace folder opens as `:e /abs/path`
 *   does.
 * - **The file tree's window** is not one that opens what is dropped: a
 *   drop on it is the tree's, as in Finder (`FileTree.dragOver`,
 *   `FileTree.dropped`: moved or copied into the folder under the pointer),
 *   and the tree marks the folder itself.
 */

import { machineFile } from "../../model/workspaceFile";
import { listDropped } from "../session/drop";
import {
  currentWindow,
  ok,
  type BufferNumber,
  type Session,
  type SessionStep,
  type WindowId,
} from "../session/model";
import { editorWindowOf, type OpenWay } from "../session/open";
import type { SplitSide } from "../session/windows";
import type { LayoutDirection } from "../../model/layoutPlaces";
import { placeIn } from "../../shell/pane/paneDrop";
import {
  type DroppedEntry,
  type FilesDrag,
  type PageDrop,
} from "../../shell/pageDrops/registry";
import { treeRowAt, type FileTree } from "./fileTree/tree";
import { openOutside, type OutsideOpener } from "./openOutside";
import { NamedFailure } from "../../model/failure";
import { operationFailed } from "../../shell/failure";
import { baseName } from "../../model/pathNames";

/** What the page needs to carry out a drop. */
export interface DropTarget extends OutsideOpener {
  readonly session: Session;
  /**
   * Applied as a step from outside the keys (`EditorController.runStep`):
   * settled once the tree has answered the pane it asked for, if any.
   */
  runStep(step: SessionStep): Promise<void>;
  focus(): void;
  /** Said at the current window's cursor (`EditorController.sayCannot`). */
  sayCannot(text: string): void;
  /** Settled once a buffer's file is read (`EditorController.whenRead`). */
  whenRead(buffer: BufferNumber): Promise<void>;
}

/**
 * Carry out a drop of `entries` on `window` (where the first file opens
 * is `openOutside`'s, `way`: in it or on that side of it). `remote`: the machine of the Workspace when it is
 * not this Mac and the files are this Mac's (a drop from the OS): refused.
 */
export function carryOutDrop(
  target: DropTarget,
  window: WindowId,
  entries: readonly DroppedEntry[],
  remote: string | undefined,
  way: OpenWay = "edit",
): void {
  const named = entries.filter((one) => one.path !== "");
  if (named.length === 0) return;
  if (remote !== undefined)
    throw new NamedFailure(
      operationFailed(
        `このワークスペースは ${remote} にあるため、このマシンのファイルは開けません`,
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
            into: window,
            beside: window,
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
    .then(() => target.whenRead(currentWindow(target.session).buffer))
    .then(() => {
      target.sayCannot(said);
    });
}

/**
 * Where files let go over Editor window `element` open: on the side the
 * pointer is at, as a dragged pane goes (`placeIn`), in it in its middle.
 * A list or a preview has no sides: what it shows is never replaced, and
 * the file goes right of it wherever it is let go.
 */
function wayOf(
  target: DropTarget,
  window: WindowId,
  drag: FilesDrag,
): LayoutDirection | undefined {
  if (editorWindowOf(target.session, window) === undefined) return undefined;
  const { x, y, width, height } = drag.element.getBoundingClientRect();
  const at = placeIn(drag, { x, y, width, height });
  return at === undefined || at.middle ? undefined : at.side;
}

/** A side of the tree's, as the Editor's windows name it. */
const SIDE_OF: Readonly<Record<LayoutDirection, SplitSide>> = {
  left: "left",
  right: "right",
  up: "above",
  down: "below",
};

/**
 * How Editor window `window` takes files: the tree's when the window
 * shows the file tree (`showsTree`, read at each drag), else an open.
 * `remote`: the Workspace's machine when it is not this Mac.
 */
export function editorWindowDrop(
  target: DropTarget,
  tree: FileTree,
  window: WindowId,
  showsTree: () => boolean,
  remote: string | undefined,
): PageDrop {
  return {
    files: {
      over: (drag) => {
        if (showsTree())
          return tree.dragOver(treeRowAt(drag.target), drag.source, drag.copy);
        const side = wayOf(target, window, drag);
        return {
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
        const side = wayOf(target, window, drop);
        carryOutDrop(
          target,
          window,
          drop.entries,
          drop.source === "os" ? remote : undefined,
          side === undefined ? "edit" : SIDE_OF[side],
        );
      },
    },
  };
}
