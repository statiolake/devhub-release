/**
 * The popover over the plan's diagram: where it goes, its focus, its scroll
 * and what closes it. What it holds is given to it (`TaskPopover.tsx`,
 * `GateDetails.tsx`).
 */

import { escalationRef } from "../../model/raised";
import { placeCommandOf, placeKeys } from "../../editor/page/personKeymap";
import type { Edges } from "../../model/geometry";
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
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { leavesBy } from "../components/shell/leavesBy";
import { BackButton } from "./BackButton";
import { barFoot } from "./revealNode";
import { withinLightbox } from "../conversation/Lightbox";
import { historyDirectionOfButton } from "../historyButtons";
import { isImeComposing } from "../../model/ime";
import { raisesKeyboard } from "../window/keyboard";
import { Glyph } from "../components/sidebar/icons";

/** Each popover's scroll, by history entry and node (`GraphPopover`). */
const popoverScroll = new Map<string, number>();

/** A popover's width: wide enough to read a question's body, within the pane. */
const POPOVER_WIDTH = 600;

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
  size: { readonly width: number; readonly height: number },
  view: Edges,
  scale = 1,
): { readonly left: number; readonly top: number } {
  const GAP = 10;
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
  const hits = (
    one: { readonly left: number; readonly top: number },
    x: number,
    y: number,
    w: number,
    h: number,
  ) =>
    one.left < x + w &&
    one.left + size.width > x &&
    one.top < y + h &&
    one.top + size.height > y;
  // Points along every line, as drawn: a line is in the way where one is.
  const points: { x: number; y: number }[] = [];
  for (const edge of graph.edges) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", edge.path);
    if (typeof path.getTotalLength !== "function") continue;
    const length = path.getTotalLength();
    for (let at = 0; at <= length; at += 8) {
      const point = path.getPointAtLength(at);
      points.push({ x: point.x * scale, y: point.y * scale });
    }
  }
  let best: { left: number; top: number } | undefined;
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

/** How far each key scrolls: a line or so, and most of what is shown. */
const SCROLLS: Readonly<Record<string, (shown: number) => number>> = {
  ArrowDown: () => 40,
  ArrowUp: () => -40,
  PageDown: (shown) => shown * 0.85,
  PageUp: (shown) => shown * -0.85,
};

/**
 * Whether the key scrolled `box`: pressed in its field with nothing written
 * there, where it moves no caret. The field has the keys from the start, and
 * what was raised is read above it.
 */
function scrolls(event: KeyboardEvent, box: HTMLElement): boolean {
  const by = SCROLLS[event.key];
  if (
    by === undefined ||
    event.defaultPrevented ||
    isImeComposing(event.nativeEvent) ||
    event.shiftKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    !(event.target instanceof HTMLTextAreaElement) ||
    event.target.value !== ""
  )
    return false;
  box.scrollTop += by(box.clientHeight);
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
      document.activeElement === document.body &&
      box.current !== null
    )
      enter(box.current);
  });
  const [place, setPlace] = useState<{
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly maxHeight: number;
    readonly height: number | undefined;
    /** The area is lower than its least height: it fills the area. */
    readonly full: boolean;
    /** It leaves no diagram beside it to press, which closes it elsewhere. */
    readonly covers: boolean;
  }>({
    left: node.x + NODE_WIDTH + 10,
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
      const shown = pane.getBoundingClientRect();
      // A pane not laid out (its page hidden, or not yet sized) shows nothing to
      // place by: measured now the popover would be a sliver, kept after the
      // page comes back. The pane's resize places it again.
      if (placed.current && (shown.width <= 16 || shown.height <= 16)) return;
      placed.current = true;
      const origin = canvas.getBoundingClientRect();
      // What the counts bar covers is not shown: the popover goes below it.
      const foot = barFoot(pane);
      // The area left to it, edge to edge: what the pane shows under the bar,
      // without its scrollbar.
      const gutter = {
        x: Math.max(0, pane.offsetWidth - pane.clientWidth),
        y: Math.max(0, pane.offsetHeight - pane.clientHeight),
      };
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
        top: area.top + 8,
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
    const watch = new ResizeObserver(() => {
      lay(false);
    });
    watch.observe(pane);
    watch.observe(element);
    return () => {
      watch.disconnect();
    };
  }, [node, graph, fit]);
  useEffect(() => {
    const away = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target === null || box.current?.contains(target)) return;
      // A press in a picture opened large is the lightbox's own.
      if (withinLightbox(target)) return;
      // The mouse's side buttons are Back and Forward, answered on their
      // release (`historyButtons.ts`); Back closes the popover itself. A
      // press closing it first made one press two steps: the close, then
      // the Back from the diagram it left.
      if (historyDirectionOfButton(event.button) !== undefined) return;
      // A node's own click decides: its own closes it, another's moves it
      // there. A press closing it first would be a second word to the model
      // for one gesture, whose answer comes back after the click and
      // closes the popover the click opened.
      if (target instanceof Element && target.closest("[data-ref]") !== null)
        return;
      onClose(false);
    };
    document.addEventListener("mousedown", away);
    return () => {
      document.removeEventListener("mousedown", away);
    };
  }, [node.ref, onClose]);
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
        if (leavesBy(event)) onClose(true);
        else if (
          back !== undefined &&
          placeCommandOf("popover", event.nativeEvent) === "back"
        ) {
          event.preventDefault();
          event.stopPropagation();
          back.go();
        } else if (box.current !== null && scrolls(event, box.current)) {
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
        <button
          type="button"
          className="mac-icon-button orchestrator-popover-close"
          data-size="small"
          aria-label="詳細を閉じる"
          title="詳細を閉じる（Esc）"
          onClick={() => {
            onClose(true);
          }}
        >
          <Glyph name="close" />
        </button>
      ) : null}
    </div>
  );
}
