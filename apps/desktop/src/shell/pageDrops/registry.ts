/**
 * What a page does with what is dragged onto it (`docs/page-drops.md`): the
 * table it says it in (`PageDrop`), and what a drop types into.
 */

import { isLaidOut } from "../window/focusAt";
import type { Point } from "../../model/geometry";
import type { PageId, WorkspaceId } from "../../model/ids";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import { droppedText, type DropQuoting } from "../../model/droppedPaths";
import type { LayoutDirection } from "../../model/layoutPlaces";
import type { PageContent } from "../../model/page";
import type { Wording } from "../../model/notice";
import { StatusPage } from "../statusBar/registry";
import { Refusal } from "../../model/refusal";
import type { TransferWay } from "../../model/fileTreeCommands";

/** Its data is a `TreeRowDrag`, as JSON. */
export const TREE_ROW_TYPE = "application/x-devhub-tree-path";

/** `path` is on its Workspace's machine. */
export interface TreeRowDrag {
  readonly path: string;
  readonly folder: boolean;
}

export type DropSource = "os" | "tree";

/**
 * A page of DevHub in the air. It is one object for as long as its drag
 * lasts: what is asked about a drag is kept by it (`groupDrop.ts`).
 */
export interface DraggedPage {
  readonly by: "pane" | "tab" | "row";
  readonly workspaceId: WorkspaceId;
  /** Undefined: an Agent by its row, which no pane need show. */
  readonly pageId: PageId | undefined;
  readonly content: PageContent;
}

export interface DragOver {
  readonly page: string;
  readonly element: HTMLElement;
  /** What is under the pointer, in `element`. */
  readonly target: Element;
}

export interface FilesDrag extends DragOver, Point {
  readonly source: DropSource;
  /** The platform's copy modifier is held (`copiesOnDrop`). */
  readonly copy: boolean;
}

/**
 * The path is this machine's for the OS's files, the Workspace's machine's for
 * a tree row.
 */
export interface DroppedEntry extends TreeRowDrag {
  /** None for a tree row. */
  readonly file?: File;
}

export interface FilesDropped extends FilesDrag {
  /** Never empty. */
  readonly entries: readonly DroppedEntry[];
  /** Say what the drop did that the person should know, as the page's notice (`docs/page-notices.md`): the last said replaces the one before. */
  say(said: Wording): void;
}

/**
 * Asked of the page under the pointer wherever on it that is, also while the key
 * that offers it is not held (`offersToPage`): what it would do is then said.
 */
export interface PageOver extends DragOver, Point {
  readonly dragged: DraggedPage;
  /** What was answered for this drag has changed: ask again. */
  again(): void;
}

export interface DropLanding {
  readonly kind: "lands";
  readonly effect: TransferWay;
  /**
   * The element the drop mark outlines. None: the page marks the place
   * itself (the file tree's folder).
   */
  readonly mark?: Element;
  /** Only the half of `mark` on this side: what lands goes beside it. */
  readonly side?: LayoutDirection;
  /**
   * Said beside the pointer. None for files, whose place says it
   * (`docs/page-drops.md`, "The mark, and what could not be done").
   */
  readonly says?: string;
  /** Under `says`. */
  readonly more?: string;
}

/** The page would take such a thing, but not this one, or not now. */
export interface DropRefused {
  readonly kind: "refused";
  readonly refused: string;
  /** Why, and what to do about it. */
  readonly reason?: string;
}

export interface Taking<Over, Dropped> {
  /** Undefined: not taken there. */
  over(drag: Over): DropLanding | DropRefused | undefined;
  /** The drag left the page (moved on, let go, cancelled): a mark of its own goes. */
  left?(): void;
  /** A rejection is said as the page's notice. */
  take(drop: Dropped): Promise<void>;
}

export interface PageDrop {
  /** Not named: as on every page (`insertFiles`). */
  readonly files?: Taking<FilesDrag, FilesDropped>;
  /** Not named: no page is taken. */
  readonly page?: Taking<PageOver, PageOver>;
}

/**
 * The mark of a page dragged by the browser's own drag (a Sidebar row);
 * `carriedPage` says which.
 */
export const DRAGGED_PAGE_TYPE = "application/x-devhub-page";

/**
 * Held, a page of DevHub dragged is the page's under the pointer; without it,
 * the layout's (`docs/page-drops.md`, "Each page, with a page of DevHub").
 */
export const offersToPage = (keys: Pick<MouseEvent, "shiftKey">): boolean =>
  keys.shiftKey;

/** What `offersToPage`'s key would do here, while it is not held. */
export const offerHint = (says: string): string =>
  `Shift を押している間: ${says}`;

let inTheAir: DraggedPage | undefined;

/** Undefined: the drag ended. */
export function carryPage(page: DraggedPage | undefined): void {
  inTheAir = page;
}

export function carriedPage(): DraggedPage | undefined {
  return inTheAir;
}

const drops = new Map<string, PageDrop>();
const NOTHING_DECLARED: PageDrop = {};

/** Replaces what `page` declared before; undefined withdraws it. */
export function declarePageDrop(
  page: string,
  drop: PageDrop | undefined,
): void {
  if (drop === undefined) drops.delete(page);
  else drops.set(page, drop);
}

export function pageDropOf(page: string): PageDrop {
  return drops.get(page) ?? NOTHING_DECLARED;
}

/**
 * What the page takes while the component is mounted, as the component last
 * gave it. Outside a page (a test, a preview) nothing is declared.
 */
