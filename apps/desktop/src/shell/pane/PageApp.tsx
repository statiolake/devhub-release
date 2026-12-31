/**
 * One page of a Workspace's layout tree, drawn: the region laid at the
 * rectangle of the pane holding its live rendering (`windowRegions`,
 * `docs/panes.md`). What is drawn is the kind's own renderer — a
 * terminal is a terminal surface on its PTY (`pageSurfaceKey`), drawn by the
 * pty host's view of it. The tree's own UI (its strip, seams, placeholders) is
 * `PaneApp.tsx`, under this. How long the region stays mounted is
 * `regionKey`'s: one off screen is hidden, and reports no size.
 */

import { AgentsFrame } from "../agents/AgentsFrame";
import { type AgentId, type PageId, type WorkspaceId } from "../../model/ids";
import { treeOf } from "../../ipc/window";
import { agentById, workspaceById } from "../../ipc/snapshotReading";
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
import { panesOfTab, tabOnScreen, focusedOf } from "../../model/layoutShape";
import { lockedAt } from "../../model/layoutTree";
import { paneDrawing } from "../../model/layoutRenderings";
import { receivesBroadcast } from "../../model/workspacePages";
import type { PlacedPage } from "../window/slots";
import { StatusPage, useStatusItems } from "../statusBar/registry";
import { dropPageProps } from "../pageDrops/registry";
import {
  useAgentGrantsItems,
  useTerminalGrantsItems,
} from "../statusBar/agentAccess";
import {
  BROADCASTING_STOPS,
  STOP_BROADCASTING,
  BroadcastGlyph,
  PageKindGlyph,
} from "./PaneHandle";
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
  visible,
  instance,
  workspaceId,
  page,
}: PlacedPage & {
  readonly visible: boolean;
  /**
   * The Workspace's region instance for its pages (`RegionInstances`):
   * what a page's port to the UI host is asked on; undefined until main
   * has made it.
   */
  readonly instance: number | undefined;
}) {
  const { id: pageId, content } = page;
  const bridge = useMemo(() => shellBridge(), []);
  // The page's key: what a drop on it is handed to (`pageDrops/router.ts`).
  const pageKey = useContext(StatusPage);
  const slot = useCallback(
    (element: HTMLElement | null) => {
      paneSlot({ workspaceId, page }, element);
    },
    [workspaceId, page],
  );
  const reportFailure = documentModel(bridge).raise;
  const view = useModel(
    ["snapshot", "arrangement", "appearance"],
    ({ snapshot, arrangement, appearance }) => {
      const workspace = workspaceById(snapshot, workspaceId);
      // The tree this page's region was laid from (the window's
      // arrangement), not the snapshot's copy of it: the snapshot may be
      // another message, and a region drawn before its page has the
      // keyboard with nothing in it to take a key (a key typed right after
      // a split was lost on it).
      const tree = treeOf(arrangement, workspaceId);
      const layout = tree?.layout;
      if (workspace === undefined || layout === undefined) return undefined;
      const pane = paneDrawing(layout, pageId);
      if (pane === undefined) return undefined;
      const tab = tabOnScreen(layout);
      return {
        pane: pane.id,
        focused: visible && focusedOf(layout) === pane.id,
        locked: lockedAt(layout, pane.id),
        alone: tab !== undefined && panesOfTab(tab).length === 1,
        presentation:
          content.kind === "agent"
            ? (workspace.agents.find((agent) => agent.id === content.agentId)
                ?.presentation ?? "tui")
            : undefined,
        title: workspace.faces?.[pageId]?.label,
        label: workspace.label,
        broadcast: receivesBroadcast(tree!, pane.id),
        appearance: content.kind === "terminal" ? appearance : undefined,
        silent: content.kind === "terminal" && workspace.silence !== undefined,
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
  const drawn = () => {
    switch (content.kind) {
      case "board":
        return <BoardPage visible={visible} />;
      case "leader":
        return <LeaderPage visible={visible} />;
      case "agent":
        return (
          <AgentPage
            agentId={content.agentId}
            visible={visible}
            presentation={view.presentation ?? "tui"}
          />
        );
      case "extension":
        return instance === undefined ? null : (
          <PageHostProvider instance={instance}>
            <ExtensionPageFrame
              repository={content.extension}
              title={view.title ?? content.extension}
              visible={visible}
            />
          </PageHostProvider>
        );
      case "group":
        return instance === undefined ? null : (
          <PageHostProvider instance={instance}>
            <GroupChatPage workspaceId={workspaceId} visible={visible} />
          </PageHostProvider>
        );
      case "browser":
        return instance === undefined ? null : (
          <PageHostProvider instance={instance}>
            <BrowserPage
              tabId={pageId}
              paneId={view.pane}
              focused={focused}
              slot={slot}
            />
          </PageHostProvider>
        );
      case "editor":
        return (
          <>
            <div className="pane-page-slot" ref={slot} />
            <MachineSilent workspaceId={workspaceId} />
          </>
        );
      case "terminal":
        return (
          <>
            <TerminalStatus
              workspaceId={workspaceId}
              pageId={pageId}
              title={view.title ?? "ターミナル"}
              broadcast={view.broadcast}
              stop={() => {
                bridge
                  .paneAct(workspaceId, STOP_BROADCASTING)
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
              surfaceKey={pageSurfaceKey(pageId)}
              surfaceLabel={view.label}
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
        );
    }
  };
  return (
    <div
      className="pane-page"
      data-of={content.kind}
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
      {drawn()}
    </div>
  );
});

interface AgentPageProps {
  readonly agentId: AgentId;
  readonly visible: boolean;
  readonly presentation: AgentPresentation;
}

function AgentPage({ agentId, visible, presentation }: AgentPageProps) {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <AgentsFrame>
          <div className="agents-main">
            <HeldAgent
              agentId={agentId}
              visible={visible}
              presentation={presentation}
            />
          </div>
        </AgentsFrame>
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

function HeldAgent({ agentId, visible, presentation }: AgentPageProps) {
  const holds = useMemo(() => [agentId], [agentId]);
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

function BoardPage({ visible }: { readonly visible: boolean }) {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <AgentsFrame board>
          <HeldBoard shown={visible} />
        </AgentsFrame>
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

function LeaderPage({ visible }: { readonly visible: boolean }) {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <AgentsFrame>
          <div className="agents-main">
            <HeldLeader visible={visible} />
          </div>
        </AgentsFrame>
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

function HeldLeader({ visible }: { readonly visible: boolean }) {
  const board = useAgentsPart("board");
  const view = useModel(["snapshot"], ({ snapshot }) => {
    if (snapshot === undefined) return undefined;
    const leaderId = snapshot.orchestratorAgentId;
    return {
      leader: leaderId,
      presentation: agentById(snapshot, leaderId)?.presentation ?? "tui",
    };
  });
  const leaderId = view?.leader;
  const holds = useMemo(
    (): readonly AgentId[] => (leaderId === undefined ? [] : [leaderId]),
    [leaderId],
  );
  if (view === undefined) return null;
  if (leaderId === undefined) return <OrchestratorStart board={board} />;
  return (
    <AgentPane
      activeKey={visible ? agentSurfaceKey(leaderId) : undefined}
      page={agentSurfaceKey(leaderId)}
      presentation={view.presentation}
      holds={holds}
    />
  );
}

function TerminalStatus({
  workspaceId,
  pageId: page,
  title,
  broadcast,
  stop,
  grant,
  resetGrants,
}: {
  readonly workspaceId: WorkspaceId;
  readonly pageId: PageId;
  readonly title: string;
  readonly broadcast: boolean;
  readonly stop: () => void;
  readonly grant: (grant: TerminalGrant, on: boolean) => void;
  readonly resetGrants: () => void;
}) {
  const access = useTerminalGrantsItems(
    workspaceId,
    page,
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
      icon: <PageKindGlyph glyph="terminal" />,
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
            tooltip: BROADCASTING_STOPS,
            press: stop,
          },
        ]
      : []),
  ]);
  return null;
}
