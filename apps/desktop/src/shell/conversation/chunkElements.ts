/**
 * The transcript's top-level entries as elements, wherever they are drawn: in
 * the transcript itself, or in its chunks (`entryChunks.tsx`), which stand in
 * a container of their own before the transcript's last lines. What walks
 * the drawn transcript — following the scroll, marking what arrived, finding
 * words — looks through the container and the chunks as if their entries
 * stood in their place.
 */

import type { EntryId } from "../../model/conversation";

/** The class of the container the chunks are in. */
export const CHUNKS_CLASS = "conversation-chunks";

/** A conversation, as it is drawn (`ConversationSurface.tsx`). */
export const CONVERSATION = ".conversation-surface";

/** Whether `element` is of `conversation` itself, not of an Agent's shown inside it. */
export const isOf = (conversation: Element | null, element: Element): boolean =>
  element.closest(CONVERSATION) === conversation;

/** The class that marks a chunk. */
export const CHUNK_CLASS = "conversation-chunk";

/**
 * The attribute of a chunk whose entries are not in the document yet
 * (`entryChunks.tsx`): the id of the first entry that will be drawn in it.
 */
export const UNFILLED = "data-unfilled";

/**
 * The browser's own word that something it skips far from the view
 * (`content-visibility: auto`) has come near it, or has gone from it.
 */
export const SKIPPED_EVENT = "contentvisibilityautostatechange";

/**
 * The `data-entry-id` of a message on its way (`SendingView`): not an entry
 * yet, and gone as the entry it becomes is drawn.
 */
const SENDING = "sending:";

export function sendingEntryId(message: string): string {
  return `${SENDING}${message}`;
}

export function isSendingEntryId(id: string): boolean {
  return id.startsWith(SENDING);
}

/** Asks a chunks' container for an entry (`drawEntry`). */
export const DRAW_EVENT = "conversation-draw-entry";

/** The `detail` of a `DRAW_EVENT`. */
export interface DrawRequest {
  /** The entry, and every call it is under. */
  readonly entries: readonly EntryId[];
  /** The container's answer, when one of them is to be drawn in it and is not yet. */
  drawn: Promise<void> | undefined;
}

/** Whether some of the transcript under `content` is not in the document yet. */
export function isFilling(content: Element): boolean {
  const chunks = content.querySelector(`:scope > .${CHUNKS_CLASS}`)?.children;
  return [...(chunks ?? [])].some((chunk) => chunk.hasAttribute(UNFILLED));
}

/**
 * Have an entry put in the document next, wherever under `root` it is drawn:
 * what a jump to it does first. `entries` is it and every call it is under
 * (`lineage`): the conversation has the topmost of them, a subagent's own
 * pane the one after its call. Nothing when it is there already; otherwise
 * settled once it is, with its answers formatted, so what is jumped to does
 * not move after the jump. An Agent's conversation shown inside this one is
 * not asked: an id is one conversation's, and may be another entry's there.
 */
export function drawEntry(
  root: Element,
  entries: readonly EntryId[],
): Promise<unknown> | undefined {
  const conversation = root.closest(CONVERSATION);
  const drawing = [...root.querySelectorAll(`.${CHUNKS_CLASS}`)]
    .filter((chunks) => isOf(conversation, chunks))
    .flatMap((chunks) => {
      const detail: DrawRequest = { entries, drawn: undefined };
      chunks.dispatchEvent(new CustomEvent(DRAW_EVENT, { detail }));
      return detail.drawn ?? [];
    });
  return drawing.length === 0 ? undefined : Promise.all(drawing);
}

/** Whether `node` is the chunks' container or a chunk: looked through, not at. */
export function isChunk(node: Node): boolean {
  return (
    node instanceof HTMLElement &&
    (node.classList.contains(CHUNK_CLASS) ||
      node.classList.contains(CHUNKS_CLASS))
  );
}

/** The top-level elements under `content`, in order, the chunks' in their place. */
export function* topLevelElements(content: Element): Generator<HTMLElement> {
  for (const child of content.children) {
    if (isChunk(child)) yield* topLevelElements(child);
    else yield child as HTMLElement;
  }
}

/** The top-level entry `id` under `content`, if it is drawn. */
export function topLevelEntry(
  content: Element,
  id: string,
): HTMLElement | undefined {
  const name = CSS.escape(id);
  return (
    content.querySelector<HTMLElement>(
      `:scope > [data-entry-id="${name}"], :scope > .${CHUNKS_CLASS} > .${CHUNK_CLASS} > [data-entry-id="${name}"]`,
    ) ?? undefined
  );
}

/** Whether `node` is a top-level part of `root`: its child, or a chunk's. */
export function isTopLevel(node: Node, root: Node): boolean {
  const parent = node.parentNode;
  if (parent === root) return true;
  return parent !== null && isChunk(parent) && isTopLevel(parent, root);
}
