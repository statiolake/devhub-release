/**
 * Draws the panes' motion when their layout changes (`docs/pane-motion.md`):
 * the planner's tracks (`paneMotion.ts`, `paneScene.ts`), put on the regions,
 * edges and handles, which are at rest in the new layout already, and on the
 * grounds of what was (`.pane-ghost`).
 */

import { pageOf } from "../../model/workspacePages";
import { screenDensity } from "../cssZoom";
import { keyOfRegion } from "./focusAt";
import { type PaneId, type WorkspaceId } from "../../model/ids";
import { useLayoutEffect, useRef } from "react";
import {
  focusedOf,
  paneShown,
  panesOfTab,
  placeOfTab,
  tabOnScreen,
  type WorkspaceLayout,
} from "../../model/layoutShape";
import { drawnElsewhere } from "../../model/layoutRenderings";
import {
  pageRegion,
  type WorkspaceTree,
  mountedTree,
  regionKey,
  PANE_SEAM,
  treePanes,
  type PlacedChild,
  type LayoutInput,
} from "../../model/windowLayout";
import {
  type Edges,
  liesWithin,
  type Size,
  sameEdges,
  samePoint,
} from "../../model/geometry";
import { POINT_TO_POINT, type DrawnPlace, type Transition } from "./paneMotion";
import { reducedMotion } from "../reducedMotion";
import {
  goesOnStepping,
  changeBetween,
  restingPlace,
  sceneTransition,
  uncoveredBy,
  glanceLeft,
  glancesArrived,
  type PaneScene,
  type PaneDepths,
  sameTab,
} from "./paneScene";
import { arrive, IN_PLACE } from "../motion";
import { takeDropOrigin } from "./paneDropOrigin";

interface Running {
  readonly transition: Transition<PaneId>;
  /** How far into it the last frame drawn is, in milliseconds. */
  readonly elapsed: () => number;
  /** Everything at rest, now. */
  readonly stop: () => void;
}

interface GlidingTree {
  scene: PaneScene;
  depths: PaneDepths;
  running?: Running;
  steppedAt?: number;
}

export function depthsOf(layout: WorkspaceLayout): PaneDepths {
  const tab = tabOnScreen(layout);
  return new Map(
    tab === undefined
      ? []
      : panesOfTab(tab).map((one) => [one.id, one.coveredIds.length]),
  );
}

/** What draws one pane: its page's region or its placeholder, edge, handle. */
interface PaneElements {
  readonly page: HTMLElement | undefined;
  readonly edge: HTMLElement | undefined;
  readonly handle: HTMLElement | undefined;
}

function sceneOf(
  layout: WorkspaceLayout,
  tree: PlacedChild,
  input: LayoutInput,
  cell: Size,
): PaneScene {
  const tab = tabOnScreen(layout);
  return {
    body: tree.rect,
    tabId: layout.activeId,
    tabs: layout.tabs.length,
    zoomed: tab?.zoomedId,
    panes: treePanes(layout, tree.rect, input.dividing)[
      placeOfTab(layout, layout.activeId)
    ]!.panes,
    cell,
  };
}

/** The box a region is mounted in; none yet for one just arrived. */
function regionElement(
  kind: "page" | "tree",
  key: string,
): HTMLElement | undefined {
  return [
    ...document.querySelectorAll<HTMLElement>(`.region[data-region='${kind}']`),
  ].find((one) => keyOfRegion(one) === key);
}

function elementsOf(
  tree: WorkspaceTree,
  layout: WorkspaceLayout,
  treeElement: HTMLElement,
  paneId: PaneId,
): PaneElements {
  const find = (selector: string) =>
    [...treeElement.querySelectorAll<HTMLElement>(selector)].find(
      (one) => one.dataset["pane"] === paneId,
    );
  const node = paneShown(layout, paneId);
  let page: HTMLElement | undefined = find(".pane-placeholder");
  if (
    node !== undefined &&
    !drawnElsewhere(layout).has(paneId) &&
    // A browser pane's page does not travel (`docs/pane-motion.md`).
    pageOf(tree, node.pageId).content.kind !== "browser"
  ) {
    page = regionElement("page", regionKey(pageRegion(tree, node)));
  }
  return { page, edge: find(".pane-edge"), handle: find(".pane-handle") };
}

const px = (n: number) => `${String(Math.round(n * 100) / 100)}px`;

interface Inset {
  /** Top, right, bottom, left, in pixels. */
  readonly sides: readonly [number, number, number, number];
  readonly round: string;
}

