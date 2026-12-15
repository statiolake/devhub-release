/**
 * Where a page's own renderer draws inside its pane: the one slot
 * mechanism of the window's document (`docs/decisions/layout.md`, step 4).
 * A page's region is laid at its live pane's rectangle like every
 * other (`windowRegions`, `PageApp`), its dimmed panes are the tree's
 * placeholders (`PaneApp`), and what the region holds for a renderer that
 * is not React's — a browser tab's webview, laid by the webview layer over
 * the slot (`webviewLayer.ts`); an Editor window's Monaco, moved into it
 * by its Editor (`editor/page/controller.ts`) — is a slot element said
 * here, by its Workspace, kind and page, and heard by that renderer.
 */

import type { PageKind } from "../../model/layoutTree";

/** A slot came (an element) or went (undefined). */
export type SlotListener = (
  workspaceId: string,
  page: string,
  element: HTMLElement | undefined,
) => void;

const placed = new Map<string, HTMLElement>();
const listeners = new Map<PageKind, Set<SlotListener>>();

const keyOf = (workspaceId: string, of: PageKind, page: string) =>
  `${workspaceId}\u0000${of}\u0000${page}`;

/** A page's slot was drawn (`element`) or went (null). */
export function paneSlot(
  workspaceId: string,
  of: PageKind,
  page: string,
  element: HTMLElement | null,
): void {
  const key = keyOf(workspaceId, of, page);
  if (element === null) {
    if (!placed.delete(key)) return;
  } else {
    if (placed.get(key) === element) return;
    placed.set(key, element);
  }
  for (const listener of listeners.get(of) ?? [])
    listener(workspaceId, page, element ?? undefined);
}

/**
 * Hear the slots of kind `of`: every one there is now at once, then each
 * that comes or goes. The result stops hearing.
 */
export function watchSlots(of: PageKind, listener: SlotListener): () => void {
  const own = listeners.get(of) ?? new Set<SlotListener>();
  listeners.set(of, own);
  own.add(listener);
  const prefix = `\u0000${of}\u0000`;
  for (const [key, element] of placed) {
    const at = key.indexOf(prefix);
    if (at < 0) continue;
    listener(key.slice(0, at), key.slice(at + prefix.length), element);
  }
  return () => {
    own.delete(listener);
  };
}
