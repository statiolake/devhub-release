/**
 * Panes move when their layout changes (`docs/pane-motion.md`;
 * `docs/design-language.md`, "Motion").
 *
 * The layout is final at the commit: every region, edge and handle is laid
 * at its resting rectangle, with the keys, before anything here runs. What
 * is drawn then starts from what was seen and ends on that layout, by the
 * planner's tracks (`grid/paneMotion.ts`, `grid/paneScene.ts`):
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
 * whole page travel. A browser pane's page is a guest laid by its slot's
 * measured place (`pageHost/webviewLayer.ts`), so its region is placed at
 * once and only its card's edge and handle travel.
 *
 * A drag, a held key, a window resize, another tab and Reduce Motion are
 * placed at once. Per frame only `transform`, `opacity` and `clip-path` are
 * written, but for a card's edge: an empty box laid over the gap, whose
 * ring cannot be clipped or scaled without changing its line, so its box is
 * what travels; nothing is laid out by it.
 */

import { useLayoutEffect, useRef } from "react";
import {
  leaves,
  pageOf,
  renderings,
  type WorkspaceLayout,
} from "../../model/layoutTree";
import {
  treePanes,
  type LayoutChild,
  type LayoutInput,
} from "../../model/windowLayout";
import {
  POINT_TO_POINT_CSS,
  reducedMotion,
  type Place,
  type Rect,
  type Track,
  type Transition,
} from "../grid/paneMotion";
import {
  STEP_REPEAT_MS,
  changeBetween,
  overlap,
  restingPlace,
  sceneTransition,
  uncoveredBy,
  within,
  glanceLeft,
  glancesArrived,
  type PaneScene,
  type PaneTops,
} from "../grid/paneScene";
import { arrive } from "../motion";
import { regionKey } from "./keyboard";
import { takeDropOrigin } from "./paneDropOrigin";

interface Running {
  readonly transition: Transition<string>;
  readonly animations: Animation[];
  readonly ghosts: HTMLElement[];
}

interface TreeState {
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
      : leaves({ tabs: [tab], active: 0 }).map((one) => [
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
  tree: LayoutChild,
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
  workspaceId: string,
  layout: WorkspaceLayout,
  treeElement: HTMLElement,
  pane: string,
): PaneElements {
  const find = (selector: string) =>
    [...treeElement.querySelectorAll<HTMLElement>(selector)].find(
      (one) => one.dataset["pane"] === pane,
    );
  const node = leaves(layout).find((one) => one.id === pane);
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
      page: pageOf(node),
    });
    page = [
      ...document.querySelectorAll<HTMLElement>(".region[data-region='page']"),
    ].find((one) => one.dataset["regionKey"] === key);
  }
  return { page, edge: find(".pane-edge"), handle: find(".pane-handle") };
}

const px = (n: number) => `${String(Math.round(n * 100) / 100)}px`;

function end(running: Running | undefined): void {
  if (running === undefined) return;
  for (const one of running.animations) one.cancel();
  for (const ghost of running.ghosts) ghost.remove();
}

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

/**
 * Clips `element` from one inset to another on `animation`'s clock and
 * curve, a frame at a time, and leaves it unclipped when the animation is
 * over or cancelled.
 *
 * Written to the element's style each frame, not animated: an animation
 * of `clip-path` beside one of transform or opacity stops DevHub's
 * Chromium (152) for good: the renderer's main thread never comes back,
 * seen on the first split (`docs/pane-motion.md`, "What is not transform
 * and opacity"). The clip moves nothing that is laid out.
 */
