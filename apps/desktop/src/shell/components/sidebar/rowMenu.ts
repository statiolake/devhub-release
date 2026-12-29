/**
 * The menus of the shell: what a right-click on a Sidebar row offers, and how
 * any part of the shell puts one up (`openRowMenu`: a pane's handle, the
 * browser's other new tabs).
 *
 * A native menu, put up by main (`main/shell/contextMenu.ts`): it is above
 * every view, and it answers the keyboard the way every other Mac menu does.
 *
 * What is in it is still decided here, and each item's act is still a
 * function here, dispatched exactly the way the row's own buttons dispatch:
 * only the id and the label cross to main, and the id that comes back says
 * which act to run. So the row's actions and the menu's cannot drift apart.
 */

import type { AgentId } from "../../../model/ids";
import {
  RESTART_SESSION_LABEL,
  OPEN_CLI_LABEL,
  CLOSE_AGENT_LABEL,
} from "../../../model/noticeWords";
import type { Point } from "../../../model/geometry";
import type { OwnPlaces } from "../../../model/sidebarOrder";
import type {
  AgentWire,
  AppIntentWire,
  WorkspaceWire,
} from "../../../ipc/appShell";
import { formatDevhubLink, type DevhubLink } from "../../../model/devhubLink";
import { commandLabel, commandTitle } from "../../../model/commands";
import { agentRestart } from "../../../model/agent";
import {
  agentOffers,
  HAND_OVER_LABEL,
  ordinaryWorkspace,
  workspaceOffers,
} from "../../../model/rowOffers";
import { isClosing } from "../../../model/close";
import { openLinkMenu, type LinkMenuItem } from "../../conversation/linkMenu";
import { documentModel } from "../../model/documentModel";
import { shellBridge } from "../../window/bridge";
import { CLOSE_WORKSPACE } from "../../../model/closing";

/**
 * Put a `devhub:` link to a row on the clipboard: canonical, or as
 * Markdown with the row's name. Main writes it and says so
 * (`SidebarBridge.copyDevhubLink`), as `Cmd+Q Y` / `Shift+Y` do for the
 * selection.
 */
export type CopyLink = (link: string, markdown: boolean) => void;

/** Copy Link and Copy Markdown Link, for one place. */
export function copyLinkItems(
  link: DevhubLink,
  copyLink: CopyLink,
): RowMenuItem[] {
  const text = formatDevhubLink(link);
  return [
    {
      id: "copy_link",
      label: commandTitle("copy_link"),
      run: () => {
        copyLink(text, false);
      },
    },
    {
      id: "copy_markdown_link",
      label: commandTitle("copy_markdown_link"),
      run: () => {
        copyLink(text, true);
      },
    },
  ];
}

/**
 * One item. `separatorBefore`: it stands apart from what is above, as the
 * destructive ones do, last.
 */
export type RowMenuItem = Omit<LinkMenuItem, "copyKey">;

/**
 * Put the menu up at the click that opened it, in the window's coordinates,
 * and run what is chosen, as a link's menu does. A menu that could not be put
 * up is said.
 */
export function openRowMenu(items: readonly RowMenuItem[], at: Point): void {
  openLinkMenu(
    items,
    at,
    (request) => shellBridge().showContextMenu(request),
    (error) => {
      documentModel().raise(error);
    },
  );
}

/**
 * What a right-click on a Workspace offers: on every Workspace but Scratch,
 * which is today's folder and is never closed, its group chat
 * (`show_group`, `docs/group-chat.md`), Manage with Orchestrator
 * while it is not managed (`Workspace.managed`, which `Cmd+Q Shift+M` sets
 * too; nothing takes it out) and the close the row's own button is. Empty
 * for Scratch.
 */
