/**
 * What a page does with what is dragged onto it (`docs/page-drops.md`): the
 * one interface by which any page says what it takes, where it lands and in
 * what words, and the one table it says it in (`PageDrop`), with an entry
 * for each kind of thing:
 *
 * - **files**: dragged from the OS, or rows dragged from DevHub's file tree;
 * - **page**: a page of DevHub (an Agent, a terminal, …), dragged by its
 *   pane's grip, by its tab, or by its row in the Sidebar.
 *
 * The one router (`router.ts`) hears every such drag and asks the page under
 * the pointer. A page declares its table under its key — the `StatusPage`
 * context, the key its status items and its page notices are registered
 * under (`usePageDrop`), or the key it holds itself (`declarePageDrop`, the
 * Editor's windows). Of what it does not name:
 *
 * - files go as on every page by default (`insertFiles`): the paths, as they
 *   are, typed into the page's input — the text field under the pointer or
 *   with the keys, else the input the page registered (`useDropInput`: a
 *   terminal, a composer), written for it (`droppedText`: shell words for a
 *   terminal);
 * - a page is not taken, and dragging it is the layout's alone.
 *
 * What a drop could not do is said as the page's notice, by the router;
 * a handler only throws (`Refusal`, `model/refusal.ts`, or `operationFailed`,
 * `shell/failure.ts`, for what the person should read).
 */

import type { WorkspaceId } from "../../model/ids";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import { droppedText, type DropQuoting } from "../../model/droppedPaths";
import type { LayoutDirection } from "../../model/layoutPlaces";
import type { PageKind } from "../../model/pageKinds";
import type { Wording } from "../../model/notice";
import { StatusPage } from "../statusBar/registry";
import { Refusal } from "../../model/refusal";
import type { TransferWay } from "../../model/fileTreeCommands";

/** What a row dragged from the file tree carries: `TreeRowDrag`, as JSON. */
export const TREE_ROW_TYPE = "application/x-devhub-tree-path";

/** A row of the file tree, dragged: its path on its Workspace's machine. */
export interface TreeRowDrag {
  readonly path: string;
  readonly folder: boolean;
}

/** Where dragged files come from: the OS (Finder, Explorer), or DevHub's file tree. */
export type DropSource = "os" | "tree";

/**
 * A page of DevHub in the air. It is one object for as long as its drag
 * lasts: what is asked about a drag is kept by it (`groupDrop.ts`).
 */
export interface DraggedPage {
  /** What it was taken hold of by. */
  readonly by: "pane" | "tab" | "row";
  readonly workspaceId: WorkspaceId;
  readonly of: PageKind;
  /** Which of its kind (an Agent's id), as the layout names it. */
  readonly page: string;
}

/** A drag over a page. */
export interface DragOver {
  /** The page's key. */
  readonly page: string;
  /** The page's element: what is under the pointer is in it. */
  readonly element: HTMLElement;
  /** What is under the pointer. */
  readonly target: Element;
}

/** Files over a page: no paths are known before they are let go. */
export interface FilesDrag extends DragOver {
  readonly source: DropSource;
  /** Where the pointer is, in the document's own coordinates. */
  readonly x: number;
  readonly y: number;
  /** The platform's copy modifier is held (`copiesOnDrop`). */
  readonly copy: boolean;
}

/** One file dropped: its path, whether it is a folder, and the OS's file. */
export interface DroppedEntry {
  /** On this machine for the OS's; on the Workspace's machine for a tree row. */
  readonly path: string;
  readonly folder: boolean;
  /** The OS's file (a picture a composer attaches); none for a tree row. */
  readonly file?: File;
}

/** Files let go over a page. */
export interface FilesDropped extends FilesDrag {
  /** Never empty. */
  readonly entries: readonly DroppedEntry[];
  /** Say what the drop did that the person should know, as the page's notice (`docs/page-notices.md`): the last said replaces the one before. */
  say(said: Wording): void;
}

/**
 * A page over a page. By its pane or its tab it is asked about only in the
 * middle of the pane under the pointer, whose sides are the layout's
 * (`pane/paneDrop.ts`); by its row, which has nowhere to be put, anywhere.
 */
export interface PageOver extends DragOver {
  readonly dragged: DraggedPage;
  /** Ask again: what was answered for this drag has changed. */
  again(): void;
}

/** Where and how a drag would land, and what letting go does. */
export interface DropLanding {
  readonly effect: TransferWay;
  /**
   * The element the drop mark outlines. None: the page marks the place
   * itself (the file tree's folder).
   */
  readonly mark?: Element;
  /** Only the half of `mark` on this side: what lands goes beside it. */
  readonly side?: LayoutDirection;
  /**
   * What letting go does, in words, beside the pointer. None for files,
   * whose place says it (`dragPicture.ts` says why).
   */
  readonly says?: string;
  /** Another way to let go here, in words, under `says`. */
  readonly more?: string;
}

