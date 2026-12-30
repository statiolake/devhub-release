/**
 * Where a page's own renderer draws inside its pane: the one slot
 * mechanism of the window's document (`docs/panes.md`).
 * A page's region is laid at its live pane's rectangle like every
 * other (`windowRegions`, `PageApp`), its dimmed panes are the tree's
 * placeholders (`PaneApp`), and what the region holds for a renderer that
 * is not React's — a browser tab's view, laid by main at
 * the slot (`browserPlaces.ts`); an Editor window's Monaco, moved into it
 * by its Editor (`editor/page/editorWindows.ts`) — is a slot element said
 * here, by its page, and heard by the renderer of the page's kind.
 */

import { KeyedListeners } from "../../model/listeners";
import type { PageId, WorkspaceId } from "../../model/ids";
import type { Page, PageKind } from "../../model/page";

/** A page as the window draws it: in its Workspace. */
export interface PlacedPage {
  readonly workspaceId: WorkspaceId;
  readonly page: Page;
}

/** A slot came (an element) or went (undefined). */
export type SlotListener = (
  placed: PlacedPage,
  element: HTMLElement | undefined,
) => void;

const drawn = new Map<
  PageId,
  { readonly placed: PlacedPage; readonly element: HTMLElement }
>();
const listeners = new KeyedListeners<PageKind, SlotListener>();

/** A page's slot was drawn (`element`) or went (null). */
export function paneSlot(
  placed: PlacedPage,
  element: HTMLElement | null,
): void {
  const { id, content } = placed.page;
  if (element === null) {
    if (!drawn.delete(id)) return;
  } else {
    if (drawn.get(id)?.element === element) return;
    drawn.set(id, { placed, element });
  }
  listeners.tell(content.kind, placed, element ?? undefined);
}

/**
 * Hear the slots of the pages of kind `of`: every one there is now at once,
 * then each that comes or goes. The result stops hearing.
 */
export function watchSlots(of: PageKind, listener: SlotListener): () => void {
  const off = listeners.add(of, listener);
  for (const { placed, element } of drawn.values())
    if (placed.page.content.kind === of) listener(placed, element);
  return off;
}
