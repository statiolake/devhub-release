/**
 * Vim's tab pages are the layout tree's tabs, which the Editor reads as the
 * page last heard them (`SessionHost.tabs`) and changes by pane commands alone
 * (`docs/editor.md` "Window commands are pane commands").
 */

import { clamp } from "../../model/clamp";
import { type PaneId } from "../../model/ids";
import { PANE_EX } from "../../model/paneCommands";
import { ringPlace } from "../../model/ringPlace";
import { tabNumber, tabTyped } from "../../model/tabNames";
import { type EditorFailure, vimError } from "../../model/vimErrors";
import { panesOfTab } from "../../model/layoutShape";
import { isPageOf, type Page } from "../../model/page";
import type { PageFaces } from "../../model/tabNames";
import { pageOf, type WorkspacePages } from "../../model/workspacePages";
import {
  beep,
  failed,
  ok,
  pane,
  type Session,
  type SessionStep,
  isModified,
  bufferOf,
} from "./model";
import type { PageId } from "../../model/ids";

export interface TreePane {
  readonly id: PaneId;
  readonly page: Page;
  readonly label: string;
}

export interface TreeTabs {
  readonly tabs: readonly {
    readonly panes: readonly TreePane[];
    readonly focusedId: PaneId;
  }[];
  /** The tab on screen, 0 first. */
  readonly active: number;
}

export function windowOfPane(pane: TreePane | undefined): PageId | undefined {
  return pane !== undefined && isPageOf(pane.page, "editor")
    ? pane.page.id
    : undefined;
}

/** A page not told of its tree yet. */
export const NO_TABS: TreeTabs = { tabs: [], active: 0 };

export function treeTabsOf(
  tree: WorkspacePages | undefined,
  faces: PageFaces,
): TreeTabs {
  const layout = tree?.layout;
  if (tree === undefined || layout === undefined) return NO_TABS;
  return {
    tabs: layout.tabs.map((tab) => ({
      panes: panesOfTab(tab).map((node) => ({
        id: node.id,
        page: pageOf(tree, node.pageId),
        label: faces[node.pageId]?.label ?? "",
      })),
      focusedId: tab.focusedId,
    })),
    active: layout.tabs.findIndex((tab) => tab.id === layout.activeId),
  };
}

/** 0 first; undefined when `arg` names none (the one on screen). */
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

/** `index`: 0 first. */
export function showTab(
  session: Session,
  tree: TreeTabs,
  index: number,
): SessionStep {
  if (index < 0 || index >= tree.tabs.length) return beep(session);
  return ok(session, [pane("tab", String(tabNumber(index)))]);
}

/** `{N}gt` is tab N; `{N}gT` goes N tabs back. */
export function nextTab(
  session: Session,
  tree: TreeTabs,
  count: number | undefined,
): SessionStep {
  if (count === undefined) return ok(session, [pane(...PANE_EX.tabnext.words)]);
  return showTab(session, tree, tabTyped(count));
}

export function previousTab(
  session: Session,
  tree: TreeTabs,
  count: number | undefined,
): SessionStep {
  if (count === undefined)
    return ok(session, [pane(...PANE_EX.tabprevious.words)]);
  const length = tree.tabs.length;
  if (length === 0) return beep(session);
  return showTab(session, tree, ringPlace(tree.active - count, length));
}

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
    pane(
      "close",
      tab.focusedId,
      "--scope",
      "tab",
      ...(force ? ["--force"] : []),
    ),
  ]);
}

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
 * The pane with the keyboard is marked `>` in the tab on screen, an Editor
 * window on a modified buffer `+`.
 */
export function listTabs(session: Session, tree: TreeTabs): string[] {
  return tree.tabs.flatMap((tab, index) => [
    `タブページ ${String(tabNumber(index))}`,
    ...tab.panes.map((pane) => {
      const here = index === tree.active && pane.id === tab.focusedId;
      const id = windowOfPane(pane);
      const window = id === undefined ? undefined : session.windows.get(id);
      const modified =
        window !== undefined && isModified(bufferOf(session, window.buffer));
      return `${here ? ">" : " "}${modified ? "+" : " "}  ${pane.label}`;
    }),
  ]);
}
