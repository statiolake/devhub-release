/**
 * The float layer: the one place of the document where everything that
 * floats out of a pane's frame is drawn (`docs/browser.md`, "Floats and
 * the pages").
 *
 * A browser tab's page is a native view of main's over the window's
 * document (`main/browser/tabViews.ts`), so nothing the document draws can
 * be seen over it. One rule keeps every float in sight: **while anything is
 * shown in this layer, every page on screen is a still of itself**
 * (`pageHost/browserPlaces.ts`), and live again once the layer is empty.
 * No list of floats, no measuring of where one is: being in the layer is
 * what makes a thing a float.
 *
 * What floats out of a frame: a menu, a popover, a hover, a sheet or a
 * picker (the modal layer), a dialog, the command line and what its
 * Editor's component hoists out of it (the completion menu, its details,
 * its hovers), an Editor window's own completion menu and what stands beside
 * it (`editorFloats`, `editor/monaco/load.ts`), the tooltip, a lightbox, the Editor's float and question,
 * the status bar's cards, a pane's drag, a site's question over its page.
 * Each is drawn here, portalled or appended; one drawn where its region
 * clips it (a conversation's menu inside its pane) is in its frame and is
 * no float of the window's. Two things are not in the layer, and say so
 * where they are: the notices, which stand beside the live pages
 * (`toasts/besidePages.ts`) and come into the layer only where the window
 * leaves them no room; and the floating Sidebar, which is a region and is
 * never moved (`ShellDocument.tsx` tells the pages while it is lifted).
 *
 * The layer is a box of no size at the window's top left, after the
 * document's root, that makes no stacking context: what is in it keeps its
 * tier in the document's one order (`tokens.css`, `--z-*`), and every rule
 * that draws a float at a float's tier is written for this layer
 * (`:where(#floats) …`, held by `floats.test.ts`), so a float drawn
 * anywhere else is not drawn as one at all.
 */

import { hasNoArea } from "../../model/geometry";
import { onResize } from "../onResize";
import { useLayoutEffect, useState } from "react";
import { cssZoom, ownBox } from "../cssZoom";
import "./floats.css";
import { isEndless } from "../heldStill";
import { isLaidOut, isSeen } from "./focusAt";

const LAYER_ID = "floats";
const SLOT = "float-slot";
/** The box each slot in the layer is over. */
const origins = new WeakMap<Element, HTMLElement>();

/** The layer of `doc`: the one in its page, or made there when first asked for (a test's page, a page of its own). */
export function floatLayer(doc: Document = document): HTMLElement {
  const there = doc.getElementById(LAYER_ID);
  if (there !== null) return there;
  const layer = doc.createElement("div");
  layer.id = LAYER_ID;
  doc.body.append(layer);
  return layer;
}

/**
 * Whether anything is shown in the layer now: an element of it that is
 * rendered and seen (not `display: none`, `visibility: hidden` or fully
 * transparent at rest, which is how Monaco hides the widgets it keeps), with
 * an area, in the window. A float arriving from transparent (a lightbox
 * fading in) is shown from its first frame, not from its animation's end:
 * transparent while it moves is on its way in or out, never kept hidden. A
 * slot (`floatSlot`) only places what it holds and is never itself a float.
 */
export function floatsShown(layer: HTMLElement): boolean {
  const view = layer.ownerDocument.defaultView;
  const width = view?.innerWidth ?? Number.POSITIVE_INFINITY;
  const height = view?.innerHeight ?? Number.POSITIVE_INFINITY;
  for (const element of layer.querySelectorAll("*")) {
    if (element.classList.contains(SLOT)) continue;
    if (
      !element.checkVisibility({
        visibilityProperty: true,
        opacityProperty: true,
      }) &&
      !(isSeen(element) && moving(element))
    )
      continue;
    const box = element.getBoundingClientRect();
    if (hasNoArea(box)) continue;
    if (box.right <= 0 || box.bottom <= 0) continue;
    if (box.left >= width || box.top >= height) continue;
    return true;
  }
  return false;
}

/**
 * Whether `element` is in a fade of its own now: an animation or transition
 * of it that ends (one that never does, a spinner, is no arrival).
 */
function moving(element: Element): boolean {
  if (typeof element.getAnimations !== "function") return false;
  return element
    .getAnimations()
    .some(
      (animation) =>
        animation.playState !== "finished" && !isEndless(animation),
    );
}

/**
 * Hear what is shown in the layer change: anything drawn, hidden or gone
 * in it, and an animation or transition ending there (a float fading out
 * is gone at its end, with nothing else changing). Heard in the same task
 * as the change, before the frame that draws it.
 */
export function watchFloats(
  layer: HTMLElement,
  changed: () => void,
): () => void {
  const observer = new MutationObserver(changed);
  observer.observe(layer, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  layer.addEventListener("animationend", changed, true);
  layer.addEventListener("transitionend", changed, true);
  return () => {
    observer.disconnect();
    layer.removeEventListener("animationend", changed, true);
    layer.removeEventListener("transitionend", changed, true);
  };
}

/**
 * A slot in the layer over `origin`: the box a float was laid out in
 * before it came out of its region (a status bar, an Editor's page, a
 * pane's tree, a page's place), at that box's place and size and with its
 * zoom, so the float is placed by the same rules it always was. It takes no
 * pointer; what it holds takes it back (`floats.css`). It is hidden while
 * its origin is not seen (its region hidden): a float goes with the region
 * it is of. Followed as the origin and every box it is in move.
 */
export function floatSlot(
  origin: HTMLElement,
  className?: string,
): { readonly element: HTMLElement; dispose(): void } {
  const doc = origin.ownerDocument;
  const element = doc.createElement("div");
  element.className = className === undefined ? SLOT : `${SLOT} ${className}`;
  const place = () => {
    const seen = isLaidOut(origin);
    element.hidden = !seen;
    if (!seen) return;
    const box = ownBox(origin);
    element.style.setProperty("--pane-zoom", String(cssZoom(origin)));
    element.style.left = `${String(box.left)}px`;
    element.style.top = `${String(box.top)}px`;
    element.style.width = `${String(box.width)}px`;
    element.style.height = `${String(box.height)}px`;
  };
  place();
  floatLayer(doc).append(element);
  origins.set(element, origin);
  const off = onResize([origin], place);
  // A region moved, hidden or shown again: an attribute of it, or of a
  // box it is in, changed.
  const moved = new MutationObserver(place);
  for (
    let at: HTMLElement | null = origin;
    at !== null && at !== doc.body;
    at = at.parentElement
  )
    moved.observe(at, { attributes: true });
  const view = doc.defaultView;
  view?.addEventListener("resize", place);
  return {
    element,
    dispose: () => {
      off();
      moved.disconnect();
      view?.removeEventListener("resize", place);
      element.remove();
    },
  };
}

/** The box the slot `element` is drawn in stands over; undefined: it is drawn in none. */
export function slotOrigin(element: Element): HTMLElement | undefined {
  const slot = element.closest(`.${SLOT}`);
  return slot === null ? undefined : origins.get(slot);
}

/**
 * `floatSlot` for a React float: the slot over `origin` while there is
 * one, to portal the float into (`createPortal`); `null` before.
 */
export function useFloatSlot(
  origin: HTMLElement | null,
  className?: string,
): HTMLElement | null {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (origin === null) return undefined;
    const made = floatSlot(origin, className);
    setSlot(made.element);
    return () => {
      made.dispose();
      setSlot(null);
    };
  }, [origin, className]);
  return slot;
}
