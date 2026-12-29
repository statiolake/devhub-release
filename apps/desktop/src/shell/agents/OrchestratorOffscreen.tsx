import { sameJson } from "../../model/jsonValue";
import { hasNoArea } from "../../model/geometry";
import { ownBox } from "../cssZoom";
import { onResize } from "../onResize";
import { useEffect, useState, type RefObject } from "react";
import type { Edges } from "../../model/geometry";
import { TASK_STATE_DISPLAY_WORDS } from "../../model/taskState";
import { offscreen, type Offscreen } from "./offscreen";
import { revealNode, shownBox } from "./revealNode";

/**
 * The questions awaiting an answer that the diagram does not show: at each
 * edge, how many lie past it. Pressed, it goes to the nearest of them
 * (`revealNode`: the keys on it, the diagram glides to it, it beats once).
 */

const SIDES: readonly { readonly side: keyof Edges; readonly arrow: string }[] =
  [
    { side: "top", arrow: "↑" },
    { side: "left", arrow: "←" },
    { side: "right", arrow: "→" },
    { side: "bottom", arrow: "↓" },
  ];

const NONE: Offscreen = { counts: {}, nearest: {} };

function measure(pane: HTMLElement): Offscreen {
  // A pane not laid out shows nothing to count by.
  if (hasNoArea(pane.getBoundingClientRect())) return NONE;
  const shown = shownBox(pane);
  return offscreen(
    shown,
    [
      ...pane.querySelectorAll<HTMLElement>(
        '.orchestrator-node[data-state="answer"]',
      ),
    ].map((node) => ({ ref: node.dataset["ref"] ?? "", ...ownBox(node) })),
  );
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
      setFound((was) => (sameJson(was, next) ? was : next));
    };
    read();
    pane.addEventListener("scroll", read, { passive: true });
    const unwatch = onResize([pane, ...pane.children], read);
    return () => {
      pane.removeEventListener("scroll", read);
      unwatch();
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
            onClick={() => {
              const pane = graph.current;
              const node = pane?.querySelector<HTMLElement>(
                `.orchestrator-node[data-ref="${found.nearest[side] ?? ""}"]`,
              );
              if (pane && node) revealNode(pane, node);
            }}
          >
            {arrow} さらに {count} 件が{TASK_STATE_DISPLAY_WORDS.answer}
          </button>
        );
      })}
    </>
  );
}
