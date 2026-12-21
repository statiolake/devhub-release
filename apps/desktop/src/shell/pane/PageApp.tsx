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

import { historyDirectionOfButton } from "../historyButtons";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { paneSlot } from "../window/slots";
import { placingKeyboard } from "../window/keyboard";
import { shellBridge } from "../window/bridge";
import { documentModel, useModel } from "../model/documentModel";
import { TerminalSurface } from "../terminal/TerminalSurface";
import { pageSurfaceKey } from "../../ipc/terminal";
import {
  leaves,
  lockedAt,
  receivesBroadcast,
  renderings,
  pageOf,
} from "../../model/layoutTree";
import { StatusPage, useStatusItems } from "../statusBar/registry";
import { dropPageProps } from "../pageDrops/registry";
import {
  useAgentGrantsItems,
  useTerminalAccessItems,
} from "../statusBar/agentAccess";
import { BroadcastGlyph, PageKindGlyph } from "./PaneHandle";
import type { PageKind } from "../../model/layoutTree";
import { Failure } from "../components/shell/SurfaceState";
import { AgentsProvider, useAgentsPart } from "../agents/AgentsContext";
import { AgentsDevhubLinks } from "../agents/devhubLinks";
import { AgentPane } from "../agents/AgentPane";
import { OrchestratorStart } from "../agents/OrchestratorScreen";
import { HeldBoard } from "../agents/HeldBoard";
import { ForkGroup, ForkPaneHeader } from "../agents/OrchestratorForks";
import "../agents/orchestrator.css";
import type { AgentPresentationWire } from "../../ipc/appShell";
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
      const pane = leaves(layout).find(
        (one) =>
          one.of === of &&
          pageOf(one) === page &&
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
          leaves({ tabs: [tab], active: 0 }).some((one) => one.id === pane.id),
        leader: of === "agent" && lockedAt(layout, pane.id),
        presentation:
          of === "agent"
            ? (workspace.agents.find((agent) => agent.id === page)
                ?.presentation ?? "tui")
            : undefined,
        title: workspace.terminalLabels?.[pane.id],
        label: workspace.label,
        broadcast: of === "terminal" && receivesBroadcast(layout, pane.id),
        appearance: of === "terminal" ? appearance : undefined,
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
            <GroupChatPage visible={visible} />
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
        <div className="pane-page-slot" ref={slot} />
      ) : of === "terminal" ? (
        <>
          <TerminalStatus
            workspaceId={workspaceId}
            title={view.title ?? "ターミナル"}
            broadcast={view.broadcast}
            stop={() => {
              bridge
                .paneAct(workspaceId, ["broadcast", "off"])
                .catch(reportFailure);
            }}
          />
          <TerminalSurface
            surfaceKey={pageSurfaceKey(workspaceId, page)}
            surfaceLabel={`${view.label} terminal`}
            appearance={view.appearance}
            hideTitle
            hidden={!visible}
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
  const holds = useMemo(() => [agentId], [agentId]);
  // What this Agent may do with its Workspace's browser: its own grants,
  // on its page whichever presentation it has (`statusBar/agentAccess.tsx`).
  useStatusItems("agent-access", useAgentGrantsItems(agentId, 2));
  return (
    <AgentPane
      activeKey={visible ? `agent:${agentId}` : undefined}
      page={`agent:${agentId}`}
      presentation={presentation}
      holds={holds}
    />
  );
}

/**
 * The Orchestrator's board, in the first pane of its Workspace's locked
 * tab (`AppModel.keepOrchestratorTab`).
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
  const board = useAgentsPart("board");
  const reportFailure = useAgentsPart("reportFailure");
  const [openFork, setOpenFork] = useState<string | undefined>(undefined);
  const back = useCallback(() => {
    setOpenFork(undefined);
  }, []);
  // Away from the pane and back is the leader's conversation again.
  useEffect(() => {
    if (!visible) setOpenFork(undefined);
  }, [visible]);
  // The leader, its presentation and whether the fork opened is still an
  // Agent: nothing else of the snapshot.
  const view = useModel(["snapshot"], ({ snapshot }) => {
    if (snapshot === undefined) return undefined;
    const leader = snapshot.orchestratorAgentId;
    const agents = snapshot.workspaces.flatMap((one) => one.agents);
    return {
      leader,
      presentation:
        agents.find((agent) => agent.id === leader)?.presentation ?? "tui",
      forkLives:
        openFork !== undefined && agents.some((agent) => agent.id === openFork),
    };
  });
  const forks = useMemo(() => board.forks ?? [], [board]);
  const leader = view?.leader;
  const held = useMemo(
    (): readonly string[] =>
      leader === undefined
        ? []
        : [
            leader,
            ...forks.flatMap((one) =>
              one.agentId === undefined ? [] : [one.agentId],
            ),
          ],
    [leader, forks],
  );
  if (view === undefined) return null;
  if (leader === undefined) return <OrchestratorStart board={board} />;
  const presentation: AgentPresentationWire = view.presentation;
  const fork = view.forkLives ? openFork : undefined;
  return (
    <>
      {fork === undefined ? null : (
        <ForkPaneHeader
          fork={forks.find((one) => one.agentId === fork)}
          back={back}
        />
      )}
      <AgentPane
        activeKey={visible ? `agent:${fork ?? leader}` : undefined}
        page={`agent:${fork ?? leader}`}
        presentation={presentation}
        holds={held}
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
 * and, while its tab broadcasts, the broadcast item, which turns it off;
 * on the right, what the Workspace's Agents may do with its terminals.
 */
function TerminalStatus({
  workspaceId,
  title,
  broadcast,
  stop,
}: {
  readonly workspaceId: string;
  readonly title: string;
  readonly broadcast: boolean;
  readonly stop: () => void;
}) {
  const access = useTerminalAccessItems(workspaceId, 1);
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
