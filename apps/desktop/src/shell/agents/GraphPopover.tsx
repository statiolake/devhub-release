/**
 * The popover over the plan's diagram: where it goes, its focus, its scroll
 * and what closes it. What it holds is given to it (`TaskPopover.tsx`,
 * `GateDetails.tsx`).
 */

import { IconButton } from "../components/IconButton";
import { displayKeys, withKeys } from "../../model/keyNotation";
import { isNowhere } from "../window/focusAt";
import { onResize } from "../onResize";
import { ownBox } from "../cssZoom";
import { isAlone } from "../../model/keyPress";
import { escalationRef } from "../../model/raised";
import { placeCommandOf, placeKeys } from "../../editor/page/personKeymap";
import {
  type Corner,
  type Edges,
  type Size,
  type Point,
  boxesOverlap,
} from "../../model/geometry";
import {
  type GraphNode,
  NODE_HEIGHT,
  NODE_WIDTH,
  type PlanGraph,
} from "./planGraph";
import type { EscalationWire } from "../../ipc/orchestratorBoard";
import {
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { leavesBy } from "../components/shell/leavesBy";
import { BackButton } from "./BackButton";
import { shownBox } from "./revealNode";
import { holdsItsOwnWords } from "../typesText";
import { useOutsidePress } from "../window/outsidePress";
import { isImeComposing } from "../../model/ime";
import { scrollLine } from "../conversation/pageKeys";
import { raisesKeyboard } from "../window/keyboard";
import { Glyph } from "../components/sidebar/icons";
import { SVG_NS } from "../conversation/diagramSvg";
import { barsOf } from "../scrollRoom";

/** Each popover's scroll, by history entry and node (`GraphPopover`). */
const popoverScroll = new Map<string, number>();

const CLOSE_DETAILS = "詳細を閉じる";

/** A popover's width: wide enough to read a question's body, within the pane. */
const POPOVER_WIDTH = 600;

/** Between a node and its popover. */
const GAP = 10;

/**
 * Its least height: in an area lower than this it fills the area. Not so in
 * a narrow one: filling that would widen it by its margins alone, and take
 * the diagram away.
 */
const POPOVER_MIN_HEIGHT = 160;

/**
 * Where a node's popover goes: beside the node (right, left), else below or
 * above it, whichever hides the least of the diagram. It never covers the
 * node itself, and the other nodes and the lines drawn count against a place
 * in proportion to what they lose. Only when no place leaves the node clear
 * (a small pane) is it put over it, inside the view.
 */
function placeBeside(
  node: GraphNode,
  graph: PlanGraph,
  size: Size,
  view: Edges,
  scale = 1,
): Corner {
  const clampX = (x: number) =>
    Math.max(view.left, Math.min(x, view.right - size.width));
  const clampY = (y: number) =>
    Math.max(view.top, Math.min(y, view.bottom - size.height));
  // Everything here is in screen pixels: the diagram's are `scale` of theirs.
  const nodeW = NODE_WIDTH * scale;
  const nodeH = NODE_HEIGHT * scale;
  const nx = node.x * scale;
  const ny = node.y * scale;
  const candidates = [
    { left: nx + nodeW + GAP, top: ny },
    { left: nx - GAP - size.width, top: ny },
    { left: nx, top: ny + nodeH + GAP },
    { left: nx, top: ny - GAP - size.height },
  ].map((one) => ({ left: clampX(one.left), top: clampY(one.top) }));
  const hits = (one: Corner, x: number, y: number, w: number, h: number) =>
    boxesOverlap(
      { x: one.left, y: one.top, width: size.width, height: size.height },
      { x, y, width: w, height: h },
    );
  // Points along every line, as drawn: a line is in the way where one is.
  const points: Point[] = [];
  for (const edge of graph.edges) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", edge.path);
    if (typeof path.getTotalLength !== "function") continue;
    const length = path.getTotalLength();
    for (let at = 0; at <= length; at += 8) {
      const point = path.getPointAtLength(at);
      points.push({ x: point.x * scale, y: point.y * scale });
    }
  }
  let best: Corner | undefined;
  let bestScore = Infinity;
  for (const one of candidates) {
    if (hits(one, nx, ny, nodeW, nodeH)) continue;
    let score = 0;
    for (const other of graph.nodes) {
      if (other.ref === node.ref) continue;
      if (hits(one, other.x * scale, other.y * scale, nodeW, nodeH))
        score += 1000;
    }
    for (const point of points) {
      if (hits(one, point.x, point.y, 0, 0)) score += 1;
    }
    if (score < bestScore) {
      bestScore = score;
      best = one;
    }
  }
  return best ?? candidates[0]!;
}

/**
 * Whether the key is an arrow that scrolls what is read (`scrollLine`):
 * pressed in the popover's field with nothing written there, where it moves
 * no caret. The field has the keys from the start, and what was raised is read
 * above it. Its page keys are every message field's (`pageKeys.ts`).
 */
