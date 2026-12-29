/**
 * How a split is shared: by its children's weights, by the sizes a border
 * was dragged to, and as panes come and go.
 *
 * Every way in goes through `cameIn` and every way out through `wentOut`:
 * a split, an open, a pane or a tab moved here or away, a close.
 */

import {
  fixedAlong,
  type LayoutChild,
  type LayoutNode,
  type SplitAxis,
  type SplitNode,
  sum,
  flowsInto,
  sizeAlong,
} from "./layoutShape.js";

/**
 * How many panes `node` puts side by side in a split of `axis`: a bound
 * pair laid along it two, anything else (a pane, a split the other way)
 * one.
 */
export function panesAlong(node: LayoutNode, axis: SplitAxis): number {
  return node.kind === "split" && node.axis === axis ? node.children.length : 1;
}

function isEven(children: readonly LayoutChild[], axis: SplitAxis): boolean {
  const each = children.map((one) => one.weight / panesAlong(one.node, axis));
  return Math.max(...each) - Math.min(...each) <= Math.max(...each) * 1e-6;
}

export function evened(
  children: readonly LayoutChild[],
  axis: SplitAxis,
): LayoutChild[] {
  return children.map((one) => ({
    ...one,
    weight: panesAlong(one.node, axis),
  }));
}

/**
 * The children of a split of `axis` with the one at `at` made `into`: itself
 * and what came beside it, or the pair it is bound in now. With `sizes` the
 * asker's own (`into`'s weights add up to that child's) the others are as
 * they were; else all are even. Uneven before, each keeps the weight it
 * `had`; what came has none.
 */
export function cameIn(
  children: readonly LayoutChild[],
  axis: SplitAxis,
  at: number,
  into: (old: LayoutChild) => readonly LayoutChild[],
  sizes: "asked" | "even",
): LayoutChild[] {
  const next = isEven(children, axis)
    ? [...children]
    : children.map(({ node, weight }) => ({ node, weight, had: weight }));
  next.splice(at, 1, ...into(next[at]!));
  return sizes === "asked" ? next : evened(next, axis);
}

/**
 * What is left of `children` once a pane went out: the sizes they `had`
 * when every pane that came since is gone and none of theirs is; else even.
 */
export function wentOut(
  children: readonly LayoutChild[],
  left: readonly LayoutChild[],
  axis: SplitAxis,
): LayoutChild[] {
  const sizes = (of: readonly LayoutChild[]) =>
    of.filter((one) => one.had !== undefined).length;
  if (sizes(left) < sizes(children))
    return evened(
      left.map(({ node, weight }) => ({ node, weight })),
      axis,
    );
  if (sizes(left) < left.length) return evened(left, axis);
  return left.map(({ node, had }) => ({ node, weight: had! }));
}

/**
 * `split` with other nodes in its places (a swap, a rotation): nothing came
 * or went, so each place keeps its share, and an even split stays even.
 */
export function withNodes(
  split: SplitNode,
  nodes: readonly LayoutNode[],
): SplitNode {
  const children = split.children.map((one, i) => ({
    ...one,
    node: nodes[i]!,
  }));
  return {
    ...split,
    children: isEven(split.children, split.axis)
      ? evened(children, split.axis)
      : children,
  };
}

/**
 * `root` with the nodes `by` answers another for in their places: each keeps
 * its place's share, and what is put in is not looked into.
 */
export function withReplaced(
  root: LayoutNode,
  by: (node: LayoutNode) => LayoutNode | undefined,
): LayoutNode {
  const other = by(root);
  if (other !== undefined) return other;
  return root.kind === "pane"
    ? root
    : {
        ...root,
        children: root.children.map((child) => ({
          ...child,
          node: withReplaced(child.node, by),
        })),
      };
}

/** `node`'s own children where a split of `axis` takes them for its (`normal`), else itself. */
export function asChildren(
  node: LayoutNode,
  axis: SplitAxis,
): readonly LayoutChild[] {
  return flowsInto(node, axis) ? node.children : [{ node, weight: 1 }];
}

/** `node` as what comes into a split of `axis` (`cameIn`), `weight` in all. */
export function coming(
  node: LayoutNode,
  axis: SplitAxis,
  weight: number,
): LayoutChild[] {
  const children = asChildren(node, axis);
  const whole = sum(children);
  return children.map((one) => ({
    node: one.node,
    weight: (weight * one.weight) / whole,
  }));
}

/**
 * `node` with its children given `sizes`, one per child, in pixels: a child
 * fixed along the split (`PaneFixed`) keeps its size from now on, and all
 * of them share by the sizes as weights where weights decide
 * (`splitShares`). What a border's drag draws (`layOutPixels`) and what it
 * leaves (`divide`) are both this, so letting go moves nothing. Undefined
 * when `sizes` are not this split's: the layout changed under the drag.
 */
export function sized(
  node: SplitNode,
  sizes: readonly number[],
): SplitNode | undefined {
  if (
    sizes.length !== node.children.length ||
    !sizes.every((size) => Number.isFinite(size) && size > 0)
  )
    return undefined;
  return {
    ...node,
    children: node.children.map((child, i) => ({
      node:
        fixedAlong(child.node, node.axis) === undefined
          ? child.node
          : withFixed(child.node, node.axis, sizes[i]!),
      weight: sizes[i]!,
    })),
  };
}

/**
 * How a split's `length` is shared among its children, as fractions
 * summing to 1: the one rule both placements read (`layOut` in cells,
 * `layOutPixels` in pixels), and `pane resize`. `cell` is the pixels of
 * one unit of `length` along the split (1 for pixels), `least` the least
 * a child that is not fixed keeps, in those units.
 *
 * A child fixed along the split (`PaneFixed`) takes its size; the others
 * share the rest by their weights. The edges, one rule: when the others
 * would be left under `least` each, the fixed children give way, in
 * proportion to their sizes, until they are not (the sizes are kept, and
 * come back with the room); a split whose children are all fixed, or none,
 * or that is shorter than `least` for each child not fixed, is shared by
 * the weights alone.
 */
export function splitShares(
  node: SplitNode,
  length: number,
  cell: number,
  least: number,
): number[] {
  const children = node.children;
  const byWeight = () => {
    const whole = sum(children);
    return children.map((child) => child.weight / whole);
  };
  const fixed = children.map((child) => {
    const pixels = fixedAlong(child.node, node.axis);
    return pixels === undefined ? undefined : pixels / cell;
  });
  const free = children.filter((_, i) => fixed[i] === undefined);
  if (length <= 0 || free.length === 0 || free.length === children.length)
    return byWeight();
  const room = length - least * free.length;
  if (room <= 0) return byWeight();
  const asked = fixed.reduce<number>((total, one) => total + (one ?? 0), 0);
  const give = asked > room ? room / asked : 1;
  const rest = length - asked * give;
  const freeWhole = sum(free);
  return children.map((child, i) => {
    const own = fixed[i];
    return own === undefined
      ? ((child.weight / freeWhole) * rest) / length
      : (own * give) / length;
  });
}

/** `node` (a pane) with its fixed size along `axis` set to `pixels`. */
export function withFixed(
  node: LayoutNode,
  axis: SplitAxis,
  pixels: number,
): LayoutNode {
  if (node.kind !== "pane") return node;
  return {
    ...node,
    fixed: { ...node.fixed, [sizeAlong(axis)]: pixels },
  };
}
