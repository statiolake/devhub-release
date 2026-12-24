/** An Agent's row, wherever the Sidebar lists one. */

import { memo } from "react";
import type { AgentWire, WorkspaceWire } from "../../../ipc/appShell";
import type {
  AgentOrchestrationWire,
  TaskWire,
} from "../../../ipc/orchestratorBoard";
import { agentTask } from "../../../model/boardReading";
import { CUT_SENTENCE, CUT_WORD } from "../../../model/stoppedAgent";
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
  /** This Agent is the selection. */
  readonly selected: boolean;
  /** The keys are in the Sidebar, and this Agent is the selection. */
  readonly keyed: boolean;
  readonly closing: boolean;
  readonly level: number;
  readonly underOrchestrator: boolean;
  readonly draggable?: boolean;
}) {
  // What the orchestration says of each Agent (a Sidebar with no board: none).
  const {
    dispatch,
    openAgentMenu,
    board: sidebarBoard,
    reorder,
  } = useRowContext();
  const agentStates = sidebarBoard.agentStates;
  const promptCache = usePromptCache(agent.id);
  // Its one mark: its own status, or its task's stop on a trouble.
  const mark = agentMark(agent, sidebarBoard);
  const task = agentTask(sidebarBoard, agent.id);
  // A close that failed says why, in the vocabulary every other
  // reason is said in.
  // A refusal about *this* Agent leads, because it is the newest
  // news about it and it is news nothing else on screen carries: it
  // is delivered to this Agent rather than to an app-wide banner,
  // and it is retired by the next reconcile that reads the Agent.
  // It is computed beside the sentence that says it
  // (`rowDescription`), so the line the row draws and the name a
  // screen reader hears cannot disagree about what stopped.
  const note = agentNote(agent);
  // Why its status is not known, where its machine does not answer.
  const silent = silenceFact(workspace);
  const agentFacts = [
    ...agentRowFacts(agent, {
      label: workspace.label,
      icon: identity.glyph,
    }),
    ...(silent === undefined ? [] : [silent]),
  ];
  const agentDescription = rowSpoken(agentFacts);
  // Its model, only where its start chose one (`AgentProfile.chosenModel`).
  const model = agent.profile.chosenModel;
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
        className={`mac-list-row sidebar-row agent-row${unreadShows(agent.drawn.status, agent.drawn.unread) ? " is-unread" : ""}${agent.managed === true && !underOrchestrator ? " is-managed" : ""}`}
        data-close={agent.close.kind}
        // The one fact, for the rail — where the words are off and
        // the pointer is the only way to ask which Agent this is.
        // Not the accessible name: a reader has no mark to look at
        // and is told the status in words, and a person looking at
        // the box can see the mark and the row it belongs to. See
        // `agentTooltipFacts`.
        //
        // On the row and not on the select button, and on the rail
        // that is the difference between a tooltip and none. In the
        // rail an Agent's button holds nothing — its mark is the
        // sibling beside it and its words are off — so it is a
        // zero-by-zero box, and a tooltip anchored on it had no
        // rectangle to be beside: `RowTooltip` clips the anchor to
        // the column and drops what comes back empty, which is
        // exactly what a row with no height does. The row is what
        // the tooltip is about in either state, so the row is what
        // it is anchored on.
        data-tooltip-lines={JSON.stringify(
          tooltipLines([
            ...agentTooltipFacts(agent, agentStates[agent.id], task, model),
            ...(silent === undefined ? [] : [silent]),
          ]),
        )}
        // The prompt cache's line is a countdown, composed when the
        // tooltip is drawn (`RowTooltip`), not when the row is.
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
          {/* An Agent's icon column, and what it puts in it: its
                one status mark — the unread dot included, see
                `agentStatus` in `components/StatusMark.tsx`.

                Indented under its Workspace's name, which is what
                says whose Agent it is; no guide is drawn. In the rail it comes
                back to the one column every row leads with. The
                button's hit area covers the whole row
                (`.sidebar-context-button::after`), so the mark is
                still part of what selects the row. */}
          <span
            className="row-glyph"
            // Its CLI is stopped until something needs it, as most are most
            // of the time: a quieter mark and no word, so that the one
            // stopped in the middle of a turn, which has a word, stands out.
            // The tooltip says it.
            data-asleep={
              agentAsleep(agent) &&
              !unreadShows(agent.drawn.status, agent.drawn.unread)
                ? ""
                : undefined
            }
          >
            <StatusMark {...mark} />
          </span>
          <RowSelect
            treeItemId={treeItemId("agent", agent.id)}
            context={{ kind: "agent", agentId: agent.id }}
            selected={agentSelected}
            label={`${agentDescription}${model === undefined ? "" : `、モデル ${model}`}`}
            disabled={isClosing(agent)}
          >
            {/* Which Agent it is, what it is doing, then why it may not be
                  doing it: one line, fading out under the row's own
                  controls. */}
            <span className="row-text">
              {/* The name and the tags that qualify the Agent are one run
                  that is never wrapped away: the name gives way (with an
                  ellipsis), the tags stay whole. What is context only
                  (activity, note) follows and wraps out of sight when there
                  is no room. */}
              <span className="row-run">
                <span className="mac-list-title row-label">{agent.name}</span>
                {agent.billing === "api" ? (
                  <span
                    className="row-model billing-tag"
                    title={
                      agent.billingVia === "profile"
                        ? "API 課金: プロファイルが CLI に API キーを渡している"
                        : "API 課金: Claude のサブスクリプションが使用上限に達している"
                    }
                  >
                    API
                  </span>
                ) : null}
                {agent.account === undefined ? null : (
                  <span
                    className="row-model billing-tag"
                    title={`Claude アカウント「${agent.account}」で実行中: 起動時のアカウントが上限に達した`}
                  >
                    {agent.account}
                  </span>
                )}
                {/* After the tags above: which account is paying matters
                    more than the model. */}
                {model === undefined ? null : (
                  <span className="row-model">{model}</span>
                )}
                {agent.turnCut === true ? (
                  <span className="row-model cut-tag" title={CUT_SENTENCE}>
                    {CUT_WORD}
                  </span>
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
            <button
              className="mac-icon-button row-action-button agent-row-action"
              data-size="small"
              type="button"
              aria-label={`「${agent.name}」を閉じる`}
              onClick={() =>
                dispatch({ type: "request_close_agent", agentId: agent.id })
              }
            >
              <Glyph name="close" />
            </button>
          )}
        </div>
      </div>
    </li>
  );
});

/**
 * The marks on an Agent's row, after its words: on a loop, whatever it does
 * now; and the orchestrator's: on a 待機
 * task — stopped, but fine; needs action (要対応) — its task is 放置, or it is
 * managed and on no task (missed). Quiet, like the
 * row's other context, but for "needs action"; the tooltip says each in
 * words (`agentTooltipFacts`), off the board
 * (`OrchestratorBoardWire.agentStates`). Being under the orchestrator's
 * management (`Agent.managed`) is not a mark: the place says it under the
 * Orchestrator row, and among the person's own rows, where one they are in
 * direct talk with stands (`orchestratorsAgent`), the whole row wears a pale
 * wash of the accent (`.agent-row.is-managed`). The tooltip says it in words.
 * Direct talk with it is the state's own mark, first and in the accent, as
 * on the board and under its composer.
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
