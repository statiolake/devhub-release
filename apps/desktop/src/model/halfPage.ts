/** How many rows `CTRL-D` and `CTRL-U` go by where `rows` are shown: half of them, at least one. */
export const halfPage = (rows: number): number =>
  Math.max(1, Math.floor(rows / 2));
