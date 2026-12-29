/**
 * Tab pages (`:help tabpage`) are the Workspace's layout tree's tabs
 * (`docs/decisions/layout.md`, step 4): every kind of pane is in them, and
 * the tree keeps which one is on screen. The Editor reads them as the page
 * last heard the tree (`SessionHost.tabs`) — to say `:tabs`, and to turn
 * Vim's tab arguments (`:tabm +1`, `{N}gT`, `:tablast`) into the pane
 * command that does it (`pane tab N`, `pane tab move N`, `pane close …
 * --scope tab`) — and never changes them itself.
 */

import { clamp } from "../../model/clamp";
import type { PageId } from "../../model/pageId";
import { ringPlace } from "../../model/ringPlace";
import { tabNumber, tabTyped } from "../../model/tabNames";
import { type EditorFailure, vimError } from "../../model/vimErrors";
import { type WorkspaceLayout, panesOfTab } from "../../model/layoutShape";
import {
  type KindPage,
  kindPage,
  pageHeld,
  pageText,
} from "../../model/pageKinds";
import {
  beep,
  failed,
  ok,
  pane,
  type Session,
  type SessionStep,
  isModified,
  bufferOf,
  type WindowId,
} from "./model";

/** One pane of a tab, as the tree reads it. */
export type TreePane = KindPage & {
  /** The pane's id (`pane` names it by it). */
  readonly id: PageId;
  /** What its tab calls it. */
  readonly label: string;
};

/** The tree's tabs, in order, with the pane that has the keyboard in each. */
export interface TreeTabs {
  readonly tabs: readonly {
    readonly panes: readonly TreePane[];
    /** The pane with the keyboard in it. */
    readonly focused: PageId;
  }[];
  /** The tab on screen, 0 first. */
  readonly active: number;
}

/** The Editor window a pane is; none for a pane of another kind. */
export function windowOfPane(pane: TreePane | undefined): WindowId | undefined {
  return pane?.of === "editor" ? pane.page : undefined;
}

/** No tabs: a page not told of its tree yet. */
export const NO_TABS: TreeTabs = { tabs: [], active: 0 };

/** The tree as the window reads it (the arrangement's tree of the Workspace, `treeOf`, and its labels). */
export function treeTabsOf(
  layout: WorkspaceLayout | undefined,
  labels: Readonly<Record<PageId, string>> | undefined,
): TreeTabs {
  if (layout === undefined) return NO_TABS;
  return {
    tabs: layout.tabs.map((tab) => ({
      panes: panesOfTab(tab).map((node) => ({
        id: node.id,
        ...kindPage(node.of, pageHeld(node)),
        label: labels?.[node.id] ?? pageText(pageHeld(node)),
      })),
      focused: tab.focused,
    })),
    active: layout.active,
  };
}

/**
 * The tab an argument names (`:tabclose 2`, `:tabmove $`, `+1`, `-`), 0
 * first; undefined when it names none (the one on screen).
 */
export function tabIndex(
  arg: string,
  tree: TreeTabs,
): number | undefined | EditorFailure {
  if (arg === "") return undefined;
  const length = tree.tabs.length;
  let n: number;
  const m = /^([+-])(\d*)$/u.exec(arg);
  if (arg === "$") {
    n = length - 1;
  } else if (m) {
    const by = m[2] ? Number(m[2]) : 1;
    n = m[1] === "+" ? tree.active + by : tree.active - by;
  } else if (/^\d+$/u.test(arg)) {
    n = Math.max(0, tabTyped(arg));
  } else {
    return { error: vimError.argument() };
  }
  if (n < 0 || n >= length) return { error: vimError.argument() };
  return n;
}

/**
 * Where `:tabm [N]` moves the tab on screen, 0 first: after tab N (`0`:
 * first, none or `$`: last), or by `+N` / `-N`.
 */
export function tabMoveTarget(
  arg: string,
  tree: TreeTabs,
): number | EditorFailure {
  const last = tree.tabs.length - 1;
  if (!/^\d+$/u.test(arg)) return tabIndex(arg, tree) ?? last;
  const n = Number(arg);
  return clamp(n <= tree.active ? n : n - 1, 0, last);
}

/** Show tab `index` (0 first): `pane tab N`. */
export function showTab(
  session: Session,
  tree: TreeTabs,
  index: number,
): SessionStep {
  if (index < 0 || index >= tree.tabs.length) return beep(session);
  return ok(session, [pane("tab", String(tabNumber(index)))]);
}

/**
 * `gt` `:tabn`: the next tab, round; `{N}gt` `:tabn N`: tab N. `gT` `:tabp
 * [N]`: N tabs back (default one), round.
 */
export function nextTab(
  session: Session,
  tree: TreeTabs,
  count: number | undefined,
): SessionStep {
  if (count === undefined) return ok(session, [pane("tab", "next")]);
  return showTab(session, tree, tabTyped(count));
}

export function previousTab(
  session: Session,
  tree: TreeTabs,
  count: number | undefined,
): SessionStep {
  if (count === undefined) return ok(session, [pane("tab", "prev")]);
  const length = tree.tabs.length;
  if (length === 0) return beep(session);
  return showTab(session, tree, ringPlace(tree.active - count, length));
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
): SessionStep {
  const index = tabIndex(arg, tree);
  if (typeof index === "object") return failed(session, index.error);
  const tab = tree.tabs[index ?? tree.active];
  if (tab === undefined) return failed(session, vimError.argument());
  return ok(session, [
    pane("close", tab.focused, "--scope", "tab", ...(force ? ["--force"] : [])),
  ]);
}

/** `:tabm [N]`: the tab on screen moved (`pane tab move N`). */
export function moveTab(
  session: Session,
  tree: TreeTabs,
  arg: string,
): SessionStep {
  const to = tabMoveTarget(arg, tree);
  if (typeof to === "object") return failed(session, to.error);
  return ok(session, [pane("tab", "move", String(tabNumber(to)))]);
}

/**
 * `:tabs`: every tab and what is in it, the pane with the keyboard marked
 * `>` in the tab on screen, and an Editor window on a modified buffer `+`.
 */
export function listTabs(session: Session, tree: TreeTabs): string[] {
  return tree.tabs.flatMap((tab, index) => [
    `タブページ ${String(tabNumber(index))}`,
    ...tab.panes.map((pane) => {
      const here = index === tree.active && pane.id === tab.focused;
      const id = windowOfPane(pane);
      const window = id === undefined ? undefined : session.windows.get(id);
      const modified =
        window !== undefined && isModified(bufferOf(session, window.buffer));
      return `${here ? ">" : " "}${modified ? "+" : " "}  ${pane.label}`;
    }),
  ]);
}
