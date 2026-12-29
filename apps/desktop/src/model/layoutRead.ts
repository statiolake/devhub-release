/**
 * A layout read back from the state file; anything that is not one is
 * refused whole.
 */

import { isWhole } from "./wholeNumber.js";
import { finiteNumber } from "./jsonValue.js";
import { isRecord } from "./record.js";
import { type PageId, pageIdWritten } from "./pageId.js";
import {
  type LayoutChild,
  type LayoutNode,
  type LayoutTab,
  mayBind,
  normal,
  type PaneFixed,
  paneIdsOf,
  type WorkspaceLayout,
  panesOfTab,
  pagesHeld,
} from "./layoutShape.js";
import {
  OWNED,
  PAGE_KINDS,
  pageOfRef,
  pageRef,
  type PageRef,
  pageText,
  pageWritten,
} from "./pageKinds.js";
import type { Brand } from "./brand.js";

function readSize(value: unknown): number | undefined {
  const size = finiteNumber(value);
  return size !== undefined && size > 0 ? size : undefined;
}

/** A stored fixed size: its width and height when each is a size; none when neither is. */
function readFixed(value: unknown): PaneFixed | undefined {
  if (!isRecord(value)) return undefined;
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
  if (!isRecord(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v["tabs"]) || v["tabs"].length === 0) return undefined;
  const tabs: LayoutTab[] = [];
  const seen = new Set<string>();
  for (const raw of v["tabs"] as unknown[]) {
    if (!isRecord(raw)) return undefined;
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
    for (const one of panesOfTab(tab).flatMap(pagesHeld)) {
      if (!OWNED[one.of]) continue;
      const key = pageOfRef(one);
      if (owned.has(key)) return undefined;
      owned.add(key);
    }
  const active =
    isWhole(v["active"], 0) && v["active"] < tabs.length ? v["active"] : 0;
  return { tabs, active };
}

/** A pane's kind and page as they are kept; undefined: they are no pane's (a browser's names its tab). */
function readRef(
  id: PageId,
  kept: Readonly<Record<string, unknown>>,
): PageRef | undefined {
  const of = PAGE_KINDS.find((kind) => kind === kept["of"]);
  const text = kept["page"];
  if (of === undefined) return undefined;
  if (text === undefined) return of === "browser" ? undefined : pageRef(id, of);
  if (typeof text !== "string") return undefined;
  const read = pageWritten(of, text);
  return read === undefined ? undefined : pageRef(id, of, read.page);
}

/** A layout as it is kept: every page in its text (`pageText`). */
export type StoredLayout = Brand<object, "StoredLayout">;

export function layoutWritten(layout: WorkspaceLayout): StoredLayout {
  const ref = (one: PageRef) => ({
    ...one,
    ...(one.page === undefined ? {} : { page: pageText(one.page) }),
  });
  const node = (one: LayoutNode): object =>
    one.kind === "split"
      ? {
          ...one,
          children: one.children.map((child) => ({
            ...child,
            node: node(child.node),
          })),
        }
      : {
          ...ref(one),
          ...(one.under === undefined ? {} : { under: one.under.map(ref) }),
        };
  return {
    ...layout,
    tabs: layout.tabs.map((tab) => ({ ...tab, root: node(tab.root) })),
  } as object as StoredLayout;
}

function readNode(value: unknown, seen: Set<string>): LayoutNode | undefined {
  if (!isRecord(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (v["kind"] === "pane") {
    const id = pageIdWritten(v["id"]);
    if (id === undefined || seen.has(id)) return undefined;
    const shown = readRef(id, v);
    if (shown === undefined) return undefined;
    const given = v["given"];
    if (given !== undefined && !isWhole(given, 0)) return undefined;
    seen.add(id);
    const under: PageRef[] = [];
    if (v["under"] !== undefined) {
      if (!Array.isArray(v["under"])) return undefined;
      for (const raw of v["under"] as unknown[]) {
        if (!isRecord(raw)) return undefined;
        const u = raw as Record<string, unknown>;
        const below = pageIdWritten(u["id"]);
        if (below === undefined || seen.has(below)) return undefined;
        const covered = readRef(below, u);
        if (covered === undefined) return undefined;
        seen.add(below);
        under.push(covered);
      }
    }
    return {
      kind: "pane",
      ...shown,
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
    if (!isRecord(raw)) return undefined;
    const c = raw as Record<string, unknown>;
    const node = readNode(c["node"], seen);
    const weight = readSize(c["weight"]);
    if (node === undefined || weight === undefined) return undefined;
    const had = readSize(c["had"]);
    children.push({ node, weight, ...(had === undefined ? {} : { had }) });
  }
  if (v["bound"] !== undefined) {
    if (v["bound"] !== true || !mayBind(children)) return undefined;
    return { kind: "split", axis: v["axis"], children, bound: true };
  }
  return { kind: "split", axis: v["axis"], children };
}