export function usePageDrop(drop: PageDrop): void {
  const page = useContext(StatusPage);
  const latest = useRef(drop);
  latest.current = drop;
  useEffect(() => {
    if (page === undefined) return;
    const own: PageDrop = {
      get files() {
        return latest.current.files;
      },
      get page() {
        return latest.current.page;
      },
    };
    declarePageDrop(page, own);
    return () => {
      if (drops.get(page) === own) declarePageDrop(page, undefined);
    };
  }, [page]);
}

export function resetPageDrops(): void {
  drops.clear();
  inTheAir = undefined;
}

export interface DropInput {
  readonly quoting: DropQuoting;
  /** Gives it the keys too. */
  insert(text: string): void;
  /** Pictures attached as a message's: a composer's. */
  readonly attach?: (files: readonly File[]) => void;
  /**
   * The Workspace its words are about, when it is not the page's (a task's
   * composer on the Orchestrator's page): where a copy of dropped files
   * goes (`agentDrop.ts`).
   */
  readonly workspaceId?: WorkspaceId;
}

const INPUT_ATTRIBUTE = "data-drop-input";
const inputs = new WeakMap<Element, DropInput>();

/** Until the returned function is called. */
export function registerDropInput(
  element: HTMLElement,
  input: DropInput,
): () => void {
  inputs.set(element, input);
  element.setAttribute(INPUT_ATTRIBUTE, "");
  return () => {
    if (inputs.get(element) !== input) return;
    inputs.delete(element);
    element.removeAttribute(INPUT_ATTRIBUTE);
  };
}

/** While mounted; `input` is read as it is when a drop comes. */
export function useDropInput(
  ref: RefObject<HTMLElement | null>,
  input: DropInput,
): void {
  const latest = useRef(input);
  latest.current = input;
  const attaches = input.attach !== undefined;
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    return registerDropInput(element, {
      quoting: latest.current.quoting,
      get workspaceId() {
        return latest.current.workspaceId;
      },
      insert: (text) => {
        latest.current.insert(text);
      },
      ...(attaches
        ? {
            attach: (files: readonly File[]) => {
              latest.current.attach?.(files);
            },
          }
        : {}),
    });
  }, [ref, attaches]);
}

function textField(element: Element | null): HTMLElement | undefined {
  const field = element?.closest<HTMLElement>(
    "input, textarea, [contenteditable]",
  );
  if (field === null || field === undefined) return undefined;
  if (field instanceof HTMLInputElement)
    return !field.disabled &&
      !field.readOnly &&
      ["text", "search", "url", "email", ""].includes(field.type)
      ? field
      : undefined;
  if (field instanceof HTMLTextAreaElement)
    return !field.disabled && !field.readOnly ? field : undefined;
  return field.isContentEditable ? field : undefined;
}

/** A plain field, typed into as a person types (its `input` heard, its undo kept). */
function fieldInput(field: HTMLElement): DropInput {
  return {
    quoting: "plain",
    insert: (text) => {
      field.focus();
      if (!document.execCommand("insertText", false, text))
        throw new Refusal("入力欄にパスを入れられませんでした");
    },
  };
}

interface InputAt {
  readonly element: HTMLElement;
  readonly input: DropInput;
}

function registeredAt(
  element: Element | null,
  page: HTMLElement,
): InputAt | undefined {
  const found = element?.closest<HTMLElement>(`[${INPUT_ATTRIBUTE}]`);
  if (found === null || found === undefined || !page.contains(found))
    return undefined;
  const input = inputs.get(found);
  return input === undefined ? undefined : { element: found, input };
}

/** In the order `docs/page-drops.md` gives ("The page's input"). */
export function inputOf(drag: DragOver): InputAt | undefined {
  const page = drag.element;
  const at = (element: Element | null) => {
    const registered = registeredAt(element, page);
    if (registered !== undefined) return registered;
    const field = textField(element);
    return field === undefined || !page.contains(field)
      ? undefined
      : { element: field, input: fieldInput(field) };
  };
  const under = at(drag.target);
  if (under !== undefined) return under;
  const focused = at(document.activeElement);
  if (focused !== undefined) return focused;
  for (const element of page.querySelectorAll<HTMLElement>(
    `[${INPUT_ATTRIBUTE}]`,
  )) {
    const input = inputs.get(element);
    if (input !== undefined && isLaidOut(element)) return { element, input };
  }
  return undefined;
}

/** Refused when the page has none. */
export function takingInput(
  drag: DragOver,
): NonNullable<ReturnType<typeof inputOf>> {
  const found = inputOf(drag);
  if (found === undefined)
    throw new Refusal("このページにはパスを入れる入力欄がありません");
  return found;
}

export function insertPaths(drag: DragOver, paths: readonly string[]): void {
  const found = takingInput(drag);
  found.input.insert(droppedText(paths, found.input.quoting));
}

export const insertFiles: Taking<FilesDrag, FilesDropped> = {
  over: (drag) => {
    const found = inputOf(drag);
    return found === undefined
      ? undefined
      : { kind: "lands", effect: "copy", mark: found.element };
  },
  take: (drop) => {
    insertPaths(
      drop,
      drop.entries.map((one) => one.path),
    );
    return Promise.resolve();
  },
};

export const DROP_PAGE_ATTRIBUTE = "data-drop-page";

export function dropPageProps(page: string | undefined): {
  readonly "data-drop-page"?: string;
} {
  return page === undefined ? {} : { "data-drop-page": page };
}
