import { onThisMac } from "../../model/location";
import {
  agentsOf,
  workspaceById,
  workspaceOfAgent,
} from "../../ipc/snapshotReading";
import type { WorkspaceId, AgentId } from "../../model/ids";
import {
  AGENT_KIND_NAMES,
  type AgentPresentation,
} from "../../model/agentProfile";
import { agentSurfaceKey } from "../../ipc/terminal";
import type { AgentWire, AppSnapshotWire } from "../../ipc/appShell";
import type { MayRun } from "../../model/commands";
import { runningAgentSurfaces } from "../components/shell/surfacePool";
import { useModel } from "../model/documentModel";
import { onlyNotStarted } from "../../model/agentFailure";
import {
  agentFailureKey,
  agentFailureNotice,
  type AgentFailureNotice,
} from "../../model/agentFailureNotice";
import { useAgentsPart } from "./AgentsContext";
import { TerminalSurface } from "../terminal/TerminalSurface";
import { MachineSilent } from "../components/shell/MachineSilent";
import { SmartButtons, type SmartButtonsProps } from "./SmartButtons";
import { ConversationPane } from "./ConversationPane";
import { isSideAgent } from "../../model/ownSessions";
import { shownIn, type ConversationAgent } from "./childAgents";
import { AgentStopped } from "../components/shell/AgentStopped";
import { Waiting } from "../components/shell/SurfaceState";
import { notStartedOf } from "./notStarted";
import { usePageNotices } from "../pageNotices/registry";
import { usePageDrop } from "../pageDrops/registry";
import { agentFiles } from "../pageDrops/agentDrop";
import { groupDrop } from "../pageDrops/groupDrop";
import { shellBridge } from "../window/bridge";

/**
 * The running Agents this pane holds, mounted; the one on screen shown.
 *
 * The pool is why switching between two Agents does not restart either of them:
 * a parked surface keeps its attachment and its scrollback, and coming back to
 * it is unhiding it.
 */
export function AgentPane({
  activeKey,
  page,
  presentation,
  holds,
  mayRun,
}: {
  /** Undefined: none of them, as while this region is not drawn at all. */
  readonly activeKey: string | undefined;
  /**
   * The surface key (`agent:<id>`) of the Agent whose page this is, in view or
   * not: its page notices alone are declared here (`docs/page-notices.md`).
   * Absent: a region that is no Agent's page.
   */
  readonly page?: string;
  readonly presentation: AgentPresentation;
  /**
   * Which Agents this pane's pool keeps mounted, by id: an Agent's own place
   * in its Workspace's tree holds that Agent (`PageApp.tsx`). The Agents
   * shown in its conversation are drawn in it, not held here.
   */
  readonly holds: readonly AgentId[];
  readonly mayRun?: MayRun;
}) {
  // What the pane draws of the Model, and nothing else: a snapshot in which
  // none of it moved draws nothing here.
  const view = useModel(
    ["snapshot", "appearance", "board"],
    ({ snapshot, appearance, board }) => {
      if (snapshot === undefined) return undefined;
      const agents = agentsOf(snapshot);
      const surfaces = [...runningAgentSurfaces(snapshot).values()];
      const shownOf = (parentId: AgentId) =>
        shownIn(
          parentId,
          surfaces.flatMap(({ agentId, workspaceId }) => {
            const child = agents.find((one) => one.id === agentId);
            return child?.parentId !== parentId
              ? []
              : [
                  {
                    ...conversationOf(child, snapshot, workspaceId),
                    drawn: child.drawn,
                    standing: child.standing,
                    launch: child.launch,
                    failure: child.failure,
                    side: isSideAgent(child.meta),
                  },
                ];
          }),
          board,
        );
      const pool = surfaces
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
            agent: conversationOf(agent, snapshot, surface.workspaceId),
            shown: shownOf(agent.id),
            silent:
              workspaceById(snapshot, surface.workspaceId)?.silence !==
              undefined,
          };
        });
      // What floats over the pane belongs to the Agent on screen and to no
      // other.
      const agentOf = (surfaceKey: string | undefined) =>
        agents.find(
          (agent) =>
            agentSurfaceKey(agent.id) === surfaceKey &&
            agent.presentation === presentation,
        );
      const active = agentOf(activeKey);
      const owner = agentOf(page);
      return {
        pool,
        active,
        owner,
        activeWorkspace: workspaceOfAgent(snapshot, active?.id)?.id,
        stored: active === undefined ? undefined : snapshot.smartButtons.gui,
        appearance: presentation === "tui" ? appearance : undefined,
      };
    },
  );
  const answer = useAgentsPart("answerAgentFailure");
  const reportFailure = useAgentsPart("reportFailure");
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
          {surface.presentation === "gui" ? (
            <ConversationPane
              agent={surface.agent}
              shown={surface.shown}
              hidden={surface.key !== activeKey}
              ownsNotices={surface.key === page}
            />
          ) : surface.agent.notStarted !== undefined ? (
            // Its terminal is there once its launch has made it.
            surface.agent.notStarted.wait !== undefined ? (
              <Waiting
                key={surface.agent.notStarted.wait}
                label={surface.agent.notStarted.wait}
              />
            ) : surface.agent.notice !== undefined ? (
              <AgentStopped
                stopped={{
                  ...surface.agent.notice,
                  answer: (remedy) => {
                    answer(surface.agentId, remedy).catch(reportFailure);
                  },
                }}
              />
            ) : null
          ) : (
            <TerminalSurface
              surfaceKey={surface.key}
              surfaceLabel={surface.agent.name}
              appearance={appearance}
              hidden={surface.key !== activeKey}
              silent={surface.silent}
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
          mayRun={mayRun}
        />
      ) : null}
    </div>
  );
}

