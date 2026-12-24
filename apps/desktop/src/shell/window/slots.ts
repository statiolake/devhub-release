/**
 * Where a page's own renderer draws inside its pane: the one slot
 * mechanism of the window's document (`docs/decisions/layout.md`, step 4).
 * A page's region is laid at its live pane's rectangle like every
 * other (`windowRegions`, `PageApp`), its dimmed panes are the tree's
 * placeholders (`PaneApp`), and what the region holds for a renderer that
 * is not React's — a browser tab's view, laid by main at
 * the slot (`browserPlaces.ts`); an Editor window's Monaco, moved into it
 * by its Editor (`editor/page/editorWindows.ts`) — is a slot element said
 * here, by its Workspace, kind and page, and heard by that renderer.
 */

import { KeyedListeners } from "../../model/listeners";
import type { WorkspaceId } from "../../model/ids";
import { pageKey, type PageKind } from "../../model/pageKinds";

/** A slot came (an element) or went (undefined). */
export type SlotListener = (
  workspaceId: WorkspaceId,
  page: string,
  element: HTMLElement | undefined,
) => void;

const placed = new Map<
  string,
  {
    readonly workspaceId: WorkspaceId;
    readonly of: PageKind;
    readonly page: string;
    readonly element: HTMLElement;
  }
>();
const listeners = new KeyedListeners<PageKind, SlotListener>();

/** A page's slot was drawn (`element`) or went (null). */
export function paneSlot(
  workspaceId: WorkspaceId,
  of: PageKind,
  page: string,
  element: HTMLElement | null,
): void {
  const key = pageKey(workspaceId, of, page);
  if (element === null) {
    if (!placed.delete(key)) return;
  } else {
    if (placed.get(key)?.element === element) return;
    placed.set(key, { workspaceId, of, page, element });
  }
  listeners.tell(of, workspaceId, page, element ?? undefined);
}

/**
 * Hear the slots of kind `of`: every one there is now at once, then each
 * that comes or goes. The result stops hearing.
 */
export function watchSlots(of: PageKind, listener: SlotListener): () => void {
  const off = listeners.add(of, listener);
  for (const one of placed.values())
    if (one.of === of) listener(one.workspaceId, one.page, one.element);
  return off;
}