function scrolls(event: KeyboardEvent): boolean {
  if (
    (event.key !== "ArrowDown" && event.key !== "ArrowUp") ||
    event.defaultPrevented ||
    isImeComposing(event.nativeEvent) ||
    !isAlone(event) ||
    !(event.target instanceof HTMLTextAreaElement) ||
    event.target.value !== ""
  )
    return false;
  scrollLine(event.target, event.key === "ArrowUp");
  return true;
}

/**
 * The keys go into the popover: to the field, where what is typed next is
 * the answer or the instruction, and which while it is empty scrolls what is
 * read (`scrolls`). Where that would raise the on-screen keyboard over what
 * was opened to be read, and where there is no field, to the text raised,
 * else the first control.
 */
function enter(popover: HTMLElement): void {
  const field = popover.querySelector<HTMLElement>("textarea");
  (
    (field !== null && !raisesKeyboard(field) ? field : undefined) ??
    popover.querySelector<HTMLElement>(".orchestrator-popover-text") ??
    popover.querySelector<HTMLElement>("button, [tabindex]") ??
    popover
  ).focus({ preventScroll: true });
}

/**
 * A node's details over the diagram (a gate's, a task's, or the question a
 * node awaits): one at a time, anchored beside the node (`placeBeside`) and
 * scrolled inside when tall. Absolutely placed,
 * so nothing moves. Escape, a click outside or the node again closes it;
 * focus goes into it, and back to the node on Escape. What it shows changes
 * under the person (an answer's buttons go once it is given): the keys stay
 * with it, never on nothing, where Escape would close nothing.
 */
