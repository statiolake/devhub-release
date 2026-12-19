/**
 * The one router of drops (`docs/page-drops.md`): every drag of files from
 * the OS, or of rows from DevHub's file tree, anywhere in the document, is
 * heard here and handed to the page under the pointer (`registry.ts`).
 *
 * - **The page** is the element marked with its key (`dropPageProps`: a
 *   pane's page, a side page's card). Anywhere else takes nothing: the
 *   drag is refused there (the not-allowed pointer), never Chromium's own
 *   navigation to the file.
 * - **While dragging**, the page says where and how it would land
 *   (`PageDrop.over`); the one drop mark outlines that place (`.pane-drop`'s
 *   look: `--selection-focused` with an accent edge), or the page marks it
 *   itself (the file tree's folder).
 * - **Let go**, the paths are read (`webUtils.getPathForFile` for the
 *   OS's, the row's own for the tree's) and the page carries it out
 *   (`PageDrop.take`). What it could not do is said as the page's notice,
 *   with why (a failure that is a bug: said plainly, its words logged); the
 *   last said replaces the one before.
 * - **A live web page** (a browser's `<webview>`, an extension's frame) is
 *   a document of its own: a drag over it is that page's, as on the web (a
 *   site's upload), and never reaches this one.
 */

import { hostPlatform } from "../../model/keyNotation";
import { copiesOnDrop } from "../../model/droppedPaths";
import { declarePageNotices, type PageNotice } from "../pageNotices/registry";
import {
  DROP_PAGE_ATTRIBUTE,
  DropRefusal,
  pageDropOf,
  TREE_ROW_TYPE,
  type DropLanding,
  type DropSaid,
  type DroppedEntry,
  type DropSource,
  type PageDrag,
  type PageDrop,
  type TreeRowDrag,
} from "./registry";
import "./pageDrops.css";

/** The notice a page's drop says under. */
const DROP_NOTICE = "page-drop";

/** Where a drag comes from, or undefined: not a drag of paths (a pane's, a row's of the Sidebar). */
function sourceOf(event: DragEvent): DropSource | undefined {
  const types = event.dataTransfer?.types ?? [];
  if (types.includes(TREE_ROW_TYPE)) return "tree";
  if (types.includes("Files")) return "os";
  return undefined;
}

/** What a page's drop said, as its notice, which the person may put away. */
function say(page: string, said: DropSaid): void {
  const notice: PageNotice = {
    key: DROP_NOTICE,
    level: said.level,
    summary: said.summary,
    ...(said.detail === undefined ? {} : { detail: said.detail }),
    close: () => {
      declarePageNotices(page, DROP_NOTICE, []);
    },
  };
  declarePageNotices(page, DROP_NOTICE, [notice]);
}

/** A failure of a page's drop, said as its notice: in the person's words, else what went wrong. */
function sayFailure(page: string, error: unknown): void {
  if (error instanceof DropRefusal) {
    say(page, {
      level: "error",
      summary: error.message,
      ...(error.detail === undefined ? {} : { detail: error.detail }),
    });
    return;
  }
  // A program's own words are for a bug report: the log's, not the band's.
  console.error("[devhub] a page's drop failed", error);
  say(page, {
    level: "error",
    summary: "ドロップしたものを受け取れませんでした",
    detail:
      "もう一度ドロップしてください。続くときは DevHub のログに理由があります。",
  });
}

/**
 * Hear every drag of paths in the document until the returned function is
 * called. `pathForFile`: a file's path on this machine (Electron's
 * `webUtils.getPathForFile`).
 */
