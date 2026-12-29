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
import {
  kindPage,
  pageKey,
  type PageKind,
  type PageName,
  type PlacedPage,
} from "../../model/pageKinds";

/** A slot came (an element) or went (undefined). */
export type SlotListener<K extends PageKind = PageKind> = (
  workspaceId: WorkspaceId,
  page: PageName<K>,
  element: HTMLElement | undefined,
) => void;

const placed = new Map<
  string,
  PlacedPage & { readonly element: HTMLElement }
>();
const listeners = new KeyedListeners<PageKind, SlotListener<never>>();

/** A page's slot was drawn (`element`) or went (null). */
export function paneSlot(
  workspaceId: WorkspaceId,
  of: PageKind,
  page: PageName,
  element: HTMLElement | null,
): void {
  const key = pageKey(workspaceId, of, page);
  if (element === null) {
    if (!placed.delete(key)) return;
  } else {
    if (placed.get(key)?.element === element) return;
    placed.set(key, { workspaceId, ...kindPage(of, page), element });
  }
  listeners.tell(of, workspaceId, page as never, element ?? undefined);
}

/**
 * Hear the slots of kind `of`: every one there is now at once, then each
 * that comes or goes. The result stops hearing.
 */
export function watchSlots<K extends PageKind>(
  of: K,
  listener: SlotListener<K>,
): () => void {
  const off = listeners.add(of, listener);
  for (const one of placed.values())
    if (one.of === of)
      listener(one.workspaceId, one.page as PageName<K>, one.element);
  return off;
}
