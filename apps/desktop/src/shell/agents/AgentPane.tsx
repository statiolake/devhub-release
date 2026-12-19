import type { ReactNode } from "react";
import type {
  AgentPresentationWire,
  AgentWire,
  SmartButtonsSpotWire,
} from "../../ipc/appShell";
import { runningAgentSurfaces } from "../components/shell/surfacePool";
import { useModel } from "../model/documentModel";
import {
  agentFailureKey,
  agentFailureNotice,
} from "../../model/agentFailureNotice";
import { useAgentsPart } from "./AgentsContext";
import { TerminalSurface } from "../terminal/TerminalSurface";
import { InjectionStatus } from "../components/shell/InjectionStatus";
import { SmartButtons } from "./SmartButtons";
import { ConversationPane } from "./ConversationPane";
import { ComposerFooterExtra } from "../conversation/BackgroundTasks";
import { usePageNotices } from "../pageNotices/registry";
import { usePageDrop } from "../pageDrops/registry";
import { agentDrop } from "../pageDrops/agentDrop";
import { shellBridge } from "../window/bridge";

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
  activeKey,
  page,
  presentation,
  holds,
  footerExtra,
}: {
  /**
   * The Agent on screen, as the projection says. `undefined` is "none of
   * them", which is every moment this region is not drawn at all.
   */
  readonly activeKey: string | undefined;
  /**
   * The Agent whose page this is (`agent:<id>`), in view or not: its page
   * notices are declared for as long as the page is made
   * (`docs/page-notices.md`), and the pool's other Agents declare none.
   * Absent: a region that is no Agent's page.
   */
  readonly page?: string;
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
   * Which Agents this pane's pool keeps mounted, by id: an Agent's own place
   * in its Workspace's tree holds that Agent (`PageApp.tsx`), the
   * Orchestrator's row its agent and its forks.
   */
  readonly holds: readonly string[];
  /**
   * What a GUI Agent's composer footer carries besides its background tasks,
   * by Agent (the Orchestrator's forks): undefined for none.
   */
  readonly footerExtra?: (agentId: string) => ReactNode;
}) {
  // What the pane draws of the Model, and nothing else: a snapshot in which
  // none of it moved draws nothing here.
  const view = useModel(
    ["snapshot", "appearance"],
    ({ snapshot, appearance }) => {
      if (snapshot === undefined) return undefined;
      const agents = snapshot.workspaces.flatMap(
        (workspace) => workspace.agents,
      );
      const pool = [...runningAgentSurfaces(snapshot).values()]
        .filter(
          (surface) =>
            surface.presentation === presentation &&
            holds.includes(surface.agentId),
        )
        .map((surface) => {
          const agent = agents.find((one) => one.id === surface.agentId);
          if (agent === undefined)
            throw new Error(
              `the pool has a surface for Agent ${surface.agentId}, which the snapshot does not`,
            );
          return {
            ...surface,
            cli: cliName(agent),
            apiBilling: agent.billingVia,
            apiAsk: agent.apiAsk,
            filesHere:
              snapshot.workspaces.find(
                (workspace) => workspace.id === surface.workspaceId,
              )?.location?.kind === "local",
          };
        });
      // What floats over the pane belongs to the Agent on screen and to no
      // other.
      const active = agents.find(
        (agent) =>
          `agent:${agent.id}` === activeKey &&
          agent.presentation === presentation,
      );
      const owner = agents.find(
        (agent) =>
          `agent:${agent.id}` === page && agent.presentation === presentation,
      );
      return {
        pool,
        active,
        owner,
        activeWorkspace: snapshot.workspaces.find((workspace) =>
          workspace.agents.some((agent) => agent.id === active?.id),
        )?.id,
        stored:
          active === undefined
            ? undefined
            : snapshot.smartButtons[active.presentation],
        appearance: presentation === "tui" ? appearance : undefined,
      };
    },
  );
  if (view === undefined) return null;
  const { pool, active, owner, activeWorkspace, stored, appearance } = view;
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
                cli={surface.cli}
                apiBilling={surface.apiBilling}
                apiAsk={surface.apiAsk}
                hidden={surface.key !== activeKey}
                ownsNotices={surface.key === page}
                filesHere={surface.filesHere}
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
      {owner ? <FailureNotice key={owner.id} agent={owner} /> : null}
      {active ? (
        <OverThePane
          key={active.id}
          agent={active}
          workspaceId={activeWorkspace}
          stored={stored}
        />
      ) : null}
    </div>
  );
}

/**
 * Why the page's Agent stopped, with what can be done about it: the trouble
 * of its page, its page notice (`model/agentFailureNotice.ts`), declared
 * while the page is made, in view or not; its Sidebar row marks it too
 * (`agentNote`).
 */
function FailureNotice({ agent }: { readonly agent: AgentWire }) {
  const answer = useAgentsPart("answerAgentFailure");
  const reportFailure = useAgentsPart("reportFailure");
  const failure =
    agent.failure === undefined
      ? undefined
      : agentFailureNotice(agent, agent.failure);
  usePageNotices(
    `agent:${agent.id}`,
    failure === undefined
      ? []
      : [
          {
            key: agentFailureKey(agent.id),
            level: "error",
            summary: failure.summary,
            detail: failure.detail,
            actions: failure.remedies.map(({ remedy, label }) => ({
              label,
              run: () => {
                answer(agent.id, remedy).catch(reportFailure);
              },
            })),
          },
        ],
  );
  return null;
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
  workspaceId,
  stored,
}: {
  readonly agent: AgentWire;
  /** The Workspace the Agent is in. */
  readonly workspaceId: string | undefined;
  /** Where main remembers this presentation's Smart Buttons were put. */
  readonly stored: SmartButtonsSpotWire | undefined;
}) {
  // A drop on the Agent's page: into its input, files from the OS asked
  // about first (`pageDrops/agentDrop.ts`).
  if (workspaceId === undefined)
    throw new Error(`Agent ${active.id} on screen is in no Workspace`);
  usePageDrop(
    agentDrop({
      workspaceId,
      place: (workspace, paths, canAttach) =>
        shellBridge().placeDroppedFiles(workspace, paths, canAttach),
    }),
  );
  return (
    <>
      <InjectionStatus agent={active} />
      {/* After the status, so a terminal's buttons can stand on it. Not over
          a failure: the failure's notice offers what can be done then. */}
      {active.failure === undefined ? (
        <SmartButtons agent={active} stored={stored} />
      ) : null}
    </>
  );
}

/** The name of the CLI an Agent runs, as `/resume`'s picker says it. */
function cliName(agent: AgentWire): string {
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