export function GraphPopover({
  node,
  question,
  graph,
  fit,
  entry,
  back,
  onClose,
  children,
}: {
  readonly node: GraphNode;
  readonly question: EscalationWire | undefined;
  /** The diagram: what the popover is placed clear of. */
  readonly graph: PlanGraph;
  /** The diagram's scale on screen (1 but on a touch device). */
  readonly fit: number;
  /** Where the popover was moved from, when it was: its Back. */
  readonly back?: {
    readonly to: GraphNode | undefined;
    readonly go: () => void;
  };
  /** The history entry it is open at: its scroll is put back per entry. */
  readonly entry: number | undefined;
  readonly onClose: (focusNode: boolean) => void;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Over every region drawn over the board: `--z-pane-popover` in the one
  // stacking order, since no pane's region isolates its content; under the
  // status bar and the Sidebar, which are layers over every pane.
  // Its scroll — the popover is the one thing in it that scrolls — as the
  // entry left it: Back and Forward put it back.
  useLayoutEffect(() => {
    const scroller = box.current;
    if (!scroller || entry === undefined) return undefined;
    const key = `${String(entry)} ${node.ref}`;
    const saved = popoverScroll.get(key);
    if (saved !== undefined) scroller.scrollTop = saved;
    const onScroll = () => {
      popoverScroll.set(key, scroller.scrollTop);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [entry, node.ref]);
  /** Placed once: from then on a pane with no size is a page away. */
  const placed = useRef(false);
  /** Focus goes in once, when it opens: a later re-place must not take it. */
  const focused = useRef(false);
  /** Whether the keys are in it: what held them may go without a word. */
  const held = useRef(false);
  useLayoutEffect(() => {
    if (
      held.current &&
      isNowhere(document.activeElement) &&
      box.current !== null
    )
      enter(box.current);
  });
  const [place, setPlace] = useState<
    Corner & {
      readonly width: number;
      readonly maxHeight: number;
      readonly height: number | undefined;
      /** The area is lower than its least height: it fills the area. */
      readonly full: boolean;
      /** It leaves no diagram beside it to press, which closes it elsewhere. */
      readonly covers: boolean;
    }
  >({
    left: node.x + NODE_WIDTH + GAP,
    top: node.y,
    width: POPOVER_WIDTH,
    maxHeight: 440,
    height: undefined,
    full: false,
    covers: false,
  });
  useLayoutEffect(() => {
    const element = box.current;
    const pane = element?.closest<HTMLElement>(".orchestrator-graph");
    // The diagram's own box, by its name: what holds the popover while it
    // leaves lays nothing out, and has no place to measure from.
    const canvas = element?.closest<HTMLElement>(".orchestrator-graph-canvas");
    if (!element || !pane || !canvas) return undefined;
    // Only the first placement takes focus. A board update that moves the
    // node or widens the canvas places it again: that must not pull focus
    // from the answer being typed (to the body or a pill, which a space presses).
    const takeFocus = (focus: boolean) => {
      if (!focus || focused.current) return;
      focused.current = true;
      enter(element);
    };
    const lay = (focus: boolean) => {
      // What the pane shows, in the diagram's own coordinates.
      const shown = ownBox(pane);
      // A pane not laid out (its page hidden, or not yet sized) shows nothing to
      // place by: measured now the popover would be a sliver, kept after the
      // page comes back. The pane's resize places it again.
      if (placed.current && (shown.width <= 16 || shown.height <= 16)) return;
      placed.current = true;
      const origin = ownBox(canvas);
      // The popover goes below the pane's handle's line, which holds the inset
      // over it (`--handle-line`, the diagram's scroll padding).
      const foot =
        shownBox(pane).top +
        (Number.parseFloat(getComputedStyle(pane).scrollPaddingTop) || 0);
      // The area left to it, edge to edge: what the pane shows under that
      // line, without its scrollbar.
      const gutter = barsOf(pane);
      const area = {
        left: shown.left - origin.left,
        right: shown.right - origin.left - gutter.x,
        top: foot - origin.top,
        bottom: shown.bottom - origin.top - gutter.y,
      };
      const z = fit;
      const view = {
        left: area.left + 8,
        right: area.right - 8,
        top: area.top,
        bottom: area.bottom - 8,
      };
      // Lower than its least height: it fills the area instead, a panel of
      // its own that scrolls inside.
      if (view.bottom - view.top < POPOVER_MIN_HEIGHT) {
        const width = Math.max(0, area.right - area.left);
        const maxHeight = Math.max(0, area.bottom - area.top);
        setPlace({
          left: area.left / z,
          top: area.top / z,
          width,
          maxHeight,
          height: maxHeight,
          full: true,
          covers: true,
        });
        takeFocus(focus);
        return;
      }
      const width = Math.min(POPOVER_WIDTH, view.right - view.left);
      const maxHeight = view.bottom - view.top;
      // Measured at the size it is about to take, so its foot stays shown.
      element.style.width = `${width}px`;
      element.style.maxHeight = `${maxHeight}px`;
      element.style.height = "";
      const height = Math.min(element.offsetHeight, maxHeight);
      const { left, top } = placeBeside(
        node,
        graph,
        { width, height },
        view,
        z,
      );
      // On screen the diagram is `z` of its size: the popover is laid in
      // screen pixels and set back by the scale, as its own is (below).
      const next = {
        left: left / z,
        top: top / z,
        width,
        maxHeight,
        height: undefined,
        full: false,
        covers: width >= view.right - view.left && height >= maxHeight,
      };
      // The same place again says nothing: no drawing for it.
      setPlace((now) =>
        now.left === next.left &&
        now.top === next.top &&
        now.width === next.width &&
        now.maxHeight === next.maxHeight &&
        now.covers === next.covers &&
        !now.full
          ? now
          : next,
      );
      takeFocus(focus);
    };
    lay(true);
    // The pane gone and come back (another page, the window resized): the
    // popover is placed in what the pane shows now.
    // So is what it holds growing after it opened (a question's text drawn,
    // a picture loaded, the composer taking lines): placed by the height it
    // had, it would run past the pane's foot, where nothing scrolls to it.
    return onResize([pane, element], () => {
      lay(false);
    });
  }, [node, graph, fit]);
  useOutsidePress(
    true,
    () => {
      onClose(false);
    },
    [box],
    // A node's own click decides: its own closes it, another's moves it
    // there.
    (pressed) => pressed.closest("[data-ref]") !== null,
  );
  return (
    <div
      ref={box}
      className="mac-float orchestrator-graph-popover"
      data-shape="panel"
      role="dialog"
      tabIndex={-1}
      aria-label={
        question === undefined
          ? `${node.label} ${node.title}`
          : `${node.label} ${node.title} · ${escalationRef(question.id)} ${question.title}`
      }
      data-full={place.full || undefined}
      data-covers={place.covers || undefined}
      style={{
        left: place.left,
        top: place.top,
        width: place.width,
        maxHeight: place.maxHeight,
        height: place.height,
        ...(fit < 1
          ? { transform: `scale(${String(1 / fit)})`, transformOrigin: "0 0" }
          : {}),
      }}
      onFocus={() => {
        held.current = true;
      }}
      onBlur={(event) => {
        if (event.relatedTarget !== null) held.current = false;
      }}
      onKeyDown={(event) => {
        // Words that would go with the popover (a password's) keep it.
        if (!holdsItsOwnWords(event.target as Element) && leavesBy(event))
          onClose(true);
        else if (
          back !== undefined &&
          placeCommandOf("popover", event.nativeEvent) === "back"
        ) {
          event.preventDefault();
          event.stopPropagation();
          back.go();
        } else if (scrolls(event)) {
          event.preventDefault();
        }
      }}
    >
      {back === undefined ? null : (
        <div className="orchestrator-popover-nav">
          <BackButton
            to={back.to?.label}
            keys={placeKeys("popover", "back")}
            onBack={back.go}
          />
        </div>
      )}
      {children}
      {/* Last, so that opening gives the keys to what it holds; the sheet
          stands it at the top corner. */}
      {place.covers ? (
        <IconButton
          small
          className="orchestrator-popover-close"
          label={CLOSE_DETAILS}
          tip={withKeys(CLOSE_DETAILS, displayKeys("⎋"))}
          onPress={() => {
            onClose(true);
          }}
        >
          <Glyph name="close" />
        </IconButton>
      ) : null}
    </div>
  );
}
