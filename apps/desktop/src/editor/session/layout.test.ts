import { describe, expect, it } from "vitest";
import {
  borders,
  equalize,
  exchange,
  layoutRects,
  leaf,
  moveBorder,
  moveToEdge,
  neighbour,
  normalise,
  removeWindow,
  resize,
  rotate,
  splitWindow,
  windowsOf,
  type LayoutNode,
  type Rect,
} from "./layout";

/** A layout drawn as text: `1`, `row(1 2)`, `col(1 row(2 3))`, sizes left out. */
function shape(node: LayoutNode): string {
  if (node.kind === "window") return String(node.window);
  return `${node.kind === "row" ? "row" : "col"}(${node.children.map((c) => shape(c.node)).join(" ")})`;
}

function sizes(node: LayoutNode): unknown {
  return node.kind === "window"
    ? node.window
    : node.children.map((c) => [c.size, sizes(c.node)]);
}

const AREA: Rect = { x: 0, y: 0, width: 120, height: 60 };

describe("session layout: split and close", () => {
  it(":sp puts the new window above, :vs to the left; along the same axis it is a sibling, across it nests", () => {
    let l = leaf(1);
    l = splitWindow(l, 1, 2, "above");
    expect(shape(l)).toBe("col(2 1)");
    l = splitWindow(l, 1, 3, "below");
    expect(shape(l)).toBe("col(2 1 3)");
    l = splitWindow(l, 1, 4, "left");
    expect(shape(l)).toBe("col(2 row(4 1) 3)");
    l = splitWindow(l, 4, 5, "right");
    expect(shape(l)).toBe("col(2 row(4 5 1) 3)");
    expect(windowsOf(l)).toEqual([2, 4, 5, 1, 3]);
  });

  it("'equalalways': every window the same size after a split, counting the windows stacked along each axis", () => {
    let l = splitWindow(leaf(1), 1, 2, "below");
    l = splitWindow(l, 2, 3, "right");
    l = splitWindow(l, 3, 4, "below");
    // col(1 row(2 col(3 4))): the row stacks two windows, so it gets 2 of 3 rows
    expect(shape(l)).toBe("col(1 row(2 col(3 4)))");
    expect(sizes(l)).toEqual([
      [1, 1],
      [
        2,
        [
          [1, 2],
          [
            1,
            [
              [1, 3],
              [1, 4],
            ],
          ],
        ],
      ],
    ]);
    const r = layoutRects(l, AREA);
    expect(r.get(1)).toEqual({ x: 0, y: 0, width: 120, height: 20 });
    expect(r.get(2)).toEqual({ x: 0, y: 20, width: 60, height: 40 });
    expect(r.get(3)).toEqual({ x: 60, y: 20, width: 60, height: 20 });
    expect(r.get(4)).toEqual({ x: 60, y: 40, width: 60, height: 20 });
  });

  it("closing a window collapses a container left with one child into its parent, and equalises", () => {
    let l = splitWindow(leaf(1), 1, 2, "below");
    l = splitWindow(l, 2, 3, "right");
    l = removeWindow(l, 3) as LayoutNode;
    expect(shape(l)).toBe("col(1 2)");
    expect(sizes(l)).toEqual([
      [1, 1],
      [1, 2],
    ]);
    expect(removeWindow(leaf(1), 1)).toBeUndefined();
    // col(1 row(2 col(3 4))) without 2: col(3 4) becomes the outer column's own
    let m = splitWindow(leaf(1), 1, 2, "below");
    m = splitWindow(m, 2, 3, "right");
    m = splitWindow(m, 3, 4, "below");
    expect(shape(removeWindow(m, 2) as LayoutNode)).toBe("col(1 3 4)");
  });

  it("normal form flattens a container inside one of its kind, keeping the shares", () => {
    const n = normalise({
      kind: "row",
      children: [
        { node: leaf(1), size: 1 },
        {
          node: {
            kind: "row",
            children: [
              { node: leaf(2), size: 1 },
              { node: leaf(3), size: 3 },
            ],
          },
          size: 2,
        },
      ],
    });
    expect(sizes(n)).toEqual([
      [1, 1],
      [0.5, 2],
      [1.5, 3],
    ]);
  });
});