/** `clip-path: inset(...)` with nothing cut. */
const uncut = (round: string): Inset => ({ sides: [0, 0, 0, 0], round });

/** A clip on its way, in pixels. */
interface Clip {
  readonly element: HTMLElement;
  readonly from: Inset;
  readonly to: Inset;
}

/**
 * Moves everything a transition moves, by one clock: once a frame, one
 * eased progress is worked out and every animation and every clip is put
 * there. The animations are paused, and never run by themselves: one that
 * did would go on while the document's frames are late (the compositor's
 * clock), and the clips, which only a frame can write, would not, so two
 * panes with a shared edge would be drawn over each other. A late frame
 * moves nothing, and the next one moves it all.
 *
 * It starts at the first frame drawn, not at the commit: what a split makes
 * is not taken out of the motion.
 *
 * A clip is written to the element's style, never animated beside a transform
 * or an opacity (`docs/pane-motion.md`, "What is not transform and opacity").
 * The clip moves nothing that is laid out.
 */
export function runTogether(
  transition: Transition<PaneId>,
  animations: readonly Animation[],
  clips: readonly Clip[],
  over: () => void,
): Omit<Running, "transition"> {
  const { ms } = transition;
  let elapsed = 0;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const one of animations) one.cancel();
    for (const { element } of clips) element.style.clipPath = "";
    over();
  };
  const put = () => {
    const progress = POINT_TO_POINT(elapsed / ms);
    for (const one of animations) one.currentTime = progress * ms;
    for (const { element, from, to } of clips) {
      const sides = from.sides.map((side, index) =>
        px(side + (to.sides[index]! - side) * progress),
      );
      element.style.clipPath = `inset(${sides.join(" ")} round ${to.round})`;
    }
  };
  let start: number | undefined;
  const frame = (now: number) => {
    if (stopped) return;
    start ??= now;
    elapsed = Math.min(ms, now - start);
    if (elapsed >= ms) {
      stop();
      return;
    }
    put();
    requestAnimationFrame(frame);
  };
  for (const one of animations) one.pause();
  put();
  requestAnimationFrame(frame);
  return { elapsed: () => elapsed, stop };
}

const FADE_IN = [{ opacity: 0 }, { opacity: 1 }];

