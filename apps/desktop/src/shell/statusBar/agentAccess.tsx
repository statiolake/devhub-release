/**
 * What Agents may do, as status items: one builder (`grantsItem`), a card
 * of checked rows (`CheckMenu`) of the one grant list
 * (`model/grants.ts`) in its groups, read from the snapshot,
 * wherever the items are drawn (the window's bar, the phone's sheet). It
 * is drawn for the two holders of grants:
 *
 * - **An Agent's grants**: its own, one item on its page, the browser's
 *   (Full Session, プライベート, ファイルを確かめずに送る,
 *   ファイルを確かめずに受け取る, ログイン情報を入力する), then コマンドと SSH
 *   (コマンドにシークレットを渡す, SSH を使う) and ほかのエージェント
 *   (ほかのエージェントに横で聞く). In the window a check is its
 *   command (`browser_access_*`, `agent_access_*`), run on the selected
 *   Agent: the page with the keys is that Agent's, so the bar is. The
 *   phone's sheet is of the Agent its page shows, so there a check is set on
 *   that Agent (`setAgentAccess`), and only its container grants — what the
 *   phone could set before grants were per Agent; the rest are the
 *   desktop's, and a group with none offered is not drawn.
 * - **A terminal's grants** (`model/terminalAccess.ts`): what that
 *   terminal lets Agents do with it (画面を読む, 文字を打つ,
 *   確かめずに実行する), one item on the terminal's page. A check is the
 *   terminal's `pane access` line, which its page runs for its pane.
 *
 * Each row says whose word it is, the settings' or this holder's own
 * (`grantOrigin`), and in the window the card's last row puts what was set
 * here back to the settings: an Agent's is its command
 * (`agent_access_reset`), a terminal's its `pane access --settings` line.
 *
 * Each item carries its holder's glyph, so the two read apart.
 */

import type { PageId } from "../../model/pageId";
import type { AgentId, WorkspaceId } from "../../model/ids";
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
} from "../../model/grants";
import { pagesTouched } from "../../model/pageKinds";
import { CheckMenu } from "../components/CheckMenu";
import { useModel } from "../model/documentModel";
import { PageKindGlyph } from "../pane/PaneHandle";
import { shellBridge } from "../window/bridge";
import { raise } from "../failure";
import { runCommandLine } from "../window/runCommandLine";
import type { StatusItem, StatusChoice } from "./registry";

/** The hover of a grants item: what `whom` may do, where that was set, and how long a change made here lasts. */
function grantsTip<G extends Grant>(
  whom: string,
  held: HeldGrants<G>,
  only: string,
  now = "",
): string {
  return `${whom}許可していること: ${grantsLine(held.on)}（${grantsOrigin(held)}）。${now}押してチェックを付け外しする（${only}だけ、DevHub を終えるまで）。`;
}

/**
 * A holder's grants, as one item: its glyph and how many are on
 * (`grantsSummary`: as short with all of them on as with one), its card
 * the checks of the groups that have a grant among `offered`.
 */
function grantsItem<G extends Grant>(
  item: Required<StatusChoice> & {
    readonly order: number;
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
    icon: <PageKindGlyph of={item.of} />,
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
 * An Agent's grants, as one item: the browser's glyph (most of them are the
 * browser's) and how many are on, its card the checks in their groups.
 * `using` says it acts on a browser page now; `offered`, the grants this
 * surface sets; `reset`, what puts them back to the settings, where it does.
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

/**
 * A terminal's grants, as one item: the terminal's glyph and how many are
 * on, its card the checks. `name` is what its tab calls it.
 */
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
 * The grants item of the terminal in pane `pane`, at `order`: none until
 * the snapshot says them. `toggle` and `reset` run the pane's `pane access`
 * line.
 */
export function useTerminalGrantsItems(
  workspaceId: WorkspaceId,
  pane: PageId,
  name: string,
  toggle: (grant: TerminalGrant, on: boolean) => void,
  reset: () => void,
  order: number,
): readonly StatusItem[] {
  const held = useModel(
    ["snapshot"],
    ({ snapshot }) =>
      workspaceById(snapshot, workspaceId)?.terminalAccess?.[pane],
  );
  if (held === undefined) return [];
  return [terminalGrantsItem(name, held, toggle, order, reset)];
}

/**
 * Agent `agentId`'s grants item, at `order`: none until the snapshot says
 * them. In the window a check runs its command on the selected Agent, whose
 * page this is; on the phone it is set on this Agent.
 */
export function useAgentGrantsItems(
  agentId: AgentId,
  order: number,
  choosing: "command" | "agent" = "command",
): readonly StatusItem[] {
  const found = useModel(["snapshot"], ({ snapshot }) => {
    const workspace = workspaceOfAgent(snapshot, agentId);
    const agent = agentById(snapshot, agentId);
    if (workspace === undefined || agent === undefined) return undefined;
    return {
      workspaceId: workspace.id,
      name: agent.name,
      grants: agent.grants,
      using: pagesTouched(workspace.touches, "browser").some(
        ([, toucher]) => toucher === agentId,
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
