/**
 * Tab pages (`:help tabpage`) are the Workspace's layout tree's tabs
 * (`docs/decisions/layout.md`, step 4): every kind of pane is in them, and
 * the tree keeps which one is on screen. The Editor reads them as the page
 * last heard the tree (`SessionHost.tabs`) — to say `:tabs`, and to turn
 * Vim's tab arguments (`:tabm +1`, `{N}gT`, `:tablast`) into the pane
 * command that does it (`pane tab N`, `pane tab move N`, `pane close …
 * --scope tab`) — and never changes them itself.
 */

import {
  leaves,
  pageOf,
  type PageKind,
  type WorkspaceLayout,
} from "../../model/layoutTree";
import { failed, ok, pane, type Session, type Step } from "./model";

/** One pane of a tab, as the tree reads it. */
export interface TreePane {
  /** The pane's id (`pane` names it by it). */
  readonly id: string;
  readonly of: PageKind;
  readonly page: string;
  /** What its tab calls it. */
  readonly label: string;
}

/** The tree's tabs, in order, with the pane that has the keyboard in each. */
export interface TreeTabs {
  readonly tabs: readonly {
    readonly panes: readonly TreePane[];
    /** The pane with the keyboard in it. */
    readonly focused: string;
  }[];
  /** The tab on screen, 0 first. */
  readonly active: number;
}

/** No tabs: a page not told of its tree yet. */
export const NO_TABS: TreeTabs = { tabs: [], active: 0 };

/** The tree as the window reads it (the arrangement's tree of the Workspace, `treeOf`, and its labels). */
export function treeTabsOf(
  layout: WorkspaceLayout | undefined,
  labels: Readonly<Record<string, string>> | undefined,
): TreeTabs {
  if (layout === undefined) return NO_TABS;
  return {
    tabs: layout.tabs.map((tab) => ({
      panes: leaves({ tabs: [tab], active: 0 }).map((node) => ({
        id: node.id,
        of: node.of,
        page: pageOf(node),
        label: labels?.[node.id] ?? pageOf(node),
      })),
      focused: tab.focused,
    })),
    active: layout.active,
  };
}

const E474 = "E474: 引数が正しくありません";

/**
 * The tab an argument names (`:tabclose 2`, `:tabmove $`, `+1`, `-`), 0
 * first; undefined when it names none (the one on screen).
 */
export function tabIndex(
  arg: string,
  tree: TreeTabs,
): number | undefined | { readonly error: string } {
  const a = arg.trim();
  if (a === "") return undefined;
  const length = tree.tabs.length;
  let n: number;
  const m = /^([+-])(\d*)$/u.exec(a);
  if (a === "$") {
    n = length - 1;
  } else if (m) {
    const by = m[2] ? Number(m[2]) : 1;
    n = m[1] === "+" ? tree.active + by : tree.active - by;
  } else if (/^\d+$/u.test(a)) {
    n = Math.max(1, Number(a)) - 1;
  } else {
    return { error: E474 };
  }
  if (n < 0 || n >= length) return { error: E474 };
  return n;
}

/**
 * Where `:tabm [N]` moves the tab on screen, 0 first: after tab N (`0`:
 * first, none or `$`: last), or by `+N` / `-N`.
 */
export function tabMoveTarget(
  arg: string,
  tree: TreeTabs,
): number | { readonly error: string } {
  const length = tree.tabs.length;
  const current = tree.active;
  const a = arg.trim();
  if (a === "" || a === "$") return length - 1;
  const m = /^([+-])(\d*)$/u.exec(a);
  if (m) {
    const by = m[2] ? Number(m[2]) : 1;
    const to = m[1] === "+" ? current + by : current - by;
    if (to < 0 || to >= length) return { error: E474 };
    return to;
  }
  if (!/^\d+$/u.test(a)) return { error: E474 };
  const n = Number(a);
  return Math.max(0, Math.min(length - 1, n <= current ? n : n - 1));
}

/** Show tab `index` (0 first): `pane tab N`. */
export function showTab(session: Session, tree: TreeTabs, index: number): Step {
  if (index < 0 || index >= tree.tabs.length)
    return { ...ok(session), beep: true };
  return ok(session, [pane("tab", String(index + 1))]);
}

/**
 * `gt` `:tabn`: the next tab, round; `{N}gt` `:tabn N`: tab N. `gT` `:tabp
 * [N]`: N tabs back (default one), round.
 */
export function nextTab(
  session: Session,
  tree: TreeTabs,
  count: number | undefined,
): Step {
  if (count === undefined) return ok(session, [pane("tab", "next")]);
  return showTab(session, tree, count - 1);
}

export function previousTab(
  session: Session,
  tree: TreeTabs,
  count: number | undefined,
): Step {
  if (count === undefined) return ok(session, [pane("tab", "prev")]);
  const length = tree.tabs.length;
  if (length === 0) return { ...ok(session), beep: true };
  const by = count;
  return showTab(
    session,
    tree,
    (((tree.active - by) % length) + length) % length,
  );
}

/**
 * `:tabclose [N]`: close the panes of tab N (default: the one on screen),
 * all or none, through the one close rule; `!` forces it.
 */
export function closeTabs(
  session: Session,
  tree: TreeTabs,
  arg: string,
  force: boolean,
): Step {
  const index = tabIndex(arg, tree);
  if (typeof index === "object") return failed(session, index.error);
  const tab = tree.tabs[index ?? tree.active];
  if (tab === undefined) return failed(session, E474);
  return ok(session, [
    pane("close", tab.focused, "--scope", "tab", ...(force ? ["--force"] : [])),
  ]);
}

/** `:tabm [N]`: the tab on screen moved (`pane tab move N`). */
export function moveTab(session: Session, tree: TreeTabs, arg: string): Step {
  const to = tabMoveTarget(arg, tree);
  if (typeof to === "object") return failed(session, to.error);
  return ok(session, [pane("tab", "move", String(to + 1))]);
}

/**
 * `:tabs`: every tab and what is in it, the pane with the keyboard marked
 * `>` in the tab on screen, and an Editor window on a modified buffer `+`.
 */
export function listTabs(session: Session, tree: TreeTabs): string[] {
  return tree.tabs.flatMap((tab, index) => [
    `タブページ ${String(index + 1)}`,
    ...tab.panes.map((pane) => {
      const here = index === tree.active && pane.id === tab.focused;
      const window =
        pane.of === "editor"
          ? session.windows.get(Number(pane.page))
          : undefined;
      const modified =
        window !== undefined &&
        session.buffers.get(window.buffer)?.modified === true;
      return `${here ? ">" : " "}${modified ? "+" : " "}  ${pane.label}`;
    }),
  ]);
}