function draw(
  transition: Transition<PaneId>,
  elements: (paneId: PaneId) => PaneElements,
  ghosts: HTMLElement,
): Running {
  const animations: Animation[] = [];
  const clipped: Clip[] = [];
  const made: HTMLElement[] = [];
  // The clip is not given to the animation: see `runTogether`.
  const play = (
    element: HTMLElement,
    frames: Keyframe[],
    clip?: Omit<Clip, "element">,
  ) => {
    // Linear: the curve is in where `runTogether` puts it.
    animations.push(
      element.animate(frames, { duration: transition.ms, easing: "linear" }),
    );
    if (clip !== undefined) clipped.push({ element, ...clip });
  };
  const ghost = (rect: Edges) => {
    const element = document.createElement("div");
    element.className = "pane-ghost";
    element.style.left = px(rect.left);
    element.style.top = px(rect.top);
    element.style.width = px(rect.right - rect.left);
    element.style.height = px(rect.bottom - rect.top);
    ghosts.append(element);
    made.push(element);
    return element;
  };
  const radius = (element: HTMLElement) =>
    getComputedStyle(element).borderTopLeftRadius || "0px";
  const moved = (from: DrawnPlace, to: DrawnPlace) =>
    `translate(${px(from.x - to.x)}, ${px(from.y - to.y)})`;
  const keeps = [...transition.tracks.values()].filter(
    (one) => one.role === "keep",
  );

  for (const track of transition.tracks.values()) {
    const { from, to } = track;
    if (track.role === "gone") {
      // Its card's ground, where it was; under a zoom it recedes and fades.
      const element = ghost(from.rect);
      play(element, [
        { transform: "none", opacity: from.opacity },
        { transform: moved(to, from), opacity: to.opacity },
      ]);
      continue;
    }
    const { page, edge, handle } = elements(track.key);
    const width = to.rect.right - to.rect.left;
    const height = to.rect.bottom - to.rect.top;
    if (track.role === "keep") {
      const still =
        sameEdges(from.rect, to.rect) &&
        samePoint(from, to) &&
        from.opacity === to.opacity;
      if (still) continue;
      if (!liesWithin(from.rect, to.rect)) {
        // Where it was larger: its ground, under the edge that travels.
        const under = ghost(from.rect);
        const round = page === undefined ? "0px" : radius(page);
        play(under, [{ opacity: from.opacity }, { opacity: 1 }], {
          from: uncut(round),
          to: {
            sides: [
              Math.max(0, to.rect.top - from.rect.top),
              Math.max(0, from.rect.right - to.rect.right),
              Math.max(0, from.rect.bottom - to.rect.bottom),
              Math.max(0, to.rect.left - from.rect.left),
            ],
            round,
          },
        });
      }
      if (page !== undefined) {
        const round = radius(page);
        // The clip it was seen in, in its own box as the transform has it.
        const top = from.rect.top - from.y;
        const left = from.rect.left - from.x;
        const right = width - (from.rect.right - from.x);
        const bottom = height - (from.rect.bottom - from.y);
        play(
          page,
          [{ transform: moved(from, to), opacity: from.opacity }, IN_PLACE],
          {
            from: { sides: [top, right, bottom, left], round },
            to: uncut(round),
          },
        );
      }
      if (edge !== undefined) {
        // Its own box: laid in the tree's coordinates, which its resting
        // style says, so the start is said from there.
        const dx = edge.offsetLeft - to.rect.left;
        const dy = edge.offsetTop - to.rect.top;
        play(edge, [
          {
            left: px(from.rect.left + dx),
            top: px(from.rect.top + dy),
            width: px(from.rect.right - from.rect.left),
            height: px(from.rect.bottom - from.rect.top),
            opacity: from.opacity,
          },
          {
            left: px(to.rect.left + dx),
            top: px(to.rect.top + dy),
            width: px(width),
            height: px(height),
            opacity: 1,
          },
        ]);
      }
      if (handle !== undefined)
        play(handle, [
          {
            transform: `translate(${px(from.rect.right - to.rect.right)}, ${px(
              from.rect.top - to.rect.top,
            )})`,
            opacity: from.opacity,
          },
          IN_PLACE,
        ]);
      continue;
    }
    // New. Back from a zoom: from where it was sent, fading in.
    if (!samePoint(from, to) || from.opacity !== to.opacity) {
      for (const element of [page, edge, handle])
        if (element !== undefined)
          play(element, [
            { transform: moved(from, to), opacity: from.opacity },
            IN_PLACE,
          ]);
      continue;
    }
    const cut = uncoveredBy(
      to.rect,
      keeps.map((keep) => ({ from: keep.from.rect, to: keep.to.rect })),
      PANE_SEAM,
    );
    if (page !== undefined) {
      if (cut === undefined) play(page, FADE_IN);
      else {
        const { top, right, bottom, left } = cut;
        const round = radius(page);
        play(page, [], {
          from: { sides: [top, right, bottom, left], round },
          to: uncut(round),
        });
      }
    }
    if (edge !== undefined) {
      // Its ring is the page's: uncovered with it, never around what the
      // panes that leave still cover.
      const box = cut ?? { top: 0, right: 0, bottom: 0, left: 0 };
      play(edge, [
        {
          left: px(edge.offsetLeft + box.left),
          top: px(edge.offsetTop + box.top),
          width: px(Math.max(0, width - box.left - box.right)),
          height: px(Math.max(0, height - box.top - box.bottom)),
          opacity: 0,
        },
        {
          left: px(edge.offsetLeft),
          top: px(edge.offsetTop),
          width: px(width),
          height: px(height),
          opacity: 1,
        },
      ]);
    }
    if (handle !== undefined) play(handle, FADE_IN);
  }

  return {
    transition,
    // The ghosts go with it; an animation cancelled leaves the resting
    // style, which is the layout.
    ...runTogether(transition, animations, clipped, () => {
      for (const one of made) one.remove();
    }),
  };
}

/**
 * After each commit: every tree on screen, compared with what it showed
 * before, and moved there. `ghosts` is an empty element before every
 * region in the document, where the grounds of what was are drawn; `cell`
 * a terminal's (`terminalCell`).
 */
