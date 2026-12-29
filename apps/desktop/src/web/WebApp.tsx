/**
 * DevHub on a phone (`docs/web-ui.md`, "The panes"): the Sidebar, an
 * Agent's conversation and the Orchestrator — the window's own components,
 * one pane at a time below a width of 900 CSS pixels, the Sidebar beside the
 * other above it. Which pane is shown is the address (`router.ts`). The
 * window's page host has no pane here. The status bar is a sheet at the
 * pane's foot (`StatusSheet.tsx`): the items the pane registers, as the
 * window's bar draws them — the Workspace's switches for its Agents among
 * them.
 */

import { AgentsFrame } from "../shell/agents/AgentsFrame";
import { agentById, workspaceOfAgent } from "../ipc/snapshotReading";
import { PhoneSheets } from "./PhoneSheets";
import type { AgentId } from "../model/ids";
import { agentSurfaceKey } from "../ipc/terminal";
import { Listeners } from "../model/listeners";
import { useSyncExternalStore, type ReactNode } from "react";
import type {
  AgentWire,
  AppSnapshotWire,
  WorkspaceWire,
} from "../ipc/appShell";
import type { AppError } from "../model/appError";
import { drawnFailure } from "../model/failure";
import { AgentsProvider, useAgentsPart } from "../shell/agents/AgentsContext";
import { isPhoneCommand } from "../model/phoneCommands";
import { useModel } from "../shell/model/documentModel";
import { AgentPane } from "../shell/agents/AgentPane";
import { StandingRequestsProvider } from "../shell/conversation/ConversationContext";
import { AgentsDevhubLinks } from "../shell/agents/devhubLinks";
import { OrchestratorBoard } from "../shell/agents/OrchestratorScreen";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { Sidebar } from "../shell/components/sidebar/Sidebar";
import { SidebarProvider } from "../shell/sidebar/SidebarContext";
import { dropPageProps } from "../shell/pageDrops/registry";
import { Connecting } from "./SignIn";
import { StatusSheet } from "./StatusSheet";
import { StatusPage, useStatusItems } from "../shell/statusBar/registry";
import { useAgentGrantsItems } from "../shell/statusBar/agentAccess";
import type { PageNotice } from "../shell/pageNotices/registry";
import {
  BarLine,
  TouchProvider,
  useTouchNotices,
  type Touch,
} from "./OutOfTouch";
import { PhoneUiLayer, type PhoneUiStore } from "./phoneUi";
import { routeUp, type Route, type Router } from "./router";
import "../shell/agents/orchestrator.css";
import { ORCHESTRATOR_NAME } from "../model/windowTitles";

/** At or above this width the Sidebar stays beside the pane. */
export const WIDE_QUERY = "(min-width: 900px)";

export function useRoute(router: Router): Route {
  return useSyncExternalStore(router.subscribe, router.current);
}

function useWide(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(WIDE_QUERY);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => window.matchMedia(WIDE_QUERY).matches,
  );
}

/**
 * The Agent an address names, with its Workspace: one shown in another's
 * conversation has its place there, so its address opens that one.
 */
function agentOf(
  snapshot: AppSnapshotWire,
  agentId: AgentId,
): { agent: AgentWire; workspace: WorkspaceWire } | undefined {
  const agent = agentById(snapshot, agentId);
  if (agent?.parent !== undefined) return agentOf(snapshot, agent.parent);
  const workspace = workspaceOfAgent(snapshot, agentId);
  return agent && workspace && { agent, workspace };
}

export function WebApp({
  router,
  failures,
  phoneUi,
  touch,
  signOut,
}: {
  readonly router: Router;
  readonly failures: FailureStore;
  readonly phoneUi: PhoneUiStore;
  readonly touch: Touch;
  readonly signOut: () => void;
}) {
  return (
    <TouchProvider value={touch}>
      <SidebarProvider>
        <AgentsProvider>
          <AgentsDevhubLinks>
            <Layout router={router} signOut={signOut} />
            <PhoneSheets />
            <Overlays phoneUi={phoneUi} failures={failures} />
          </AgentsDevhubLinks>
        </AgentsProvider>
      </SidebarProvider>
    </TouchProvider>
  );
}

