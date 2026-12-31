/**
 * The Sidebar's half of dragging a row: what one row has to be told, and what
 * the pane has to be told, while a drag is in progress.
 *
 * One hook for the whole tree rather than one per row: only one row can be
 * being dragged, and saying so in one place is what makes that true instead of
 * hoping every row lets go when another starts.
 *
 * The rule about where a row may go is not here (`reorder.ts` says where).
 * This turns a pointer into a question for it and its answer into attributes.
 *
 * # HTML drag, not pointer arithmetic
 *
 * The browser already knows which element is under the pointer, already draws
 * the thing being dragged, already scrolls a list when the pointer reaches its
 * edge, and already ends the gesture when the person lets go somewhere else or
 * presses Escape. Every one of those is something a pointer-event
 * implementation would have to write again and get subtly wrong, and all of it
 * works in the App Shell page because the Sidebar is ordinary DOM in an
 * ordinary renderer — the native views this window also holds are elsewhere in
 * the window and never under this list.
 */

import type { Gap } from "../../../model/workspaceOrder";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppSnapshotWire } from "../../../ipc/appShell";
import { carryPage, DRAGGED_PAGE_TYPE } from "../../pageDrops/registry";
import { useSidebarDispatch } from "../../sidebar/SidebarContext";
import {
  dropIntent,
  dropLane,
  edgeScroll,
  gapAtY,
  gapOver,
  type Row,
  sameRow,
  halfOf,
  type DragSource,
} from "./reorder";

export interface RowDragProps {
  readonly draggable: boolean;
  /** Which row this is, for the list's own area to find where it is drawn. */
  readonly "data-reorder-id": string;
  readonly "data-dragging"?: "true";
  /** Absent when nothing is being dragged: there is no range to be outside. */
  readonly "data-reorder-target"?: "true" | "false";
  readonly "data-drop-before"?: "true";
  readonly "data-drop-after"?: "true";
  readonly onDragStart: (event: React.DragEvent) => void;
  readonly onDragOver: (event: React.DragEvent) => void;
  readonly onDrop: (event: React.DragEvent) => void;
  readonly onDragEnd: () => void;
}

/**
 * What the list's own area wears: the space around and between the rows, which
 * is a place to drop too (`gapAtY`).
 */
export interface RegionDragProps {
  readonly onDragOverCapture: (event: React.DragEvent<HTMLElement>) => void;
  readonly onDragOver: (event: React.DragEvent<HTMLElement>) => void;
  readonly onDrop: (event: React.DragEvent<HTMLElement>) => void;
}

export interface Reorder {
  readonly active: boolean;
  readonly rowProps: (source: DragSource) => RowDragProps;
  readonly regionProps: RegionDragProps;
}

interface DragState {
  readonly source: DragSource;
  /** The gap the pointer is over, of those this row may use. */
  readonly gap: Gap<Row> | undefined;
}

const sameGap = (one: Gap<Row>, other: Gap<Row>): boolean =>
  one.kind === "end"
    ? other.kind === "end"
    : other.kind === "before" && sameRow(one.row, other.row);

/** No drag: no lane, the same empty one each time. */
const NO_LANE: readonly Row[] = [];

