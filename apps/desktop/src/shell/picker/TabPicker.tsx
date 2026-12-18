/**
 * "Go to…": every workspace and Agent, as one list.
 *
 * `Cmd+Q G`. Stepping (`Cmd+N`, `[`, `Shift+N`) is for the neighbour you can
 * see; this is for the one you can name, and past three or four workspaces it
 * is the only one of the two that scales.
 *
 * The same picker as everything else, so `Return` activates and
 * `Command-Shift-Return` mounts an Agent beside its workbench — the two gestures the
 * workspace picker already has, meaning the same two things. On a workspace row
 * that modifier means nothing and is ignored, exactly as it is
 * everywhere else a row has only one way to be taken; the footer says so rather
 * than the rows quietly differing.
 */

import { useMemo } from "react";
import { Picker, type PickerItem } from "../components/shell/Picker";
import { usePicker } from "./PickerContext";
import { sidebarOrder, sidebarWorkspaces } from "../../ipc/appShell";
import { searchText } from "../../model/fuzzy";
import { Glyph } from "../components/sidebar/icons";
import { StatusMark, agentStatus } from "../components/StatusMark";
import { agentWord } from "../components/sidebar/status";
import { rowIdentity } from "../components/sidebar/rowDescription";
import { leaves } from "../../model/layoutTree";
import { treeOf } from "../../ipc/contract";
import { useWindowLayout } from "../window/arrangement";
import { PageKindGlyph } from "../pane/PaneHandle";

const EMPTY: readonly never[] = [];

export interface TabPickerProps {
  readonly onDismiss: () => void;
}

/** `workspace:<id>` and `agent:<id>`, so one list can hold both kinds. */
function rowId(kind: "workspace" | "agent", id: string): string {
  return `${kind}:${id}`;
}

export function TabPicker({ onDismiss }: TabPickerProps) {
  const { state, dispatch } = usePicker();
  // Each Workspace's tabs, from where its tree is said (the arrangement).
  const arrangement = useWindowLayout((layout) => layout.arrangement);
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
      const tree = treeOf(arrangement, workspace.id);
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
        // What it holds: its tabs, each with the pages it shows.
        ...(tree === undefined
          ? {}
          : {
              preview: {
                kind: "tabs" as const,
                title: workspace.label,
                tabs: tree.tabs.map((tab, index) => {
                  const panes = leaves({ tabs: [tab], active: 0 });
                  const labels = workspace.terminalLabels ?? {};
                  return {
                    name:
                      tab.name ??
                      labels[tab.focused] ??
                      `タブ ${String(index + 1)}`,
                    current: index === tree.active,
                    pages: panes.map((pane) => ({
                      glyph: <PageKindGlyph of={pane.of} />,
                      label: labels[pane.id] ?? "",
                    })),
                  };
                }),
              },
            }),
      });
      for (const agent of workspace.agents) {
        rows.push({
          id: rowId("agent", agent.id),
          label: agent.displayName,
          glyph: (
            <StatusMark
              status={agentStatus(agent.status, agent.unread)}
              word={agentWord(agent.status, agent.unread)}
            />
          ),
          // Which workspace it is in, because an Agent's name says nothing
          // about where it is working and two workspaces may each have a
          // "Claude".
          detail: agent.activity
            ? `${workspace.label} — ${agent.activity}`
            : workspace.label,
          // Its name and its Workspace's: "claude dev" finds the Claude in
          // devhub.
          searchText: searchText([agent.displayName, workspace.label]),
          // Named, not drawn still: its status, where it works and what
          // it is doing.
          preview: {
            kind: "page" as const,
            glyph: (
              <StatusMark
                status={agentStatus(agent.status, agent.unread)}
                word={agentWord(agent.status, agent.unread)}
              />
            ),
            title: agent.displayName,
            lines: [
              agentWord(agent.status, agent.unread),
              workspace.label,
              ...(agent.activity ? [agent.activity] : []),
            ],
          },
        });
      }
    }
    return rows;
  }, [workspaces, scratchWorkspaceId, arrangement]);

  return (
    <Picker
      // Each row says what it holds: a Workspace's tabs, an Agent's state.
      preview="rows"
      title="移動"
      question={undefined}
      items={items}
      emptyNoMatch="一致するものはありません。"
      onChoose={({ id }) => {
        const [kind, value] = id.split(":");
        if (kind === "agent") {
          void dispatch({
            type: "select_context",
            context: { kind: "agent", agentId: value },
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
