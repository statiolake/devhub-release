/**
 * What a Workspace's Agents may do with its browser and its terminals, as
 * status items (statiolake/project-items#239): the one builder of each,
 * read from the snapshot's `agentAccess` and changed through
 * `setAgentAccess`, and wherever the items are drawn (the window's bar,
 * the phone's sheet). In the window each stands where its surface has the
 * keys: a terminal's page registers the terminals' switch, a browser's
 * page the browser's, and nothing else either (#312: a conversation shows
 * neither). The phone has no terminal or browser to focus, so an Agent's
 * page there keeps both in its sheet. The words are the lists'
 * (`model/browserModes.ts`, `model/terminalModes.ts`); each item carries
 * its kind's glyph, so the two sets read apart where both stand.
 *
 * A choice in the window is its command (`terminal_access_*`,
 * `browser_access_*`), run as the line runs it: on the selected
 * Workspace, whose page has the keys and so the bar. The phone's sheet is
 * of the Workspace its page shows, which need not be the desktop's
 * selection, and a command names no Workspace: there the choice is set
 * on that Workspace (`setAgentAccess`, a call the phone has).
 */

import type { AgentAccessWire } from "../../ipc/appShell";
import { BROWSER_MODES, browserModeOf } from "../../model/browserModes";
import { pageTouchKey } from "../../model/layoutTree";
import { TERMINAL_ACCESS, terminalAccessOf } from "../../model/terminalModes";
import { useModel } from "../model/documentModel";
import { PageKindGlyph } from "../pane/PaneHandle";
import { shellBridge } from "../window/bridge";
import { toAppError } from "../failure";
import { runCommandLine } from "../window/runCommandLine";
import type { StatusItem } from "./registry";

/** Which of the Workspace's switches a page shows. */
export type AgentAccessKind = keyof AgentAccessWire;

/**
 * The browser's mode, as one item of exclusive choices; its tooltip (the
 * phone's sheet says it under the item) also names the Agents acting on the
 * browser's pages now (`users`).
 */
export function browserModeItem(
  current: AgentAccessWire["browser"],
  choose: (mode: AgentAccessWire["browser"]) => void,
  order: number,
  users: readonly string[] = [],
): StatusItem {
  const mode = browserModeOf(current);
  return {
    id: "agent-access.browser",
    side: "right",
    order,
    icon: <PageKindGlyph of="browser" />,
    tooltip: `このワークスペースのブラウザでエージェントができること: ${mode.label}。${mode.hint}${
      users.length === 0
        ? "使用中のエージェントはいません。"
        : `使用中: ${users.join("、")}。`
    }`,
    choices: {
      options: BROWSER_MODES.map((one) => ({
        id: one.mode,
        label: one.label,
        tooltip: one.hint,
      })),
      chosen: current,
      choose: (id) => {
        const chosen = BROWSER_MODES.find((one) => one.mode === id);
        if (chosen !== undefined) choose(chosen.mode);
      },
    },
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
 * How a choice is set: `"command"`, the window's, runs its command on the
 * selected Workspace; `"workspace"`, the phone's, sets it on the page's.
 */
export type AccessChoosing = "command" | "workspace";

/**
 * The Workspace's switches of `kinds`, in that order from the bar's right
 * edge, starting at `order`: none until the snapshot says them.
 */
export function useAgentAccessItems(
  workspaceId: string | undefined,
  kinds: readonly AgentAccessKind[],
  order: number,
  choosing: AccessChoosing = "command",
): readonly StatusItem[] {
  const workspace = useModel(["snapshot"], ({ snapshot }) => {
    const found =
      workspaceId === undefined
        ? undefined
        : snapshot?.workspaces.find((one) => one.id === workspaceId);
    return found === undefined
      ? undefined
      : {
          access: found.agentAccess,
          browserUsers: browserUsersOf(found.touches, found.agents),
        };
  });
  const access = workspace?.access;
  if (workspaceId === undefined || access === undefined) return [];
  return kinds.map((kind, index) =>
    kind === "browser"
      ? browserModeItem(
          access.browser,
          (browser) => {
            if (choosing === "command")
              runCommandLine(`browser_access_${browser}`);
            else setAccess(workspaceId, { browser });
          },
          order + index,
          workspace?.browserUsers,
        )
      : terminalAccessItem(
          access.terminal,
          (terminal) => {
            if (choosing === "command")
              runCommandLine(`terminal_access_${terminal}`);
            else setAccess(workspaceId, { terminal });
          },
          order + index,
        ),
  );
}

/**
 * The Agents acting on the Workspace's browser pages now, by name, each once:
 * read off the pages they touch (`WorkspaceWire.touches`), the one fact the
 * tab's colour is drawn from too.
 */
export function browserUsersOf(
  touches: Readonly<Record<string, string>> | undefined,
  agents: readonly { readonly id: string; readonly displayName: string }[],
): readonly string[] {
  const ids = new Set(
    Object.entries(touches ?? {})
      .filter(([key]) => key.startsWith(pageTouchKey("browser", "")))
      .map(([, agentId]) => agentId),
  );
  return agents
    .filter((agent) => ids.has(agent.id))
    .map((agent) => agent.displayName);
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
