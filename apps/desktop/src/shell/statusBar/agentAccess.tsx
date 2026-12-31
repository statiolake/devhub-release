/**
 * What Agents may do, as status items: one builder (`grantsItem`), a card of
 * checked rows (`CheckMenu`) of the one grant list (`model/grants.ts`), for the
 * two holders of grants, an Agent (`docs/browser.md`, "What an Agent may do")
 * and a terminal (`docs/terminal-permission.md`).
 *
 * In the window a check is its command, run on the selected Agent: the page
 * with the keys is that Agent's, so the bar is. The phone's sheet is of the
 * Agent its page shows, so there a check is set on that Agent
 * (`setAgentAccess`), and only its container grants.
 */

import { NO_PAGES, pagesOfKind } from "../../model/workspacePages";
import { treeOf } from "../../ipc/window";
import { type AgentId, type PageId, type WorkspaceId } from "../../model/ids";
import {
  workspaceById,
  workspaceOfAgent,
  agentById,
} from "../../ipc/snapshotReading";
import {
  AGENT_GRANTS,
  GRANT_GROUPS,
  GRANT_LIST,
  PHONE_BROWSER_GRANTS,
  TERMINAL_GRANTS,
  grantCommand,
  grantOrigin,
  grantsLine,
  grantsOrigin,
  grantsSummary,
  type Grant,
  type AgentGrant,
  type HeldGrants,
  type TerminalGrant,
  GRANT_CHANGE_LASTS,
} from "../../model/grants";
import { CheckMenu } from "../components/CheckMenu";
import { useModel } from "../model/documentModel";
import { PageKindGlyph } from "../pane/PaneHandle";
import { shellBridge } from "../window/bridge";
import { raise } from "../failure";
import { runCommandLine } from "../window/runCommandLine";
import type { StatusItem } from "./registry";

/** `whom`: what the sentence is of, up to 許可. */
function grantsTip<G extends Grant>(
  whom: string,
  held: HeldGrants<G>,
  only: string,
  now = "",
): string {
  return `${whom}許可していること: ${grantsLine(held.on)}（${grantsOrigin(held)}）。${now}押してチェックを付け外しする（${only}だけ、${GRANT_CHANGE_LASTS}）。`;
}

function grantsItem<G extends Grant>(
  item: Pick<StatusItem, "id" | "order" | "tooltip"> & {
    readonly label: string;
    readonly of: "browser" | "terminal";
    readonly held: HeldGrants<G>;
    readonly offered: readonly G[];
    /** What a group of the card is of: its heading follows. */
    readonly intro: string;
    readonly toggle: (grant: G, on: boolean) => void;
    /** Puts every grant set here back to the settings, where this surface does. */
    readonly reset: (() => void) | undefined;
  },
): StatusItem {
  const { held, reset } = item;
  const offered: readonly Grant[] = item.offered;
  return {
    id: item.id,
    side: "right",
    order: item.order,
    icon: <PageKindGlyph glyph={item.of} />,
    ...grantsSummary(held.on),
    tooltip: item.tooltip,
    card: (
      <CheckMenu
        label={item.label}
        groups={GRANT_GROUPS.map((group) => ({
          id: group.group,
          intro: `${item.intro}: ${group.label}`,
          options: GRANT_LIST.filter(
            (one) => one.group === group.group && offered.includes(one.grant),
          ).map((one) => ({
            id: one.grant,
            label: one.label,
            detail: one.hint,
            note: grantOrigin(one.grant, held),
            on: (held.on as readonly Grant[]).includes(one.grant),
          })),
        })).filter((group) => group.options.length > 0)}
        toggle={(id, on) => {
          const grant = item.offered.find((one) => one === id);
          if (grant !== undefined) item.toggle(grant, on);
        }}
        back={
          reset === undefined || held.here.length === 0
            ? undefined
            : {
                label: "すべて設定に戻す",
                detail:
                  "ここで許可したり外したりしたものを取り消し、どの許可も設定のとおりにする。",
                press: reset,
              }
        }
      />
    ),
  };
}

/**
 * `using`: it acts on a browser page now. `offered`: the grants this surface
 * sets.
 */
export function agentGrantsItem(
  agent: string,
  held: HeldGrants<AgentGrant>,
  toggle: (grant: AgentGrant, on: boolean) => void,
  order: number,
  using = false,
  offered: readonly AgentGrant[] = AGENT_GRANTS,
  reset?: () => void,
): StatusItem {
  return grantsItem({
    id: "agent-access.grants",
    order,
    of: "browser",
    held,
    offered,
    tooltip: grantsTip(
      `${agent} に`,
      held,
      "このエージェント",
      using ? "いまブラウザのページを操作しています。" : "",
    ),
    label: `${agent} の許可`,
    intro: `${agent} に許可すること`,
    toggle,
    reset,
  });
}

/** `name` is what the terminal's tab calls it. */
export function terminalGrantsItem(
  name: string,
  held: HeldGrants<TerminalGrant>,
  toggle: (grant: TerminalGrant, on: boolean) => void,
  order: number,
  reset: () => void,
): StatusItem {
  return grantsItem({
    id: "agent-access.terminal",
    order,
    of: "terminal",
    held,
    offered: TERMINAL_GRANTS,
    tooltip: grantsTip(
      `このターミナル（${name}）でエージェントに`,
      held,
      "このターミナル",
    ),
    label: `${name} でエージェントに許可すること`,
    intro: "このターミナルでエージェントに許可すること",
    toggle,
    reset,
  });
}

/**
 * None until the snapshot says them. `toggle` and `reset` run the pane's `pane
 * access` line.
 */
export function useTerminalGrantsItems(
  workspaceId: WorkspaceId,
  pageId: PageId,
  name: string,
  toggle: (grant: TerminalGrant, on: boolean) => void,
  reset: () => void,
  order: number,
): readonly StatusItem[] {
  const held = useModel(
    ["snapshot"],
    ({ snapshot }) =>
      workspaceById(snapshot, workspaceId)?.terminalAccess?.[pageId],
  );
  if (held === undefined) return [];
  return [terminalGrantsItem(name, held, toggle, order, reset)];
}

export function useAgentGrantsItems(
  agentId: AgentId,
  order: number,
  choosing: "command" | "agent" = "command",
): readonly StatusItem[] {
  const found = useModel(["snapshot", "arrangement"], (now) => {
    const { snapshot, arrangement } = now;
    const workspace = workspaceOfAgent(snapshot, agentId);
    const agent = agentById(snapshot, agentId);
    if (workspace === undefined || agent === undefined) return undefined;
    const tree = treeOf(arrangement, workspace.id);
    return {
      workspaceId: workspace.id,
      name: agent.name,
      grants: agent.grants,
      using: pagesOfKind(tree ?? NO_PAGES, "browser").some(
        ({ id }) => workspace.touches?.[id] === agentId,
      ),
    };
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
      // The phone sets two of them: it puts none of the others back.
      choosing === "command"
        ? () => {
            runCommandLine("agent_access_reset");
          }
        : undefined,
    ),
  ];
}

function setAccess(
  workspaceId: WorkspaceId,
  change: Parameters<ReturnType<typeof shellBridge>["setAgentAccess"]>[1],
): void {
  const bridge = shellBridge();
  bridge
    .setAgentAccess(workspaceId, change)
    .catch((error: unknown) => raise(bridge, error));
}