/** The page would take such a thing, but not this one, or not now: said beside the pointer, and letting go does nothing. */
export interface DropRefused {
  readonly refused: string;
  /** Why, and what to do about it. */
  readonly reason?: string;
}

/** What a page does with one kind of thing. */
export interface Taking<Over, Dropped> {
  /** Where and how a drag over the page lands now; undefined: not taken there. */
  over(drag: Over): DropLanding | DropRefused | undefined;
  /** The drag left the page (moved on, let go, cancelled): a mark of its own goes. */
  left?(): void;
  /** Carry it out. A rejection is said as the page's notice. */
  take(drop: Dropped): Promise<void>;
}

/** What a page takes, by the kind of thing dragged. */
export interface PageDrop {
  /** Not named: as on every page (`insertFiles`). */
  readonly files?: Taking<FilesDrag, FilesDropped>;
  /** Not named: no page is taken. */
  readonly page?: Taking<PageOver, PageOver>;
}

// ---- a page in the air -----------------------------------------------------

/**
 * The mark of a page dragged by the browser's own drag (a Sidebar row): a
 * drag's data cannot be read until it is let go, so this says only that it
 * is one, and `carriedPage` which.
 */
export const DRAGGED_PAGE_TYPE = "application/x-devhub-page";

let inTheAir: DraggedPage | undefined;

/** `page` is dragged by the browser's own drag from now on; undefined: the drag ended. */
export function carryPage(page: DraggedPage | undefined): void {
  inTheAir = page;
}

/** The page dragged by the browser's own drag now. */
export function carriedPage(): DraggedPage | undefined {
  return inTheAir;
}

const drops = new Map<string, PageDrop>();
const NOTHING_DECLARED: PageDrop = {};

/**
 * What `page` takes, replacing what it declared before; undefined withdraws
 * it (the page takes files as every page does, and nothing else).
 */
export function declarePageDrop(
  page: string,
  drop: PageDrop | undefined,
): void {
  if (drop === undefined) drops.delete(page);
  else drops.set(page, drop);
}

/** What `page` declared; nothing: an empty table. */
export function pageDropOf(page: string): PageDrop {
  return drops.get(page) ?? NOTHING_DECLARED;
}

/**
 * What the page takes while the component is mounted, read as it is when
 * a drag comes (the latest the component gave). Outside a page (a test, a
 * preview) nothing is declared: nothing can be dropped there.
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

/** For tests: nothing declared, nothing in the air. */
export function resetPageDrops(): void {
  drops.clear();
  inTheAir = undefined;
}

// ---- the page's input ------------------------------------------------------

/** An input a drop types into: a terminal, a composer. */
export interface DropInput {
  readonly quoting: DropQuoting;
  /** Type `text` into it (and give it the keys). */
  insert(text: string): void;
  /** Pictures attached as a message's: an input that takes them (a composer). */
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

/** `element` is an input a drop types into, until the returned function is called. */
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

/** `ref`'s element is an input a drop types into while mounted, `input` read as it is then. */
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

/** A field a person types text in, as the browser has it. */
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

/** The field a drop is over, and what it takes. */
interface InputAt {
  readonly element: HTMLElement;
  readonly input: DropInput;
}

/** The registered input at or around `element`, inside the page. */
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

/**
 * The input of the page a drag would type into: the one under the pointer,
 * else the one with the keys, else the page's own (the first it registered
 * that is shown).
 */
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
    if (input !== undefined && element.checkVisibility())
      return { element, input };
  }
  return undefined;
}

/** The page's input, for what is put in it; refused when the page has none. */
export function takingInput(
  drag: DragOver,
): NonNullable<ReturnType<typeof inputOf>> {
  const found = inputOf(drag);
  if (found === undefined)
    throw new Refusal("このページにはパスを入れる入力欄がありません");
  return found;
}

/** `paths` typed into the page's input, written for it; refused when the page has none. */
export function insertPaths(drag: DragOver, paths: readonly string[]): void {
  const found = takingInput(drag);
  found.input.insert(droppedText(paths, found.input.quoting));
}

/** How a page that says nothing of files takes them: the paths, as they are, into its input. */
export const insertFiles: Taking<FilesDrag, FilesDropped> = {
  over: (drag) => {
    const found = inputOf(drag);
    return found === undefined
      ? undefined
      : { effect: "copy", mark: found.element };
  },
  take: (drop) => {
    insertPaths(
      drop,
      drop.entries.map((one) => one.path),
    );
    return Promise.resolve();
  },
};

/** The attribute that makes an element a page a drop lands on: its key. */
export const DROP_PAGE_ATTRIBUTE = "data-drop-page";

/** The props that make an element the page `page` for the router. */
export function dropPageProps(page: string | undefined): {
  readonly "data-drop-page"?: string;
} {
  return page === undefined ? {} : { "data-drop-page": page };
}