/** What is drawn over the panes; the page's own notices are of one stack with its pages'. */
function Overlays({
  phoneUi,
  failures,
}: {
  readonly phoneUi: PhoneUiStore;
  readonly failures: FailureStore;
}) {
  const touch = useTouchNotices();
  const failed = useSyncExternalStore(failures.subscribe, failures.current);
  return <PhoneUiLayer store={phoneUi} notices={[...touch, ...failed]} />;
}

function Layout({
  router,
  signOut,
}: {
  readonly router: Router;
  readonly signOut: () => void;
}) {
  const route = useRoute(router);
  const wide = useWide();
  const snapshot = useModel(["snapshot"], (model) => model.snapshot);
  if (snapshot === undefined) return <Connecting />;
  const sidebarRoute = route.kind === "agents" || route.kind === "unknown";
  return (
    <div
      className="web-shell"
      data-wide={wide ? "" : undefined}
      data-pane={sidebarRoute ? "sidebar" : route.kind}
    >
      {wide || sidebarRoute ? (
        <section className="web-pane web-sidebar" aria-label="エージェント">
          <Bar router={router} route={{ kind: "agents" }} title="DevHub" />
          {route.kind === "unknown" ? (
            <p className="web-notice" role="status">
              {route.path} は DevHub の何も指していません。
            </p>
          ) : null}
          <SidebarColumn />
          <StatusPage.Provider value="phone:sidebar">
            <OwnSignIn signOut={signOut} />
          </StatusPage.Provider>
          <StatusSheet page="phone:sidebar" />
        </section>
      ) : null}
      {sidebarRoute ? null : (
        <section className="web-pane web-main" aria-label="ペーン">
          <Pane router={router} route={route} snapshot={snapshot} />
        </section>
      )}
    </div>
  );
}

/** The phone's own sign-in, in the Sidebar's sheet. */
function OwnSignIn({ signOut }: { readonly signOut: () => void }) {
  useStatusItems("sign-in", [
    {
      id: "sign-out",
      side: "right",
      order: 1,
      text: "サインアウト",
      tooltip:
        "このスマートフォンのサインインを終える。もう一度使うには、DevHub で新しい QR コードを読み取る。",
      press: signOut,
    },
  ]);
  return null;
}

function SidebarColumn() {
  const snapshot = useModel(["snapshot"], (model) => model.snapshot);
  if (snapshot === undefined) return null;
  return (
    <div
      className="app-shell sidebar-page"
      data-readiness={snapshot.readiness}
      data-title-bar="shown"
    >
      <Sidebar snapshot={snapshot} mayRun={isPhoneCommand} />
    </div>
  );
}

/** The bar over a pane: up to where it came from, its name, what it adds. */
function Bar({
  router,
  route,
  title,
  subtitle,
  trailing,
}: {
  readonly router: Router;
  readonly route: Route;
  readonly title: string;
  readonly subtitle?: string;
  readonly trailing?: ReactNode;
}) {
  const parent = routeUp(route);
  return (
    <header className="web-bar">
      {parent === undefined ? null : (
        <button
          type="button"
          className="mac-icon-button"
          aria-label="戻る"
          onClick={() => router.up()}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
      )}
      <div className="web-heading">
        <h1>{title}</h1>
        <BarLine subtitle={subtitle} />
      </div>
      {trailing}
    </header>
  );
}