function clipWith(
  element: HTMLElement,
  animation: Animation,
  from: Inset,
  to: Inset,
): void {
  const frame = () => {
    const progress = animation.effect?.getComputedTiming().progress;
    if (
      progress === null ||
      progress === undefined ||
      animation.playState === "finished" ||
      animation.playState === "idle"
    ) {
      element.style.clipPath = "";
      return;
    }
    const sides = from.sides.map((side, index) =>
      px(side + (to.sides[index]! - side) * progress),
    );
    element.style.clipPath = `inset(${sides.join(" ")} round ${to.round})`;
    requestAnimationFrame(frame);
  };
  frame();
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
  const made: HTMLElement[] = [];
  const play = (
    element: HTMLElement,
    frames: Keyframe[],
    track: Track<string>,
  ) => {
    // The clip is not given to the animation: see `clipWith`.
    const clips = frames.map((frame) => frame["clipPath"]);
    const rest = frames.map((frame) => {
      const { clipPath: _clip, ...others } = frame;
      return others;
    });
    const animation = element.animate(rest, {
      duration: track.ms,
      easing: POINT_TO_POINT_CSS,
    });
    animations.push(animation);
    const [first, last] = [clips[0], clips.at(-1)];
    if (typeof first === "string" && typeof last === "string")
      clipWith(element, animation, insetOf(first), insetOf(last));
    return animation;
  };
  const ghost = (rect: Rect) => {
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
  const moved = (from: Place, to: Place) =>
    `translate(${px(from.x - to.x)}, ${px(from.y - to.y)})`;
  const keeps = [...transition.tracks.values()].filter(
    (one) => one.role === "keep",
  );

  for (const track of transition.tracks.values()) {
    const { from, to } = track;
    if (track.role === "gone") {
      // Its card's ground, where it was; under a zoom it recedes and fades.
      const element = ghost(from.rect);
      play(
        element,
        [
          { transform: "none", opacity: from.opacity },
          { transform: moved(to, from), opacity: to.opacity },
        ],
        track,
      );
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
      if (!within(from.rect, to.rect)) {
        // Where it was larger: its ground, under the edge that travels.
        const under = ghost(from.rect);
        const round = page === undefined ? "0px" : radius(page);
        play(
          under,
          [
            { clipPath: `inset(0px round ${round})`, opacity: from.opacity },
            {
              clipPath: `inset(${px(Math.max(0, to.rect.top - from.rect.top))} ${px(
                Math.max(0, from.rect.right - to.rect.right),
              )} ${px(Math.max(0, from.rect.bottom - to.rect.bottom))} ${px(
                Math.max(0, to.rect.left - from.rect.left),
              )} round ${round})`,
              opacity: 1,
            },
          ],
          track,
        );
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
          [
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
          ],
          track,
        );
      }
      if (edge !== undefined) {
        // Its own box: laid in the tree's coordinates, which its resting
        // style says, so the start is said from there.
        const dx = edge.offsetLeft - to.rect.left;
        const dy = edge.offsetTop - to.rect.top;
        play(
          edge,
          [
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
          ],
          track,
        );
      }
      if (handle !== undefined)
        play(
          handle,
          [
            {
              transform: `translate(${px(from.rect.right - to.rect.right)}, ${px(
                from.rect.top - to.rect.top,
              )})`,
              opacity: from.opacity,
            },
            { transform: "none", opacity: 1 },
          ],
          track,
        );
      continue;
    }
    // New. Back from a zoom: from where it was sent, fading in.
    if (from.x !== to.x || from.y !== to.y || from.opacity !== to.opacity) {
      for (const element of [page, edge, handle])
        if (element !== undefined)
          play(
            element,
            [
              { transform: moved(from, to), opacity: from.opacity },
              { transform: "none", opacity: 1 },
            ],
            track,
          );
      continue;
    }
    // Uncovered in place by the edge of the pane that was over its place.
    let cover: Track<string> | undefined;
    let most = 0;
    for (const keep of keeps) {
      const shared = overlap(keep.from.rect, to.rect);
      if (shared > most) {
        most = shared;
        cover = keep;
      }
    }
    const cut =
      cover === undefined
        ? undefined
        : uncoveredBy(to.rect, {
            from: cover.from.rect,
            to: cover.to.rect,
          });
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
        track,
      );
    }
    for (const element of [edge, handle])
      if (element !== undefined)
        play(element, [{ opacity: 0 }, { opacity: 1 }], track);
  }

  const running: Running = { transition, animations, ghosts: made };
  // The ghosts go with the last track; an animation ended leaves the
  // resting style, which is the layout.
  const last = animations.reduce<Animation | undefined>(
    (longest, one) =>
      longest === undefined ||
      Number(one.effect?.getTiming().duration ?? 0) >
        Number(longest.effect?.getTiming().duration ?? 0)
        ? one
        : longest,
    undefined,
  );
  if (last === undefined) for (const one of made) one.remove();
  else
    last.onfinish = () => {
      for (const one of made) one.remove();
    };
  return running;
}

/**
 * After each commit: every tree on screen, compared with what it showed
 * before, and moved there. `ghosts` is an empty element before every
 * region in the document, where the grounds of what was are drawn.
 */
export function usePaneMotion(
  regions: readonly LayoutChild[],
  input: LayoutInput | undefined,
  ghosts: { readonly current: HTMLElement | null },
): void {
  const trees = useRef(new Map<string, TreeState>());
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
        end(running);
        delete state.running;
        continue;
      }
      // What is seen: where a motion still running has each pane now.
      const shown = new Map<string, Place>();
      for (const [id, box] of before.panes) shown.set(id, restingPlace(box));
      if (running !== undefined && !running.transition.done(now))
        for (const [id, place] of running.transition.at(
          now,
          window.devicePixelRatio,
        ))
          if (running.transition.tracks.get(id)?.role !== "gone")
            shown.set(id, place);
      // A pane just dropped is seen where its ghost was: it travels from
      // there (`paneDropOrigin.ts`). The others are as in any move.
      const dropped = takeDropOrigin(now);
      if (dropped !== undefined && after.panes.has(dropped.pane))
        shown.set(dropped.pane, {
          rect: dropped.rect,
          x: dropped.rect.left,
          y: dropped.rect.top,
          opacity: 1,
        });
      end(running);
      const transition = sceneTransition({
        now,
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
        end(state.running);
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
