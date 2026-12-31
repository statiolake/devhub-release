/**
 * "Go to…": every Workspace and Agent, as one list, and once something is
 * typed every tab and open task too, by their names, gathered by Workspace
 * (a task under its member's, the Orchestrator's while it has none here).
 *
 * `open_tab_picker`. Stepping (`next_tab`) is for the neighbour you can
 * see; this is for the one you can name, and past three or four workspaces it
 * is the only one of the two that scales.
 *
 * `docs/window-and-pages.md` has the order it opens in, which it keeps.
 */

import { agentsOf, snapshotIn } from "../../ipc/snapshotReading";
import { goTo } from "../../model/intents";
import { useMemo, useRef } from "react";
import { type AppSnapshotWire, type ContextWire } from "../../ipc/appShell";
import { memberAgent } from "../../ipc/boardReading";
import {
  NOTHING_LISTED,
  Picker,
  type PickerItem,
} from "../components/shell/Picker";
import { usePicker } from "./PickerContext";
import { tabTitle, tabPlace } from "../../model/tabNames";
import { listedAgents, workspacesAsListed } from "../../model/sidebarOrder";
import { pageOf } from "../../model/workspacePages";
import type { PaneNode } from "../../model/layoutShape";
import { searchNames } from "../../model/fuzzy";
import { Glyph } from "../components/sidebar/icons";
import { StatusMark } from "../components/StatusMark";
import { ownMark } from "../components/sidebar/status";
import { rowIdentity } from "../components/sidebar/rowDescription";
import {
  panesOfTab,
  focusedInTab,
  type PaneOfWorkspace,
} from "../../model/layoutShape";
import { treeOf } from "../../ipc/window";
import { useWindowLayout } from "../window/arrangement";
import { PageKindGlyph } from "../pane/PaneHandle";
import { useModel } from "../model/documentModel";
import type { TaskId } from "../../model/ids";
import { taskView } from "../agents/orchestratorHistory";
import { shellBridge } from "../window/bridge";
import { ORCHESTRATOR_NAME } from "../../model/windowTitles";

const EMPTY: readonly never[] = [];

export interface TabPickerProps {
  readonly onDismiss: () => void;
}

type TabRowTarget =
  | Extract<ContextWire, { kind: "workspace" | "agent" }>
  /** `paneId`: the one with its tab's keys. */
  | ({ readonly kind: "tab" } & PaneOfWorkspace)
  | { readonly kind: "task"; readonly id: TaskId };

function rowId(to: TabRowTarget): string {
  switch (to.kind) {
    case "workspace":
      return `workspace:${to.workspaceId}`;
    case "agent":
      return `agent:${to.agentId}`;
    case "tab":
      return `tab:${to.workspaceId}/${to.paneId}`;
    case "task":
      return `task:${to.id}`;
  }
}

function rowOf(context: ContextWire): string | undefined {
  return context.kind === "agent" || context.kind === "workspace"
    ? rowId(context)
    : undefined;
}

interface TabRow extends PickerItem {
  readonly to: TabRowTarget;
}

/** Where each row comes, by its id; a row it does not name comes after those, in the list's own order. */
export function goToOrder(
  snapshot: Pick<AppSnapshotWire, "workspaces" | "selection" | "visited">,
): (id: string) => number {
  const agents = agentsOf(snapshot);
  const waits = [
    ...agents.filter((agent) => agent.drawn.status === "waiting"),
    ...agents.filter((agent) => agent.drawn.unread !== undefined),
  ].map((agent) => rowId({ kind: "agent", agentId: agent.id }));
  const been = (snapshot.visited ?? []).map(rowOf);
  const here = rowOf(snapshot.selection.context);
  const first = [...new Set([...waits, ...been])].filter((id) => id !== here);
  return (id) => {
    if (id === here) return first.length + 1;
    const at = first.indexOf(id);
    return at === -1 ? first.length : at;
  };
}

