/**
 * DevHub on a phone (`docs/web-ui.md`, "The panes"): the Sidebar, an
 * Agent's conversation and the Orchestrator — the window's own components,
 * one pane at a time below a width of 900 CSS pixels, the Sidebar beside the
 * other above it. Which pane is shown is the address (`router.ts`). The
 * window's right area has no pane here: of it the phone has the Workspace's
 * browser's mode and its stop (`BrowserControl.tsx`).
 */

import { useSyncExternalStore, type ReactNode } from "react";
import type { AgentWire, AppSnapshot } from "../ipc/appShell";
import { AgentsProvider, useAgents } from "../shell/agents/AgentsContext";
import { AgentPane } from "../shell/agents/AgentPane";
import { AgentsDevhubLinks } from "../shell/agents/devhubLinks";
import { OrchestratorBoard } from "../shell/agents/OrchestratorScreen";
import { Sidebar } from "../shell/components/sidebar/Sidebar";
import {
  SidebarProvider,
  useSidebar,
  useSidebarState,
} from "../shell/sidebar/SidebarContext";
import { BrowserControl } from "./BrowserControl";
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

/**
 * The snapshot with no Agent but `agentId`: the window's pane keeps every
 * running Agent's conversation attached, so coming back to one is instant;
 * a phone attaches only the one on screen.
 */
function onlyAgent(snapshot: AppSnapshot, agentId: string): AppSnapshot {
  return {
    ...snapshot,
    workspaces: snapshot.workspaces.map((workspace) => ({
      ...workspace,
      agents: workspace.agents.filter((agent) => agent.id === agentId),
    })),
  };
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
  const { state } = useAgents();
  if (state.status === "loading")
    return <p className="web-empty">Connecting to DevHub…</p>;
  if (state.status === "error")
    return (
      <p className="web-empty" role="alert">
        {state.error.summary}
      </p>
    );
  const snapshot = state.snapshot;
  const sidebarRoute = route.kind === "agents" || route.kind === "unknown";
  return (
    <div
      className="web-shell"
      data-wide={wide ? "" : undefined}
      data-pane={sidebarRoute ? "sidebar" : route.kind}
    >
      {wide || sidebarRoute ? (
        <section className="web-pane web-sidebar" aria-label="Agents">
          <Bar
            router={router}
            route={{ kind: "agents" }}
            title="DevHub"
            trailing={
              <button type="button" className="web-button" onClick={signOut}>
                Sign out
              </button>
            }
          />
          {route.kind === "unknown" ? (
            <p className="web-notice" role="status">
              {route.path} names nothing in DevHub.
            </p>
          ) : null}
          <SidebarColumn />
        </section>
      ) : null}
      {sidebarRoute ? null : (
        <section className="web-pane web-main" aria-label="Pane">
          <Pane router={router} route={route} snapshot={snapshot} />
        </section>
      )}
    </div>
  );
}

function SidebarColumn() {
  const { appearance } = useSidebar();
  const state = useSidebarState();
  if (state.status !== "ready") return null;
  return (
    <div
      className="app-shell sidebar-page"
      data-readiness={state.snapshot.readiness}
      data-sidebar-density={appearance?.sidebarDensity ?? "compact"}
      data-title-bar="shown"
    >
      <Sidebar snapshot={state.snapshot} />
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
          aria-label="Back"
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
  const { appearance, board } = useAgents();
  if (route.kind === "orchestrator" || route.kind === "task") {
    // Not before the board's first reading: the board opens the task its
    // address names from the board, and a task it cannot find yet it
    // replaces with the diagram.
    if (board.revision === 0)
      return (
        <>
          <Bar router={router} route={route} title="Orchestrator" />
          <p className="web-empty">Reading the Orchestrator's board…</p>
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
                Conversation
              </button>
            )
          }
        />
        <div
          className="web-body app-shell agents-page"
          data-orchestrator="true"
        >
          <OrchestratorBoard snapshot={snapshot} />
        </div>
      </>
    );
  }
  if (route.kind !== "agent") return null;
  const found = agentOf(snapshot, route.agentId);
  if (found === undefined)
    return (
      <>
        <Bar router={router} route={route} title="Agent" />
        <p className="web-empty" role="status">
          There is no Agent {route.agentId} in DevHub now.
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
        trailing={<BrowserControl workspaceId={workspaceId} />}
      />
      <div className="web-body app-shell agents-page">
        {agent.presentation === "gui" ? (
          <div className="agents-main">
            <AgentPane
              snapshot={onlyAgent(snapshot, agent.id)}
              appearance={appearance}
              activeKey={`agent:${agent.id}`}
              presentation="gui"
            />
          </div>
        ) : (
          <p className="web-empty" role="status">
            {agent.displayName} runs in a terminal. Its terminal is not on the
            phone yet; open it in DevHub on the desktop, or carry it on in the
            GUI there.
          </p>
        )}
      </div>
    </>
  );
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
            Dismiss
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
