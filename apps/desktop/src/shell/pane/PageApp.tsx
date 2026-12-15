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
 * it again: one off screen is hidden (and reports no size).
 *
 * # Its contract with main
 *
 * - **reads**: the snapshot (the Workspace), the window's arrangement (its
 *   layout tree, the one its region is laid from), the
 *   appearance (the terminal's font, margin and theme).
 * - **asks**: `paneAct` (a press on it: `pane focus` on its pane), and the
 *   kind's own channels (a terminal's).
 */

import { historyDirectionOfButton } from "../historyButtons";
import { useCallback, useEffect, useMemo, useState } from "react";
import { paneSlot } from "../window/slots";
import { placingKeyboard } from "../window/keyboard";
import { shellBridge } from "../window/bridge";
import {
  useAppearance,
  useProjection,
  useRaiseFailure,
} from "../model/pageModel";
import { TerminalSurface } from "../terminal/TerminalSurface";
import { pageSurfaceKey } from "../../ipc/terminal";
import {
  leaves,
  lockedAt,
  receivesBroadcast,
  renderings,
  pageOf,
} from "../../model/layoutTree";
import { useStatusItems } from "../statusBar/registry";
import { BroadcastGlyph, PageKindGlyph } from "./PaneHandle";
import type { PageKind } from "../../model/layoutTree";
import { Failure } from "../components/shell/SurfaceState";
import { AgentsProvider, useAgents } from "../agents/AgentsContext";
import { AgentsDevhubLinks } from "../agents/devhubLinks";
import { AgentPane } from "../agents/AgentPane";
import {
  OrchestratorBoard,
  OrchestratorStart,
} from "../agents/OrchestratorScreen";
import { ForkGroup, ForkPaneHeader } from "../agents/OrchestratorForks";
import "../agents/orchestrator.css";
import type { AgentPresentationWire } from "../../ipc/appShell";
import { PageHostProvider } from "../pageHost/pageHostBridge";
import { ExtensionPageFrame } from "../pageHost/PageHostPages";
import { GroupChatPage } from "../pageHost/GroupPage";
import { BrowserPage } from "../pageHost/BrowserPage";
import { useWindowLayout } from "../window/arrangement";

export function PageApp({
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
  // Where the kind's own renderer draws in this region (`slots.ts`).
  const slot = useCallback(
    (element: HTMLElement | null) => {
      paneSlot(workspaceId, of, page, element);
    },
    [workspaceId, of, page],
  );
  const reportFailure = useRaiseFailure(bridge);
  const { arrangement } = useWindowLayout();
  const { state } = useProjection(bridge, reportFailure, () => {});
  const appearance = useAppearance(bridge, reportFailure);
  if (state.status !== "ready") return null;
  const workspace = state.snapshot.workspaces.find(
    (one) => one.id === workspaceId,
  );
  // The tree this page's region was laid from (the window's arrangement),
  // not the snapshot's copy of it: the snapshot is another message, later
  // by a commit or more, and a region drawn before its page has the
  // keyboard with nothing in it to take a key (a key typed right after a
  // split was lost on it).
  const layout = arrangement?.trees.find(
    (one) => one.workspaceId === workspaceId,
  )?.layout;
  if (workspace === undefined || layout === undefined) return null;
  const rendered = renderings(layout);
  const pane = leaves(layout).find(
    (one) =>
      one.of === of &&
      pageOf(one) === page &&
      rendered.get(one.id)?.kind === "live",
  );
  if (pane === undefined) return null;
  const tab = layout.tabs[layout.active];
  const focused =
    visible &&
    tab !== undefined &&
    tab.focused === pane.id &&
    leaves({ tabs: [tab], active: 0 }).some((one) => one.id === pane.id);
  // The pane the person pressed in, or that took the keys by itself (a
  // file the Editor opened in it, a Tab into it), is the tree's focused
  // pane: the tree's is the one fact of where the keys are.
  const choose = () => {
    if (!focused)
      bridge.paneAct(workspaceId, ["focus", pane.id]).catch(reportFailure);
  };
  return (
    <div
      className="pane-page"
      data-of={of}
      data-pane={pane.id}
      data-focused={focused ? "" : undefined}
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
        <BoardPage />
      ) : of === "agent" && lockedAt(layout, pane.id) ? (
        <LeaderPage visible={visible} />
      ) : of === "agent" ? (
        <AgentPage
          agentId={page}
          visible={visible}
          presentation={
            workspace.agents.find((agent) => agent.id === page)?.presentation ??
            "tui"
          }
        />
      ) : of === "page" ? (
        instance === undefined ? null : (
          <PageHostProvider instance={instance}>
            <ExtensionPageFrame
              repository={page}
              title={workspace.terminalLabels?.[pane.id] ?? page}
              visible={visible}
            />
          </PageHostProvider>
        )
      ) : of === "group" ? (
        instance === undefined ? null : (
          <PageHostProvider instance={instance}>
            <GroupChatPage visible={visible} />
          </PageHostProvider>
        )
      ) : of === "browser" ? (
        instance === undefined ? null : (
          <PageHostProvider instance={instance}>
            <BrowserPage
              tab={Number(page)}
              pane={pane.id}
              focused={focused}
              slot={slot}
            />
          </PageHostProvider>
        )
      ) : of === "editor" ? (
        // An Editor window: its Editor moves its frame into this slot.
        <div className="pane-page-slot" ref={slot} />
      ) : of === "terminal" ? (
        <>
          <TerminalStatus
            title={workspace.terminalLabels?.[pane.id] ?? "ターミナル"}
            broadcast={receivesBroadcast(layout, pane.id)}
            stop={() => {
              bridge
                .paneAct(workspaceId, ["broadcast", "off"])
                .catch(reportFailure);
            }}
          />
          <TerminalSurface
            surfaceKey={pageSurfaceKey(workspaceId, page)}
            surfaceLabel={`${workspace.label} terminal`}
            appearance={appearance}
            hideTitle
            hidden={!visible}
            takesFocus={focused}
          />
        </>
      ) : (
        // A kind with a pane in the tree and no renderer in the window
        // yet: said where the person looks, never an empty box.
        <Failure
          summary={`${of} はこのウィンドウにまだ表示できません。`}
          technical={`${of} ${page} has no renderer in the window`}
        />
      )}
    </div>
  );
}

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
  readonly presentation: AgentPresentationWire;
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
  readonly presentation: AgentPresentationWire;
}) {
  const { state, appearance } = useAgents();
  if (state.status !== "ready") return null;
  return (
    <AgentPane
      snapshot={state.snapshot}
      appearance={appearance}
      activeKey={visible ? `agent:${agentId}` : undefined}
      presentation={presentation}
      holds={(id) => id === agentId}
    />
  );
}

