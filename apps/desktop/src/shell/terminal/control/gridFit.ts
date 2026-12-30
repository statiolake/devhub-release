/**
 * The size of the grid a view was told, in cells, and when to tell it again.
 *
 * A size counts as told only once it was sent: the host may change size before
 * the attach's answer, while there is no view to send to, and a size recorded
 * then would never be sent.
 */

import { type GridSize, sameGrid } from "../../../model/geometry";

export class GridFit<Size extends GridSize> {
  #told: GridSize = { cols: 0, rows: 0 };

  constructor(
    readonly measure: () => Size,
    /** Whether a resize can be taken: a view is attached and shown. */
    readonly ready: () => boolean,
    readonly resize: (size: GridSize) => void,
  ) {}

  /** The size an attach is made at, which tells the view it. */
  attaching(): Size {
    const size = this.measure();
    this.#told = size;
    return size;
  }

  /** Tell the view the size now, if it is another than the one it has. */
  fit(): void {
    if (!this.ready()) return;
    const { cols, rows } = this.measure();
    if (sameGrid({ cols, rows }, this.#told)) return;
    this.#told = { cols, rows };
    this.resize({ cols, rows });
  }
}
