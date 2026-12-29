/**
 * The one router of drops (`docs/page-drops.md`): what is dragged — files
 * from the OS, rows of DevHub's file tree, a page of DevHub by its Sidebar
 * row or by its pane — is handed here to the page under the pointer, which
 * says in its table what it does with it (`registry.ts`).
 *
 * - **The page** is the element marked with its key (`dropPageProps`: a
 *   pane's page, a status item's card). Anywhere else takes nothing: files are
 *   refused there (the not-allowed pointer), never Chromium's own navigation
 *   to the file; a Sidebar row is the Sidebar's.
 * - **While dragging**, the page says where and how it would land, or why
 *   it does not (`Taking.over`); `dragPicture.ts` draws it, or the page marks
 *   the place itself (the file tree's folder).
 * - **Let go**, the page carries it out (`Taking.take`), files with their
 *   paths read first (`webUtils.getPathForFile` for the OS's, the row's own
 *   for the tree's). What it could not do is said as the page's notice, with
 *   why (a failure that is a bug: said plainly, its words logged); the last
 *   said replaces the one before.
 * - **The two roads here.** What the browser drags is heard in the whole
 *   document (`listenPageDrops`). A pane is dragged by the layout, which
 *   hears its pointer and owns the panes' sides: it asks for the page in
 *   the middle of one (`pageOver`, `letGoOnPage`).
 * - **A live web page** (a browser tab's, an extension's frame) is
 *   a document of its own: a drag over it is that page's, as on the web (a
 *   site's upload), and never reaches this one.
 */

import { hostPlatform } from "../../model/keyNotation";
import { copiesOnDrop } from "../../model/droppedPaths";
import { declarePageNotices, type PageNotice } from "../pageNotices/registry";
import { paneDropRect } from "../pane/paneDrop";
import type { LayoutRect } from "../../model/geometry";
import { clearDrag, drawDrag } from "./dragPicture";
import {
  carriedPage,
  DRAGGED_PAGE_TYPE,
  DROP_PAGE_ATTRIBUTE,
  insertFiles,
  pageDropOf,
  TREE_ROW_TYPE,
  type DraggedPage,
  type DragOver,
  type DropLanding,
  type DropRefused,
  type DroppedEntry,
  type DropSource,
  type FilesDrag,
  type PageOver,
  type Taking,
  type TreeRowDrag,
} from "./registry";
import { failureStack, drawnFailure } from "../../model/failure";
import { failureHeadline, spokenFailure } from "../failure";
import type { Wording } from "../../model/notice";

/** The notice a page's drop says under. */
const DROP_NOTICE = "page-drop";

/** Where dragged files come from, or undefined: not a drag of files. */
function sourceOf(event: DragEvent): DropSource | undefined {
  const types = event.dataTransfer?.types ?? [];
  if (types.includes(TREE_ROW_TYPE)) return "tree";
  if (types.includes("Files")) return "os";
  return undefined;
}

/** What a page's drop said, as its notice, which the person may put away. */
function say(page: string, said: Wording): void {
  const notice: PageNotice = {
    key: DROP_NOTICE,
    ...said,
    close: () => {
      declarePageNotices(page, DROP_NOTICE, []);
    },
  };
  declarePageNotices(page, DROP_NOTICE, [notice]);
}

/** A failure of a page's drop, said as its notice: in the person's words, else what went wrong. */
function sayFailure(page: string, error: unknown): void {
  const spoken = spokenFailure(error);
  if (spoken !== undefined) {
    const summary = failureHeadline(spoken);
    const { level, detail } = drawnFailure(spoken);
    say(page, {
      level,
      summary,
      detail: detail === summary ? undefined : detail,
    });
    return;
  }
  // A program's own words are for a bug report: the log's, not the band's.
  console.error("[devhub] a page's drop failed", failureStack(error));
  say(page, {
    level: "error",
    summary: "ドロップしたものを受け取れませんでした",
    detail:
      "もう一度ドロップしてください。続くときは DevHub のログに理由があります。",
  });
}

/** What a page says of a drag over it. */
type Answer = DropLanding | DropRefused | undefined;

export function isRefused(answer: Answer): answer is DropRefused {
  return answer !== undefined && "refused" in answer;
}

/** Where what is let go would land, drawn: the page's element, or its half. */
function markOf(landing: DropLanding | undefined): LayoutRect | undefined {
  const rect = landing?.mark?.getBoundingClientRect();
  if (rect === undefined || landing?.side === undefined) return rect;
  return paneDropRect(rect, landing.side);
}

/** The page the drag is over, by the entry of its table that was asked: told when the drag leaves. */
let over:
  | { readonly page: string; left?: (() => void) | undefined }
  | undefined;

/** The drag left the page it was over, or ended. */
export function leavePage(): void {
  const was = over;
  over = undefined;
  try {
    was?.left?.();
  } catch (error: unknown) {
    if (was !== undefined) sayFailure(was.page, error);
  }
}

/** Ask the page what it does with `drag`, by its `taking`. */
function ask<Over extends DragOver, Dropped>(
  taking: Taking<Over, Dropped>,
  drag: Over,
): Answer {
  if (over !== undefined && over.page !== drag.page) leavePage();
  over = { page: drag.page, left: () => taking.left?.() };
  try {
    return taking.over(drag);
  } catch (error: unknown) {
    sayFailure(drag.page, error);
    return undefined;
  }
}