export function TabPicker({ onDismiss }: TabPickerProps) {
  const { state, dispatch, reportFailure } = usePicker();
  const board = useModel(["board"], (one) => one.board);
  // Each Workspace's tabs, from where its tree is said (the arrangement).
  const arrangement = useWindowLayout((layout) => layout.arrangement);
  // Before the first projection there is nothing to list. The sheet still
  // stands, since it was asked for.
  const snapshot = snapshotIn(state);
  const workspaces = useMemo(
    () => (snapshot === undefined ? EMPTY : workspacesAsListed(snapshot)),
    [snapshot],
  );
  const order = useRef<((id: string) => number) | undefined>(undefined);
  if (order.current === undefined && snapshot !== undefined)
    order.current = goToOrder(snapshot);
  const scratchWorkspaceId = snapshot?.scratchWorkspaceId;

  // Each row leads with the mark its Sidebar row leads with, so the list reads
  // as the Sidebar it lists.
  const items = useMemo(() => {
    const rows: TabRow[] = [];
    const row = (to: TabRowTarget, item: Omit<PickerItem, "id">): void => {
      rows.push({ ...item, id: rowId(to), to });
    };
    const headings = new Map<string, string>();
    for (const workspace of workspaces) {
      const tree = treeOf(arrangement, workspace.id);
      const layout = tree?.layout;
      const strip = layout?.tabs ?? [];
      const faces = workspace.faces ?? {};
      const glyphIn = ({ pageId }: PaneNode) => (
        <PageKindGlyph
          glyph={faces[pageId]?.glyph ?? pageOf(tree!, pageId).content.kind}
        />
      );
      const labelIn = ({ pageId }: PaneNode) => faces[pageId]?.label ?? "";
      // Two of one name are told apart by their folders.
      const within = workspaces.some(
        (one) => one !== workspace && one.label === workspace.label,
      )
        ? `${workspace.label} — ${workspace.displayRoot}`
        : workspace.label;
      headings.set(workspace.id, within);
      const agents = listedAgents(workspace.agents);
      const tabs = strip.map((tab, index) => ({
        name: tabTitle(tab, faces, index),
        current: tab.id === layout?.activeId,
        pages: panesOfTab(tab).map((pane) => ({
          glyph: glyphIn(pane),
          label: labelIn(pane),
        })),
      }));
      row(
        { kind: "workspace", workspaceId: workspace.id },
        {
          within,
          place: true,
          label: workspace.label,
          glyph: (
            <Glyph name={rowIdentity(workspace, scratchWorkspaceId).glyph} />
          ),
          detail: workspace.displayRoot,
          // Its folder and what the Sidebar calls it, as every list finds a
          // folder (`names`): two worktrees of one repository are two rows
          // whose labels differ by very little.
          names: searchNames([workspace.root, workspace.label]),
          ...(layout === undefined
            ? {}
            : {
                preview: {
                  kind: "tabs" as const,
                  title: workspace.label,
                  tabs,
                },
              }),
        },
      );
      for (const agent of agents) {
        row(
          { kind: "agent", agentId: agent.id },
          {
            within,
            label: agent.name,
            glyph: <StatusMark {...ownMark(agent)} />,
            // Which workspace it is in, because an Agent's name says nothing
            // about where it is working and two workspaces may each have a
            // "Claude".
            detail: agent.activity
              ? `${workspace.label} — ${agent.activity}`
              : workspace.label,
            // Its name and its Workspace's: "claude dev" finds the Claude in
            // devhub.
            names: searchNames([agent.name, workspace.label]),
            preview: {
              kind: "page" as const,
              glyph: <StatusMark {...ownMark(agent)} />,
              title: agent.name,
              lines: [
                ownMark(agent).word,
                workspace.label,
                ...(agent.activity ? [agent.activity] : []),
              ],
            },
          },
        );
      }
      for (const [index, tab] of strip.entries()) {
        const panes = panesOfTab(tab);
        const focused = focusedInTab(tab)!;
        const { content } = pageOf(tree!, focused.pageId);
        // An Agent alone in its tab is found by its own row.
        if (
          panes.length === 1 &&
          content.kind === "agent" &&
          agents.some((agent) => agent.id === content.agentId)
        )
          continue;
        const { name } = tabs[index]!;
        row(
          { kind: "tab", workspaceId: workspace.id, paneId: tab.focusedId },
          {
            within,
            needsQuery: true,
            label: name,
            glyph: glyphIn(focused),
            detail: tabPlace(index),
            // Its name and those of the panes in it; not its Workspace's,
            // which is typed to go to the Workspace.
            names: searchNames([name, ...panes.map(labelIn)]),
            preview: {
              kind: "tabs" as const,
              title: workspace.label,
              tabs: [tabs[index]!],
            },
          },
        );
      }
    }
    for (const task of board.tasks) {
      row(
        { kind: "task", id: task.id },
        {
          within:
            headings.get(memberAgent(task)?.workspaceId ?? "") ??
            ORCHESTRATOR_NAME,
          needsQuery: true,
          label: task.title,
          glyph: <Glyph name="orchestrator" />,
          detail: `タスク ${String(task.number)}`,
          names: searchNames([task.title, String(task.number)]),
        },
      );
    }
    const place = order.current;
    if (place !== undefined) rows.sort((a, b) => place(a.id) - place(b.id));
    return rows as readonly TabRow[];
  }, [workspaces, scratchWorkspaceId, arrangement, board.tasks]);

  return (
    <Picker
      preview={{ kind: "rows" }}
      title="移動"
      question={undefined}
      items={items}
      emptyNoMatch={NOTHING_LISTED.emptyNoMatch}
      onChoose={({ row: { to } }) => {
        if (to.kind === "agent" || to.kind === "workspace") {
          void dispatch(goTo(to));
        } else if (to.kind === "tab") {
          const { workspaceId, paneId } = to;
          void dispatch(goTo({ kind: "workspace", workspaceId }))
            .then(() => shellBridge().paneAct(workspaceId, ["focus", paneId]))
            .catch(reportFailure);
        } else {
          void dispatch({
            kind: "show_orchestrator_view",
            view: taskView(to.id),
            reason: "explicit",
          });
        }
        onDismiss();
      }}
      onCancel={onDismiss}
    />
  );
}