describe("session layout: rectangles and neighbours", () => {
  it("rectangles are whole and share the area exactly, odd sizes included", () => {
    const l = splitWindow(splitWindow(leaf(1), 1, 2, "right"), 2, 3, "right");
    const r = layoutRects(l, { x: 10, y: 5, width: 100, height: 31 });
    expect([...r.values()].map((x) => x.width)).toEqual([33, 34, 33]);
    expect([...r.values()].map((x) => x.x)).toEqual([10, 43, 77]);
    expect(r.get(3)?.height).toBe(31);
  });

  it("CTRL-W h j k l by geometry: the window at the cursor's column, the nearest one else; none at the edge", () => {
    // col(row(1 2) 3), and 3 split into row(3 4): 1 2 over 3 4
    let l = splitWindow(leaf(1), 1, 3, "below");
    l = splitWindow(l, 1, 2, "right");
    l = splitWindow(l, 3, 4, "right");
    l = resize(l, AREA, 3, "width", { to: 90 });
    const r = layoutRects(l, AREA);
    expect(r.get(3)?.width).toBe(90);
    expect(neighbour(r, 1, "down", { at: 10 })).toBe(3);
    expect(neighbour(r, 1, "down", { at: 100 })).toBe(3);
    expect(neighbour(r, 2, "down", { at: 95 })).toBe(4);
    expect(neighbour(r, 2, "down", { at: 61 })).toBe(3);
    expect(neighbour(r, 4, "up")).toBe(2);
    expect(neighbour(r, 1, "right")).toBe(2);
    expect(neighbour(r, 1, "left")).toBeUndefined();
    expect(neighbour(r, 1, "up")).toBeUndefined();
    // a count goes on as far as there are windows
    const three = layoutRects(
      splitWindow(splitWindow(leaf(1), 1, 2, "right"), 2, 3, "right"),
      AREA,
    );
    expect(neighbour(three, 1, "right", { count: 2 })).toBe(3);
    expect(neighbour(three, 1, "right", { count: 9 })).toBe(3);
  });
});