/** The page carries out what was let go on it. */
function carryOut<Over extends DragOver, Dropped extends DragOver>(
  taking: Taking<Over, Dropped>,
  drop: Dropped,
): void {
  // A new drop's word replaces the last one's.
  declarePageNotices(drop.page, DROP_NOTICE, []);
  taking.take(drop).catch((error: unknown) => {
    sayFailure(drop.page, error);
  });
}

/** The page at `target`, or undefined: nothing there takes a drop. */
function pageAt(target: EventTarget | null): DragOver | undefined {
  if (!(target instanceof Element)) return undefined;
  const element = target.closest<HTMLElement>(`[${DROP_PAGE_ATTRIBUTE}]`);
  const page = element?.getAttribute(DROP_PAGE_ATTRIBUTE);
  return element === null || page === null || page === undefined
    ? undefined
    : { page, element, target };
}

/** The page at `target` that takes another page dropped on it, and how; undefined: none there does. */
function pageTakerAt(target: EventTarget | null) {
  const at = pageAt(target);
  const taking = at === undefined ? undefined : pageDropOf(at.page).page;
  return at === undefined || taking === undefined ? undefined : { at, taking };
}

/**
 * What the page at `target` does with the page `dragged` over it; undefined:
 * it takes none. `again`: what it answered has changed, ask again.
 */
export function pageOver(
  target: EventTarget | null,
  dragged: DraggedPage,
  again: () => void,
): Answer {
  const there = pageTakerAt(target);
  if (there === undefined) {
    leavePage();
    return undefined;
  }
  return ask<PageOver, PageOver>(there.taking, {
    ...there.at,
    dragged,
    again,
  });
}

/** The page `dragged` was let go on the page at `target`: carried out if it lands there now. */
export function letGoOnPage(
  target: EventTarget | null,
  dragged: DraggedPage,
): void {
  const there = pageTakerAt(target);
  if (there === undefined) return;
  const { at, taking } = there;
  const drop: PageOver = { ...at, dragged, again: () => {} };
  const answer = ask(taking, drop);
  leavePage();
  if (answer !== undefined && !isRefused(answer)) carryOut(taking, drop);
}

/**
 * Hear every drag of the browser's in the document until the returned
 * function is called: files, and a page by its Sidebar row. `pathForFile`:
 * a file's path on this machine (Electron's `webUtils.getPathForFile`).
 */
export function listenPageDrops(ports: {
  pathForFile(file: File): string;
}): () => void {
  const leave = () => {
    leavePage();
    clearDrag();
  };

  /** Files over the page under the pointer, with how it takes them. */
  const filesAt = (event: DragEvent, source: DropSource) => {
    const at = pageAt(event.target);
    if (at === undefined) return undefined;
    const drag: FilesDrag = {
      ...at,
      source,
      x: event.clientX,
      y: event.clientY,
      copy: copiesOnDrop(hostPlatform(), event),
    };
    return { drag, taking: pageDropOf(at.page).files ?? insertFiles };
  };

  const rowOf = (event: DragEvent): DraggedPage | undefined =>
    event.dataTransfer?.types.includes(DRAGGED_PAGE_TYPE) === true
      ? carriedPage()
      : undefined;

  /** The drag is `answer`'d: drawn, and the pointer says whether it is taken. */
  const show = (event: DragEvent, answer: Answer) => {
    const landing = isRefused(answer) ? undefined : answer;
    if (event.dataTransfer)
      event.dataTransfer.dropEffect = landing?.effect ?? "none";
    drawDrag({
      mark: markOf(landing),
      words: {
        ...(isRefused(answer)
          ? { says: answer.refused, more: answer.reason, refused: true }
          : { says: landing?.says, more: landing?.more }),
        x: event.clientX,
        y: event.clientY,
      },
    });
  };

  const onDragOver = (event: DragEvent) => {
    const source = sourceOf(event);
    if (source !== undefined) {
      // Every drag of files is the document's: never Chromium's own
      // navigation to the file, wherever it is let go.
      event.preventDefault();
      const found = filesAt(event, source);
      if (found === undefined) leavePage();
      show(
        event,
        found === undefined ? undefined : ask(found.taking, found.drag),
      );
      return;
    }
    const row = rowOf(event);
    if (row === undefined) return;
    // A row is the Sidebar's to put elsewhere in itself: taken here only
    // over a page that takes it. The browser says this event again and
    // again while the pointer rests, so nothing has to ask again.
    const answer = pageOver(event.target, row, () => {});
    if (answer === undefined) {
      clearDrag();
      return;
    }
    event.preventDefault();
    show(event, answer);
  };

  const onDragLeave = (event: DragEvent) => {
    if (sourceOf(event) === undefined && rowOf(event) === undefined) return;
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

  const filesLetGo = (event: DragEvent, source: DropSource) => {
    const found = filesAt(event, source);
    const answer =
      found === undefined ? undefined : ask(found.taking, found.drag);
    leave();
    const transfer = event.dataTransfer;
    if (
      found === undefined ||
      answer === undefined ||
      isRefused(answer) ||
      transfer === null
    )
      return;
    const { drag, taking } = found;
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
    carryOut(taking, {
      ...drag,
      entries,
      say: (said) => {
        say(drag.page, said);
      },
    });
  };

  const onDrop = (event: DragEvent) => {
    const source = sourceOf(event);
    const row = source === undefined ? rowOf(event) : undefined;
    if (
      source === undefined &&
      (row === undefined || pageAt(event.target) === undefined)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (source !== undefined) filesLetGo(event, source);
    else if (row !== undefined) {
      letGoOnPage(event.target, row);
      leave();
    }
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
  };
}
