import { useMemo, type ReactNode } from "react";
import type { AppAppearance, AppSnapshot } from "../../ipc/appShell";
import { runningAgentSurfaces } from "../components/shell/surfacePool";
import {
  agentFailureSummary,
  agentFailureTitle,
} from "../../model/agentFailureWords";
import { TerminalSurface } from "../terminal/TerminalSurface";
import { InjectionStatus } from "../components/shell/InjectionStatus";
import { SmartButtons } from "./SmartButtons";
import { ConversationPane } from "./ConversationPane";
import { ComposerFooterExtra } from "../conversation/BackgroundTasks";
import type { AgentPresentationWire, AgentWire } from "../../ipc/appShell";

/**
 * The running Agents this pane holds, mounted; the one on screen shown.
 *
 * Whether this is the whole content area or the trailing share of a split is
 * not a question this component has any part in: the region it is drawn in
 * *is* the rectangle the owner decided, and the two presentations that used to be a
 * `data-` attribute here are two rectangles in `model/windowLayout.ts`.
 *
 * The pool is why switching between two Agents does not restart either of
 * them: a parked surface keeps its attachment and its scrollback, and coming
 * back to it is unhiding it. There is no cheaper set to keep — these are the
 * Agents the person started.
 */
export function AgentPane({
  snapshot,
  appearance,
  activeKey,
  presentation,
  holds,
  footerExtra,
}: {
  readonly snapshot: AppSnapshot;
  readonly appearance: AppAppearance | undefined;
  /**
   * The Agent on screen, as the projection says. `undefined` is "none of
   * them", which is every moment this region is not drawn at all.
   */
  readonly activeKey: string | undefined;
  /**
   * Which Agents this region draws: the terminal Agents (the Agents region)
   * or the GUI Agents' conversations (the conversations region). The window
   * shows whichever has the Agent on screen (`model/windowLayout.ts`,
   * `LayoutState.conversation`); a transcript's drawing is kept off the
   * keys' way by the render workers and a transition
   * (`docs/decisions/window.md`).
   */
  readonly presentation: AgentPresentationWire;
  /**
   * Which Agents this pane's pool keeps mounted: an Agent's own place in
   * its Workspace's tree holds that Agent (`PageApp.tsx`), the
   * Orchestrator's row its agent and its forks.
   */
  readonly holds: (agentId: string) => boolean;
  /**
   * What a GUI Agent's composer footer carries besides its background tasks,
   * by Agent (the Orchestrator's forks): undefined for none.
   */
  readonly footerExtra?: (agentId: string) => ReactNode;
}) {
  const pool = useMemo(
    () =>
      [...runningAgentSurfaces(snapshot).values()].filter(
        (surface) =>
          surface.presentation === presentation && holds(surface.agentId),
      ),
    [snapshot, presentation, holds],
  );
  // What floats over the pane belongs to the Agent on screen and to no other.
  // The pool keeps every running Agent mounted so that coming back to one is
  // unhiding a pane, not drawing its corner again for each hidden one.
  const active = snapshot.workspaces
    .flatMap((workspace) => workspace.agents)
    .find(
      (agent) =>
        `agent:${agent.id}` === activeKey &&
        agent.presentation === presentation,
    );
  return (
    <div className="agent-pane" hidden={active === undefined}>
      {pool.map((surface) => (
        <div
          className="surface-pool-entry"
          key={surface.key}
          data-surface-key={surface.key}
          hidden={surface.key !== activeKey}
        >
          {/* The one place the two presentations differ in this region: which
              surface the pane is. Everything around it — the pool, the
              failure drawn over it, the Smart Buttons — is the same pane. */}
          {surface.presentation === "gui" ? (
            <ComposerFooterExtra.Provider
              value={footerExtra?.(surface.agentId) ?? null}
            >
              <ConversationPane
                agentId={surface.agentId}
                workspaceId={surface.workspaceId}
                label={surface.label}
                cli={cliName(snapshot, surface.agentId)}
                apiBilling={
                  snapshot.workspaces
                    .flatMap((workspace) => workspace.agents)
                    .find((agent) => agent.id === surface.agentId)?.billingVia
                }
                apiAsk={
                  snapshot.workspaces
                    .flatMap((workspace) => workspace.agents)
                    .find((agent) => agent.id === surface.agentId)?.apiAsk
                }
                hidden={surface.key !== activeKey}
                leader={snapshot.orchestratorAgentId === surface.agentId}
                filesHere={
                  snapshot.workspaces.find(
                    (workspace) => workspace.id === surface.workspaceId,
                  )?.location?.kind === "local"
                }
              />
            </ComposerFooterExtra.Provider>
          ) : (
            <TerminalSurface
              surfaceKey={surface.key}
              surfaceLabel={surface.label}
              appearance={appearance}
              hidden={surface.key !== activeKey}
              // The Sidebar already names the Agent on screen; a title inside
              // the pane would say it twice.
              hideTitle
            />
          )}
        </div>
      ))}
      {active ? (
        <OverThePane key={active.id} agent={active} snapshot={snapshot} />
      ) : null}
    </div>
  );
}

/**
 * What floats over the pane, all of it the Agent on screen's: one subtree
 * keyed by that Agent, so switching Agents draws it afresh, and no two of its
 * parts can share a key among the pane's children — which the Smart Buttons
 * and the Continue button once did, both keyed by the Agent's id, and React
 * left the old box behind and mounted a new one on every snapshot after a
 * drag.
 */
function OverThePane({
  agent: active,
  snapshot,
}: {
  readonly agent: AgentWire;
  readonly snapshot: AppSnapshot;
}) {
  return (
    <>
      {/* Why this Agent stopped, in a line along the top of its pane: the
          state of this place. The failure itself, with what can be done
          about it, is main's toast (`agentFailureNotices.ts`). */}
      {active.failure ? (
        <p className="mac agent-failure-note" role="status">
          <strong>{agentFailureTitle(active.failure.code)}</strong>{" "}
          {agentFailureSummary(active.failure.code)}
        </p>
      ) : null}
      <InjectionStatus agent={active} />
      {/* After the status, so a terminal's buttons can stand on it. Not over
          a failure: the failure's toast offers what can be done then. */}
      {active.failure === undefined ? (
        <SmartButtons
          agent={active}
          stored={snapshot.smartButtons[active.presentation]}
        />
      ) : null}
    </>
  );
}

/** The name of the CLI an Agent runs, as `/resume`'s picker says it. */
function cliName(snapshot: AppSnapshot, agentId: string): string {
  const agent = snapshot.workspaces
    .flatMap((workspace) => workspace.agents)
    .find((candidate) => candidate.id === agentId);
  if (agent === undefined) {
    throw new Error(
      `the pool has a surface for Agent ${agentId}, which the snapshot does not`,
    );
  }
  switch (agent.profileKind) {
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "opencode":
      return "OpenCode";
    default:
      return agent.profileKind;
  }
}
