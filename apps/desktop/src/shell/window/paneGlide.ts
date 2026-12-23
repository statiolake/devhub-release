/**
 * Panes move when their layout changes (`docs/pane-motion.md`;
 * `docs/design-language.md`, "Motion").
 *
 * The layout is final at the commit: every region, edge and handle is laid
 * at its resting rectangle, with the keys, before anything here runs. What
 * is drawn then starts from what was seen and ends on that layout, by the
 * planner's tracks (`paneMotion.ts`, `paneScene.ts`):
 *
 * - a pane kept: its page travels with its corner (a transform) inside a
 *   clip that goes from the rectangle it was seen in to its own box; where
 *   it was larger, its ground stays under the edge that travels (a ghost
 *   card under every region), so what the edge leaves is uncovered by it;
 * - a pane that is new is uncovered in place by that edge, or comes back
 *   from where a zoom sent it;
 * - a pane that is gone is its card's ground where it was, covered by the
 *   panes that grow over it, or receding under a zoom.
 *
 * A page's content is laid out at its final size from the first frame and
 * is never scaled: a terminal's cells are not animated, the clip and the
 * whole page travel. A browser pane's page is a view laid at its slot's
 * measured place (`pageHost/browserPlaces.ts`), so its region is placed at
 * once and only its card's edge and handle travel.
 *
 * A drag, a held key, a window resize, another tab and Reduce Motion are
 * placed at once. Per frame only `transform`, `opacity` and `clip-path` are
 * written, but for a card's edge: an empty box laid over the gap, whose
 * ring cannot be clipped or scaled without changing its line, so its box is
 * what travels; nothing is laid out by it.
 */

import type { WorkspaceId } from "../../model/ids";
import { useLayoutEffect, useRef } from "react";
import { allPanes, type WorkspaceLayout } from "../../model/layoutShape";
import { pageHeld } from "../../model/pageKinds";
import { renderings } from "../../model/layoutRenderings";
import {
  regionKey,
  PANE_SEAM,
  treePanes,
  type PlacedChild,
  type LayoutInput,
} from "../../model/windowLayout";
import type { Edges } from "../../model/geometry";
import { POINT_TO_POINT, type DrawnPlace, type Transition } from "./paneMotion";
import { reducedMotion } from "../reducedMotion";
import {
  STEP_REPEAT_MS,
  changeBetween,
  restingPlace,
  sceneTransition,
  uncoveredBy,
  liesWithin,
  glanceLeft,
  glancesArrived,
  type PaneScene,
  type PaneTops,
} from "./paneScene";
import { arrive } from "../motion";
import { takeDropOrigin } from "./paneDropOrigin";

interface Running {
  readonly transition: Transition<string>;
  /** How far into it the last frame drawn is, in milliseconds. */
  readonly elapsed: () => number;
  /** Everything at rest, now. */
  readonly stop: () => void;
}

interface GlidingTree {
  scene: PaneScene;
  /** Each pane's page on top, and how many it covers. */
  tops: PaneTops;
  running?: Running;
  steppedAt?: number;
}

export function topsOf(layout: WorkspaceLayout): PaneTops {
  const tab = layout.tabs[layout.active];
  return new Map(
    tab === undefined
      ? []
      : allPanes({ tabs: [tab], active: 0 }).map((one) => [
          one.id,
          (one.under ?? []).map((ref) => ref.id),
        ]),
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
): PaneScene {
  const tab = layout.tabs[layout.active];
  return {
    body: tree.rect,
    tab: layout.active,
    tabs: layout.tabs.length,
    zoomed: tab?.zoomed,
    panes: treePanes(layout, tree.rect, input.dividing)[layout.active]!.panes,
  };
}

function elementsOf(
  workspaceId: WorkspaceId,
  layout: WorkspaceLayout,
  treeElement: HTMLElement,
  pane: string,
): PaneElements {
  const find = (selector: string) =>
    [...treeElement.querySelectorAll<HTMLElement>(selector)].find(
      (one) => one.dataset["pane"] === pane,
    );
  const node = allPanes(layout).find((one) => one.id === pane);
  let page: HTMLElement | undefined = find(".pane-placeholder");
  if (
    node !== undefined &&
    renderings(layout).get(pane)?.kind === "live" &&
    // A guest's place is measured off its slot: never moved by a transform.
    node.of !== "browser"
  ) {
    const key = regionKey({
      kind: "page",
      workspaceId,
      of: node.of,
      page: pageHeld(node),
      pane: node.id,
    });
    page = [
      ...document.querySelectorAll<HTMLElement>(".region[data-region='page']"),
    ].find((one) => one.dataset["regionKey"] === key);
  }
  return { page, edge: find(".pane-edge"), handle: find(".pane-handle") };
}

const px = (n: number) => `${String(Math.round(n * 100) / 100)}px`;

interface Inset {
  /** Top, right, bottom, left, in pixels. */
  readonly sides: readonly [number, number, number, number];
  readonly round: string;
}

/** An `inset()` this module wrote: one length or four, and its rounding. */
function insetOf(clip: string): Inset {
  const match = /^inset\(([^)]*?)(?: round ([^)]*))?\)$/u.exec(clip);
  if (match === null) throw new Error(`not an inset this draws: ${clip}`);
  const lengths = match[1]!
    .trim()
    .split(/\s+/u)
    .map((one) => Number.parseFloat(one));
  const [top = 0, right = top, bottom = top, left = right] = lengths;
  return { sides: [top, right, bottom, left], round: match[2] ?? "0px" };
}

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
 * A clip is written to the element's style, not animated: an animation of
 * `clip-path` beside one of transform or opacity stops DevHub's Chromium
 * (152) for good: the renderer's main thread never comes back, seen on the
 * first split (`docs/pane-motion.md`, "What is not transform and opacity").
 * The clip moves nothing that is laid out.
 */
