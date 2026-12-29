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
import type {
  AgentWire,
  AppSnapshotWire,
  SmartButtonsSpotWire,
} from "../../ipc/appShell";
import type { CommandId } from "../../model/commands";
import { runningAgentSurfaces } from "../components/shell/surfacePool";
import { useModel } from "../model/documentModel";
import {
  agentFailureKey,
  agentFailureNotice,
  type AgentFailureNotice,
} from "../../model/agentFailureNotice";
import { useAgentsPart } from "./AgentsContext";
import { TerminalSurface } from "../terminal/TerminalSurface";
import { MachineSilent } from "../components/shell/MachineSilent";
import { SmartButtons } from "./SmartButtons";
import { ConversationPane } from "./ConversationPane";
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
  mayRun,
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
   * Which Agents this pane draws: a terminal Agent, or a GUI Agent's
   * conversation, whose drawing is kept off the keys' way by the render
   * workers and a transition (`docs/decisions/window.md`).
   */
  readonly presentation: AgentPresentation;
  /**
   * Which Agents this pane's pool keeps mounted, by id: an Agent's own place
   * in its Workspace's tree holds that Agent (`PageApp.tsx`). The Agents
   * shown in its conversation are drawn in it, not held here.
   */
  readonly holds: readonly AgentId[];
  /** As the Sidebar's: whether the page may run a command. Absent: every one. */
  readonly mayRun?: (command: CommandId) => boolean;
}) {
  // What the pane draws of the Model, and nothing else: a snapshot in which
  // none of it moved draws nothing here.
  const view = useModel(
    ["snapshot", "appearance", "board"],
    ({ snapshot, appearance, board }) => {
      if (snapshot === undefined) return undefined;
      const agents = agentsOf(snapshot);
      const surfaces = [...runningAgentSurfaces(snapshot).values()];
      const shownOf = (parent: AgentId) =>
        shownIn(
          parent,
          surfaces.flatMap(({ agentId, workspaceId }) => {
            const child = agents.find((one) => one.id === agentId);
            return child?.parent !== parent
              ? []
              : [
                  {
                    ...conversationOf(child, snapshot, workspaceId),
                    drawn: child.drawn,
                    standing: child.standing,
                    launch: child.launch,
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
            ...conversationOf(agent, snapshot, surface.workspaceId),
            shown: shownOf(agent.id),
            silent:
              workspaceById(snapshot, surface.workspaceId)?.silence !==
              undefined,
          };
        });
      // What floats over the pane belongs to the Agent on screen and to no
      // other.
      const active = agents.find(
        (agent) =>
          agentSurfaceKey(agent.id) === activeKey &&
          agent.presentation === presentation,
      );
      const owner = agents.find(
        (agent) =>
          agentSurfaceKey(agent.id) === page &&
          agent.presentation === presentation,
      );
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
          {/* The one place the two presentations differ in this region: which
              surface the pane is. Everything around it — the pool, the
              failure drawn over it — is the same pane. */}
          {surface.presentation === "gui" ? (
            <ConversationPane
              agentId={surface.id}
              workspaceId={surface.workspaceId}
              label={surface.name}
              cli={surface.cli}
              apiBilling={surface.billingVia}
              apiAsk={surface.apiAsk}
              credentialQuestions={surface.credentialQuestions}
              shown={surface.shown}
              hidden={surface.key !== activeKey}
              ownsNotices={surface.key === page}
              filesHere={surface.filesHere}
              notStarted={surface.notStarted}
              failure={surface.notice}
            />
          ) : surface.notStarted !== undefined ? (
            // Its terminal is there once its launch has made it.
            surface.notStarted.wait !== undefined ? (
              <Waiting
                key={surface.notStarted.wait}
                label={surface.notStarted.wait}
              />
            ) : surface.notice !== undefined ? (
              <AgentStopped
                stopped={{
                  ...surface.notice,
                  answer: (remedy) => {
                    answer(surface.id, remedy).catch(reportFailure);
                  },
                }}
              />
            ) : null
          ) : (
            <TerminalSurface
              surfaceKey={surface.key}
              surfaceLabel={surface.name}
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
 * Why the page's Agent stopped, with what can be done about it: the trouble
 * of its page, its page notice (`model/agentFailureNotice.ts`), declared
 * while the page is made, in view or not; its Sidebar row marks it too
 * (`agentNote`).
 */
function FailureNotice({ agent }: { readonly agent: AgentWire }) {
  const answer = useAgentsPart("answerAgentFailure");
  const reportFailure = useAgentsPart("reportFailure");
  const failure = failureOf(agent);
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
 * parts can share a key among the pane's children — which the Smart Buttons
 * and the Continue button once did, both keyed by the Agent's id, and React
 * left the old box behind and mounted a new one on every snapshot after a
 * drag.
 */
function OverThePane({
  agent: active,
  workspaceId,
  stored,
  mayRun,
}: {
  readonly agent: AgentWire;
  /** The Workspace the Agent is in. */
  readonly workspaceId: WorkspaceId | undefined;
  /** Where main remembers the Smart Buttons were put. */
  readonly stored: SmartButtonsSpotWire | undefined;
  readonly mayRun: ((command: CommandId) => boolean) | undefined;
}) {
  // What is dropped on the Agent's page: files go into its input, the OS's
  // asked about first (`pageDrops/agentDrop.ts`); another Agent makes a
  // group with it (`pageDrops/groupDrop.ts`), where the page has groups at
  // all: one that may not run `group_agent` (the phone's) takes none.
  if (workspaceId === undefined)
    throw new Error(`Agent ${active.id} on screen is in no Workspace`);
  usePageDrop({
    files: agentFiles({
      workspaceId,
      place: (workspace, paths, canAttach) =>
        shellBridge().placeDroppedFiles(workspace, paths, canAttach),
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
      {/* Only over a conversation: the state of the person's own command is
          not known, so there is no moment to offer it anything. Not over a
          failure: the failure's notice offers what can be done then. */}
      {active.presentation === "gui" && active.failure === undefined ? (
        <SmartButtons agent={active} stored={stored} />
      ) : null}
    </>
  );
}

/** An Agent's failure, as its notice and its page say it. */
function failureOf(agent: AgentWire): AgentFailureNotice | undefined {
  return agent.failure === undefined
    ? undefined
    : agentFailureNotice(agent, agent.failure);
}

/** What an Agent's conversation is drawn from, off the snapshot. */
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

/** The name of the CLI an Agent runs, as `/resume`'s picker says it. */
function cliName(agent: AgentWire): string {
  const kind = agent.profile.kind;
  return kind === "custom" ? agent.name : AGENT_KIND_NAMES[kind];
}
