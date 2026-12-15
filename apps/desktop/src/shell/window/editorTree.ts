/**
 * What an Editor page hears of its Workspace's layout tree
 * (`docs/decisions/layout.md`, step 4): its tabs and the pane with the
 * keyboard, from the window's arrangement, where a tree is said
 * (`treeOf`), with what its panes are called, from the app's snapshot
 * (`treeTabsOf`); and where each of its windows is drawn, from the slots
 * its panes hold (`slots.ts`). The window's document mounts every Editor
 * with these; so does the Editor's own test page, on its stand-in of the
 * bridge.
 */

import {
  treeOf,
  type ShellBridge,
  type WindowArrangementWire,
} from "../../ipc/contract";
import type { AppSnapshot } from "../../ipc/appShell";
import type { EditorMountOptions } from "../../editor/page/mount";
import { treeTabsOf } from "../../editor/session/treeTabs";
import { watchSlots } from "./slots";

export function editorTreeOptions(
  bridge: Pick<
    ShellBridge,
    | "onSnapshot"
    | "getSnapshot"
    | "onWindowArrangement"
    | "getWindowArrangement"
  >,
  workspaceId: string,
): Pick<EditorMountOptions, "tree" | "readTree" | "slots"> {
  // The newest of each, whichever way it came: one asked for is not
  // ordered against one pushed.
  let arrangement: WindowArrangementWire | undefined;
  let snapshot: AppSnapshot | undefined;
  const hearing = new Set<() => void>();
  const tell = () => {
    for (const heard of hearing) heard();
  };
  const arranged = (now: WindowArrangementWire) => {
    if (arrangement !== undefined && now.revision < arrangement.revision)
      return;
    arrangement = now;
    tell();
  };
  const projected = (now: AppSnapshot) => {
    if (snapshot !== undefined && now.revision < snapshot.revision) return;
    snapshot = now;
    tell();
  };
  return {
    tree: (listener) => {
      const heard = () => {
        // Its tree is not known before the arrangement is.
        if (arrangement === undefined) return;
        listener(
          treeTabsOf(
            treeOf(arrangement, workspaceId),
            snapshot?.workspaces.find((one) => one.id === workspaceId)
              ?.terminalLabels,
          ),
        );
      };
      hearing.add(heard);
      const offArrangement = bridge.onWindowArrangement(arranged);
      const offSnapshot = bridge.onSnapshot(projected);
      void bridge.getSnapshot().then(projected);
      return () => {
        hearing.delete(heard);
        offArrangement();
        offSnapshot();
      };
    },
    // Asked after the answer, so read after it: what main pushed is not
    // ordered before an invoke's answer.
    readTree: async () => {
      const [nowArranged, nowProjected] = await Promise.all([
        bridge.getWindowArrangement(),
        bridge.getSnapshot(),
      ]);
      if (snapshot === undefined || nowProjected.revision >= snapshot.revision)
        snapshot = nowProjected;
      arranged(nowArranged);
      // Told even when nothing is newer: the caller waits on this reading.
      if (arrangement !== nowArranged) tell();
    },
    slots: (listener) =>
      watchSlots("editor", (workspace, page, slot) => {
        if (workspace === workspaceId) listener(Number(page), slot);
      }),
  };
}
