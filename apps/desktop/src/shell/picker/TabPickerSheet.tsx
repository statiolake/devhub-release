/**
 * "Go to…": every workspace and Agent, as one list.
 *
 * `Cmd+Q G`. Stepping (`Cmd+N`, `[`, `Shift+N`) is for the neighbour you can
 * see; this is for the one you can name, and past three or four workspaces it
 * is the only one of the two that scales.
 *
 * The same picker as everything else, so `Return` activates and
 * `Option-Return` mounts an Agent beside its workbench — the two gestures the
 * workspace picker already has, meaning the same two things. On a workspace row
 * the Option modifier means nothing and is ignored, exactly as it is
 * everywhere else a row has only one way to be taken; the footer says so rather
 * than the rows quietly differing.
 */

import { useMemo } from "react";
import { Picker, type PickerItem } from "../components/shell/Picker";
import { usePicker } from "./PickerContext";
import { sidebarOrder, sidebarWorkspaces } from "../../ipc/appShell";
import { displayKeys } from "../../model/keyNotation";
import { searchText } from "../../model/fuzzy";
import { Glyph } from "../components/sidebar/icons";
import { StatusMark } from "../components/sidebar/StatusMark";
import { rowIdentity } from "../components/sidebar/rowDescription";

const EMPTY: readonly never[] = [];

export interface TabPickerSheetProps {
  readonly onDismiss: () => void;
}

/** `workspace:<id>` and `agent:<id>`, so one list can hold both kinds. */
function rowId(kind: "workspace" | "agent", id: string): string {
  return `${kind}:${id}`;
}

export function TabPickerSheet({ onDismiss }: TabPickerSheetProps) {
  const { state, dispatch } = usePicker();
  // Before the first projection there is nothing to list. The sheet still
  // stands — it was asked for — and shows its own "nothing to go to" line.
  // In the Sidebar's order — Scratch first — which is also the order main
  // counts entries in (`sidebarWorkspaces`). Scratch is named "Scratch" by main.
  const workspaces = useMemo(() => {
    if (state.status !== "ready") return EMPTY;
    return sidebarOrder(sidebarWorkspaces(state.snapshot));
  }, [state]);
  const scratchWorkspaceId =
    state.status === "ready" ? state.snapshot.scratchWorkspaceId : "";

  // Each row leads with the mark its Sidebar row leads with — Scratch's
  // terminal, a Workspace's folder or host, an Agent's status — so the
  // list reads as the Sidebar it lists.
  const items = useMemo((): readonly PickerItem[] => {
    const rows: PickerItem[] = [];
    for (const workspace of workspaces) {
      rows.push({
        id: rowId("workspace", workspace.id),
        label: workspace.label,
        glyph: (
          <Glyph name={rowIdentity(workspace, scratchWorkspaceId).glyph} />
        ),
        detail: workspace.selectedPath,
        // Its folder and what the Sidebar calls it, as every list finds a
        // folder (`searchText`): two worktrees of one repository are two rows
        // whose labels differ by very little.
        searchText: searchText([workspace.root, workspace.label]),
      });
      for (const agent of workspace.agents) {
        rows.push({
          id: rowId("agent", agent.id),
          label: agent.displayName,
          glyph: <StatusMark status={agent.status} unread={agent.unread} />,
          // Which workspace it is in, because an Agent's name says nothing
          // about where it is working and two workspaces may each have a
          // "Claude".
          detail: agent.activity
            ? `${workspace.label} — ${agent.activity}`
            : workspace.label,
          // Its name and its Workspace's: "claude dev" finds the Claude in
          // devhub.
          searchText: searchText([agent.displayName, workspace.label]),
        });
      }
    }
    return rows;
  }, [workspaces, scratchWorkspaceId]);

  return (
    <Picker
      title="移動"
      question={undefined}
      items={items}
      emptyNoMatch="一致するものはありません。"
      note={`${displayKeys("⌥↩")} でエージェントをエディタの横に開きます。`}
      onChoose={({ id, split }) => {
        const [kind, value] = id.split(":");
        if (kind === "agent") {
          void dispatch({
            type: "select_context",
            context: { kind: "agent", agentId: value },
            split,
            // Chosen by name: a place in Back and Forward at once.
            reason: "explicit",
          });
        } else if (kind === "workspace") {
          void dispatch({
            type: "select_context",
            context: { kind: "workspace", workspaceId: value },
            reason: "explicit",
          });
        } else {
          throw new Error(`Go to chose a row it never listed: ${id}`);
        }
        onDismiss();
      }}
      onCancel={onDismiss}
    />
  );
}
