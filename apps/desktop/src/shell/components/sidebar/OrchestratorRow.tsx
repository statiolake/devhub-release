import { standingOn } from "../../../ipc/boardReading";
import { useContextOf } from "../../model/documentModel";
import { ORCHESTRATOR_STOPPED } from "../../../model/orchestratorModes";
import type { ReactElement } from "react";
import type { AppSnapshotWire, WorkspaceWire } from "../../../ipc/appShell";
import { agentById } from "../../../ipc/snapshotReading";

import {
  byState,
  QUEUED_WORDS,
  TASK_STATE_DISPLAY_WORDS,
} from "../../../model/taskState";
import { shellBridge } from "../../window/bridge";
import { modeWords } from "../../../model/orchestratorModes";
import { orchestratorMenuItems, openRowMenu } from "./rowMenu";
import { useSettledArrangement } from "./orchestratorGroup";
import { StatusMark, unreadShows } from "../StatusMark";
import { ownMark } from "./status";
import { tooltipLines } from "./rowDescription";
import { CreateAgentButton, RowSelect, WorkspaceGlyph } from "./rowParts";
import { useRowContext } from "./rowContext";
import { isClosing } from "../../../model/close";
import { ORCHESTRATOR_NAME } from "../../../model/windowTitles";
import { countedWords } from "../../../model/amounts";

/**
 * The Orchestrator row, above Scratch: the board, the agent that coordinates
 * the others, and its work under it (`docs/orchestrator.md`, "The row and the
 * screen" and "The orchestrator's work in the Sidebar").
 *
 * It is also its Workspace's row, the orchestrator's folder, as Scratch's row
 * is Scratch's (`orchestratorWorkspaceId`): `+` starts an Agent there. It does
 * not fold: what the orchestrator is doing is always in view.
 */
export function OrchestratorRow({
  snapshot,
  keyed: keysInSidebar,
  workspace,
  pointerHandlers,
  items,
}: {
  readonly snapshot: AppSnapshotWire;
  /** The keys are in the Sidebar. */
  readonly keyed: boolean;
  /** While one is open. */
  readonly workspace: WorkspaceWire | undefined;
  readonly pointerHandlers: ReturnType<
    typeof useSettledArrangement
  >["pointerHandlers"];
  readonly items: readonly ReactElement[];
}) {
  const { board, collapsed, reportFailure } = useRowContext();
  const context = useContextOf(snapshot);
  const selected =
    context.kind === "orchestrator" ||
    (workspace !== undefined &&
      context.kind === "workspace" &&
      context.workspaceId === workspace.id);
  const closing = isClosing(workspace);
  const agent = agentById(snapshot, snapshot.orchestratorAgentId);
  // What waits for the person's answer (`standingOn`); a trouble on several
  // tasks is one to answer.
  const standing = board.tasks
    .filter((task) => task.state.kind === "answer")
    .map(standingOn);
  const waiting =
    standing.reduce((sum, one) => sum + one.escalations.length, 0) +
    new Set(standing.flatMap((one) => one.troubles.map((each) => each.id)))
      .size;
  const total = items.length;
  const hasGroup = total > 0;
  const facts = [
    ORCHESTRATOR_NAME,
    agent === undefined
      ? ORCHESTRATOR_STOPPED
      : `${agent.name}: ${ownMark(agent).word}`,
    `${TASK_STATE_DISPLAY_WORDS.answer} ${String(waiting)} 件`,
    // Each state's count is the graph's: 放置 is seen here with no graph open.
    // 回答待ち is counted above, by what there is to answer.
    ...byState(board.tasks)
      .filter(({ state }) => state !== "answer")
      .map(
        ({ state, tasks }) =>
          `${TASK_STATE_DISPLAY_WORDS[state]} ${String(tasks.length)} 件${queuedWords(tasks)}`,
      ),
    // Always said: the mode is off at every launch, so its absence would hide
    // it.
    `モード: ${modeWords(board.mode).label}${board.autoSaving === undefined ? "" : "（自動: 使用量が Saving のしきい値を超過）"}`,
    ...(total > 0 ? [countedWords("配下", total)] : []),
    // Every delivery is a fork of the leader, on its own model; the gate
    // checker and members are on their purposes' profiles.
    "リーダー: 配信ごとにフォークし、Orchestrator のモデルで実行",
    ...(board.purposes === undefined || board.purposes.length === 0
      ? []
      : board.purposes.map((one) => `${one.purpose}: ${one.profile}`)),
  ];
  return (
    <li
      className="sidebar-tree-item"
      role="treeitem"
      aria-level={1}
      aria-selected={selected}
      data-current={selected && keysInSidebar ? "" : undefined}
      aria-expanded={hasGroup ? true : undefined}
      data-orchestrator="true"
      data-open={hasGroup ? "true" : undefined}
      {...(hasGroup ? pointerHandlers : {})}
    >
      <div
        className={`mac-list-row sidebar-row orchestrator-row${agent !== undefined && unreadShows(agent.drawn) ? " is-unread" : ""}`}
        data-tooltip-lines={JSON.stringify(
          tooltipLines(facts.map((text) => ({ text }))),
        )}
        onContextMenu={
          workspace === undefined || closing || agent === undefined
            ? undefined
            : (event) => {
                event.preventDefault();
                openRowMenu(
                  orchestratorMenuItems({
                    orchestratorAgentId: agent.id,
                    restart: (clean) => {
                      void shellBridge()
                        .restartOrchestrator(clean)
                        .catch(reportFailure);
                    },
                  }),
                  { x: event.clientX, y: event.clientY },
                );
              }
        }
      >
        <div className="row-head">
          <RowSelect
            glyph={<WorkspaceGlyph glyphName="orchestrator" />}
            treeItemId="orchestrator"
            context={{ kind: "orchestrator" }}
            selected={selected}
            label={facts.join(", ")}
          >
            <span className="row-text">
              <span className="mac-list-title row-label">
                {ORCHESTRATOR_NAME}
              </span>
              {agent?.activity === undefined || collapsed ? null : (
                <span className="row-name">{agent.activity}</span>
              )}
            </span>
          </RowSelect>
          {collapsed ? null : (
            <span className="row-marks orchestrator-marks">
              {agent === undefined ? null : <StatusMark {...ownMark(agent)} />}
              {waiting > 0 ? (
                <span
                  className="mac-badge"
                  data-tone="attention"
                  aria-hidden="true"
                >
                  {waiting}
                </span>
              ) : null}
            </span>
          )}
          {collapsed && waiting > 0 ? (
            <span
              className="mac-badge is-rail"
              data-tone="attention"
              aria-hidden="true"
            >
              {waiting}
            </span>
          ) : null}
          {workspace?.canCreateAgent === true && !closing ? (
            <CreateAgentButton
              workspaceId={workspace.id}
              where={ORCHESTRATOR_NAME}
            />
          ) : null}
        </div>
      </div>
      {hasGroup ? (
        <ul
          className="orchestrator-lanes"
          role="group"
          aria-label="Orchestrator の作業"
        >
          {items}
        </ul>
      ) : null}
    </li>
  );
}

/** Those held for a run slot (`TaskWire.queued`): `（1 件キュー待ち）`. */
function queuedWords(tasks: readonly { readonly queued?: true }[]): string {
  const queued = tasks.filter((one) => one.queued === true).length;
  return queued === 0 ? "" : `（${String(queued)} 件${QUEUED_WORDS}）`;
}
