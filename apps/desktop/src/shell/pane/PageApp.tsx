/**
 * One page of a Workspace's layout tree, drawn: the region laid at the
 * rectangle of the pane holding its live rendering (`windowRegions`,
 * `docs/decisions/layout.md`). What is drawn is the kind's own renderer —
 * a terminal is a terminal surface on its PTY (`pageSurfaceKey`),
 * drawn by the pty host's view of it. The tree's own UI (its strip, seams,
 * placeholders) is `PaneApp.tsx`, under this.
 *
 * The region stays mounted while its page lives, keyed by the page,
 * so choosing a tab, splitting, zooming or moving its pane never attaches
 * it again: one off screen is hidden (and reports no size). A browser
 * pane's region is keyed by its pane (`regionPage`): it draws the pane's
 * chrome, and showing another web tab changes only `page`.
 *
 * # Its contract with main
 *
 * - **reads**, from the document's Model (`model/documentModel.ts`), only
 *   what it draws: of the snapshot its Workspace's name, its pane's title
 *   and its Agent's presentation; of the window's arrangement its layout
 *   tree (the one its region is laid from); the appearance, for a
 *   terminal (its font, margin and theme).
 * - **asks**: `paneAct` (a press on it: `pane focus` on its pane), and the
 *   kind's own channels (a terminal's).
 */

import { runCommandLine } from "../window/runCommandLine";
import { paneActs, paneMenu } from "./paneMenu";
import { historyDirectionOfButton } from "../historyButtons";
import { memo, useCallback, useContext, useMemo } from "react";
import { paneSlot } from "../window/slots";
import { placingKeyboard } from "../window/keyboard";
import { shellBridge } from "../window/bridge";
import { documentModel, useModel } from "../model/documentModel";
import { TerminalSurface } from "../terminal/TerminalSurface";
import { agentSurfaceKey, pageSurfaceKey } from "../../ipc/terminal";
import { allPanes } from "../../model/layoutShape";
import { lockedAt, receivesBroadcast } from "../../model/layoutTree";
import { renderings } from "../../model/layoutRenderings";
import { pageHeld } from "../../model/pageKinds";
import { StatusPage, useStatusItems } from "../statusBar/registry";
import { dropPageProps } from "../pageDrops/registry";
import {
  useAgentGrantsItems,
  useTerminalGrantsItems,
} from "../statusBar/agentAccess";
import { BroadcastGlyph, PageKindGlyph } from "./PaneHandle";
import type { PageKind } from "../../model/pageKinds";
import { Failure } from "../components/shell/SurfaceState";
import { MachineSilent } from "../components/shell/MachineSilent";
import { AgentsProvider, useAgentsPart } from "../agents/AgentsContext";
import { AgentsDevhubLinks } from "../agents/devhubLinks";
import { AgentPane } from "../agents/AgentPane";
import { OrchestratorStart } from "../agents/OrchestratorStart";
import { HeldBoard } from "../agents/HeldBoard";
import "../agents/orchestrator.css";
import type { TerminalGrant } from "../../model/grants";
import type { AgentPresentation } from "../../model/agentProfile";
import { PageHostProvider } from "../pageHost/pageHostBridge";
import { ExtensionPageFrame } from "../pageHost/PageHostPages";
import { GroupChatPage } from "../pageHost/GroupPage";
import { BrowserPage } from "../pageHost/BrowserPage";