export function workspaceMenuItems(
  workspace: WorkspaceWire,
  actions: {
    /** The row's close (`onCloseWorkspace`): one path, whatever the state. */
    readonly close: (workspace: WorkspaceWire) => void;
    /** Closing deletes the folder (`closingDeletesWorktree`), and says so. */
    readonly deletesWorktree: boolean;
    /** Which rows are DevHub's own (the snapshot). */
    readonly places: OwnPlaces;
    /** Raise an intent: `set_workspace_managed`, as the chord does. */
    readonly dispatch: (intent: AppIntentWire) => void;
    /** Copy Link: absent, the menu has none. */
    readonly copyLink?: CopyLink;
    /** Attach Container…: main asks which, on the Workspace's machine. */
    readonly attachContainer: (workspace: WorkspaceWire) => void;
    /**
     * Show the row's group chat: `show_group`, on this Workspace. Absent,
     * the menu has none: the page may not run it (the phone draws no group).
     */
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
            type: "set_workspace_managed",
            workspaceId: workspace.id,
            managed: true,
          });
        },
      });
    items.push({
      // The ellipsis is the row button's promise: a question follows.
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
            type: "set_workspace_container",
            workspaceId: workspace.id,
          });
        },
      });
    }
    if (actions.copyLink !== undefined)
      items.push(
        ...copyLinkItems(
          { kind: "workspace", workspace: workspace.id },
          actions.copyLink,
        ),
      );
    items.push({
      // The ellipsis is the row button's promise: a question may follow.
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

/**
 * An Agent put together with another as a group, wherever the Agent has a
 * menu (its row, its pane): main asks which other one, and says why where it
 * cannot be (`group_agent`, `docs/group-chat.md`).
 */
export function groupAgentItem(
  agentId: AgentId,
  failed: (error: unknown) => void,
): RowMenuItem {
  return {
    id: "group",
    // The ellipsis: a question follows.
    label: "グループにする…",
    run: () => {
      shellBridge().chooseGrouping(agentId).catch(failed);
    },
  };
}

/**
 * What a right-click on an Agent offers.
 *
 * Mark as Unread is here because it is the counterpart to opening one:
 * reading is automatic, and un-reading has to be something you can say.
 * The CLI's own command typed into a terminal is offered of a CLI whose
 * sessions DevHub can name (`agentOffers`); Close Agent is the row's own
 * button and what `Cmd+Q X` does to an Agent, the last item and apart.
 * Manage with Orchestrator, on a GUI Agent not managed (`Agent.managed`,
 * which `Cmd+Q Shift+M` sets on the selected Agent; nothing takes it out),
 * is where the Workspace's is, ahead of the links: the person handing the
 * Agent to the Orchestrator, which main tells to adopt it — its Workspace
 * goes under management with it. Never on the Orchestrator itself
 * (`orchestratorAgentId`).
 * Copy Link is the link that opens this Agent, from DevHub or from
 * Slack and a browser (`Cmd+Q Y` on the selected one).
 * `group` is `groupAgentItem`'s, absent where the page may not run it (the
 * phone draws no group).
 */
export function agentMenuItems(
  agent: AgentWire,
  dispatch: (intent: AppIntentWire) => void,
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
      label: "未読にする",
      run: () => {
        dispatch({ type: "mark_agent_unread", agentId: agent.id });
      },
    });
  }
  // Offered where the coordinator would take it (`agentRestart`): the CLI is
  // started again under its host, the person's own command in its terminal. A
  // conversation DevHub cannot follow could not follow a CLI started again
  // either.
  if (agentRestart(agent).kind === "available") {
    items.push({
      id: "restart",
      label: RESTART_SESSION_LABEL,
      run: () => {
        dispatch({ type: "restart_agent", agentId: agent.id });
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
          type: "set_agent_managed",
          agentId: agent.id,
          managed: true,
        });
      },
    });
  if (copyLink !== undefined)
    items.push(...copyLinkItems({ kind: "agent", agent: agent.id }, copyLink));
  if (!isClosing(agent)) {
    items.push({
      id: "close",
      separatorBefore: true,
      label:
        agent.close.kind === "failed" ? "もう一度閉じる" : CLOSE_AGENT_LABEL,
      run: () => {
        dispatch({ type: "request_close_agent", agentId: agent.id });
      },
    });
  }
  return items;
}

/**
 * What a right-click on the Orchestrator row offers while an orchestrator
 * runs: Restart the orchestrator (its session again, the
 * same conversation) and Clean-restart the orchestrator… (a new session;
 * main asks first, the ellipsis says so), apart as the destructive one is.
 * Both are main's (`main/orchestrator/restart.ts`), and the command line's too.
 */
export function orchestratorMenuItems(actions: {
  /** The orchestrator agent running now: absent, nothing to restart. */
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
