import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { NODE_HEIGHT, type GraphNode } from "./planGraph";

type RootTask = GraphNode & { readonly taskId: number };

type Drop = { readonly anchor: RootTask; readonly before: boolean };

interface Drag {
  readonly task: RootTask;
  readonly pointer: number;
  readonly startY: number;
  readonly offset: number;
  moved: boolean;
}

/** Only the task roots are drawn in priority order. */
export function useGraphPriorityDrag(
  nodes: readonly GraphNode[],
  canvas: RefObject<HTMLDivElement | null>,
  fit: number,
  move: (task: number, anchor: number, before: boolean) => void,
) {
  const roots = nodes.filter(
    (node): node is RootTask => node.layer === 0 && node.taskId !== undefined,
  );
  const drag = useRef<Drag | undefined>(undefined);
  const suppressClick = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<
    { readonly task: number; readonly drop?: Drop } | undefined
  >(undefined);

  function dropAt(active: Drag, clientY: number): Drop | undefined {
    const origin = canvas.current?.getBoundingClientRect().top;
    const source = roots.find((root) => root.taskId === active.task.taskId);
    if (origin === undefined || source === undefined) return undefined;
    const y = (clientY - origin) / fit - active.offset;
    const above = roots.find(
      (root) => root.y < source.y && y < root.y + NODE_HEIGHT / 2,
    );
    if (above !== undefined) return { anchor: above, before: true };
    const below = roots
      .filter((root) => root.y > source.y && y > root.y + NODE_HEIGHT / 2)
      .at(-1);
    return below === undefined ? undefined : { anchor: below, before: false };
  }

  function finish(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const active = drag.current;
    if (active?.pointer !== event.pointerId) return;
    drag.current = undefined;
    setPreview(undefined);
    if (!active.moved) return;
    suppressClick.current = active.task.taskId;
    const drop = commit ? dropAt(active, event.clientY) : undefined;
    if (drop !== undefined)
      move(active.task.taskId, drop.anchor.taskId, drop.before);
  }

  return {
    preview,
    canMove: (task: number) =>
      roots.length > 1 && roots.some((root) => root.taskId === task),
    forNode(task: number, toggle: () => void) {
      const at = roots.findIndex((root) => root.taskId === task);
      const root = roots.length > 1 ? roots[at] : undefined;
      if (root === undefined) return { onClick: toggle };
      return {
        "data-priority-drag": preview?.task === task ? "active" : "available",
        "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
        title: "上下にドラッグして優先度を変更 (Alt+↑ / Alt+↓)",
        onClick(event: React.MouseEvent<HTMLButtonElement>) {
          if (event.detail === 0 || suppressClick.current !== task) toggle();
          suppressClick.current = undefined;
        },
        onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
          if (
            !event.altKey ||
            (event.key !== "ArrowUp" && event.key !== "ArrowDown")
          )
            return;
          event.preventDefault();
          const before = event.key === "ArrowUp";
          const anchor = roots[at + (before ? -1 : 1)];
          if (anchor !== undefined) move(task, anchor.taskId, before);
        },
        onPointerDown(event: PointerEvent<HTMLButtonElement>) {
          const origin = canvas.current?.getBoundingClientRect().top;
          if (
            origin === undefined ||
            !event.isPrimary ||
            (event.pointerType === "touch" &&
              !(
                event.target instanceof Element &&
                event.target.closest(".orchestrator-priority-grip")
              )) ||
            event.button !== 0 ||
            // Ctrl-click on a Mac is the right-click: the menu, not a drag.
            event.ctrlKey ||
            (drag.current !== undefined &&
              roots.some(
                (candidate) => candidate.taskId === drag.current?.task.taskId,
              ))
          )
            return;
          suppressClick.current = undefined;
          drag.current = {
            task: root,
            pointer: event.pointerId,
            startY: event.clientY,
            offset: (event.clientY - origin) / fit - (root.y + NODE_HEIGHT / 2),
            moved: false,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        },
        onPointerMove(event: PointerEvent<HTMLButtonElement>) {
          const active = drag.current;
          if (active?.pointer !== event.pointerId) return;
          if (!active.moved && Math.abs(event.clientY - active.startY) < 5)
            return;
          active.moved = true;
          const drop = dropAt(active, event.clientY);
          setPreview(drop === undefined ? { task } : { task, drop });
        },
        onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
          finish(event, true);
        },
        onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => {
          finish(event, false);
        },
        onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>) => {
          finish(event, false);
        },
      };
    },
  };
}