export function listenPageDrops(ports: {
  pathForFile(file: File): string;
}): () => void {
  const mark = document.createElement("div");
  mark.className = "page-drop-mark";
  mark.hidden = true;
  document.body.append(mark);
  /** The page the drag is over now, to tell when it leaves. */
  let over: { readonly page: string; readonly drop: PageDrop } | undefined;

  const leave = () => {
    mark.hidden = true;
    const was = over;
    over = undefined;
    if (was === undefined) return;
    try {
      was.drop.left?.();
    } catch (error: unknown) {
      sayFailure(was.page, error);
    }
  };

  /** The drag over the page under the pointer, with how it would land there. */
  const landing = (
    event: DragEvent,
    source: DropSource,
  ):
    | {
        readonly drag: PageDrag;
        readonly drop: PageDrop;
        readonly landing: DropLanding | undefined;
      }
    | undefined => {
    const target = event.target instanceof Element ? event.target : undefined;
    const element = target?.closest<HTMLElement>(`[${DROP_PAGE_ATTRIBUTE}]`);
    const page = element?.getAttribute(DROP_PAGE_ATTRIBUTE);
    if (
      target === undefined ||
      element === null ||
      element === undefined ||
      page === null ||
      page === undefined
    )
      return undefined;
    const drag: PageDrag = {
      page,
      element,
      target,
      source,
      copy: copiesOnDrop(hostPlatform(), event),
    };
    const drop = pageDropOf(page);
    if (over !== undefined && (over.page !== page || over.drop !== drop))
      leave();
    over = { page, drop };
    try {
      return { drag, drop, landing: drop.over(drag) };
    } catch (error: unknown) {
      sayFailure(page, error);
      return { drag, drop, landing: undefined };
    }
  };

  const show = (landed: DropLanding | undefined) => {
    const element = landed?.mark;
    if (element === undefined) {
      mark.hidden = true;
      return;
    }
    const box = element.getBoundingClientRect();
    mark.hidden = false;
    Object.assign(mark.style, {
      left: `${String(box.left)}px`,
      top: `${String(box.top)}px`,
      width: `${String(box.width)}px`,
      height: `${String(box.height)}px`,
    });
  };

  const onDragOver = (event: DragEvent) => {
    const source = sourceOf(event);
    if (source === undefined) return;
    // Every drag of paths is the document's: never Chromium's own
    // navigation to the file, wherever it is let go.
    event.preventDefault();
    const found = landing(event, source);
    if (found === undefined) leave();
    const landed = found?.landing;
    if (event.dataTransfer)
      event.dataTransfer.dropEffect = landed?.effect ?? "none";
    show(landed);
  };

  const onDragLeave = (event: DragEvent) => {
    if (sourceOf(event) === undefined) return;
    // Out of the document. Chromium leaves `relatedTarget` null on a drag's
    // leave from one element into the next too, and may send that leave
    // after the next element's dragover: only a point outside the viewport
    // says the drag has gone.
    if (
      event.clientX <= 0 ||
      event.clientY <= 0 ||
      event.clientX >= window.innerWidth ||
      event.clientY >= window.innerHeight
    )
      leave();
  };

  /** What was let go: the OS's files with their paths, or the tree's row. */
  const entriesOf = (
    transfer: DataTransfer,
    source: DropSource,
  ): DroppedEntry[] => {
    if (source === "tree") {
      const row = JSON.parse(transfer.getData(TREE_ROW_TYPE)) as TreeRowDrag;
      return [{ path: row.path, folder: row.folder }];
    }
    const entries: DroppedEntry[] = [];
    for (const item of transfer.items) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file === null) continue;
      const path = ports.pathForFile(file);
      if (path === "") continue;
      entries.push({
        path,
        folder: item.webkitGetAsEntry()?.isDirectory === true,
        file,
      });
    }
    return entries;
  };

  const onDrop = (event: DragEvent) => {
    const source = sourceOf(event);
    if (source === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const found = landing(event, source);
    leave();
    const transfer = event.dataTransfer;
    if (found?.landing === undefined || transfer === null) return;
    const { drag, drop } = found;
    let entries: DroppedEntry[];
    try {
      entries = entriesOf(transfer, source);
    } catch (error: unknown) {
      sayFailure(drag.page, error);
      return;
    }
    if (entries.length === 0) {
      say(drag.page, {
        level: "error",
        summary: "ドロップしたものにはこのマシンのパスがありません",
      });
      return;
    }
    // A new drop's word replaces the last one's.
    declarePageNotices(drag.page, DROP_NOTICE, []);
    drop
      .take({
        ...drag,
        entries,
        say: (said) => {
          say(drag.page, said);
        },
      })
      .catch((error: unknown) => {
        sayFailure(drag.page, error);
      });
  };

  window.addEventListener("dragover", onDragOver, true);
  window.addEventListener("dragleave", onDragLeave, true);
  window.addEventListener("dragend", leave, true);
  window.addEventListener("drop", onDrop, true);
  return () => {
    window.removeEventListener("dragover", onDragOver, true);
    window.removeEventListener("dragleave", onDragLeave, true);
    window.removeEventListener("dragend", leave, true);
    window.removeEventListener("drop", onDrop, true);
    leave();
    mark.remove();
  };
}
