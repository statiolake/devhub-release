/**
 * What an Editor page hears of its Workspace's layout tree
 * (`docs/panes.md`): its tabs and the pane with the
 * keyboard, from the window's arrangement, where a tree is said
 * (`treeOf`), with what its panes are called, from the app's snapshot
 * (`treeTabsOf`); and where each of its windows is drawn, from the slots
 * its panes hold (`slots.ts`). The window's document mounts every Editor
 * with these; so does the Editor's own test page, on its stand-in of the
 * bridge.
 */

import { workspaceById } from "../../ipc/snapshotReading";
import type { WorkspaceId } from "../../model/ids";
import type { ShellBridge } from "../../ipc/contract";
import { treeOf, type WindowArrangementWire } from "../../ipc/window";
import type { AppSnapshotWire } from "../../ipc/appShell";
import type { EditorMountOptions } from "../../editor/page/mount";
import { treeTabsOf } from "../../editor/session/treeTabs";
import { watchSlots } from "./slots";

export function editorTreeOptions(
  bridge: Pick<ShellBridge, "onSnapshot" | "onWindowArrangement">,
  workspaceId: WorkspaceId,
): Pick<EditorMountOptions, "tree" | "slots"> {
  return {
    tree: (listener) => {
      let arrangement: WindowArrangementWire | undefined;
      let snapshot: AppSnapshotWire | undefined;
      const heard = () => {
        // Its tree is not known before the arrangement is.
        if (arrangement === undefined) return;
        listener(
          treeTabsOf(
            treeOf(arrangement, workspaceId),
            workspaceById(snapshot, workspaceId)?.faces ?? {},
          ),
        );
      };
      const offArrangement = bridge.onWindowArrangement((now) => {
        arrangement = now;
        heard();
      });
      const offSnapshot = bridge.onSnapshot((now) => {
        snapshot = now;
        heard();
      });
      return () => {
        offArrangement();
        offSnapshot();
      };
    },
    slots: (listener) =>
      watchSlots("editor", ({ workspaceId: of, page }, slot) => {
        if (of === workspaceId) listener(page.id, slot);
      }),
  };
}