/**
 * The Orchestrator's board, in the first pane of its Workspace's locked
 * tab (`AppModel.keepOrchestratorTab`).
 */
function BoardPage() {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <div className="app-shell agents-page" data-orchestrator="true">
          <HeldBoard />
        </div>
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

function HeldBoard() {
  const { state } = useAgents();
  if (state.status !== "ready") return null;
  return <OrchestratorBoard snapshot={state.snapshot} />;
}

/**
 * The leader's pane, the locked tab's second: the orchestrator agent's own
 * pane, an ordinary Agent pane, with its forks under its composer — one
 * opened fills the pane, over the leader's conversation, until Back — and,
 * while no orchestrator is assigned, Start.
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
  const { state, appearance, board, reportFailure } = useAgents();
  const [openFork, setOpenFork] = useState<string | undefined>(undefined);
  const back = useCallback(() => {
    setOpenFork(undefined);
  }, []);
  // Away from the pane and back is the leader's conversation again.
  useEffect(() => {
    if (!visible) setOpenFork(undefined);
  }, [visible]);
  if (state.status !== "ready") return null;
  const leader = state.snapshot.orchestratorAgentId;
  if (leader === undefined) return <OrchestratorStart board={board} />;
  const agents = state.snapshot.workspaces.flatMap((one) => one.agents);
  const presentation: AgentPresentationWire =
    agents.find((agent) => agent.id === leader)?.presentation ?? "tui";
  const forks = board.forks ?? [];
  const fork =
    openFork !== undefined && agents.some((agent) => agent.id === openFork)
      ? openFork
      : undefined;
  const held = new Set([leader, ...forks.map((one) => one.agentId)]);
  return (
    <>
      {fork === undefined ? null : (
        <ForkPaneHeader
          fork={forks.find((one) => one.agentId === fork)}
          back={back}
        />
      )}
      <AgentPane
        snapshot={state.snapshot}
        appearance={appearance}
        activeKey={visible ? `agent:${fork ?? leader}` : undefined}
        presentation={presentation}
        holds={(id) => held.has(id)}
        footerExtra={(agentId) =>
          agentId === leader && forks.length > 0 ? (
            <ForkGroup
              forks={forks}
              openFork={setOpenFork}
              routeFork={(key) => {
                void shellBridge()
                  .routeOrchestratorFork(key)
                  .catch(reportFailure);
              }}
              dropFork={(key) => {
                void shellBridge()
                  .dropOrchestratorFork(key)
                  .catch(reportFailure);
              }}
            />
          ) : undefined
        }
      />
    </>
  );
}

/**
 * A terminal's status items after its mode: its title as its tab says it,
 * and, while its tab broadcasts, the broadcast item, which turns it off.
 */
function TerminalStatus({
  title,
  broadcast,
  stop,
}: {
  readonly title: string;
  readonly broadcast: boolean;
  readonly stop: () => void;
}) {
  useStatusItems("terminal", [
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
