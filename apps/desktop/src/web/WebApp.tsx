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

import { useSyncExternalStore, type ReactNode } from "react";
import type { AgentWire, AppSnapshot } from "../ipc/appShell";
import { AgentsProvider, useAgentsPart } from "../shell/agents/AgentsContext";
import { useModel } from "../shell/model/documentModel";
import { AgentPane } from "../shell/agents/AgentPane";
import { AgentsDevhubLinks } from "../shell/agents/devhubLinks";
import { OrchestratorBoard } from "../shell/agents/OrchestratorScreen";
import { Sidebar } from "../shell/components/sidebar/Sidebar";
import { SidebarProvider, useSidebar } from "../shell/sidebar/SidebarContext";
import { dropPageProps } from "../shell/pageDrops/registry";
import { StatusSheet } from "./StatusSheet";
import { StatusPage, useStatusItems } from "../shell/statusBar/registry";
import {
  useAgentGrantsItems,
  useTerminalAccessItems,
} from "../shell/statusBar/agentAccess";
import { PhoneUiLayer, type PhoneUiStore } from "./phoneUi";
import { parentOf, type Route, type Router } from "./router";
import "../shell/agents/orchestrator.css";

/** At or above this width the Sidebar stays beside the pane. */
export const WIDE_QUERY = "(min-width: 900px)";

export interface WebFailure {
  readonly id: number;
  readonly message: string;
}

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

function agentOf(
  snapshot: AppSnapshot,
  agentId: string,
): { agent: AgentWire; workspaceId: string } | undefined {
  for (const workspace of snapshot.workspaces) {
    const agent = workspace.agents.find((each) => each.id === agentId);
    if (agent !== undefined) return { agent, workspaceId: workspace.id };
  }
  return undefined;
}

