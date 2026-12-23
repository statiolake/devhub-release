import { useEffect, useState, type RefObject } from "react";
import { offscreen, type Offscreen, type EdgeSide } from "./offscreen";
import { barFoot, revealNode } from "./revealNode";

/**
 * The questions awaiting an answer that the diagram does not show: at each
 * edge, how many lie past it. Pressed, it goes to the nearest of them
 * (`revealNode`: the keys on it, the diagram glides to it, it beats once).
 */

const SIDES: readonly { readonly side: EdgeSide; readonly arrow: string }[] = [
  { side: "top", arrow: "↑" },
  { side: "left", arrow: "←" },
  { side: "right", arrow: "→" },
  { side: "bottom", arrow: "↓" },
];

const NONE: Offscreen = { counts: {}, nearest: {}, top: 0 };

function measure(pane: HTMLElement): Offscreen {
  const shown = pane.getBoundingClientRect();
  // A pane not laid out shows nothing to count by.
  if (shown.width === 0 || shown.height === 0) return NONE;
  const top = barFoot(pane);
  return {
    ...offscreen(
      {
        left: shown.left,
        top,
        right: shown.left + pane.clientWidth,
        bottom: shown.top + pane.clientHeight,
      },
      [
        ...pane.querySelectorAll<HTMLElement>(
          '.orchestrator-node[data-state="answer"]',
        ),
      ].map((node) => ({
        ref: node.dataset["ref"] ?? "",
        ...rectOf(node),
      })),
    ),
    // Where the top one goes: under the bar.
    top: top - shown.top + 8,
  };
}

function rectOf(node: HTMLElement) {
  const { left, top, right, bottom } = node.getBoundingClientRect();
  return { left, top, right, bottom };
}

export function OffscreenAnswers({
  graph,
  hidden,
}: {
  /** The diagram's scroll box. */
  readonly graph: RefObject<HTMLElement | null>;
  /** Another view lies over the diagram. */
  readonly hidden: boolean;
}) {
  const [found, setFound] = useState<Offscreen>(NONE);
  // After every draw: a board that moved its nodes is counted again.
  useEffect(() => {
    const pane = graph.current;
    if (!pane) return undefined;
    const read = () => {
      const next = measure(pane);
      setFound((was) =>
        JSON.stringify(was) === JSON.stringify(next) ? was : next,
      );
    };
    read();
    pane.addEventListener("scroll", read, { passive: true });
    // Absent only where there is no layout either (the test page).
    const watch =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(read);
    watch?.observe(pane);
    for (const child of pane.children) watch?.observe(child);
    return () => {
      pane.removeEventListener("scroll", read);
      watch?.disconnect();
    };
  });
  if (hidden) return null;
  return (
    <>
      {SIDES.map(({ side, arrow }) => {
        const count = found.counts[side];
        if (count === undefined) return null;
        return (
          <button
            key={side}
            type="button"
            className="orchestrator-offscreen"
            data-side={side}
            style={side === "top" ? { top: found.top } : undefined}
            onClick={() => {
              const pane = graph.current;
              const node = pane?.querySelector<HTMLElement>(
                `.orchestrator-node[data-ref="${found.nearest[side] ?? ""}"]`,
              );
              if (pane && node) revealNode(pane, node);
            }}
          >
            {arrow} さらに {count} 件が回答待ち
          </button>
        );
      })}
    </>
  );
}