export const PageApp = memo(function PageApp({
  workspaceId,
  of,
  page,
  visible,
  instance,
}: {
  readonly workspaceId: string;
  readonly of: PageKind;
  readonly page: string;
  readonly visible: boolean;
  /**
   * The Workspace's region instance for its pages (`RegionInstances`):
   * what a page's port to the UI host is asked on; undefined until main
   * has made it.
   */
  readonly instance: number | undefined;
}) {
  const bridge = useMemo(() => shellBridge(), []);
  // The page's key: what a drop on it is handed to (`pageDrops/router.ts`).
  const pageKey = useContext(StatusPage);
  // Where the kind's own renderer draws in this region (`slots.ts`).
  const slot = useCallback(
    (element: HTMLElement | null) => {
      paneSlot(workspaceId, of, page, element);
    },
    [workspaceId, of, page],
  );
  const reportFailure = documentModel(bridge).raise;
  const view = useModel(
    ["snapshot", "arrangement", "appearance"],
    ({ snapshot, arrangement, appearance }) => {
      const workspace = snapshot?.workspaces.find(
        (one) => one.id === workspaceId,
      );
      // The tree this page's region was laid from (the window's
      // arrangement), not the snapshot's copy of it: the snapshot may be
      // another message, and a region drawn before its page has the
      // keyboard with nothing in it to take a key (a key typed right after
      // a split was lost on it).
      const layout = arrangement?.trees.find(
        (one) => one.workspaceId === workspaceId,
      )?.layout;
      if (workspace === undefined || layout === undefined) return undefined;
      const rendered = renderings(layout);
      const pane = allPanes(layout).find(
        (one) =>
          one.of === of &&
          pageHeld(one) === page &&
          rendered.get(one.id)?.kind === "live",
      );
      if (pane === undefined) return undefined;
      const tab = layout.tabs[layout.active];
      return {
        pane: pane.id,
        focused:
          visible &&
          tab !== undefined &&
          tab.focused === pane.id &&
          allPanes({ tabs: [tab], active: 0 }).some(
            (one) => one.id === pane.id,
          ),
        leader: of === "agent" && lockedAt(layout, pane.id),
        locked: lockedAt(layout, pane.id),
        alone:
          tab !== undefined &&
          allPanes({ tabs: [tab], active: 0 }).length === 1,
        presentation:
          of === "agent"
            ? (workspace.agents.find((agent) => agent.id === page)
                ?.presentation ?? "tui")
            : undefined,
        title: workspace.terminalLabels?.[pane.id],
        label: workspace.label,
        broadcast: of === "terminal" && receivesBroadcast(layout, pane.id),
        appearance: of === "terminal" ? appearance : undefined,
        silent: of === "terminal" && workspace.silence !== undefined,
      };
    },
  );
  if (view === undefined) return null;
  const { focused } = view;
  // The pane the person pressed in, or that took the keys by itself (a
  // file the Editor opened in it, a Tab into it), is the tree's focused
  // pane: the tree's is the one fact of where the keys are.
  const choose = () => {
    if (!focused)
      bridge.paneAct(workspaceId, ["focus", view.pane]).catch(reportFailure);
  };
  return (
    <div
      className="pane-page"
      data-of={of}
      data-pane={view.pane}
      data-focused={focused ? "" : undefined}
      {...dropPageProps(pageKey)}
      onMouseDown={(event) => {
        // The mouse's side buttons are Back and Forward
        // (`historyButtons.ts`), not a press on this pane.
        if (historyDirectionOfButton(event.button) === undefined) choose();
      }}
      onFocusCapture={() => {
        // Main placing the keyboard is the tree's own answer arriving.
        if (!placingKeyboard()) choose();
      }}
    >
      {of === "board" ? (
        <BoardPage visible={visible} />
      ) : of === "agent" && view.leader ? (
        <LeaderPage visible={visible} />
      ) : of === "agent" ? (
        <AgentPage
          agentId={page}
          visible={visible}
          presentation={view.presentation ?? "tui"}
        />
      ) : of === "page" ? (
        instance === undefined ? null : (
          <PageHostProvider instance={instance}>
            <ExtensionPageFrame
              repository={page}
              title={view.title ?? page}
              visible={visible}
            />
          </PageHostProvider>
        )
      ) : of === "group" ? (
        instance === undefined ? null : (
          <PageHostProvider instance={instance}>
            <GroupChatPage workspaceId={workspaceId} visible={visible} />
          </PageHostProvider>
        )
      ) : of === "browser" ? (
        instance === undefined ? null : (
          <PageHostProvider instance={instance}>
            <BrowserPage
              tab={Number(page)}
              pane={view.pane}
              focused={focused}
              slot={slot}
            />
          </PageHostProvider>
        )
      ) : of === "editor" ? (
        // An Editor window: its Editor moves its frame into this slot.
        <>
          <div className="pane-page-slot" ref={slot} />
          <MachineSilent workspaceId={workspaceId} />
        </>
      ) : of === "terminal" ? (
        <>
          <TerminalStatus
            workspaceId={workspaceId}
            pane={view.pane}
            title={view.title ?? "ターミナル"}
            broadcast={view.broadcast}
            stop={() => {
              bridge
                .paneAct(workspaceId, ["broadcast", "off"])
                .catch(reportFailure);
            }}
            grant={(grant, on) => {
              bridge
                .paneAct(workspaceId, [
                  "access",
                  view.pane,
                  `--${grant}`,
                  on ? "on" : "off",
                ])
                .catch(reportFailure);
            }}
            resetGrants={() => {
              bridge
                .paneAct(workspaceId, ["access", view.pane, "--settings"])
                .catch(reportFailure);
            }}
          />
          <TerminalSurface
            surfaceKey={pageSurfaceKey(workspaceId, page)}
            surfaceLabel={`${view.label} terminal`}
            appearance={view.appearance}
            hideTitle
            hidden={!visible}
            silent={view.silent}
            menu={() =>
              paneMenu(
                {
                  act: paneActs(bridge, workspaceId, reportFailure),
                  command: runCommandLine,
                },
                view.pane,
                view,
              )
            }
          />
          <MachineSilent workspaceId={workspaceId} terminal />
        </>
      ) : (
        // A kind with a pane in the tree and no renderer in the window
        // yet: said where the person looks, never an empty box.
        <Failure
          summary={`${of} はこのウインドウにまだ表示できません。`}
          technical={`${of} ${page} has no renderer in the window`}
        />
      )}
    </div>
  );
});