export function useReorder(snapshot: AppSnapshotWire): Reorder {
  const dispatch = useSidebarDispatch();
  const [drag, setDrag] = useState<DragState | undefined>(undefined);
  // What the handlers read when they run, not what the rows were drawn
  // with: so `rowProps` and `regionProps` change with the drag alone, and a
  // memoised row is not drawn again for each snapshot (`Sidebar.tsx`).
  const latest = useRef(snapshot);
  useLayoutEffect(() => {
    latest.current = snapshot;
  }, [snapshot]);

  const lane = useMemo(
    () => (drag ? dropLane(snapshot, drag.source) : NO_LANE),
    [drag, snapshot],
  );

  const hover = useCallback(
    (event: React.DragEvent, gap: Gap<Row>) => {
      if (!drag) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      if (drag.gap !== undefined && sameGap(drag.gap, gap)) return;
      setDrag({ ...drag, gap });
    },
    [drag],
  );

  const drop = useCallback(
    (event: React.DragEvent) => {
      if (!drag) return;
      event.preventDefault();
      setDrag(undefined);
      if (drag.gap === undefined) return;
      const intent = dropIntent(latest.current, drag.source, drag.gap);
      if (intent) dispatch(intent);
    },
    [dispatch, drag],
  );

  const rowProps = useCallback(
    (source: DragSource): RowDragProps => {
      const dragging = drag !== undefined && sameRow(drag.source, source);
      const inLane = lane.some((row) => sameRow(row, source));
      const gap = inLane ? drag?.gap : undefined;
      return {
        draggable: true,
        "data-reorder-id": source.id,
        ...(dragging ? { "data-dragging": "true" as const } : {}),
        ...(drag === undefined
          ? {}
          : {
              "data-reorder-target": inLane
                ? ("true" as const)
                : ("false" as const),
            }),
        ...(gap?.kind === "before" && sameRow(gap.row, source)
          ? { "data-drop-before": "true" as const }
          : {}),
        // The one gap no row can name: the end of the range. It is drawn on the
        // last row of the range instead, below it.
        ...(gap?.kind === "end" && sameRow(lane.at(-1)!, source)
          ? { "data-drop-after": "true" as const }
          : {}),
        onDragStart: (event) => {
          // An Agent row sits inside a workspace row, and both are draggable.
          // The innermost one is what the person took hold of.
          event.stopPropagation();
          // Firefox refuses to start a drag with nothing on the transfer, and
          // the payload is never read: what is moving is this state, because
          // an id crossing a string boundary and back is a second answer to a
          // question already answered.
          event.dataTransfer?.setData("text/plain", source.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          // An Agent's row is its page too, for a page that takes one
          // (`pageDrops/router.ts`).
          if (source.kind === "agent") {
            event.dataTransfer?.setData(DRAGGED_PAGE_TYPE, "");
            carryPage({
              by: "row",
              workspaceId: source.workspaceId,
              pageId: undefined,
              content: { kind: "agent", agentId: source.id },
            });
          }
          setDrag({ source, gap: undefined });
        },
        onDragOver: (event) => {
          const current = drag;
          if (!current) return;
          // A Workspace in the air over one of a Workspace's Agents is over
          // that Workspace: the Agent's row is inside it, and the Workspace's
          // own row — which this event reaches next — is the one that says
          // which gap that is.
          if (current.source.kind === "workspace" && source.kind === "agent") {
            return;
          }
          event.stopPropagation();
          const rows = dropLane(latest.current, current.source);
          const gap = gapOver(
            latest.current,
            current.source,
            rows,
            source,
            halfOf(event.currentTarget.getBoundingClientRect(), event.clientY),
          );
          if (gap === undefined) {
            // Not a place this row may land. No `preventDefault`, which is how
            // the browser is told this is not a drop target — the pointer says
            // so without anything here having to draw a refusal.
            if (current.gap !== undefined)
              setDrag({ ...current, gap: undefined });
            return;
          }
          hover(event, gap);
        },
        onDrop: (event) => {
          if (!drag) return;
          event.stopPropagation();
          drop(event);
        },
        onDragEnd: () => {
          carryPage(undefined);
          setDrag(undefined);
        },
      };
    },
    [drag, drop, hover, lane],
  );

  const regionProps = useMemo((): RegionDragProps => {
    const gapIn = (region: HTMLElement, clientY: number) => {
      const drawn = lane.flatMap((row) => {
        const element = region.querySelector<HTMLElement>(
          `[data-reorder-id="${CSS.escape(row.id)}"]`,
        );
        return element === null
          ? []
          : [{ row, rect: element.getBoundingClientRect() }];
      });
      return drawn.length === 0 ? undefined : gapAtY(drawn, clientY);
    };
    return {
      onDragOverCapture: (event) => {
        if (!drag) return;
        const region = event.currentTarget;
        const by = edgeScroll(region.getBoundingClientRect(), event.clientY);
        if (by !== 0) region.scrollTop += by;
      },
      onDragOver: (event) => {
        if (!drag) return;
        const gap = gapIn(event.currentTarget, event.clientY);
        if (gap !== undefined) hover(event, gap);
      },
      onDrop: drop,
    };
  }, [drag, drop, hover, lane]);

  return useMemo(
    () => ({ active: drag !== undefined, rowProps, regionProps }),
    [drag, rowProps, regionProps],
  );
}
