/** The one router of drops (`docs/page-drops.md`). */

import { hostPlatform } from "../../model/keyNotation";
import { copiesOnDrop } from "../../model/droppedPaths";
import { declarePageNotices, type PageNotice } from "../pageNotices/registry";
import { paneDropRect } from "../pane/paneDrop";
import type { LayoutRect, Point } from "../../model/geometry";
import { clearDrag, drawDrag } from "./dragPicture";
import {
  carriedPage,
  DRAGGED_PAGE_TYPE,
  DROP_PAGE_ATTRIBUTE,
  insertFiles,
  offerHint,
  offersToPage,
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
import { failureNotice } from "../failure";
import type { Wording } from "../../model/notice";

const DROP_NOTICE = "page-drop";

/** Undefined: not a drag of files. */
function sourceOf(event: DragEvent): DropSource | undefined {
  const types = event.dataTransfer?.types ?? [];
  if (types.includes(TREE_ROW_TYPE)) return "tree";
  if (types.includes("Files")) return "os";
  return undefined;
}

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

function sayFailure(page: string, error: unknown): void {
  say(page, failureNotice(error, "ドロップしたものを受け取れませんでした。"));
}

type Answer = DropLanding | DropRefused | undefined;

export function isRefused(answer: Answer): answer is DropRefused {
  return answer !== undefined && "refused" in answer;
}

/** The page's element, or its half. */
function markOf(landing: DropLanding | undefined): LayoutRect | undefined {
  const rect = landing?.mark?.getBoundingClientRect();
  if (rect === undefined || landing?.side === undefined) return rect;
  return paneDropRect(rect, landing.side);
}

/** The page the drag is over, told when it leaves. */
let over:
  | { readonly page: string; left?: (() => void) | undefined }
  | undefined;

export function leavePage(): void {
  const was = over;
  over = undefined;
  try {
    was?.left?.();
  } catch (error: unknown) {
    if (was !== undefined) sayFailure(was.page, error);
  }
}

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

function carryOut<Over extends DragOver, Dropped extends DragOver>(
  taking: Taking<Over, Dropped>,
  drop: Dropped,
): void {
  declarePageNotices(drop.page, DROP_NOTICE, []);
  taking.take(drop).catch((error: unknown) => {
    sayFailure(drop.page, error);
  });
}

function pageAt(target: EventTarget | null): DragOver | undefined {
  if (!(target instanceof Element)) return undefined;
  const element = target.closest<HTMLElement>(`[${DROP_PAGE_ATTRIBUTE}]`);
  const page = element?.getAttribute(DROP_PAGE_ATTRIBUTE);
  return element === null || page === null || page === undefined
    ? undefined
    : { page, element, target };
}

function pageTakerAt(target: EventTarget | null) {
  const at = pageAt(target);
  const taking = at === undefined ? undefined : pageDropOf(at.page).page;
  return at === undefined || taking === undefined ? undefined : { at, taking };
}

/** Undefined: the page at `target` takes none. */
export function pageOver(
  target: EventTarget | null,
  dragged: DraggedPage,
  { x, y }: Point,
  again: () => void,
): Answer {
  const there = pageTakerAt(target);
  if (there === undefined) {
    leavePage();
    return undefined;
  }
  return ask<PageOver, PageOver>(there.taking, {
    ...there.at,
    x,
    y,
    dragged,
    again,
  });
}

/** Carried out only if it lands there now. */
export function letGoOnPage(
  target: EventTarget | null,
  dragged: DraggedPage,
  { x, y }: Point,
): void {
  const there = pageTakerAt(target);
  if (there === undefined) return;
  const { at, taking } = there;
  const drop: PageOver = { ...at, x, y, dragged, again: () => {} };
  const answer = ask(taking, drop);
  leavePage();
  if (answer !== undefined && !isRefused(answer)) carryOut(taking, drop);
}

/**
 * Hear every drag of the browser's in the document until the returned function
 * is called.
 */
export function listenPageDrops(ports: {
  pathForFile(file: File): string;
}): () => void {
  const leave = () => {
    leavePage();
    clearDrag();
  };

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

  const answerOf = (found: ReturnType<typeof filesAt>): Answer =>
    found === undefined ? undefined : ask(found.taking, found.drag);

  const rowOf = (event: DragEvent): DraggedPage | undefined =>
    event.dataTransfer?.types.includes(DRAGGED_PAGE_TYPE) === true
      ? carriedPage()
      : undefined;

  /** Draws the answer, and has the pointer say whether it is taken. */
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
      // Taken wherever it is, or Chromium would navigate to a file let go
      // there.
      event.preventDefault();
      const found = filesAt(event, source);
      if (found === undefined) leavePage();
      show(event, answerOf(found));
      return;
    }
    const row = rowOf(event);
    if (row === undefined) return;
    // A row is the Sidebar's to put elsewhere in itself: taken here only
    // over a page that takes it. The browser says this event again and
    // again while the pointer rests, so nothing has to ask again.
    const answer = pageOver(event.target, row, event, () => {});
    if (!offersToPage(event)) {
      const says = isRefused(answer) ? undefined : answer?.says;
      drawDrag(
        says === undefined
          ? {}
          : {
              words: {
                says: offerHint(says),
                x: event.clientX,
                y: event.clientY,
              },
            },
      );
      return;
    }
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
    const answer = answerOf(found);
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
        summary: "ドロップしたものにはこのマシンのパスがありません。",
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
      if (offersToPage(event)) letGoOnPage(event.target, row, event);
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