function Pane({
  router,
  route,
  snapshot,
}: {
  readonly router: Router;
  readonly route: Route;
  readonly snapshot: AppSnapshotWire;
}) {
  const board = useAgentsPart("board");
  const { orchestratorAgentId } = snapshot;
  if (route.kind === "orchestrator" || route.kind === "task") {
    // Not before there is a board: it opens the task its address names from
    // the board, and a task it cannot find yet it replaces with the diagram.
    if (board.revision === 0)
      return (
        <>
          <Bar router={router} route={route} title={ORCHESTRATOR_NAME} />
          <Waiting label="Orchestrator のボードを読み込み中…" />
        </>
      );
    return (
      <>
        <Bar
          router={router}
          route={route}
          title={ORCHESTRATOR_NAME}
          trailing={
            orchestratorAgentId === undefined ? null : (
              <button
                type="button"
                className="mac-button"
                onClick={() =>
                  router.navigate({
                    kind: "agent",
                    agentId: orchestratorAgentId,
                  })
                }
              >
                会話
              </button>
            )
          }
        />
        <StatusPage.Provider value="phone:orchestrator">
          <AgentsFrame
            className="web-body"
            board
            {...dropPageProps("phone:orchestrator")}
          >
            <OrchestratorBoard snapshot={snapshot} mayRun={isPhoneCommand} />
          </AgentsFrame>
        </StatusPage.Provider>
        <StatusSheet page="phone:orchestrator" />
      </>
    );
  }
  if (route.kind !== "agent") return null;
  const found = agentOf(snapshot, route.agentId);
  if (found === undefined)
    return (
      <>
        <Bar router={router} route={route} title="エージェント" />
        <p className="web-empty" role="status">
          DevHub には現在エージェント {route.agentId} がいません。
        </p>
      </>
    );
  const { agent, workspace } = found;

  return (
    <>
      <Bar
        router={router}
        route={route}
        title={agent.name}
        subtitle={workspace?.label}
      />
      <StatusPage.Provider value={`phone:agent:${agent.id}`}>
        <AgentAccessStatus agentId={agent.id} />
        <AgentsFrame
          className="web-body"
          {...dropPageProps(`phone:agent:${agent.id}`)}
        >
          {agent.presentation === "gui" ? (
            <div className="agents-main">
              <StandingRequestsProvider value={false}>
                <AgentPane
                  activeKey={agentSurfaceKey(agent.id)}
                  page={agentSurfaceKey(agent.id)}
                  presentation="gui"
                  // A phone attaches only the one on screen; the window keeps
                  // every running Agent's conversation attached.
                  holds={[agent.id]}
                  mayRun={isPhoneCommand}
                />
              </StandingRequestsProvider>
            </div>
          ) : (
            <p className="web-empty" role="status">
              {agent.name}{" "}
              はターミナルで動いています。そのターミナルはまだスマートフォンでは表示できません。デスクトップの
              DevHub で開くか、そこで GUI として続けてください。
            </p>
          )}
        </AgentsFrame>
      </StatusPage.Provider>
      <StatusSheet page={`phone:agent:${agent.id}`} />
    </>
  );
}

/**
 * What the Agent may do, in its page's sheet: its own browser grants, set
 * on that Agent (`statusBar/agentAccess.tsx`) — as in the window, where its
 * page has them. A terminal's grants stand on the terminal's page, which
 * the phone does not have.
 */
function AgentAccessStatus({ agentId }: { readonly agentId: AgentId }) {
  const browser = useAgentGrantsItems(agentId, 3, "agent");
  useStatusItems("agent-access", browser);
  return null;
}

/** What went wrong on the page, as notices, until each is put away. */
export class FailureStore {
  #failures: readonly PageNotice[] = [];
  readonly #listeners = new Listeners<() => void>();

  readonly raise = (failure: AppError): void => {
    const drawn = drawnFailure(failure);
    // The same words are the same notice, said once.
    const key = `failure ${drawn.summary} ${drawn.detail ?? ""}`;
    this.#failures = [
      ...this.#failures.filter((each) => each.key !== key),
      {
        key,
        ...drawn,
        close: () => {
          this.#failures = this.#failures.filter((each) => each.key !== key);
          this.#changed();
        },
      },
    ];
    this.#changed();
  };

  readonly current = (): readonly PageNotice[] => this.#failures;

  readonly subscribe = (listener: () => void): (() => void) => {
    return this.#listeners.add(listener);
  };

  #changed(): void {
    this.#listeners.tell();
  }
}
