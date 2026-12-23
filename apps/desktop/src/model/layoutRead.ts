/**
 * A layout read back from the state file; anything that is not one is
 * refused whole.
 */

import type { PageId } from "./pageId.js";
import {
  type LayoutChild,
  type LayoutNode,
  type LayoutTab,
  allPanes,
  normal,
  type PaneFixed,
  paneIdsOf,
  type WorkspaceLayout,
} from "./layoutShape.js";
import { OWNED, PAGE_KINDS, pageHeld, type PageRef } from "./pageKinds.js";

function readSize(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

/** A stored fixed size: its width and height when each is a size; none when neither is. */
function readFixed(value: unknown): PaneFixed | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const width = readSize(v["width"]);
  const height = readSize(v["height"]);
  if (width === undefined && height === undefined) return undefined;
  return {
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  };
}

/** A layout read back from storage, checked: undefined when it is not one. */
export function readLayout(value: unknown): WorkspaceLayout | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v["tabs"]) || v["tabs"].length === 0) return undefined;
  const tabs: LayoutTab[] = [];
  const seen = new Set<string>();
  for (const raw of v["tabs"] as unknown[]) {
    if (typeof raw !== "object" || raw === null) return undefined;
    const t = raw as Record<string, unknown>;
    const root = readNode(t["root"], seen);
    if (root === undefined) return undefined;
    const ids = paneIdsOf(root);
    const named = (id: unknown) => ids.find((one) => one === id);
    const focused = named(t["focused"]) ?? ids[0]!;
    const zoomed = named(t["zoomed"]);
    const name =
      typeof t["name"] === "string" && t["name"].trim() !== ""
        ? { name: t["name"] }
        : {};
    const previous = named(t["previous"]);
    if (t["locked"] !== undefined && t["locked"] !== true) return undefined;
    tabs.push({
      root: normal(root),
      focused,
      ...(zoomed === undefined ? {} : { zoomed }),
      ...name,
      ...(previous === undefined || previous === focused ? {} : { previous }),
      ...(t["locked"] === true ? { locked: true as const } : {}),
    });
  }
  // An owned page shown twice is not a layout.
  const owned = new Set<string>();
  for (const tab of tabs)
    for (const one of allPanes({ tabs: [tab], active: 0 }).flatMap(
      (node): readonly PageRef[] => [node, ...(node.under ?? [])],
    )) {
      if (!OWNED[one.of]) continue;
      const key = `${one.of}\u0000${pageHeld(one)}`;
      if (owned.has(key)) return undefined;
      owned.add(key);
    }
  const active =
    typeof v["active"] === "number" &&
    Number.isInteger(v["active"]) &&
    v["active"] >= 0 &&
    v["active"] < tabs.length
      ? v["active"]
      : 0;
  return { tabs, active };
}

/** A page's id as DevHub stored it, of whatever form it gave one then. */
function storedId(value: unknown): PageId | undefined {
  return typeof value === "string" ? (value as PageId) : undefined;
}

function readNode(value: unknown, seen: Set<string>): LayoutNode | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (v["kind"] === "pane") {
    const id = storedId(v["id"]);
    if (id === undefined || seen.has(id)) return undefined;
    const of = PAGE_KINDS.find((kind) => kind === v["of"]);
    if (of === undefined) return undefined;
    const page = v["page"];
    const given = v["given"];
    if (page !== undefined && typeof page !== "string") return undefined;
    if (
      given !== undefined &&
      (typeof given !== "number" || !Number.isInteger(given) || given < 0)
    )
      return undefined;
    seen.add(id);
    const under: PageRef[] = [];
    if (v["under"] !== undefined) {
      if (!Array.isArray(v["under"])) return undefined;
      for (const raw of v["under"] as unknown[]) {
        if (typeof raw !== "object" || raw === null) return undefined;
        const u = raw as Record<string, unknown>;
        const kind = PAGE_KINDS.find((one) => one === u["of"]);
        const below = storedId(u["id"]);
        if (below === undefined || seen.has(below)) return undefined;
        if (kind === undefined) return undefined;
        if (u["page"] !== undefined && typeof u["page"] !== "string")
          return undefined;
        seen.add(below);
        under.push({
          id: below,
          of: kind,
          ...(u["page"] === undefined ? {} : { page: u["page"] }),
        });
      }
    }
    return {
      kind: "pane",
      id,
      of,
      ...(page === undefined ? {} : { page }),
      ...(given === undefined ? {} : { given }),
      ...(under.length === 0 ? {} : { under }),
      ...(() => {
        const fixed = readFixed(v["fixed"]);
        return fixed === undefined ? {} : { fixed };
      })(),
    };
  }
  if (v["kind"] !== "split" || (v["axis"] !== "row" && v["axis"] !== "column"))
    return undefined;
  if (!Array.isArray(v["children"]) || v["children"].length < 1)
    return undefined;
  const children: LayoutChild[] = [];
  for (const raw of v["children"] as unknown[]) {
    if (typeof raw !== "object" || raw === null) return undefined;
    const c = raw as Record<string, unknown>;
    const node = readNode(c["node"], seen);
    const weight = readSize(c["weight"]);
    if (node === undefined || weight === undefined) return undefined;
    const had = readSize(c["had"]);
    children.push({ node, weight, ...(had === undefined ? {} : { had }) });
  }
  if (v["bound"] !== undefined) {
    if (
      v["bound"] !== true ||
      children.length !== 2 ||
      children.some((child) => child.node.kind !== "pane")
    )
      return undefined;
    return { kind: "split", axis: v["axis"], children, bound: true };
  }
  return { kind: "split", axis: v["axis"], children };
}