/**
 * An Agent at its pane: its pane — the terminal or the conversation, its
 * failure, its buttons — the one the Agents' pool draws, holding this Agent
 * alone.
 */
function AgentPage({
  agentId,
  visible,
  presentation,
}: {
  readonly agentId: string;
  readonly visible: boolean;
  readonly presentation: AgentPresentation;
}) {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <div className="app-shell agents-page">
          <div className="agents-main">
            <HeldAgent
              agentId={agentId}
              visible={visible}
              presentation={presentation}
            />
          </div>
        </div>
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

function HeldAgent({
  agentId,
  visible,
  presentation,
}: {
  readonly agentId: string;
  readonly visible: boolean;
  readonly presentation: AgentPresentation;
}) {
  const holds = useMemo(() => [agentId], [agentId]);
  // What this Agent may do with its Workspace's browser: its own grants,
  // on its page whichever presentation it has (`statusBar/agentAccess.tsx`).
  useStatusItems("agent-access", useAgentGrantsItems(agentId, 2));
  return (
    <AgentPane
      activeKey={visible ? agentSurfaceKey(agentId) : undefined}
      page={agentSurfaceKey(agentId)}
      presentation={presentation}
      holds={holds}
    />
  );
}

/**
 * The Orchestrator's board, in the first pane of its Workspace's locked
 * tab (`model/agentSeats.ts`).
 */
function BoardPage({ visible }: { readonly visible: boolean }) {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <div className="app-shell agents-page" data-orchestrator="true">
          <HeldBoard shown={visible} />
        </div>
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

/**
 * The leader's pane, the locked tab's second: the orchestrator agent's own
 * pane, an ordinary Agent pane, and, while no orchestrator is assigned,
 * Start.
 */
function LeaderPage({ visible }: { readonly visible: boolean }) {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <div className="app-shell agents-page">
          <div className="agents-main">
            <HeldLeader visible={visible} />
          </div>
        </div>
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

function HeldLeader({ visible }: { readonly visible: boolean }) {
  const board = useAgentsPart("board");
  // The leader and its presentation: nothing else of the snapshot.
  const view = useModel(["snapshot"], ({ snapshot }) => {
    if (snapshot === undefined) return undefined;
    const leader = snapshot.orchestratorAgentId;
    return {
      leader,
      presentation:
        snapshot.workspaces
          .flatMap((one) => one.agents)
          .find((agent) => agent.id === leader)?.presentation ?? "tui",
    };
  });
  const leader = view?.leader;
  const holds = useMemo(
    (): readonly string[] => (leader === undefined ? [] : [leader]),
    [leader],
  );
  if (view === undefined) return null;
  if (leader === undefined) return <OrchestratorStart board={board} />;
  return (
    <AgentPane
      activeKey={visible ? agentSurfaceKey(leader) : undefined}
      page={agentSurfaceKey(leader)}
      presentation={view.presentation}
      holds={holds}
    />
  );
}

/**
 * A terminal's status items after its mode: its title as its tab says it,
 * and, while its tab broadcasts, the broadcast item, which turns it off;
 * on the right, what this terminal lets Agents do with it (`grant` runs
 * its `pane access` line).
 */
function TerminalStatus({
  workspaceId,
  pane,
  title,
  broadcast,
  stop,
  grant,
  resetGrants,
}: {
  readonly workspaceId: string;
  readonly pane: string;
  readonly title: string;
  readonly broadcast: boolean;
  readonly stop: () => void;
  readonly grant: (grant: TerminalGrant, on: boolean) => void;
  readonly resetGrants: () => void;
}) {
  const access = useTerminalGrantsItems(
    workspaceId,
    pane,
    title,
    grant,
    resetGrants,
    1,
  );
  useStatusItems("terminal", [
    ...access,
    {
      id: "terminal.title",
      side: "left",
      order: 1,
      icon: <PageKindGlyph of="terminal" />,
      text: title,
      tooltip: `ターミナル: ${title}`,
    },
    ...(broadcast
      ? [
          {
            id: "terminal.broadcast",
            side: "left" as const,
            order: 2,
            icon: <BroadcastGlyph />,
            text: "ブロードキャスト",
            tone: "warning" as const,
            tooltip:
              "同時入力中: このタブのどのターミナルに入力しても、すべてのターミナルに入力されます。押すと止めます",
            press: stop,
          },
        ]
      : []),
  ]);
  return null;
}
