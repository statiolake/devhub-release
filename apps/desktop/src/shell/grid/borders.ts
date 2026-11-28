/**
 * The lines between tmux's panes, and a grid row's ground continued past
 * its cells: where the cells are a terminal's compromise, drawn as what
 * they mean — a hairline between two panes' grounds instead of a border
 * character. Pure, so tested without a canvas; `painter.ts` and the
 * terminal surface draw them.
 */

/**
 * A line between regions that meet across a gap of cells (tmux's border
 * cells): down the middle of a gap
 * column or across the middle of a gap row. In cells: `x`/`y` where it
 * starts (on the gap cell's middle line), `length` how far it runs; halves
 * are cells too.
 */
export interface BorderLine {
  readonly vertical: boolean;
  readonly x: number;
  readonly y: number;
  readonly length: number;
}

/** A region of cells: a tmux pane. */
export interface CellRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The lines between regions laid out with one cell between neighbours: a
 * hairline down (or across) the middle of each gap cell, instead of a
 * character border. Traced cell by cell over the gaps, so lines meet: a gap
 * cell beside a region carries a line through it (down it beside one to its
 * left or right, across it beside one above or below), and every gap cell
 * reaches half a cell towards a neighbour whose line runs towards it —
 * where a line ends on another (a T) and where four regions meet (a +),
 * the lines join. A gap is any cell of the regions' extent (from 0, 0) no
 * region covers.
 */
export function borders(regions: readonly CellRect[]): BorderLine[] {
  if (regions.length < 2) return [];
  const cols = Math.max(...regions.map((p) => p.x + p.width));
  const rows = Math.max(...regions.map((p) => p.y + p.height));
  const covered = new Uint8Array(cols * rows);
  for (const p of regions)
    for (let y = Math.max(0, p.y); y < p.y + p.height; y++)
      covered.fill(1, y * cols + Math.max(0, p.x), y * cols + p.x + p.width);
  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < cols && y < rows;
  const isPane = (x: number, y: number) =>
    inside(x, y) && covered[y * cols + x] === 1;
  const isGap = (x: number, y: number) =>
    inside(x, y) && covered[y * cols + x] === 0;
  // A line down the cell (beside a region left or right), across it (above or below).
  const down = (x: number, y: number) =>
    isGap(x, y) && (isPane(x - 1, y) || isPane(x + 1, y));
  const across = (x: number, y: number) =>
    isGap(x, y) && (isPane(x, y - 1) || isPane(x, y + 1));
  // Each column's and row's covered half-cells, as runs to merge.
  const vertical = new Map<number, [number, number][]>();
  const horizontal = new Map<number, [number, number][]>();
  const add = (
    map: Map<number, [number, number][]>,
    at: number,
    from: number,
    to: number,
  ) => {
    const list = map.get(at) ?? [];
    list.push([from, to]);
    map.set(at, list);
  };
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!isGap(x, y)) continue;
      if (down(x, y)) add(vertical, x, y, y + 1);
      if (across(x, y)) add(horizontal, y, x, x + 1);
      if (down(x, y - 1)) add(vertical, x, y, y + 0.5);
      if (down(x, y + 1)) add(vertical, x, y + 0.5, y + 1);
      if (across(x - 1, y)) add(horizontal, y, x, x + 0.5);
      if (across(x + 1, y)) add(horizontal, y, x + 0.5, x + 1);
    }
  }
  const lines: BorderLine[] = [];
  const merge = (map: Map<number, [number, number][]>, isVertical: boolean) => {
    for (const [at, runs] of [...map].sort((a, b) => a[0] - b[0])) {
      runs.sort((a, b) => a[0] - b[0]);
      let [start, end] = runs[0];
      const flush = () =>
        lines.push(
          isVertical
            ? { vertical: true, x: at, y: start, length: end - start }
            : { vertical: false, x: start, y: at, length: end - start },
        );
      for (const [from, to] of runs.slice(1)) {
        if (from <= end) end = Math.max(end, to);
        else {
          flush();
          [start, end] = [from, to];
        }
      }
      flush();
    }
  };
  merge(vertical, true);
  merge(horizontal, false);
  return lines;
}

/** A rectangle of a row's bleed (`Bleed`) and the cell whose ground it is. */
export interface BleedRect {
  readonly col: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * A grid row's grounds continued past its cells (`painter.ts`, `Bleed`):
 * its first cell's to the left, its last cell's to the right; on the
 * grid's first row up and its last row down, each cell's own, the corners
 * the end cells'. In CSS pixels of the grid, the row at `row * ch`.
 */
export function rowBleed(
  width: number,
  height: number,
  row: number,
  cell: { readonly width: number; readonly height: number },
  bleed: {
    readonly l: number;
    readonly r: number;
    readonly t: number;
    readonly b: number;
  },
): BleedRect[] {
  const { width: cw, height: ch } = cell;
  const out: BleedRect[] = [];
  if (width <= 0) return out;
  const last = width - 1;
  const W = width * cw;
  const y = row * ch;
  if (bleed.l > 0) out.push({ col: 0, x: -bleed.l, y, w: bleed.l, h: ch });
  if (bleed.r > 0) out.push({ col: last, x: W, y, w: bleed.r, h: ch });
  const ends: [boolean, number, number][] = [
    [row === 0 && bleed.t > 0, -bleed.t, bleed.t],
    [row === height - 1 && bleed.b > 0, y + ch, bleed.b],
  ];
  for (const [on, yy, h] of ends) {
    if (!on) continue;
    if (bleed.l > 0) out.push({ col: 0, x: -bleed.l, y: yy, w: bleed.l, h });
    for (let col = 0; col <= last; col += 1)
      out.push({ col, x: col * cw, y: yy, w: cw, h });
    if (bleed.r > 0) out.push({ col: last, x: W, y: yy, w: bleed.r, h });
  }
  return out;
}
