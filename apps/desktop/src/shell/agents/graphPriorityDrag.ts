import { followDrag, useGiveUp, takesHold } from "../window/pointerDrag";
import { ownPixels } from "../cssZoom";
import { withKeys } from "../../model/keyNotation";
import {
  placeCommandOf,
  placeKeys,
  placeShortcuts,
} from "../../editor/page/personKeymap";
import type { TaskId } from "../../model/ids";
import type { BesideTask } from "../../model/priority";
import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { NODE_HEIGHT, type GraphNode } from "./planGraph";
import { byFinger } from "../coarsePointer";

type RootTask = GraphNode & { readonly taskId: TaskId };

/** `anchor`: the card its line is drawn at. */
interface Drop {
  readonly anchor: RootTask;
  readonly place: BesideTask;
}

const middleOf = (root: RootTask): number => root.y + NODE_HEIGHT / 2;

/** Only the task roots are drawn in priority order. */
export function useGraphPriorityDrag(
  nodes: readonly GraphNode[],
  canvas: RefObject<HTMLDivElement | null>,
  fit: number,
  move: (taskId: TaskId, place: BesideTask) => void,
) {
  const roots = nodes.filter(
    (node): node is RootTask => node.layer === 0 && node.taskId !== undefined,
  );
  /** The diagram as it is drawn now: a drag outlasts its drawing. */
  const now = useRef({ roots, fit });
  now.current = { roots, fit };
  const giveUp = useGiveUp();
  const [preview, setPreview] = useState<
    { readonly taskId: TaskId; readonly drop?: Drop } | undefined
  >(undefined);

  /** In the diagram's own pixels. */
  function downTo(clientY: number): number | undefined {
    const element = canvas.current;
    if (element === null) return undefined;
    const from = element.getBoundingClientRect().top;
    return ownPixels(element, clientY - from) / now.current.fit;
  }

  /** Where `task`, held `offset` below its middle, would go let go at `clientY`. */
  function dropAt(
    taskId: TaskId,
    offset: number,
    clientY: number,
  ): Drop | undefined {
    const { roots } = now.current;
    const at = downTo(clientY);
    const source = roots.find((root) => root.taskId === taskId);
    if (at === undefined || source === undefined) return undefined;
    const y = at - offset;
    const above = roots.find((root) => root.y < source.y && y < middleOf(root));
    if (above !== undefined)
      return { anchor: above, place: { kind: "before", taskId: above.taskId } };
    const below = roots
      .filter((root) => root.y > source.y && y > middleOf(root))
      .at(-1);
    return below === undefined
      ? undefined
      : { anchor: below, place: { kind: "after", taskId: below.taskId } };
  }

  return {
    preview,
    canMove: (taskId: TaskId) =>
      roots.length > 1 && roots.some((root) => root.taskId === taskId),
    forNode(taskId: TaskId, toggle: () => void) {
      const at = roots.findIndex((root) => root.taskId === taskId);
      const root = roots.length > 1 ? roots[at] : undefined;
      if (root === undefined) return { onClick: toggle };
      const keys = (["up", "down"] as const).flatMap(
        (way) => placeKeys("move", way) ?? [],
      );
      return {
        "data-priority-drag":
          preview?.taskId === taskId ? "active" : "available",
        "aria-keyshortcuts": placeShortcuts("move", "up", "down"),
        title: withKeys("上下にドラッグして優先度を変更", keys.join(" / ")),
        onClick: toggle,
        onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
          const way = placeCommandOf("move", event.nativeEvent);
          if (way !== "up" && way !== "down") return;
          event.preventDefault();
          const beside = roots[at + (way === "up" ? -1 : 1)]?.taskId;
          if (beside !== undefined)
            move(taskId, {
              kind: way === "up" ? "before" : "after",
              taskId: beside,
            });
        },
        onPointerDown(event: PointerEvent<HTMLButtonElement>) {
          const pressed = downTo(event.clientY);
          if (
            pressed === undefined ||
            !takesHold(event) ||
            (byFinger(event) &&
              !(
                event.target instanceof Element &&
                event.target.closest(".orchestrator-priority-grip")
              )) ||
            giveUp.current !== undefined
          )
            return;
          const offset = pressed - middleOf(root);
          let at = event.clientY;
          giveUp.current = followDrag(event.nativeEvent, {
            on: event.currentTarget,
            moved: ({ clientY }) => {
              at = clientY;
              const drop = dropAt(taskId, offset, at);
              setPreview(drop === undefined ? { taskId } : { taskId, drop });
            },
            ended: (how, moved) => {
              giveUp.current = undefined;
              setPreview(undefined);
              if (!moved) return;
              const drop =
                how === "let-go" ? dropAt(taskId, offset, at) : undefined;
              if (drop !== undefined) move(taskId, drop.place);
            },
          });
        },
      };
    },
  };
}
