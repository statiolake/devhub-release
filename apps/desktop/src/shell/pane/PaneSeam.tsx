/**
 * A tree's seam between two panes (`PaneApp.tsx`): dragged, it shares its
 * split out again; double-clicked, it evens the tab's panes.
 *
 * The press takes the pointer (`setPointerCapture`), so the drag follows it
 * wherever it goes, and while it lasts the browsers' pages take none of it
 * (`dragShield.ts`): a page under the pointer never hears the drag.
 */

import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { PixelSeam } from "../../model/layoutTree";
import {
  useDragShield,
  useOverDividerShield,
  type DragShield,
} from "../window/dragShield";

export function PaneSeam({
  seam,
  dragging,
  least,
  onPreview,
  onCommit,
  onCancel,
  onEqualize,
}: {
  readonly seam: PixelSeam;
  /** This seam's split is being shared out (its accent stays on). */
  readonly dragging: boolean;
  /** The least a pane keeps along the split, in pixels. */
  readonly least: number;
  /** The split's shares as the pointer has them, while it moves. */
  readonly onPreview: (shares: readonly number[]) => void;
  /** Let go where it moved to. */
  readonly onCommit: (shares: readonly number[]) => void;
  /** Let go without a move, or the drag ended another way. */
  readonly onCancel: () => void;
  readonly onEqualize: () => void;
}) {
  const [shield, setShield] = useState<DragShield>();
  const abandon = useRef<() => void>(() => undefined);
  const abandonDrag = useCallback(() => {
    abandon.current();
  }, []);
  useDragShield(shield, abandonDrag);
  const over = useOverDividerShield();

  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointer = event.pointerId;
    handle.setPointerCapture(pointer);
    const row = seam.axis === "row";
    setShield(row ? "pane-row" : "pane-column");
    const origin = handle.parentElement?.getBoundingClientRect();
    const begin =
      (row ? (origin?.left ?? 0) : (origin?.top ?? 0)) +
      (row ? seam.split.x : seam.split.y);
    const extent = row ? seam.split.width : seam.split.height;
    const before = seam.shares.slice(0, seam.index).reduce((a, b) => a + b, 0);
    const pair = seam.shares[seam.index]! + seam.shares[seam.index + 1]!;
    const floor = Math.min(pair / 2, least / extent);
    let shares = seam.shares;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      const at = ((row ? e.clientX : e.clientY) - begin) / extent - before;
      const first = Math.min(pair - floor, Math.max(floor, at));
      shares = seam.shares.map((share, i) =>
        i === seam.index ? first : i === seam.index + 1 ? pair - first : share,
      );
      onPreview(shares);
    };
    let ended = false;
    const end = (e: { readonly pointerId: number; readonly type: string }) => {
      if (e.pointerId !== pointer || ended) return;
      ended = true;
      abandon.current = () => undefined;
      setShield(undefined);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      handle.removeEventListener("lostpointercapture", end);
      if (handle.hasPointerCapture(pointer))
        handle.releasePointerCapture(pointer);
      if (shares === seam.shares || e.type !== "pointerup") onCancel();
      else onCommit(shares);
    };
    abandon.current = () => {
      end({ pointerId: pointer, type: "abandoned" });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
  };

  return (
    <div
      {...over}
      className="mac-sash pane-border"
      data-axis={seam.axis}
      data-dragging={dragging ? "" : undefined}
      // The two panes it lies between are bound: the tie across the gap.
      data-bound={seam.bound === true ? "" : undefined}
      // The whole gap is the grab.
      style={{
        left: seam.line.x,
        top: seam.line.y,
        width: seam.line.width,
        height: seam.line.height,
      }}
      onPointerDown={start}
      onDoubleClick={onEqualize}
    />
  );
}
