/**
 * A tree's seam between two panes (`PaneApp.tsx`): dragged, it shares the
 * two panes' room out between them; double-clicked, it evens the tab's
 * panes. The dragging is every divider's (`components/Divider.tsx`).
 */

import { placedAt } from "../../model/geometry";
import type { PixelSeam } from "../../model/layoutPlaces";
import { Divider } from "../components/Divider";

export function PaneSeam({
  seam,
  least,
  onPreview,
  onCommit,
  onCancel,
  onEqualize,
}: {
  readonly seam: PixelSeam;
  /** The least a pane keeps along the split, in pixels. */
  readonly least: number;
  /** The sizes of the split's children the pointer asks for, while it moves. */
  readonly onPreview: (sizes: readonly number[]) => void;
  /** Let go: the sizes last asked for. */
  readonly onCommit: (sizes: readonly number[]) => void;
  /** Given up after it moved. */
  readonly onCancel: () => void;
  readonly onEqualize: () => void;
}) {
  return (
    <Divider
      className="pane-border"
      axis={seam.axis}
      // The two panes it lies between are bound: the tie across the gap.
      data-bound={seam.bound === true ? "" : undefined}
      // The whole gap is the grab.
      style={placedAt(seam.line)}
      take={() => {
        const { sizes, index } = seam;
        const pair = sizes[index]! + sizes[index + 1]!;
        const floor = Math.min(pair / 2, least);
        // Kept here and not read from what is drawn: a document that was
        // busy hears the last move and the release one after the other, with
        // nothing drawn between them.
        let asked = sizes;
        return {
          to: (delta) => {
            const first = Math.min(
              pair - floor,
              Math.max(floor, sizes[index]! + delta),
            );
            asked = sizes.map((size, i) =>
              i === index ? first : i === index + 1 ? pair - first : size,
            );
            onPreview(asked);
          },
          end: (kept) => {
            if (kept) onCommit(asked);
            else onCancel();
          },
        };
      }}
      onDoubleClick={onEqualize}
    />
  );
}
