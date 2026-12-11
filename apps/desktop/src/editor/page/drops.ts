/**
 * Files dropped onto the Editor from the OS (`docs/editor.md`, "Files
 * dropped from the OS"; the owner: 「特定のウィンドウ（ペーン）にドロップされた
 * ならそこで開けば良さそう。」).
 *
 * - **Where.** The window under the pointer (its title and its text) takes
 *   the drop: the files open there (`openDropped`, as `:e`, the rest as
 *   listed buffers). The tab strip takes it as a new tab page. Anywhere
 *   else (the file tree, the status bar) takes nothing.
 * - **While dragging**, the window (or the strip) that would take it is
 *   outlined in the accent, quietly (`.devhub-editor-drop`).
 * - **The paths** are this Mac's (`EditorBridge.pathForFile`, Electron's
 *   `webUtils.getPathForFile`). A Workspace on another machine (SSH,
 *   Tailscale) cannot open them: a notice says so, and nothing else is done.
 * - **A folder** is not opened: said at the cursor of the window it was
 *   dropped on (the feedback's "where it happened"); the files beside it
 *   still open. A file outside the Workspace folder opens as `:e /abs/path`
 *   does.
 */

import type { Rect } from "../session/layout";
import type { PageFrames } from "./frames";
import { openDropped, type DropPlace } from "../session/drop";
import {
  currentWindow,
  type BufferNumber,
  type Session,
  type Step,
} from "../session/model";
import type { EditorNotice } from "./notices";

/** The place under page point (`x`, `y`), in the frames' coordinates. */
export function dropPlaceAt(
  frames: PageFrames,
  x: number,
  y: number,
): DropPlace | undefined {
  const inside = (r: Rect | undefined) =>
    r !== undefined &&
    r.width > 0 &&
    r.height > 0 &&
    x >= r.x &&
    x < r.x + r.width &&
    y >= r.y &&
    y < r.y + r.height;
  if (inside(frames.tabStrip)) return { kind: "tabStrip" };
  for (const one of frames.windows)
    if (inside(windowBox(one)) || inside(one.separator))
      return { kind: "window", window: one.window };
  return undefined;
}

/** A window's whole box: its title (with splits) and its text. */
function windowBox(one: PageFrames["windows"][number]): Rect {
  const top = one.title?.y ?? one.editor.y;
  return {
    x: one.editor.x,
    y: top,
    width: one.editor.width,
    height: one.editor.y + one.editor.height - top,
  };
}

/** What is outlined while a drag is over `place`. */
export function dropBox(
  frames: PageFrames,
  place: DropPlace,
): Rect | undefined {
  if (place.kind === "tabStrip") return frames.tabStrip;
  const one = frames.windows.find((w) => w.window === place.window);
  return one === undefined ? undefined : windowBox(one);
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
export interface DropTarget {
  readonly session: Session;
  chrome(): { readonly frames: PageFrames };
  /** Applied as a step from outside the keys (`EditorController.runStep`). */
  runStep(step: Step): void;
  focus(): void;
  /** Said at the current window's cursor (`EditorController.sayCannot`). */
  sayCannot(text: string): void;
  /** Settled once a buffer's file is read (`EditorController.whenRead`). */
  whenRead(buffer: BufferNumber): Promise<void>;
  report(notice: EditorNotice): void;
}

/**
 * Carry out a drop of `entries` on `place` (the page's decisions; the
 * session's are `openDropped`). `remote`: the Workspace's machine when it
 * is not this Mac.
 */
export function carryOutDrop(
  target: DropTarget,
  place: DropPlace,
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
  target.runStep(openDropped(target.session, place, files));
  target.focus();
  if (folders.length === 0) return;
  // Said once the window's file is read: its text arriving would close
  // the float.
  const said = `フォルダは開けません: ${folders.map(baseName).join(", ")}`;
  void target.whenRead(currentWindow(target.session).buffer).then(() => {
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
  const placeOf = (event: DragEvent): DropPlace | undefined => {
    const origin = page.getBoundingClientRect();
    return dropPlaceAt(
      target.chrome().frames,
      event.clientX - origin.left,
      event.clientY - origin.top,
    );
  };
  const hide = () => {
    outline.hidden = true;
    delete page.dataset["dropping"];
  };
  const show = (place: DropPlace | undefined) => {
    const box =
      place === undefined ? undefined : dropBox(target.chrome().frames, place);
    if (box === undefined) {
      hide();
      return;
    }
    outline.hidden = false;
    outline.dataset["place"] = place?.kind;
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
      const place = placeOf(event);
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
      event.stopPropagation();
      hide();
      const place = placeOf(event);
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
      carryOutDrop(target, place, entries, ports.remote);
    },
    true,
  );
}
