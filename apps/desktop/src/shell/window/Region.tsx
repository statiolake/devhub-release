/**
 * One positioned region of the window's document (`ShellDocument.tsx`): laid
 * at the layout's rectangle, registered for the keyboard, and — while shown —
 * never the window's drag band.
 *
 * # A region opts out of the drag band at its own box, once
 *
 * The band (`.window-drag-strip` and `.title-bar`, `shell.css`) is a drag
 * region, and Electron applies a drag region whatever is drawn over it, unless
 * what is over it says `no-drag` (`docs/window-and-pages.md`, "Drag regions
 * are the document's"). So a region shown says `no-drag` — but on an element
 * of its own with nothing in it (`.region-no-drag`), never on the region:
 * `-webkit-app-region` is inherited, so a region that said it would have every
 * element it holds say it too, each at its own unclipped box. Since Electron
 * 44 (electron/electron#55476) such a box counts even where the region's
 * `overflow: hidden` clips it away: the rows of a scrolled list, a scrolled
 * transcript, lay `no-drag` over the title bar above the region, and the
 * window could not be moved by its bar. A childless element at `inset: 0`
 * has no box but the region's own.
 */

import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { LayoutChild, LayoutRect } from "../../model/windowLayout";
import { PageBoundary } from "../PageBoundary";
import { useLeave } from "../motion";
import { regionShown, registerRegion } from "./keyboard";
import { regionKey } from "../../model/windowLayout";

function placed(rect: LayoutRect): CSSProperties {
  return {
    left: `${String(rect.x)}px`,
    top: `${String(rect.y)}px`,
    width: `${String(rect.width)}px`,
    height: `${String(rect.height)}px`,
  };
}

/**
 * One positioned region: laid at its rectangle, registered for the keyboard.
 * Its tests: `region.test.tsx`, and in Electron
 * `test/titleBar/drag-band-under-electron.mjs`.
 */
export function Region({
  child,
  zoom,
  lifted = false,
  leaving = false,
  children,
}: {
  readonly child: LayoutChild;
  readonly zoom?: number;
  /** The floating Sidebar, over the content: the pages are stills while it is. */
  readonly lifted?: boolean;
  /**
   * No longer in the layout and drawn for its leaving only (a glance's
   * page): over the page that was under it, fading, taking no input.
   */
  readonly leaving?: boolean;
  readonly children: ReactNode;
}) {
  const element = useRef<HTMLDivElement>(null);
  const key = regionKey(child.identity);
  const identity = useRef(child.identity);
  useLayoutEffect(() => {
    const own = element.current;
    if (own === null) throw new Error(`the ${key} region has no element`);
    return registerRegion(identity.current, own);
  }, [key]);
  const visible = child.visible;
  useLayoutEffect(() => {
    const own = element.current;
    if (visible && own !== null) regionShown(own);
  }, [visible]);
  useHeldStill(element, visible);
  useLeave(element, leaving);
  const rect = child.rect;
  return (
    <div
      ref={element}
      className="region"
      data-region={child.identity.kind}
      // A page's kind: a browser's region is over its page
      // (`document.css`).
      data-of={child.identity.kind === "page" ? child.identity.of : undefined}
      data-hidden={child.visible ? undefined : ""}
      // A region kept but not shown is not there for the person: content
      // hidden still hit-tests its own box, and one later in the document
      // took the clicks meant for what is shown under it.
      inert={!child.visible || leaving}
      data-leaving={leaving ? "" : undefined}
      data-lifted={lifted ? "" : undefined}
      style={placed(rect)}
    >
      {zoom === undefined ? (
        <PageBoundary>{children}</PageBoundary>
      ) : (
        // The zoom inside the region, not on it: CSS `zoom` scales the
        // element's own lengths too, its rectangle among them, which is the
        // layout's and must not move. There at 100 % too, so a zoom changing
        // is a style changing, never what is in the region made again.
        <div
          className="region-zoomed"
          style={{ "--pane-zoom": String(zoom) } as CSSProperties}
        >
          <PageBoundary>{children}</PageBoundary>
        </div>
      )}
      {/* The region's opt-out of the drag band, at the region's own box
          and nothing else's (above). Empty, and takes no pointer. */}
      <div className="region-no-drag" aria-hidden="true" />
    </div>
  );
}

/**
 * What turns for ever in a region hidden stands still until it is shown.
 *
 * A hidden region is skipped (`content-visibility: hidden`, `document.css`),
 * and what is skipped has its style no longer worked out, so no rule can
 * stop what was already turning in it: a spinner shown when the region was
 * hidden (a terminal still connecting, a working Agent's mark in another
 * Workspace's tabs) kept the document drawing a frame at every refresh of
 * the screen, its own and every other's work, for as long as the window was
 * open, while nothing of it was seen. So each animation that repeats without
 * end is held at a rate of zero while the region is hidden, and set going
 * again when it is shown. One that ends ends by itself and is left alone:
 * what waits for its end (a glide, a leaving) still sees it end. A rate,
 * not `pause()`: a paused CSS animation stops following its
 * `animation-play-state` (a button's spinner turns only while it is busy).
 */
function useHeldStill(
  element: { readonly current: HTMLElement | null },
  visible: boolean,
): void {
  useLayoutEffect(() => {
    const own = element.current;
    if (visible || own === null || typeof own.getAnimations !== "function")
      return;
    const held = own
      .getAnimations({ subtree: true })
      .filter(
        (animation) =>
          animation.playbackRate !== 0 &&
          animation.effect?.getComputedTiming().iterations === Infinity,
      )
      .map((animation) => ({ animation, rate: animation.playbackRate }));
    for (const { animation } of held) animation.playbackRate = 0;
    return () => {
      for (const { animation, rate } of held) animation.playbackRate = rate;
    };
  }, [element, visible]);
}