export function usePaneMotion(
  regions: readonly PlacedChild[],
  input: LayoutInput | undefined,
  ghosts: { readonly current: HTMLElement | null },
  cell: Size,
): void {
  const trees = useRef(new Map<string, GlidingTree>());
  useLayoutEffect(() => {
    const seen = new Set<string>();
    const layer = ghosts.current;
    for (const child of regions) {
      if (child.identity.kind !== "tree" || !child.visible) continue;
      const editorKey = child.identity.editorKey;
      const entry = input && mountedTree(input, editorKey);
      const layout = entry?.layout;
      if (entry === undefined || layout === undefined || input === undefined)
        continue;
      const key = regionKey(child.identity);
      seen.add(key);
      const after = sceneOf(layout, child, input, cell);
      const state = trees.current.get(key);
      const before = state?.scene;
      const change = changeBetween(before, after);
      const depths = depthsOf(layout);
      if (state === undefined || before === undefined) {
        trees.current.set(key, { scene: after, depths });
        continue;
      }
      const treeElement = regionElement("tree", key);
      // A glance: a page that arrives over a pane's page arrives inside
      // the card, which does not move.
      if (change.kind !== "at_once" && treeElement !== undefined)
        for (const paneId of glancesArrived(state.depths, depths)) {
          const page = elementsOf(entry, layout, treeElement, paneId).page;
          if (page !== undefined) arrive(page);
        }
      state.depths = depths;
      state.scene = after;
      if (change.kind === "same") continue;
      const now = performance.now();
      const repeated = goesOnStepping(
        change,
        before,
        after,
        now - (state.steppedAt ?? -Infinity),
      );
      if (repeated || (change.kind !== "at_once" && change.kind === "step"))
        state.steppedAt = now;
      const running = state.running;
      if (
        change.kind === "at_once" ||
        repeated ||
        input.dividing !== undefined ||
        layer === null ||
        treeElement === undefined ||
        typeof treeElement.animate !== "function" ||
        reducedMotion()
      ) {
        running?.stop();
        delete state.running;
        continue;
      }
      // What is seen: where the last frame of a motion still running drew
      // each pane.
      const shown = new Map<PaneId, DrawnPlace>();
      for (const [id, box] of before.panes) shown.set(id, restingPlace(box));
      const drawn = running?.elapsed();
      if (
        running !== undefined &&
        drawn !== undefined &&
        drawn < running.transition.ms
      )
        for (const [id, place] of running.transition.at(drawn, screenDensity()))
          if (running.transition.tracks.get(id)?.role !== "gone")
            shown.set(id, place);
      // A pane just dropped is seen where its drag was: it travels from
      // there (`paneDropOrigin.ts`). The others are as in any move.
      const dropped = takeDropOrigin(now);
      if (dropped !== undefined && after.panes.has(dropped.paneId))
        shown.set(dropped.paneId, {
          rect: dropped.rect,
          x: dropped.rect.left,
          y: dropped.rect.top,
          opacity: 1,
        });
      running?.stop();
      const transition = sceneTransition({
        change,
        shown,
        before,
        after,
        focused: focusedOf(layout),
      });
      state.running = draw(
        transition,
        (paneId) => elementsOf(entry, layout, treeElement, paneId),
        layer,
      );
    }
    for (const [key, state] of trees.current)
      if (!seen.has(key)) {
        state.running?.stop();
        trees.current.delete(key);
      }
  }, [regions, input, ghosts, cell]);
}

/** A tree as last rendered: its tab on screen of how many, and how much that tab's panes cover. */
interface LastTree extends Pick<PaneScene, "tabId" | "tabs"> {
  readonly depths: PaneDepths;
}

/**
 * Whether this render takes a glance away: a tree whose tab on screen is the
 * one it was shows, in a pane it had, the page that was under another. The
 * page that left is then kept for its leaving (`ShellDocument.tsx`). Read
 * during render: it holds the trees as last rendered.
 */
export function useGlanceLeft(input: LayoutInput | undefined): boolean {
  const last = useRef(new Map<string, LastTree>());
  const held = useRef<{ input: LayoutInput | undefined; left: boolean }>({
    input: undefined,
    left: false,
  });
  if (held.current.input === input) return held.current.left;
  let left = false;
  const next = new Map<WorkspaceId, LastTree>();
  for (const tree of input?.trees ?? []) {
    const layout = tree.layout;
    if (layout === undefined) continue;
    const now = {
      tabId: layout.activeId,
      tabs: layout.tabs.length,
      depths: depthsOf(layout),
    };
    next.set(tree.workspaceId, now);
    const was = last.current.get(tree.workspaceId);
    if (
      was !== undefined &&
      sameTab(was, now) &&
      glanceLeft(was.depths, now.depths)
    )
      left = true;
  }
  last.current = next;
  held.current = { input, left };
  return left;
}