describe("session layout: exchange, rotate, move, resize", () => {
  const three = equalize(
    splitWindow(splitWindow(leaf(1), 1, 2, "below"), 2, 3, "below"),
  );

  it("CTRL-W x: with the next, the previous from the last, the Nth with a count; not with a split", () => {
    expect(shape(exchange(three, 1, undefined)?.layout as LayoutNode)).toBe(
      "col(2 1 3)",
    );
    expect(exchange(three, 1, undefined)?.other).toBe(2);
    expect(shape(exchange(three, 3, undefined)?.layout as LayoutNode)).toBe(
      "col(1 3 2)",
    );
    expect(shape(exchange(three, 1, 3)?.layout as LayoutNode)).toBe(
      "col(3 2 1)",
    );
    expect(exchange(three, 1, 1)).toBeUndefined();
    const nested = splitWindow(three, 2, 4, "right");
    expect(exchange(nested, 1, undefined)).toBeUndefined();
  });

  it("CTRL-W r R: the windows of the row or column move round; E443 with a split among them", () => {
    expect(shape(rotate(three, 1, true, 1) as LayoutNode)).toBe("col(3 1 2)");
    expect(shape(rotate(three, 1, false, 1) as LayoutNode)).toBe("col(2 3 1)");
    expect(shape(rotate(three, 1, true, 4) as LayoutNode)).toBe("col(3 1 2)");
    expect(rotate(splitWindow(three, 2, 4, "right"), 1, true, 1)).toEqual({
      error: "E443: ほかのウインドウが分割されているため回転できません",
    });
  });

  it("CTRL-W H J K L: the window at the edge, full height or width", () => {
    expect(shape(moveToEdge(three, 2, "left"))).toBe("row(2 col(1 3))");
    expect(shape(moveToEdge(three, 2, "top"))).toBe("col(2 1 3)");
    expect(shape(moveToEdge(three, 1, "right"))).toBe("row(col(2 3) 1)");
    expect(shape(moveToEdge(leaf(1), 1, "left"))).toBe("1");
  });

  it("CTRL-W + - _: taken from the windows after first, then before; never below the minimum", () => {
    const at = (l: LayoutNode) =>
      [...layoutRects(l, AREA).values()].map((r) => r.height);
    expect(at(three)).toEqual([20, 20, 20]);
    expect(at(resize(three, AREA, 1, "height", { by: 10 }))).toEqual([
      30, 10, 20,
    ]);
    expect(at(resize(three, AREA, 1, "height", { by: 25 }))).toEqual([
      45, 1, 14,
    ]);
    expect(at(resize(three, AREA, 3, "height", { by: 5 }))).toEqual([
      20, 15, 25,
    ]);
    expect(at(resize(three, AREA, 2, "height", { to: Infinity }))).toEqual([
      1, 58, 1,
    ]);
    expect(at(resize(three, AREA, 2, "height", { by: -15 }))).toEqual([
      20, 5, 35,
    ]);
    // no column above the window: a width change is nothing
    expect(resize(three, AREA, 2, "width", { by: 5 })).toBe(three);
  });
});

describe("session layout: borders the pointer drags", () => {
  const two = splitWindow(leaf(1), 1, 2, "left"); // row(2 1)

  it("a row has a vertical border between each two neighbours, a column a horizontal one", () => {
    expect(borders(two, AREA)).toEqual([
      { path: [], index: 0, axis: "row", at: 60, from: 0, to: 60 },
    ]);
    const nested = splitWindow(two, 1, 3, "above"); // row(2 col(3 1))
    expect(borders(nested, AREA)).toEqual([
      { path: [], index: 0, axis: "row", at: 60, from: 0, to: 60 },
      { path: [1], index: 0, axis: "column", at: 30, from: 60, to: 120 },
    ]);
    expect(borders(leaf(1), AREA)).toEqual([]);
  });

  it("moving a border shares its neighbours' extent anew, the others kept", () => {
    const moved = moveBorder(two, AREA, [], 0, 40);
    const rects = layoutRects(moved, AREA);
    expect(rects.get(2)).toEqual({ x: 0, y: 0, width: 40, height: 60 });
    expect(rects.get(1)).toEqual({ x: 40, y: 0, width: 80, height: 60 });
    const three = splitWindow(two, 1, 3, "left"); // row(2 3 1)
    const r = layoutRects(moveBorder(three, AREA, [], 1, 90), AREA);
    expect([r.get(2)?.width, r.get(3)?.width, r.get(1)?.width]).toEqual([
      40, 50, 30,
    ]);
  });

  it("goes no further than leaves each neighbour its minimum", () => {
    const rects = layoutRects(moveBorder(two, AREA, [], 0, 2, 10), AREA);
    expect(rects.get(2)?.width).toBe(10);
    const far = layoutRects(moveBorder(two, AREA, [], 0, 500, 10), AREA);
    expect(far.get(1)?.width).toBe(10);
  });

  it("a nested border moves within its container", () => {
    const nested = splitWindow(two, 1, 3, "above"); // row(2 col(3 1))
    const r = layoutRects(moveBorder(nested, AREA, [1], 0, 20), AREA);
    expect(r.get(3)).toEqual({ x: 60, y: 0, width: 60, height: 20 });
    expect(r.get(1)).toEqual({ x: 60, y: 20, width: 60, height: 40 });
    expect(r.get(2)?.width).toBe(60);
  });
});
