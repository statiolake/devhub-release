import { followDrag, useGiveUp } from "../window/pointerDrag";
import { ownPixels } from "../cssZoom";
import { withKeys } from "../../model/keyNotation";
import {
  placeCommandOf,
  placeKeys,
  placeShortcuts,
} from "../../editor/page/personKeymap";
import type { TaskId } from "../../model/orchestrationIds";
import type { BesideTask } from "../../model/priority";
import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { NODE_HEIGHT, type GraphNode } from "./planGraph";
import { byFinger } from "../coarsePointer";

type RootTask = GraphNode & { readonly taskId: TaskId };

/** Where a drag would go, and the card its line is drawn at. */
interface Drop {
  readonly anchor: RootTask;
  readonly place: BesideTask;
}

/** Only the task roots are drawn in priority order. */
export function useGraphPriorityDrag(
  nodes: readonly GraphNode[],
  canvas: RefObject<HTMLDivElement | null>,
  fit: number,
  move: (task: TaskId, place: BesideTask) => void,
) {
  const roots = nodes.filter(
    (node): node is RootTask => node.layer === 0 && node.taskId !== undefined,
  );
  /** The diagram as it is drawn now: a drag outlasts its drawing. */
  const now = useRef({ roots, fit });
  now.current = { roots, fit };
  const giveUp = useGiveUp();
  const [preview, setPreview] = useState<
    { readonly task: TaskId; readonly drop?: Drop } | undefined
  >(undefined);

  /** How far down the diagram the pointer is, in the diagram's own pixels. */
  function downTo(clientY: number): number | undefined {
    const element = canvas.current;
    if (element === null) return undefined;
    const from = element.getBoundingClientRect().top;
    return ownPixels(element, clientY - from) / now.current.fit;
  }

  /** Where `task`, held `offset` below its middle, would go let go at `clientY`. */
  function dropAt(
    task: TaskId,
    offset: number,
    clientY: number,
  ): Drop | undefined {
    const { roots } = now.current;
    const at = downTo(clientY);
    const source = roots.find((root) => root.taskId === task);
    if (at === undefined || source === undefined) return undefined;
    const y = at - offset;
    const above = roots.find(
      (root) => root.y < source.y && y < root.y + NODE_HEIGHT / 2,
    );
    if (above !== undefined)
      return { anchor: above, place: { before: above.taskId } };
    const below = roots
      .filter((root) => root.y > source.y && y > root.y + NODE_HEIGHT / 2)
      .at(-1);
    return below === undefined
      ? undefined
      : { anchor: below, place: { after: below.taskId } };
  }

  return {
    preview,
    canMove: (task: TaskId) =>
      roots.length > 1 && roots.some((root) => root.taskId === task),
    forNode(task: TaskId, toggle: () => void) {
      const at = roots.findIndex((root) => root.taskId === task);
      const root = roots.length > 1 ? roots[at] : undefined;
      if (root === undefined) return { onClick: toggle };
      const keys = (["up", "down"] as const).flatMap(
        (way) => placeKeys("move", way) ?? [],
      );
      return {
        "data-priority-drag": preview?.task === task ? "active" : "available",
        "aria-keyshortcuts": placeShortcuts("move", "up", "down"),
        title: withKeys("上下にドラッグして優先度を変更", keys.join(" / ")),
        onClick: toggle,
        onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
          const way = placeCommandOf("move", event.nativeEvent);
          if (way !== "up" && way !== "down") return;
          event.preventDefault();
          const beside = roots[at + (way === "up" ? -1 : 1)]?.taskId;
          if (beside !== undefined)
            move(task, way === "up" ? { before: beside } : { after: beside });
        },
        onPointerDown(event: PointerEvent<HTMLButtonElement>) {
          const pressed = downTo(event.clientY);
          if (
            pressed === undefined ||
            !event.isPrimary ||
            (byFinger(event) &&
              !(
                event.target instanceof Element &&
                event.target.closest(".orchestrator-priority-grip")
              )) ||
            event.button !== 0 ||
            // Ctrl-click on a Mac is the right-click: the menu, not a drag.
            event.ctrlKey ||
            giveUp.current !== undefined
          )
            return;
          const offset = pressed - (root.y + NODE_HEIGHT / 2);
          let at = event.clientY;
          giveUp.current = followDrag(event.nativeEvent, {
            on: event.currentTarget,
            moved: ({ clientY }) => {
              at = clientY;
              const drop = dropAt(task, offset, at);
              setPreview(drop === undefined ? { task } : { task, drop });
            },
            ended: (how, moved) => {
              giveUp.current = undefined;
              setPreview(undefined);
              if (!moved) return;
              const drop =
                how === "let-go" ? dropAt(task, offset, at) : undefined;
              if (drop !== undefined) move(task, drop.place);
            },
          });
        },
      };
    },
  };
}
