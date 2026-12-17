/**
 * Files dropped onto the Editor from the OS (`docs/editor.md`, "Files
 * dropped from the OS"; the owner: 「ペーンの中にマウントされたページは不変で
 * あって、そのページが変わることはない」).
 *
 * - **Where.** The window under the pointer takes the drop: an Editor
 *   window shows the first file, switching its buffer as `:e` does (a
 *   jump there), and takes the keys (`openOutside`); a result list, a
 *   preview or the LSP trace is a page never replaced, so the file goes to
 *   the window that shows it, else a new window right of it. The rest
 *   become listed buffers (`listDropped`). Anywhere else takes nothing.
 * - **While dragging**, the window that would take it is outlined in the
 *   accent, quietly (`.devhub-editor-drop`).
 * - **The paths** are this Mac's (`EditorBridge.pathForFile`, Electron's
 *   `webUtils.getPathForFile`). A Workspace on another machine (SSH,
 *   Tailscale) cannot open them: a notice says so, and nothing else is done.
 * - **A folder** is not opened: said at the cursor of the window it was
 *   dropped on (the feedback's "where it happened"); the files beside it
 *   still open. A file outside the Workspace folder opens as `:e /abs/path`
 *   does.
 * - **The file tree** is not a window that opens what is dropped: a drop on
 *   it is the tree's (copied into the folder under the pointer,
 *   `fileTree/tree.ts`), and nothing is outlined or opened here
 *   (statiolake/project-items#324).
 */

import type { LayoutRect as Rect } from "../../model/windowLayout";
import { listDropped } from "../session/drop";
import {
  currentWindow,
  ok,
  type BufferNumber,
  type Session,
  type Step,
  type WindowId,
} from "../session/model";
import type { EditorNotice } from "./notices";
import { overTree } from "./fileTree/tree";
import { openOutside, type OutsideOpener } from "./openOutside";

/** A window drawn at its place, where a drop can land: its frame in the page's pixels. */
export interface DropWindow {
  readonly window: WindowId;
  readonly rect: Rect;
}

/** The window under page point (`x`, `y`). */
export function dropWindowAt(
  windows: readonly DropWindow[],
  x: number,
  y: number,
): DropWindow | undefined {
  return windows.find(
    ({ rect: r }) =>
      r.width > 0 &&
      r.height > 0 &&
      x >= r.x &&
      x < r.x + r.width &&
      y >= r.y &&
      y < r.y + r.height,
  );
}

/** One dropped entry: its path on this Mac, and whether it is a folder. */
export interface DroppedEntry {
  readonly path: string;
  readonly folder: boolean;
}

/** The last part of `path`, as a notice names a file. */
function baseName(path: string): string {
  return path.replace(/\/+$/u, "").split("/").pop() ?? path;
}

/** What the page needs to carry out a drop. */
export interface DropTarget extends OutsideOpener {
  readonly session: Session;
  /** The windows drawn at their places, in the page's pixels. */
  dropWindows(): readonly DropWindow[];
  /**
   * Applied as a step from outside the keys (`EditorController.runStep`):
   * settled once the tree has answered the pane it asked for, if any.
   */
  runStep(step: Step): Promise<void>;
  focus(): void;
  /** Said at the current window's cursor (`EditorController.sayCannot`). */
  sayCannot(text: string): void;
  /** Settled once a buffer's file is read (`EditorController.whenRead`). */
  whenRead(buffer: BufferNumber): Promise<void>;
  report(notice: EditorNotice): void;
}

/**
 * Carry out a drop of `entries` on `window` (where the first file opens
 * is `openOutside`'s). `remote`: the Workspace's machine when it
 * is not this Mac.
 */
export function carryOutDrop(
  target: DropTarget,
  window: WindowId,
  entries: readonly DroppedEntry[],
  remote: string | undefined,
): void {
  const named = entries.filter((one) => one.path !== "");
  if (named.length === 0) return;
  if (remote !== undefined) {
    target.report({
      summary: `このワークスペースは ${remote} にあるため、この Mac のファイルは開けません`,
      detail: named.map((one) => one.path).join("\n"),
    });
    return;
  }
  const files = named.filter((one) => !one.folder).map((one) => one.path);
  const folders = named.filter((one) => one.folder).map((one) => one.path);
  const [first, ...rest] = files;
  const opened = target.runStep(
    listDropped(
      first === undefined
        ? ok(target.session)
        : openOutside(target, { path: first, into: window, beside: window }),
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

/** Whether a drag carries files from the OS. */
function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") === true;
}

/**
 * The page's drop handling: the outline while dragging, the drop carried
 * out. `page` is the element the frames are laid in; the outline is drawn
 * in it. A drag of anything but files is left to the page's other
 * listeners (text into the command line, into insert mode).
 */
export function listenDrops(
  page: HTMLElement,
  target: DropTarget,
  ports: {
    pathForFile(file: File): string;
    readonly remote: string | undefined;
  },
): void {
  const outline = document.createElement("div");
  outline.className = "devhub-editor-drop";
  outline.hidden = true;
  page.append(outline);
  const paneOf = (event: DragEvent): DropWindow | undefined => {
    const origin = page.getBoundingClientRect();
    return dropWindowAt(
      target.dropWindows(),
      event.clientX - origin.left,
      event.clientY - origin.top,
    );
  };
  const hide = () => {
    outline.hidden = true;
    delete page.dataset["dropping"];
  };
  const show = (place: DropWindow | undefined) => {
    if (place === undefined) {
      hide();
      return;
    }
    const box = place.rect;
    outline.hidden = false;
    Object.assign(outline.style, {
      left: `${String(box.x)}px`,
      top: `${String(box.y)}px`,
      width: `${String(box.width)}px`,
      height: `${String(box.height)}px`,
    });
    page.dataset["dropping"] = "";
  };
  // Every file drag over the page is the page's: never Chromium's own
  // navigation to the file, wherever it is let go.
  window.addEventListener(
    "dragover",
    (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      // The tree's own: it says where it lands and takes it.
      if (overTree(event.target)) {
        hide();
        return;
      }
      const place = paneOf(event);
      if (event.dataTransfer)
        event.dataTransfer.dropEffect = place === undefined ? "none" : "copy";
      show(place);
    },
    true,
  );
  window.addEventListener(
    "dragleave",
    (event) => {
      // Out of the page. Chromium leaves `relatedTarget` null on a drag's
      // leave from one element into the next too, and may send that leave
      // after the next element's dragover: only a point outside the
      // viewport says the drag has gone.
      if (
        event.clientX <= 0 ||
        event.clientY <= 0 ||
        event.clientX >= window.innerWidth ||
        event.clientY >= window.innerHeight
      )
        hide();
    },
    true,
  );
  window.addEventListener("dragend", hide, true);
  window.addEventListener(
    "drop",
    (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      hide();
      if (overTree(event.target)) return;
      event.stopPropagation();
      const place = paneOf(event);
      const transfer = event.dataTransfer;
      if (place === undefined || transfer === null) return;
      const entries: DroppedEntry[] = [];
      for (const item of transfer.items) {
        if (item.kind !== "file") continue;
        const file = item.getAsFile();
        if (file === null) continue;
        entries.push({
          path: ports.pathForFile(file),
          folder: item.webkitGetAsEntry()?.isDirectory === true,
        });
      }
      carryOutDrop(target, place.window, entries, ports.remote);
    },
    true,
  );
}