export function WebApp({
  router,
  failures,
  phoneUi,
  signOut,
}: {
  readonly router: Router;
  readonly failures: FailureStore;
  readonly phoneUi: PhoneUiStore;
  readonly signOut: () => void;
}) {
  return (
    <SidebarProvider>
      <AgentsProvider>
        <AgentsDevhubLinks>
          <Layout router={router} signOut={signOut} />
          <PhoneUiLayer store={phoneUi} />
          <Failures store={failures} />
        </AgentsDevhubLinks>
      </AgentsProvider>
    </SidebarProvider>
  );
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
  if (snapshot === undefined)
    return <p className="web-empty">DevHub に接続中…</p>;
  const sidebarRoute = route.kind === "agents" || route.kind === "unknown";
  return (
    <div
      className="web-shell"
      data-wide={wide ? "" : undefined}
      data-pane={sidebarRoute ? "sidebar" : route.kind}
    >
      {wide || sidebarRoute ? (
        <section className="web-pane web-sidebar" aria-label="エージェント">
          <Bar
            router={router}
            route={{ kind: "agents" }}
            title="DevHub"
            trailing={
              <button type="button" className="web-button" onClick={signOut}>
                サインアウト
              </button>
            }
          />
          {route.kind === "unknown" ? (
            <p className="web-notice" role="status">
              {route.path} は DevHub の何も指していません。
            </p>
          ) : null}
          <SidebarColumn />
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

function SidebarColumn() {
  const { appearance } = useSidebar();
  const snapshot = useModel(["snapshot"], (model) => model.snapshot);
  if (snapshot === undefined) return null;
  return (
    <div
      className="app-shell sidebar-page"
      data-readiness={snapshot.readiness}
      data-sidebar-density={appearance?.sidebarDensity ?? "compact"}
      data-title-bar="shown"
    >
      <Sidebar snapshot={snapshot} />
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
  const parent = parentOf(route);
  return (
    <header className="web-bar">
      {parent === undefined ? null : (
        <button
          type="button"
          className="web-icon"
          aria-label="戻る"
          onClick={() => router.up()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
      )}
      <div className="web-heading">
        <h1>{title}</h1>
        {subtitle === undefined ? null : <p>{subtitle}</p>}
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
  readonly snapshot: AppSnapshot;
}) {
  const board = useAgentsPart("board");
  if (route.kind === "orchestrator" || route.kind === "task") {
    // Not before the board's first reading: the board opens the task its
    // address names from the board, and a task it cannot find yet it
    // replaces with the diagram.
    if (board.revision === 0)
      return (
        <>
          <Bar router={router} route={route} title="Orchestrator" />
          <p className="web-empty">Orchestrator のボードを読み込み中…</p>
        </>
      );
    return (
      <>
        <Bar
          router={router}
          route={route}
          title="Orchestrator"
          trailing={
            snapshot.orchestratorAgentId === undefined ? null : (
              <button
                type="button"
                className="web-button"
                onClick={() =>
                  router.navigate({
                    kind: "agent",
                    agentId: snapshot.orchestratorAgentId as string,
                  })
                }
              >
                会話
              </button>
            )
          }
        />
        <StatusPage.Provider value="phone:orchestrator">
          <div
            className="web-body app-shell agents-page"
            data-orchestrator="true"
            {...dropPageProps("phone:orchestrator")}
          >
            <OrchestratorBoard snapshot={snapshot} />
          </div>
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
  const { agent, workspaceId } = found;
  const workspace = snapshot.workspaces.find((each) => each.id === workspaceId);
  return (
    <>
      <Bar
        router={router}
        route={route}
        title={agent.displayName}
        subtitle={workspace?.label}
      />
      <StatusPage.Provider value={`phone:agent:${agent.id}`}>
        <AgentAccessStatus workspaceId={workspaceId} agentId={agent.id} />
        <div
          className="web-body app-shell agents-page"
          {...dropPageProps(`phone:agent:${agent.id}`)}
        >
          {agent.presentation === "gui" ? (
            <div className="agents-main">
              <AgentPane
                activeKey={`agent:${agent.id}`}
                page={`agent:${agent.id}`}
                presentation="gui"
                // A phone attaches only the one on screen; the window keeps
                // every running Agent's conversation attached.
                holds={[agent.id]}
              />
            </div>
          ) : (
            <p className="web-empty" role="status">
              {agent.displayName}{" "}
              はターミナルで動いています。そのターミナルはまだスマートフォンでは表示できません。デスクトップの
              DevHub で開くか、そこで GUI として続けてください。
            </p>
          )}
        </div>
      </StatusPage.Provider>
      <StatusSheet page={`phone:agent:${agent.id}`} />
    </>
  );
}

/**
 * What the Agent may do, in its page's sheet: its Workspace's terminals'
 * access and its own browser grants, set on that Workspace and that Agent
 * (`statusBar/agentAccess.tsx`) — as in the window, where its page has the
 * browser's and a terminal's page the terminals'.
 */
function AgentAccessStatus({
  workspaceId,
  agentId,
}: {
  readonly workspaceId: string;
  readonly agentId: string;
}) {
  const terminal = useTerminalAccessItems(workspaceId, 2, "workspace");
  const browser = useAgentGrantsItems(agentId, 3, "agent");
  useStatusItems("agent-access", [...terminal, ...browser]);
  return null;
}

/** What went wrong on the page, until it is put away. */
function Failures({ store }: { readonly store: FailureStore }) {
  const failures = useSyncExternalStore(store.subscribe, store.current);
  const dismiss = store.dismiss;
  if (failures.length === 0) return null;
  return (
    <div className="web-failures" role="alert">
      {failures.map((failure) => (
        <div key={failure.id} className="web-failure">
          <span>{failure.message}</span>
          <button
            type="button"
            className="web-button"
            onClick={() => dismiss(failure.id)}
          >
            閉じる
          </button>
        </div>
      ))}
    </div>
  );
}

/** The failures the page raised, until each is put away. */
export class FailureStore {
  #failures: readonly WebFailure[] = [];
  #next = 1;
  readonly #listeners = new Set<() => void>();

  readonly raise = (message: string): void => {
    this.#failures = [
      ...this.#failures.filter((each) => each.message !== message),
      { id: this.#next++, message },
    ];
    this.#changed();
  };

  readonly dismiss = (id: number): void => {
    this.#failures = this.#failures.filter((each) => each.id !== id);
    this.#changed();
  };

  readonly current = (): readonly WebFailure[] => this.#failures;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #changed(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}
