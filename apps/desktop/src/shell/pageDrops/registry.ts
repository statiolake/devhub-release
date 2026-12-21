/**
 * What a page does with what is dropped on it (`docs/page-drops.md`): files
 * dragged from the OS, or rows dragged from DevHub's file tree. The one
 * interface by which any page says how it takes a drop; the one router
 * (`router.ts`) hears every such drag in the document and hands it to the
 * page under the pointer.
 *
 * A page declares its handling under its key — the `StatusPage` context,
 * the key its status items and its page notices are registered under
 * (`usePageDrop`), or the key it holds itself (`declarePageDrop`, the
 * Editor's windows). A page that declares nothing takes a drop as every
 * page does by default (`insertDrop`): the paths, as they are, typed into
 * the page's input — the text field under the pointer or with the keys,
 * else the input the page registered (`useDropInput`: a terminal, a
 * composer), written for it (`droppedText`: shell words for a terminal).
 *
 * What a drop could not do is said as the page's notice, by the router;
 * a handler only throws (`DropRefusal` for what the person should read).
 */

import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import { droppedText, type DropQuoting } from "../../model/droppedPaths";
import type { NoticeLevel } from "../../ipc/contract";
import { StatusPage } from "../statusBar/registry";

/** What a row dragged from the file tree carries: `TreeRowDrag`, as JSON. */
export const TREE_ROW_TYPE = "application/x-devhub-tree-path";

/** A row of the file tree, dragged: its path on its Workspace's machine. */
export interface TreeRowDrag {
  readonly path: string;
  readonly folder: boolean;
}

/** Where what is dragged comes from: the OS (Finder, Explorer), or DevHub's file tree. */
export type DropSource = "os" | "tree";

/** A drag over a page, as a drag is known before it is let go: no paths yet. */
export interface PageDrag {
  /** The page's key. */
  readonly page: string;
  /** The page's element: what is under the pointer is in it. */
  readonly element: HTMLElement;
  /** What is under the pointer. */
  readonly target: Element;
  readonly source: DropSource;
  /** The platform's copy modifier is held (`copiesOnDrop`). */
  readonly copy: boolean;
}

/** One thing dropped: its path, whether it is a folder, and the OS's file. */
export interface DroppedEntry {
  /** On this machine for the OS's; on the Workspace's machine for a tree row. */
  readonly path: string;
  readonly folder: boolean;
  /** The OS's file (a picture a composer attaches); none for a tree row. */
  readonly file?: File;
}

/** What the drop did that the person should know, said on the page's band. */
export interface DropSaid {
  readonly level: NoticeLevel;
  readonly summary: string;
  readonly detail?: string;
}

/** A drag let go over a page. */
export interface PageDropped extends PageDrag {
  /** Never empty. */
  readonly entries: readonly DroppedEntry[];
  /** Say it as the page's notice (`docs/page-notices.md`): the last said replaces the one before. */
  say(said: DropSaid): void;
}

/** Where and how a drag would land. */
export interface DropLanding {
  readonly effect: "copy" | "move";
  /**
   * The element the drop mark outlines. None: the page marks the place
   * itself (the file tree's folder).
   */
  readonly mark?: Element;
}

/** A page's handling of a drop. */
export interface PageDrop {
  /** Where and how a drag over the page lands now; undefined: it is refused there. */
  over(drag: PageDrag): DropLanding | undefined;
  /** The drag left the page (moved on, let go, cancelled): a mark of its own goes. */
  left?(): void;
  /** Carry it out. A rejection is said as the page's notice. */
  take(drop: PageDropped): Promise<void>;
}

/** What a drop could not do, in the person's words: said as the page's notice. */
export class DropRefusal extends Error {
  constructor(
    summary: string,
    readonly detail?: string,
  ) {
    super(summary);
    this.name = "DropRefusal";
  }
}

const drops = new Map<string, PageDrop>();

/**
 * `page`'s handling, replacing the one before; undefined withdraws it (the
 * page takes a drop as every page does).
 */
export function declarePageDrop(
  page: string,
  drop: PageDrop | undefined,
): void {
  if (drop === undefined) drops.delete(page);
  else drops.set(page, drop);
}

/** How `page` takes a drop: its own, else the default (`insertDrop`). */
export function pageDropOf(page: string): PageDrop {
  return drops.get(page) ?? insertDrop;
}

/**
 * The page's handling while the component is mounted, read as it is when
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
      over: (drag) => latest.current.over(drag),
      left: () => latest.current.left?.(),
      take: (dropped) => latest.current.take(dropped),
    };
    declarePageDrop(page, own);
    return () => {
      if (drops.get(page) === own) declarePageDrop(page, undefined);
    };
  }, [page]);
}

/** For tests: nothing declared. */
export function resetPageDrops(): void {
  drops.clear();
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
  readonly workspaceId?: string;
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
        throw new DropRefusal("入力欄にパスを入れられませんでした");
    },
  };
}

/** The registered input at or around `element`, inside the page. */
function registeredAt(
  element: Element | null,
  page: HTMLElement,
): { element: HTMLElement; input: DropInput } | undefined {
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
export function inputOf(
  drag: PageDrag,
): { readonly element: HTMLElement; readonly input: DropInput } | undefined {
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

/** `paths` typed into the page's input, written for it; refused when the page has none. */
export function insertPaths(drag: PageDrag, paths: readonly string[]): void {
  const found = inputOf(drag);
  if (found === undefined)
    throw new DropRefusal("このページにはパスを入れる入力欄がありません");
  found.input.insert(droppedText(paths, found.input.quoting));
}

/** How a page that declares nothing takes a drop: the paths, as they are, into its input. */
export const insertDrop: PageDrop = {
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
