/**
 * The lines between the plan's nodes, and which of them are drawn out: those
 * in and out of the node pointed at or focused. What is pointed at is the
 * lines' own, so the pointer crossing the diagram draws them again and no
 * node, nor the popover open over them.
 */

import type { NodeText } from "../../model/plan";
import { memo, useImperativeHandle, useState, type Ref } from "react";
import { LingeringList } from "../motion";
import type { PlanGraph } from "./planGraph";

/** What a node tells the lines. */
export interface GraphLinesHandle {
  /** The node `ref` is pointed at or focused. */
  readonly light: (ref: NodeText) => void;
  /** It is no more. */
  readonly dim: (ref: NodeText) => void;
}

export const GraphLines = memo(function GraphLines({
  graph,
  ref,
}: {
  readonly graph: PlanGraph;
  readonly ref: Ref<GraphLinesHandle>;
}) {
  const [lit, setLit] = useState<NodeText | undefined>(undefined);
  useImperativeHandle(
    ref,
    () => ({
      light: setLit,
      dim: (node) => {
        setLit((now) => (now === node ? undefined : now));
      },
    }),
    [],
  );
  const linesKey = graph.edges.map((edge) => edge.path).join();
  // The lines are a drawing: when the plan changes, the old drawing fades
  // out as the new one fades in, on their HTML boxes (a line is never
  // transformed).
  return (
    <LingeringList over="--motion-slow">
      {[
        <div key={linesKey} className="orchestrator-graph-lines">
          <svg
            className="orchestrator-graph-edges"
            width={graph.width}
            height={graph.height}
            aria-hidden="true"
          >
            <defs>
              <marker
                id="orchestrator-graph-arrow"
                viewBox="0 0 8 8"
                refX="4"
                refY="4"
                markerWidth="7"
                markerHeight="7"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" />
              </marker>
            </defs>
            {graph.edges.map((edge) => (
              <path
                key={`${edge.from}>${edge.to}`}
                d={edge.path}
                markerEnd="url(#orchestrator-graph-arrow)"
                data-lit={
                  lit === undefined
                    ? undefined
                    : lit === edge.from || lit === edge.to
                      ? "true"
                      : "false"
                }
              />
            ))}
          </svg>
        </div>,
      ]}
    </LingeringList>
  );
});
