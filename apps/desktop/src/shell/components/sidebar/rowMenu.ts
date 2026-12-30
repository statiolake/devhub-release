/**
 * What a right-click on a Sidebar row offers, and how any part of the shell
 * puts a menu up (`openRowMenu`).
 *
 * The menu is main's to draw (`main/shell/contextMenu.ts` says why). What is in
 * it is decided here, and each item's act is dispatched the way the row's own
 * buttons dispatch: only the id and the label cross, so the row's actions and
 * the menu's cannot drift apart.
 */

import type { AgentId } from "../../../model/ids";
import {
  RESTART_SESSION_LABEL,
  OPEN_CLI_LABEL,
  CLOSE_AGENT_LABEL,
} from "../../../model/noticeWords";
import type { Point } from "../../../model/geometry";
import type { OwnPlaces } from "../../../model/sidebarOrder";
import type { AgentWire, WorkspaceWire } from "../../../ipc/appShell";
import { formatDevhubLink } from "../../../model/devhubLink";
import { commandLabel, commandTitle } from "../../../model/commands";
import { agentRestart } from "../../../model/agent";
import {
  agentOffers,
  HAND_OVER_LABEL,
  ordinaryWorkspace,
  workspaceOffers,
} from "../../../model/rowOffers";
import { isClosing } from "../../../model/close";
import {
  copyLinkItems,
  openLinkMenu,
  type LinkMenuItem,
} from "../../conversation/linkMenu";
import { documentModel } from "../../model/documentModel";
import { shellBridge } from "../../window/bridge";
import { CLOSE_WORKSPACE } from "../../../model/closing";
import type { RowContextValue } from "./rowContext";

export type CopyLink = (link: string, markdown: boolean) => void;

export type RowMenuItem = Omit<LinkMenuItem, "copyKey">;

export function openRowMenu(items: readonly RowMenuItem[], at: Point): void {
  openLinkMenu(items, at, {
    showContextMenu: (request) => shellBridge().showContextMenu(request),
    reportFailure: (error) => {
      documentModel().raise(error);
    },
  });
}

export function workspaceMenuItems(
  workspace: WorkspaceWire,
  actions: {
    readonly close: (workspace: WorkspaceWire) => void;
    readonly deletesWorktree: boolean;
    readonly places: OwnPlaces;
    readonly dispatch: RowContextValue["dispatch"];
    readonly copyLink?: CopyLink;
    readonly attachContainer: (workspace: WorkspaceWire) => void;
    /** Absent where the page may not run it (the phone draws no group). */
    readonly openGroup?: (workspace: WorkspaceWire) => void;
  },
): RowMenuItem[] {
  const items: RowMenuItem[] = [];
  const { openGroup, places } = actions;
  if (ordinaryWorkspace(workspace.id, places)) {
    if (openGroup !== undefined)
      items.push({
        id: "show_group",
        label: commandTitle("show_group"),
        run: () => {
          openGroup(workspace);
        },
      });
    if (workspaceOffers("toggle_workspace_managed", workspace, places))
      items.push({
        id: "manage",
        label: HAND_OVER_LABEL,
        run: () => {
          actions.dispatch({
            kind: "set_workspace_managed",
            workspaceId: workspace.id,
            managed: true,
          });
        },
      });
    items.push({
      id: "attach_container",
      label: commandTitle("attach_container"),
      run: () => {
        actions.attachContainer(workspace);
      },
    });
    if (workspaceOffers("detach_container", workspace, places)) {
      items.push({
        id: "detach_container",
        label: commandTitle("detach_container"),
        run: () => {
          actions.dispatch({
            kind: "set_workspace_container",
            workspaceId: workspace.id,
          });
        },
      });
    }
    if (actions.copyLink !== undefined)
      items.push(
        ...copyLinkItems(
          formatDevhubLink({ kind: "workspace", workspace: workspace.id }),
          actions.copyLink,
        ),
      );
    items.push({
      // The ellipsis: a question may follow.
      id: "close-workspace",
      separatorBefore: true,
      label: actions.deletesWorktree
        ? "ワークツリーを閉じる…"
        : `${CLOSE_WORKSPACE}…`,
      run: () => {
        actions.close(workspace);
      },
    });
  }
  return items;
}

/** Wherever the Agent has a menu: its row, its pane (`docs/group-chat.md`). */
export function groupAgentItem(
  agentId: AgentId,
  failed: (error: unknown) => void,
): RowMenuItem {
  return {
    id: "group",
    label: commandLabel("group_agent"),
    run: () => {
      shellBridge().chooseGrouping(agentId).catch(failed);
    },
  };
}

/**
 * What a right-click on an Agent offers. `group` is absent where the page may
 * not run it, as the Workspace's is.
 */
export function agentMenuItems(
  agent: AgentWire,
  dispatch: RowContextValue["dispatch"],
  onRename: (agent: AgentWire) => void,
  onOpenCli: (agent: AgentWire) => void,
  copyLink?: CopyLink,
  orchestratorAgentId?: AgentId,
  group?: RowMenuItem,
): RowMenuItem[] {
  const items: RowMenuItem[] = [
    {
      id: "rename",
      label: commandLabel("rename_selection"),
      run: () => {
        onRename(agent);
      },
    },
  ];
  if (!agent.drawn.unread) {
    items.push({
      id: "unread",
      label: commandLabel("mark_agent_unread"),
      run: () => {
        dispatch({ kind: "mark_agent_unread", agentId: agent.id });
      },
    });
  }
  if (agentRestart(agent).kind === "available") {
    items.push({
      id: "restart",
      label: RESTART_SESSION_LABEL,
      run: () => {
        dispatch({ kind: "restart_agent", agentId: agent.id });
      },
    });
  }
  if (agentOffers("open_cli_in_terminal", agent, orchestratorAgentId)) {
    items.push({
      id: "open-cli",
      label: OPEN_CLI_LABEL,
      run: () => {
        onOpenCli(agent);
      },
    });
  }
  if (group !== undefined) items.push(group);
  if (agentOffers("toggle_workspace_managed", agent, orchestratorAgentId))
    items.push({
      id: "manage",
      label: HAND_OVER_LABEL,
      run: () => {
        dispatch({
          kind: "set_agent_managed",
          agentId: agent.id,
          managed: true,
        });
      },
    });
  if (copyLink !== undefined)
    items.push(
      ...copyLinkItems(
        formatDevhubLink({ kind: "agent", agent: agent.id }),
        copyLink,
      ),
    );
  if (!isClosing(agent)) {
    items.push({
      id: "close",
      separatorBefore: true,
      label:
        agent.close.kind === "failed" ? "もう一度閉じる" : CLOSE_AGENT_LABEL,
      run: () => {
        dispatch({ kind: "request_close_agent", agentId: agent.id });
      },
    });
  }
  return items;
}

export function orchestratorMenuItems(actions: {
  readonly orchestratorAgentId: AgentId | undefined;
  readonly restart: (clean: boolean) => void;
}): RowMenuItem[] {
  const items: RowMenuItem[] = [];
  if (actions.orchestratorAgentId !== undefined) {
    items.push(
      {
        id: "orchestrator_restart",
        label: commandTitle("orchestrator_restart"),
        run: () => {
          actions.restart(false);
        },
      },
      {
        id: "orchestrator_clean_restart",
        label: commandTitle("orchestrator_clean_restart"),
        separatorBefore: true,
        run: () => {
          actions.restart(true);
        },
      },
    );
  }
  return items;
}
