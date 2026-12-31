import { hasWords } from "../../../model/hasWords";
import { IconButton } from "../IconButton";
import { memo } from "react";
import type { AgentWire, WorkspaceWire } from "../../../ipc/appShell";
import type {
  AgentOrchestrationWire,
  TaskWire,
} from "../../../ipc/orchestratorBoard";
import { agentTask } from "../../../ipc/boardReading";
import { CUT_WORD } from "../../../model/stoppedAgent";
import { usePromptCache } from "../../sidebar/SidebarContext";
import { Glyph, type GlyphName } from "./icons";
import { DIRECT_TALK_STATE } from "../../../model/directTalk";
import { StatusMark, unreadShows } from "../StatusMark";
import { treeItemId } from "./treeItem";
import { agentMark } from "./status";
import {
  agentAsleep,
  agentNote,
  agentRowFacts,
  agentTooltipFacts,
  silenceFact,
  taskGlyph,
  tooltipLines,
  rowSpoken,
  type RowIdentity,
} from "./rowDescription";
import { RowSelect } from "./rowParts";
import { useRowContext } from "./rowContext";
import { isClosing } from "../../../model/close";

/** One Agent's row: under its Workspace, or a helper. */
export const AgentRowItem = memo(function AgentRowItem({
  agent,
  workspace,
  identity,
  selected: agentSelected,
  keyed,
  closing,
  level,
  underOrchestrator,
  draggable = true,
}: {
  readonly agent: AgentWire;
  readonly workspace: WorkspaceWire;
  readonly identity: RowIdentity;
  readonly selected: boolean;
  /** The keys are in the Sidebar, and this Agent is the selection. */
  readonly keyed: boolean;
  readonly closing: boolean;
  readonly level: number;
  readonly underOrchestrator: boolean;
  readonly draggable?: boolean;
}) {
  // A Sidebar with no board: none.
  const {
    dispatch,
    openAgentMenu,
    board: sidebarBoard,
    reorder,
  } = useRowContext();
  const agentStates = sidebarBoard.agentStates;
  const promptCache = usePromptCache(agent.id);
  const mark = agentMark(agent, sidebarBoard);
  const task = agentTask(sidebarBoard, agent.id);
  // A refusal about *this* Agent, or why its close failed
  // (`rowDescription.ts`).
  const note = agentNote(agent);
  const silent = silenceFact(workspace);
  const agentFacts = [
    ...agentRowFacts(agent, {
      text: workspace.label,
      icon: identity.glyph,
    }),
    ...(silent === undefined ? [] : [silent]),
  ];
  const agentDescription = rowSpoken(agentFacts);
  // Only where its start chose them (`AgentProfile.chosen`).
  const { chosen } = agent.profile;
  const badge = [chosen.model, chosen.effort].filter(hasWords).join(" ");
  return (
    <li
      role="treeitem"
      {...reorder.rowProps({
        kind: "agent",
        id: agent.id,
        workspaceId: workspace.id,
      })}
      draggable={!closing && draggable}
      aria-level={level}
      aria-selected={agentSelected}
      data-current={keyed ? "" : undefined}
    >
      <div
        className={`mac-list-row sidebar-row agent-row${unreadShows(agent.drawn) ? " is-unread" : ""}${agent.managed === true && !underOrchestrator ? " is-managed" : ""}`}
        data-close={agent.close.kind}
        // Not the accessible name: a reader has no mark to look at and is told
        // the status in words (`agentTooltipFacts`).
        //
        // On the row and not on the select button: in the rail an Agent's
        // button holds nothing, so it is a zero-by-zero box, which `RowTooltip`
        // drops.
        data-tooltip-lines={JSON.stringify(
          tooltipLines([
            ...agentTooltipFacts(agent, agentStates[agent.id], task, chosen),
            ...(silent === undefined ? [] : [silent]),
          ]),
        )}
        // The prompt cache's line is composed when the tooltip is drawn
        // (`RowTooltip`).
        data-tooltip-cache={
          promptCache === undefined ? undefined : JSON.stringify(promptCache)
        }
        onContextMenu={(event) => {
          event.preventDefault();
          openAgentMenu(agent, {
            x: event.clientX,
            y: event.clientY,
          });
        }}
      >
        <div className="row-head">
          {/* Its mark is still part of what selects the row (`rowParts.tsx`). */}
          <span
            className="row-glyph"
            // Its CLI is stopped until something needs it, as most are most of
            // the time: a quieter mark and no word, so that the one stopped in
            // the middle of a turn, which has a word, stands out.
            data-asleep={
              agentAsleep(agent) && !unreadShows(agent.drawn) ? "" : undefined
            }
          >
            <StatusMark {...mark} />
          </span>
          <RowSelect
            treeItemId={treeItemId("agent", agent.id)}
            context={{ kind: "agent", agentId: agent.id }}
            selected={agentSelected}
            label={`${agentDescription}${chosen.model === undefined ? "" : `、モデル ${chosen.model}`}${chosen.effort === undefined ? "" : `、Effort ${chosen.effort}`}`}
            disabled={isClosing(agent)}
          >
            <span className="row-text">
              {/* The name gives way (with an ellipsis), the tags stay whole. What follows wraps out of sight when there is no room. */}
              <span className="row-run">
                <span className="mac-list-title row-label">{agent.name}</span>
                {agent.billing === "api" ? (
                  <span className="row-model billing-tag">API</span>
                ) : null}
                {agent.account === undefined ? null : (
                  <span className="row-model billing-tag">{agent.account}</span>
                )}
                {/* After the tags above: which account is paying matters more than the model. */}
                {badge === "" ? null : (
                  <span className="row-model">{badge}</span>
                )}
                {agent.turnCut === true ? (
                  <span className="row-model cut-tag">{CUT_WORD}</span>
                ) : null}
              </span>
              {agent.activity ? (
                <span className="row-name">{agent.activity}</span>
              ) : null}
              {note ? <span className="row-note">{note}</span> : null}
            </span>
          </RowSelect>
          <AgentMarks
            loops={agent.loop !== undefined}
            orchestration={agentStates[agent.id]}
            task={task}
          />
          {isClosing(agent) ? null : (
            <IconButton
              small
              className="row-action-button agent-row-action"
              label={`「${agent.name}」を閉じる`}
              tip={null}
              onPress={() =>
                dispatch({ kind: "request_close_agent", agentId: agent.id })
              }
            >
              <Glyph name="close" />
            </IconButton>
          )}
        </div>
      </div>
    </li>
  );
});

/**
 * The marks on an Agent's row, after its words (`docs/orchestrator.md`,
 * "Managed agents and Workspaces").
 */
function AgentMarks({
  loops,
  orchestration,
  task,
}: {
  readonly loops: boolean;
  readonly orchestration: AgentOrchestrationWire | undefined;
  readonly task: TaskWire | undefined;
}) {
  const marks = new Set<GlyphName>(loops ? ["loop"] : []);
  const held = task === undefined ? undefined : taskGlyph(task.state.kind);
  if (held !== undefined) marks.add(held);
  if (
    orchestration?.needsAction !== undefined ||
    orchestration?.notManaged !== undefined
  )
    marks.add("orchestratorNeedsAction");
  const direct = orchestration?.direct === true;
  if (marks.size === 0 && !direct) return null;
  return (
    <span className="row-agent-marks">
      {direct ? <StatusMark status="direct" word={DIRECT_TALK_STATE} /> : null}
      {[...marks].map((name) => (
        <Glyph
          key={name}
          name={name}
          className={`row-agent-mark${name === "orchestratorNeedsAction" ? " is-needs-action" : ""}`}
        />
      ))}
    </span>
  );
}