/**
 * Why the page's Agent stopped, as its page notice (`docs/agent-gui.md`, "How a
 * failure is shown"), declared while the page is made, in view or not. Not one
 * that only has not started: nothing of it failed, and its page says so.
 */
function FailureNotice({ agent }: { readonly agent: AgentWire }) {
  const answer = useAgentsPart("answerAgentFailure");
  const reportFailure = useAgentsPart("reportFailure");
  const failure = onlyNotStarted(agent.failure) ? undefined : failureOf(agent);
  const { remedies = [], ...words } = failure ?? { summary: "" };
  usePageNotices(
    // The part of the page that says them, not the page's key.
    `agent:${agent.id}`,
    failure === undefined
      ? []
      : [
          {
            key: agentFailureKey(agent.id),
            ...words,
            // A notice's own answer is its last: the failure's first.
            actions: remedies
              .map(({ remedy, label }) => ({
                label,
                run: () => {
                  answer(agent.id, remedy).catch(reportFailure);
                },
              }))
              .reverse(),
          },
        ],
  );
  return null;
}

/**
 * What floats over the pane, all of it the Agent on screen's: one subtree
 * keyed by that Agent, so switching Agents draws it afresh, and no two of its
 * parts can share a key among the pane's children: of two that do, React
 * leaves the old one behind and mounts another on every snapshot.
 */
function OverThePane({
  agent: active,
  workspaceId,
  stored,
  mayRun,
}: SmartButtonsProps & {
  readonly workspaceId: WorkspaceId | undefined;
  readonly mayRun: MayRun | undefined;
}) {
  // What is dropped on the Agent's page (`docs/page-drops.md`). A page that may
  // not run `group_agent` (the phone's) has no groups, and takes no Agent.
  if (workspaceId === undefined)
    throw new Error(`Agent ${active.id} on screen is in no Workspace`);
  usePageDrop({
    files: agentFiles({
      workspaceId,
      bridge: shellBridge(),
    }),
    ...(mayRun?.("group_agent") === false
      ? {}
      : { page: groupDrop(workspaceId, active.id) }),
  });
  return (
    <>
      <MachineSilent
        workspaceId={workspaceId}
        terminal={active.presentation === "tui"}
        mayRun={mayRun}
      />
      {/* Only over a conversation (`docs/agent-gui.md` says why). Not over a
          failure: the failure's notice offers what can be done then. */}
      {active.presentation === "gui" && active.failure === undefined ? (
        <SmartButtons agent={active} stored={stored} />
      ) : null}
    </>
  );
}

function failureOf(agent: AgentWire): AgentFailureNotice | undefined {
  return agent.failure === undefined
    ? undefined
    : agentFailureNotice(agent, agent.failure);
}

function conversationOf(
  agent: AgentWire,
  snapshot: AppSnapshotWire,
  workspaceId: WorkspaceId,
): ConversationAgent {
  const workspace = workspaceById(snapshot, workspaceId);
  return {
    id: agent.id,
    workspaceId,
    name: agent.name,
    billingVia: agent.billingVia,
    apiAsk: agent.apiAsk,
    credentialQuestions: agent.credentialQuestions,
    cli: cliName(agent),
    notStarted: notStartedOf(agent, snapshot, workspaceId),
    notice: failureOf(agent),
    filesHere: workspace !== undefined && onThisMac(workspace),
  };
}

function cliName(agent: AgentWire): string {
  const kind = agent.profile.kind;
  return kind === "custom" ? agent.name : AGENT_KIND_NAMES[kind];
}