export function runTogether(
  transition: Transition<string>,
  animations: readonly Animation[],
  clips: readonly Clip[],
  over: () => void,
): { readonly elapsed: () => number; readonly stop: () => void } {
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

/**
 * Draws one transition. `origin` is the tree region's corner: its edges and
 * handles are laid in its own coordinates.
 */
function draw(
  transition: Transition<string>,
  elements: (pane: string) => PaneElements,
  ghosts: HTMLElement,
): Running {
  const animations: Animation[] = [];
  const clipped: Clip[] = [];
  const made: HTMLElement[] = [];
  const play = (element: HTMLElement, frames: Keyframe[]) => {
    // The clip is not given to the animation: see `runTogether`.
    const clips = frames.map((frame) => frame["clipPath"]);
    const rest = frames.map((frame) => {
      const { clipPath: _clip, ...others } = frame;
      return others;
    });
    // Linear: the curve is in where `runTogether` puts it.
    animations.push(
      element.animate(rest, { duration: transition.ms, easing: "linear" }),
    );
    const [first, last] = [clips[0], clips.at(-1)];
    if (typeof first === "string" && typeof last === "string")
      clipped.push({ element, from: insetOf(first), to: insetOf(last) });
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
        from.rect.left === to.rect.left &&
        from.rect.top === to.rect.top &&
        from.rect.right === to.rect.right &&
        from.rect.bottom === to.rect.bottom &&
        from.x === to.x &&
        from.y === to.y &&
        from.opacity === to.opacity;
      if (still) continue;
      if (!liesWithin(from.rect, to.rect)) {
        // Where it was larger: its ground, under the edge that travels.
        const under = ghost(from.rect);
        const round = page === undefined ? "0px" : radius(page);
        play(under, [
          { clipPath: `inset(0px round ${round})`, opacity: from.opacity },
          {
            clipPath: `inset(${px(Math.max(0, to.rect.top - from.rect.top))} ${px(
              Math.max(0, from.rect.right - to.rect.right),
            )} ${px(Math.max(0, from.rect.bottom - to.rect.bottom))} ${px(
              Math.max(0, to.rect.left - from.rect.left),
            )} round ${round})`,
            opacity: 1,
          },
        ]);
      }
      if (page !== undefined) {
        const round = radius(page);
        // The clip it was seen in, in its own box as the transform has it.
        const top = from.rect.top - from.y;
        const left = from.rect.left - from.x;
        const right = width - (from.rect.right - from.x);
        const bottom = height - (from.rect.bottom - from.y);
        play(page, [
          {
            transform: moved(from, to),
            clipPath: `inset(${px(top)} ${px(right)} ${px(bottom)} ${px(left)} round ${round})`,
            opacity: from.opacity,
          },
          {
            transform: "none",
            clipPath: `inset(0px round ${round})`,
            opacity: 1,
          },
        ]);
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
          { transform: "none", opacity: 1 },
        ]);
      continue;
    }
    // New. Back from a zoom: from where it was sent, fading in.
    if (from.x !== to.x || from.y !== to.y || from.opacity !== to.opacity) {
      for (const element of [page, edge, handle])
        if (element !== undefined)
          play(element, [
            { transform: moved(from, to), opacity: from.opacity },
            { transform: "none", opacity: 1 },
          ]);
      continue;
    }
    // Uncovered in place by the edges of the panes that were over its place.
    const cut = uncoveredBy(
      to.rect,
      keeps.map((keep) => ({ from: keep.from.rect, to: keep.to.rect })),
      PANE_SEAM,
    );
    if (page !== undefined) {
      const round = radius(page);
      play(
        page,
        cut === undefined
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              {
                clipPath: `inset(${px(cut.top)} ${px(cut.right)} ${px(cut.bottom)} ${px(cut.left)} round ${round})`,
              },
              { clipPath: `inset(0px round ${round})` },
            ],
      );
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
    if (handle !== undefined) play(handle, [{ opacity: 0 }, { opacity: 1 }]);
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
 * region in the document, where the grounds of what was are drawn.
 */
export function usePaneMotion(
  regions: readonly PlacedChild[],
  input: LayoutInput | undefined,
  ghosts: { readonly current: HTMLElement | null },
): void {
  const trees = useRef(new Map<string, GlidingTree>());
  useLayoutEffect(() => {
    const seen = new Set<string>();
    const layer = ghosts.current;
    for (const child of regions) {
      if (child.identity.kind !== "tree" || !child.visible) continue;
      const editorKey = child.identity.editorKey;
      const entry = input?.trees?.find((one) => one.editorKey === editorKey);
      const layout = entry?.layout;
      if (entry === undefined || layout === undefined || input === undefined)
        continue;
      const key = regionKey(child.identity);
      seen.add(key);
      const after = sceneOf(layout, child, input);
      const state = trees.current.get(key);
      const before = state?.scene;
      const change = changeBetween(before, after);
      const tops = topsOf(layout);
      if (state === undefined || before === undefined) {
        trees.current.set(key, { scene: after, tops });
        continue;
      }
      const treeElement = [
        ...document.querySelectorAll<HTMLElement>(
          ".region[data-region='tree']",
        ),
      ].find((one) => one.dataset["regionKey"] === key);
      // A glance: a page that arrives over a pane's page arrives inside
      // the card, which does not move.
      if (change !== "at once" && treeElement !== undefined)
        for (const pane of glancesArrived(state.tops, tops)) {
          const page = elementsOf(
            entry.workspaceId,
            layout,
            treeElement,
            pane,
          ).page;
          if (page !== undefined) arrive(page);
        }
      state.tops = tops;
      state.scene = after;
      if (change === "same") continue;
      const now = performance.now();
      const repeated =
        change !== "at once" &&
        change.kind === "step" &&
        state.steppedAt !== undefined &&
        now - state.steppedAt < STEP_REPEAT_MS;
      if (change !== "at once" && change.kind === "step") state.steppedAt = now;
      const running = state.running;
      if (
        change === "at once" ||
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
      const shown = new Map<string, DrawnPlace>();
      for (const [id, box] of before.panes) shown.set(id, restingPlace(box));
      const drawn = running?.elapsed();
      if (
        running !== undefined &&
        drawn !== undefined &&
        drawn < running.transition.ms
      )
        for (const [id, place] of running.transition.at(
          drawn,
          window.devicePixelRatio,
        ))
          if (running.transition.tracks.get(id)?.role !== "gone")
            shown.set(id, place);
      // A pane just dropped is seen where its drag was: it travels from
      // there (`paneDropOrigin.ts`). The others are as in any move.
      const dropped = takeDropOrigin(now);
      if (dropped !== undefined && after.panes.has(dropped.pane))
        shown.set(dropped.pane, {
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
        focused: layout.tabs[layout.active]?.focused,
      });
      state.running = draw(
        transition,
        (pane) => elementsOf(entry.workspaceId, layout, treeElement, pane),
        layer,
      );
    }
    for (const [key, state] of trees.current)
      if (!seen.has(key)) {
        state.running?.stop();
        trees.current.delete(key);
      }
  }, [regions, input, ghosts]);
}

/**
 * Whether this render takes a glance away: a tree whose tab on screen is the
 * one it was shows, in a pane it had, the page that was under another. The
 * page that left is then kept for its leaving (`ShellDocument.tsx`). Read
 * during render: it holds the trees as last rendered.
 */
export function useGlanceLeft(input: LayoutInput | undefined): boolean {
  const last = useRef(
    new Map<string, { tab: number; tabs: number; tops: PaneTops }>(),
  );
  const held = useRef<{ input: LayoutInput | undefined; left: boolean }>({
    input: undefined,
    left: false,
  });
  if (held.current.input === input) return held.current.left;
  let left = false;
  const next = new Map<string, { tab: number; tabs: number; tops: PaneTops }>();
  for (const tree of input?.trees ?? []) {
    const layout = tree.layout;
    if (layout === undefined) continue;
    const now = {
      tab: layout.active,
      tabs: layout.tabs.length,
      tops: topsOf(layout),
    };
    next.set(tree.workspaceId, now);
    const was = last.current.get(tree.workspaceId);
    if (
      was !== undefined &&
      was.tab === now.tab &&
      was.tabs === now.tabs &&
      glanceLeft(was.tops, now.tops)
    )
      left = true;
  }
  last.current = next;
  held.current = { input, left };
  return left;
}
