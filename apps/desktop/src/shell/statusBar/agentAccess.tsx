/**
 * What Agents may do, as status items (statiolake/project-items#239): the
 * one builder of each, read from the snapshot and changed through
 * `setAgentAccess`, wherever the items are drawn (the window's bar, the
 * phone's sheet).
 *
 * - **A Workspace's terminals** (`model/terminalModes.ts`): one item of
 *   exclusive choices, standing where the terminals have the keys (a
 *   terminal's page). A choice in the window is its command
 *   (`terminal_access_*`), run on the selected Workspace, whose page has
 *   the keys; the phone's sheet is of the Workspace its page shows, which
 *   need not be the desktop's selection, so there it is set on that
 *   Workspace.
 * - **An Agent's grants** (`model/browserAccess.ts`): its own, one item on
 *   its page whose card is a menu of checked rows (`CheckMenu`) in groups:
 *   the browser's (フルセッション, プライベート, ファイルを確かめずに送る,
 *   ファイルを確かめずに受け取る, ログイン情報を入力する), then コマンドと SSH
 *   (コマンドと SSH にシークレットを渡す). In the window a check is its
 *   command (`browser_access_*`, `agent_access_*`), run on the selected
 *   Agent: the page with the keys is that Agent's, so the bar is. The
 *   phone's sheet is of the Agent its page shows, so there a check is set on
 *   that Agent (`setAgentAccess`), and only its container grants — what the
 *   phone could set before grants were per Agent; the rest are the
 *   desktop's, and a group with none offered is not drawn.
 *
 * Each item carries its kind's glyph, so the two read apart where both
 * stand (the phone's sheet of a terminal Agent).
 */

import type { AgentAccessWire, AgentGrantWire } from "../../ipc/appShell";
import {
  AGENT_GRANTS,
  AGENT_GRANT_LIST,
  GRANT_GROUPS,
  PHONE_BROWSER_GRANTS,
  grantCommand,
  grantsLine,
  grantsWord,
  isAgentGrant,
} from "../../model/browserAccess";
import { pageTouchKey } from "../../model/layoutTree";
import { TERMINAL_ACCESS, terminalAccessOf } from "../../model/terminalModes";
import { CheckMenu } from "../components/CheckMenu";
import { useModel } from "../model/documentModel";
import { PageKindGlyph } from "../pane/PaneHandle";
import { shellBridge } from "../window/bridge";
import { toAppError } from "../failure";
import { runCommandLine } from "../window/runCommandLine";
import type { StatusItem } from "./registry";

/**
 * An Agent's grants, as one item: the browser's glyph (most of them are the
 * browser's) and the grants in a word, its card the checks in their groups.
 * `using` says it acts on a browser page now; `offered`, the grants this
 * surface sets.
 */
export function agentGrantsItem(
  agent: string,
  grants: readonly AgentGrantWire[],
  toggle: (grant: AgentGrantWire, on: boolean) => void,
  order: number,
  using = false,
  offered: readonly AgentGrantWire[] = AGENT_GRANTS,
): StatusItem {
  return {
    id: "agent-access.grants",
    side: "right",
    order,
    icon: <PageKindGlyph of="browser" />,
    text: grantsWord(grants),
    tooltip: `${agent} に許可していること: ${grantsLine(grants)}。${
      using ? "いまブラウザのページを操作しています。" : ""
    }押してチェックを付け外しする（このエージェントだけ、DevHub を終えるまで）。`,
    card: (
      <CheckMenu
        label={`${agent} の許可`}
        groups={GRANT_GROUPS.map((group) => ({
          id: group.group,
          intro: `${agent} に許可すること: ${group.label}`,
          options: AGENT_GRANT_LIST.filter(
            (one) => one.group === group.group && offered.includes(one.grant),
          ).map((one) => ({
            id: one.grant,
            label: one.label,
            detail: one.hint,
            on: grants.includes(one.grant),
          })),
        })).filter((group) => group.options.length > 0)}
        toggle={(id, on) => {
          if (isAgentGrant(id)) toggle(id, on);
        }}
      />
    ),
  };
}

/** The terminals' access, as one item of exclusive choices. */
export function terminalAccessItem(
  current: AgentAccessWire["terminal"],
  choose: (access: AgentAccessWire["terminal"]) => void,
  order: number,
): StatusItem {
  const access = terminalAccessOf(current);
  return {
    id: "agent-access.terminal",
    side: "right",
    order,
    icon: <PageKindGlyph of="terminal" />,
    tooltip: `このワークスペースのターミナルでエージェントができること: ${access.label}。${access.hint}`,
    choices: {
      options: TERMINAL_ACCESS.map((one) => ({
        id: one.access,
        label: one.label,
        tooltip: one.hint,
      })),
      chosen: current,
      choose: (id) => {
        const chosen = TERMINAL_ACCESS.find((one) => one.access === id);
        if (chosen !== undefined) choose(chosen.access);
      },
    },
  };
}

/**
 * How a terminal access choice is set: `"command"`, the window's, runs its
 * command on the selected Workspace; `"workspace"`, the phone's, sets it on
 * the page's.
 */
export type AccessChoosing = "command" | "workspace";

/** The Workspace's terminal access item, at `order`: none until the snapshot says it. */
export function useTerminalAccessItems(
  workspaceId: string | undefined,
  order: number,
  choosing: AccessChoosing = "command",
): readonly StatusItem[] {
  const access = useModel(["snapshot"], ({ snapshot }) =>
    workspaceId === undefined
      ? undefined
      : snapshot?.workspaces.find((one) => one.id === workspaceId)?.agentAccess,
  );
  if (workspaceId === undefined || access === undefined) return [];
  return [
    terminalAccessItem(
      access.terminal,
      (terminal) => {
        if (choosing === "command")
          runCommandLine(`terminal_access_${terminal}`);
        else setAccess(workspaceId, { terminal });
      },
      order,
    ),
  ];
}

/**
 * Agent `agentId`'s grants item, at `order`: none until the snapshot says
 * them. In the window a check runs its command on the selected Agent, whose
 * page this is; on the phone it is set on this Agent.
 */
export function useAgentGrantsItems(
  agentId: string,
  order: number,
  choosing: "command" | "agent" = "command",
): readonly StatusItem[] {
  const found = useModel(["snapshot"], ({ snapshot }) => {
    for (const workspace of snapshot?.workspaces ?? []) {
      const agent = workspace.agents.find((one) => one.id === agentId);
      if (agent !== undefined)
        return {
          workspaceId: workspace.id,
          name: agent.displayName,
          grants: agent.grants,
          using: Object.entries(workspace.touches ?? {}).some(
            ([key, toucher]) =>
              toucher === agentId &&
              key.startsWith(pageTouchKey("browser", "")),
          ),
        };
    }
    return undefined;
  });
  if (found === undefined || found.grants === undefined) return [];
  const { workspaceId } = found;
  return [
    agentGrantsItem(
      found.name,
      found.grants,
      (grant, on) => {
        if (choosing === "command") runCommandLine(grantCommand(grant));
        else setAccess(workspaceId, { agentId, grant, on });
      },
      order,
      found.using,
      choosing === "command" ? AGENT_GRANTS : PHONE_BROWSER_GRANTS,
    ),
  ];
}

function setAccess(
  workspaceId: string,
  change: Parameters<ReturnType<typeof shellBridge>["setAgentAccess"]>[1],
): void {
  const bridge = shellBridge();
  bridge
    .setAgentAccess(workspaceId, change)
    .catch((error: unknown) => bridge.raiseFailure(toAppError(error)));
}
