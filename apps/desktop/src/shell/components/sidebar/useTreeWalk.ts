/**
 * Walking the Sidebar's tree from the keyboard: the one row that is its tab
 * stop, the arrows, and where the keyboard goes when the row it was on moves
 * or goes.
 *
 * The rows are found in the document (`[data-tree-item-id]`), in the order
 * they are drawn: the walk is over what the person sees, whichever part of
 * the column drew it.
 */

import {
  useCallback,
  useLayoutEffect,
  useRef,
  type FocusEventHandler,
  type KeyboardEventHandler,
  type RefObject,
} from "react";
import type { AppSnapshotWire, ContextWire } from "../../../ipc/appShell";
import { placeCommandOf } from "../../../editor/page/personKeymap";
import { isImeComposing } from "../../../model/ime";
import { useSidebarDispatch } from "../../sidebar/SidebarContext";
import { moveIntent, sourceOfTreeItem } from "./reorder";

function treeContextButtons(tree: HTMLElement): HTMLButtonElement[] {
  return [
    ...tree.querySelectorAll<HTMLButtonElement>(
      "[data-tree-item-id]:not([disabled])",
    ),
  ];
}

function setTreeTabStop(
  tree: HTMLElement,
  button: HTMLButtonElement | undefined,
): void {
  // Written only where it moves: a write of the same value is still a
  // change of the row's attribute, which the document restyles for.
  for (const item of treeContextButtons(tree)) {
    const stop = item === button ? 0 : -1;
    if (item.tabIndex !== stop) item.tabIndex = stop;
  }
}

/** What the tree's own element answers. */
interface TreeProps {
  readonly onFocusCapture: FocusEventHandler<HTMLUListElement>;
  readonly onBlurCapture: FocusEventHandler<HTMLUListElement>;
  readonly onKeyDown: KeyboardEventHandler<HTMLUListElement>;
}

export function useTreeWalk(
  treeRef: RefObject<HTMLUListElement | null>,
  context: ContextWire,
  snapshot: AppSnapshotWire,
  /** What the Orchestrator's group looks like: a change of it moves rows. */
  groupShape: string,
): {
  /** `focus_sidebar`: the keyboard on the selected row. */
  readonly focusSelected: () => void;
  readonly treeProps: TreeProps;
} {
  const dispatch = useSidebarDispatch();
  // The row the keyboard is or was last on, by its id.
  const treeFocusId = useRef<string | undefined>(undefined);
  // Whether the keyboard is in the tree: set as a row takes focus, cleared
  // as focus leaves for somewhere that is still there. A focused row that is
  // removed (a lane change draws it anew) blurs with nothing to go to, and
  // that is not leaving: the layout effect puts the keyboard back on it.
  const treeHadFocus = useRef(false);

  /**
   * `focus_sidebar`: put the keyboard on the row that is selected.
   *
   * The tree's roving tab stop is already the selected row — the layout effect
   * below keeps it there — so this focuses whatever that is and the tree's own
   * arrows, Home/End and Return take over from there. Scratch is the tree's
   * first row, so the tree is never empty and there is always somewhere to land.
   */
  const focusSelected = useCallback(() => {
    const tree = treeRef.current;
    const items = tree ? treeContextButtons(tree) : [];
    (items.find((item) => item.tabIndex === 0) ?? items[0])?.focus();
  }, [treeRef]);

  useLayoutEffect(() => {
    const tree = treeRef.current;
    if (!tree) return;
    const items = treeContextButtons(tree);
    const previousId = treeFocusId.current;
    const requested = previousId
      ? items.find((item) => item.dataset.treeItemId === previousId)
      : undefined;
    const selected = items.find(
      (item) =>
        item
          .closest<HTMLElement>("[role=treeitem]")
          ?.getAttribute("aria-selected") === "true",
    );
    const target = requested ?? selected ?? items[0];
    setTreeTabStop(tree, target);
    if (!target) {
      treeFocusId.current = undefined;
      return;
    }
    const active = document.activeElement;
    // The keyboard was on a row that is not there any more. Either it went
    // (a close): the tab stop's row takes it. Or it moved — a lane
    // change draws the row anew under another heading — and it is still
    // here by its id: the keyboard goes with it.
    const lost =
      Boolean(previousId) &&
      treeHadFocus.current &&
      (active === document.body || active === tree || active === null);
    // Only when the keyboard was in the tree: a row closed while
    // the person is elsewhere (the page blurred)
    // takes nothing anywhere.
    const activeWasRemoved =
      Boolean(previousId) &&
      treeHadFocus.current &&
      !requested &&
      (active === document.body || active === tree || tree.contains(active));
    treeFocusId.current = target.dataset.treeItemId;
    if (activeWasRemoved || (lost && requested !== undefined)) target.focus();
  }, [context, snapshot.workspaces, groupShape, treeRef]);

  const treeProps: TreeProps = {
    onFocusCapture: (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
        "[data-tree-item-id]",
      );
      if (!button) return;
      const treeItemId = button.dataset.treeItemId;
      if (!treeItemId) return;
      treeFocusId.current = treeItemId;
      treeHadFocus.current = true;
      setTreeTabStop(event.currentTarget, button);
    },
    onBlurCapture: (event) => {
      const tree = event.currentTarget;
      const next = event.relatedTarget;
      if (next instanceof Node && tree.contains(next)) return;
      const left = event.target;
      // Removed while focused: not a decision to leave.
      queueMicrotask(() => {
        if (left.isConnected) treeHadFocus.current = false;
      });
    },
    onKeyDown: (event) => {
      if (
        isImeComposing(event.nativeEvent) ||
        event.target instanceof HTMLInputElement
      ) {
        return;
      }
      const active = event.currentTarget.ownerDocument
        .activeElement as HTMLElement | null;
      const activeItem = active?.closest<HTMLButtonElement>(
        "[data-tree-item-id]",
      );
      if (!activeItem || activeItem.parentElement?.closest("[role=dialog]")) {
        return;
      }
      // `move:up` and `move:down` (Option with the arrow) move the row
      // instead of moving to it — the drag, under a key, so that a list
      // nobody can drag is still a list that can be arranged. The chord
      // `Cmd+Q Alt+↑` raises the same intent through the same rule; this is
      // the version that needs no prefix once the keyboard is already in the
      // tree.
      const way = placeCommandOf("move", event.nativeEvent);
      if (way === "up" || way === "down") {
        event.preventDefault();
        const treeItemId = activeItem.dataset.treeItemId;
        const source = treeItemId
          ? sourceOfTreeItem(snapshot, treeItemId)
          : undefined;
        const intent = source
          ? moveIntent(snapshot, source, way === "down" ? 1 : -1)
          : undefined;
        // The roving tab stop is keyed to the row's id, and the row
        // keeps its id wherever it lands, so the keyboard follows it
        // without anything here having to put it back.
        if (intent) dispatch(intent);
        return;
      }
    },
  };

  return { focusSelected, treeProps };
}
