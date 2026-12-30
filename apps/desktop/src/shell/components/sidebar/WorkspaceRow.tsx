import { IconButton } from "../IconButton";
import type { AgentId, WorkspaceId } from "../../../model/ids";
import type { WorkspaceRepository } from "../../../model/workspaceRepository";
import { taskMark, type TaskNumber } from "../../../model/orchestrationNumbers";
import { itemGlyph } from "../itemGlyph";
import { gitHubItemUrl } from "../../../model/github";
import { memo, useMemo, type CSSProperties, type ReactElement } from "react";
import { type AgentWire, type WorkspaceWire } from "../../../ipc/appShell";
import { agentsOfRow, type ListedAgents } from "../../../model/sidebarOrder";
import { memberAgent } from "../../../ipc/boardReading";
import { closingDeletesWorktree } from "../../../model/worktrees";
import {
  silenceWords,
  silenceWaitsOnPerson,
} from "../../../model/machineSilence";
import { QUEUED_WORDS } from "../../../model/taskState";
import {
  NOT_OPENED_NOTE,
  openingNote,
} from "../../../model/workspaceOpeningWords";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { Waiting } from "../shell/SurfaceState";
import { Glyph } from "./icons";
import { StatusMark, agentStatus, unreadShows } from "../StatusMark";
import { treeItemId } from "./treeItem";
import { agentWord } from "./status";
import {
  laneColorToken,
  primaryLane,
  statusLetter,
} from "../../../model/projectStatus";
import { stoppedSaid } from "../../../model/stoppedAgent";
import {
  branchText,
  itemLabel,
  checksBadge,
  hasUnresolvedConversations,
  pullRequestFacts,
  tooltipLines,
  rowSpoken,
  pendingText,
  unavailableText,
  type RowIdentity,
  workspaceRowFacts,
} from "./rowDescription";
import { AgentRowItem } from "./AgentRow";
import { CreateAgentButton, RowSelect, WorkspaceGlyph } from "./rowParts";
import { useRowContext } from "./rowContext";
import { isClosing } from "../../../model/close";

/**
 * What a row reads of the projection beyond its own Workspace, as scalars: a
 * scalar that did not move is what lets a memoised row skip a snapshot
 * (`sharedStructure.ts`).
 */
export interface RowSelection {
  readonly selected: boolean;
  /** When it is one of this Workspace's. */
  readonly selectedAgentId: AgentId | undefined;
  /**
   * The keys are in the Sidebar and the selection is in this row. False for
   * every other row, so the keys coming and going redraw the one row that shows
   * it.
   */
  readonly keyed: boolean;
}

export interface RowPlace {
  /**
   * Which of a managed Workspace's agents this row lists, when it holds both
   * kinds (`holdsOwnAgents`): under the Orchestrator row the managed ones,
   * among the person's rows the person's own. Under the Orchestrator row where
   * it stands is the lanes' to say, so it is not picked up.
   */
  readonly side?: ListedAgents | undefined;
  /** While the prefix is armed. */
  readonly chordDigit?: number | undefined;
}

export const WorkspaceRow = memo(function WorkspaceRow({
  workspace,
  identity,
  repository,
  selected,
  selectedAgentId,
  keyed,
  chordDigit,
  side,
}: RowPlace & {
  readonly workspace: WorkspaceWire;
  readonly identity: RowIdentity;
  /** As of the last look. Absent until the first one. */
  readonly repository: WorkspaceRepository | undefined;
} & RowSelection) {
  const {
    openLink,
    closeWorkspace,
    openWorkspaceMenu,
    board,
    collapsed,
    orchestratorAgentId,
    reorder,
  } = useRowContext();
  const underOrchestrator = side === "orchestrator";
  const level = underOrchestrator ? 2 : 1;

  // The model refuses the operations underneath anyway: the row goes quiet at
  // the same moment, so that nobody has to run into the refusal. Its Agents
  // too, because they are going with it.
  const closing = isClosing(workspace);
  // The same list while the Agents are: a new one would draw them again.
  const rowAgents = useMemo(
    () => agentsOfRow(workspace.agents, side, orchestratorAgentId),
    [workspace.agents, orchestratorAgentId, side],
  );
  const itemId = treeItemId(side === "own" ? "own" : "workspace", workspace.id);

  const leaves = !closing && !identity.fixed;

  // The rule main decides the close by: a second copy is how a button ends up
  // promising a close and performing a deletion.
  const deletesWorktree = closingDeletesWorktree(repository, workspace.root);

  const resumable =
    underOrchestrator && rowAgents.length === 0
      ? stoppedWorkAt(board, workspace.id)
      : undefined;
  const tidy = underOrchestrator ? board.tidy?.[workspace.id] : undefined;
  const queuedFor = queuedStartIn(board, workspace.id);
  const facts = [
    ...workspaceRowFacts(workspace, repository),
    ...(queuedFor === undefined
      ? []
      : [
          {
            text: `${QUEUED_WORDS}: ${taskMark(queuedFor)} のエージェントは、実行枠が空くと始まります`,
          },
        ]),
    ...(resumable === undefined ? [] : resumable.facts),
    ...(tidy === undefined ? [] : [{ text: `整理が必要: ${tidy}` }]),
  ];
  const issue = repository?.issue;
  // The Issue takes the branch's place once it is known.
  const branch =
    repository?.branch === undefined || issue
      ? undefined
      : branchText(repository.branch, repository);
  const description = rowSpoken(facts);
  // Absent when idle and read: there is no "finished" check for a terminal.
  const terminals = workspace.terminals;
  const silence = workspace.silence;

  return (
    <li
      className={`sidebar-tree-item${closing ? " is-closing" : ""}`}
      role="treeitem"
      {...reorder.rowProps({ kind: "workspace", id: workspace.id })}
      // Scratch is not picked up: it is first because it is Scratch, not
      // because it was put there.
      draggable={leaves && !underOrchestrator}
      aria-level={level}
      aria-selected={selected}
      data-current={keyed ? "" : undefined}
      aria-busy={closing || undefined}
      // Nothing can change it: a Workspace is always open.
      aria-expanded={rowAgents.length > 0 ? true : undefined}
      data-side={side}
    >
      <div
        className={`mac-list-row sidebar-row workspace-row${identity.fixed ? " is-scratch" : ""}${terminals !== undefined && unreadShows(terminals) ? " is-unread" : ""}`}
        data-state={workspace.state.kind}
        // On the row, not the select button, so that the box goes beside the
        // row (`RowTooltip.tsx`).
        data-tooltip-lines={JSON.stringify(tooltipLines(facts))}
        data-tooltip-workspace={workspace.id}
        onContextMenu={
          !identity.fixed && !closing
            ? (event) => {
                event.preventDefault();
                openWorkspaceMenu(
                  workspace,
                  { x: event.clientX, y: event.clientY },
                  { deletesWorktree },
                );
              }
            : undefined
        }
      >
        <div className="row-head">
          <RowSelect
            glyph={
              <WorkspaceGlyph glyphName={identity.glyph} digit={chordDigit} />
            }
            treeItemId={itemId}
            workspaceId={workspace.id}
            issueTitled={issue !== undefined}
            context={{ kind: "workspace", workspaceId: workspace.id }}
            selected={selected}
            // A Workspace has no status of its own: its Agents each carry
            // theirs, and rolling four into one mark would name none of them.
            label={description}
            disabled={closing}
          >
            <span className="row-text">
              <span className="mac-list-title row-label">
                {workspace.label}
              </span>
              {/* Its machine's silence, below, says more than that it is being opened. */}
              {workspace.state.kind === "failed" ? (
                <span className="row-note">{NOT_OPENED_NOTE}</span>
              ) : workspace.state.kind === "under_way" &&
                silence === undefined ? (
                <span className="row-note">
                  <Waiting line label={openingNote(workspace.state.step)} />
                </span>
              ) : null}
              {queuedFor === undefined ? null : (
                <span className="row-note">{QUEUED_WORDS}</span>
              )}
              {tidy === undefined ? null : (
                <span className="row-tidy" data-tidy={tidy}>
                  整理が必要
                </span>
              )}
              {/* In the place of the branch, which is of then. */}
              {silence !== undefined ? (
                <span className="row-note">
                  {silenceWaitsOnPerson(silence) ? (
                    silenceWords(silence)
                  ) : (
                    <>
                      {branch === undefined ? null : (
                        <span className="row-branch mac-wait-instead">
                          {branch}
                        </span>
                      )}
                      <Waiting line label={silenceWords(silence)} />
                    </>
                  )}
                </span>
              ) : branch === undefined ? null : (
                <span className="row-branch">{branch}</span>
              )}
            </span>
          </RowSelect>
          {/* The Issue as its icon only, in the branch's place: a title is a sentence, and on a line about twenty characters wide it would push the name and the marks around and be faded out half-read. The words are in the row's tooltip and in this mark's accessible name. */}
          {collapsed || !issue ? null : (
            <button
              className="row-issue-title"
              data-mark={itemGlyph(issue)}
              type="button"
              aria-label={itemLabel(issue)}
              onClick={() => {
                openLink(gitHubItemUrl(issue), workspace.id);
              }}
            >
              <Glyph name={itemGlyph(issue)} />
              <ProjectBadge
                issue={issue}
                repository={repository?.issueRepository?.repository}
              />
            </button>
          )}
          {/* Before the trailing group, so the pull request stays the last column. Unknown while its machine does not answer: the words after the name have no room to say it beside a long one. */}
          {collapsed ||
          (terminals === undefined && silence === undefined) ? null : (
            <span className="row-terminal-activity">
              {terminals !== undefined ? (
                <StatusMark
                  status={agentStatus(terminals)}
                  word={agentWord(terminals, "ターミナル")}
                />
              ) : silence !== undefined ? (
                <StatusMark status="unknown" word={silenceWords(silence)} />
              ) : null}
            </span>
          )}
          {collapsed || resumable === undefined ? null : (
            <span className="row-resumable" aria-hidden="true">
              再開可
            </span>
          )}
          {collapsed ? null : <WorkspaceMarks repository={repository} />}
          {/* After the label: a button cannot go inside the row's own button, and before it it would move the glyph column every other row lines up with. */}
          {/* Offered on a host too: one DevHub cannot reach says so as a failure that names it. */}
          {workspace.canCreateAgent && !closing && (
            <CreateAgentButton
              workspaceId={workspace.id}
              where={workspace.label}
            />
          )}
          {/* One close, whatever state the Workspace is in: whether it is a first attempt or a retry is main's to decide. Scratch has none: it is today's folder, and tomorrow replaces it without anybody closing it. */}
          {leaves && (
            <IconButton
              small
              className="row-action-button"
              label={
                deletesWorktree
                  ? `ワークツリー ${workspace.label} を閉じる`
                  : `${workspace.label} を閉じる`
              }
              tip={null}
              onPress={() => {
                closeWorkspace(workspace.id);
              }}
            >
              <Glyph name="close" />
            </IconButton>
          )}
        </div>
      </div>
      <AgentTree
        workspace={workspace}
        agents={rowAgents}
        identity={identity}
        selectedAgentId={selectedAgentId}
        keyed={keyed}
        closing={closing}
        level={level + 1}
        underOrchestrator={underOrchestrator}
      />
    </li>
  );
});

function AgentTree({
  workspace,
  agents,
  identity,
  selectedAgentId,
  keyed,
  closing,
  level,
  underOrchestrator,
}: {
  readonly workspace: WorkspaceWire;
  readonly agents: readonly AgentWire[];
  readonly identity: RowIdentity;
  /** When it is one of these. */
  readonly selectedAgentId: AgentId | undefined;
  readonly keyed: boolean;
  readonly closing: boolean;
  readonly level: number;
  readonly underOrchestrator: boolean;
}) {
  if (agents.length === 0) return null;
  return (
    <ul
      className="agent-tree"
      role="group"
      aria-label={`${workspace.label} のエージェント`}
    >
      {agents.map((agent) => (
        <AgentRowItem
          key={agent.id}
          agent={agent}
          workspace={workspace}
          identity={identity}
          selected={agent.id === selectedAgentId}
          keyed={keyed && agent.id === selectedAgentId}
          closing={closing}
          level={level}
          underOrchestrator={underOrchestrator}
        />
      ))}
    </ul>
  );
}

/**
 * The Issue's Projects lane as one letter, in the lane's GitHub colour where
 * known. Drawn only when a lane is known.
 */
function ProjectBadge({
  issue,
  repository,
}: {
  readonly issue: NonNullable<WorkspaceRepository["issue"]>;
  readonly repository: string | undefined;
}): ReactElement | null {
  const lane = primaryLane(issue.boards, repository);
  const letter = statusLetter(lane?.lane ?? null);
  if (!lane || letter === undefined) return null;
  const token = laneColorToken(lane.color);
  return (
    <span
      className="row-project-badge"
      aria-hidden="true"
      style={
        token === undefined
          ? undefined
          : ({ "--badge-ink": `var(${token})` } as CSSProperties)
      }
    >
      {letter}
    </span>
  );
}

/** The marks a Workspace row ends with. The row's tooltip says each in words. */
function WorkspaceMarks({
  repository,
}: {
  readonly repository: WorkspaceRepository | undefined;
}) {
  const { openLink } = useRowContext();
  const pullRequest = repository?.pullRequest;
  const ciBadge = pullRequest ? checksBadge(pullRequest) : undefined;
  return (
    <span className="row-marks">
      {/* The branch is read every couple of seconds and GitHub once a minute: without this the gap looks exactly like a branch that is about no Issue. One that GitHub's limit holds back is not being asked about: the row's tooltip says from when it is. */}
      {repository?.pending && repository.pending.until === undefined ? (
        <span
          className="mac-spinner"
          role="status"
          aria-label={pendingText(repository.pending)}
        />
      ) : null}
      {/* On the row and in the danger ink at rest: a failure nobody can see without hovering is a failure nobody sees. */}
      {repository?.unavailable ? (
        <span
          className="mac-icon-button row-link-button row-mark-unavailable"
          data-size="small"
          role="img"
          aria-label={unavailableText(repository.unavailable)}
        >
          <Glyph name="warning" />
        </span>
      ) : null}
      {/* Last, so the pull request is in one column down the Sidebar whatever else a row has to show. */}
      {pullRequest && repository ? (
        <IconButton
          small
          className="row-link-button"
          label={rowSpoken(pullRequestFacts(pullRequest))}
          tip={null}
          data-mark={itemGlyph(pullRequest)}
          onPress={() => {
            openLink(gitHubItemUrl(pullRequest), repository.workspaceId);
          }}
        >
          <Glyph name={itemGlyph(pullRequest)} />
          {/* Coloured at rest: a conversation you have to hover to find out about is one nobody answers. */}
          {hasUnresolvedConversations(pullRequest) ? (
            <Glyph name="conversation" className="row-mark-badge" />
          ) : null}
          {/* Only a failure or a run still going is drawn. */}
          {ciBadge === undefined ? null : (
            <Glyph name={ciBadge} className="row-mark-badge" />
          )}
        </IconButton>
      ) : null}
    </span>
  );
}

/**
 * A row that has finished closing, on its way off the list. Not a `treeitem`:
 * it would give a screen reader, and the arrows, a row to land on that answers
 * nothing.
 */
export function ClosingGhostRow({ label }: { label: string }) {
  return (
    <li className="sidebar-tree-item is-exiting" aria-hidden="true">
      <div
        className="mac-list-row sidebar-row workspace-row"
        data-state="closing"
      >
        <div className="row-head">
          {/* Empty, so that the name stays on the column the names above and below it are on. */}
          <span className="row-glyph" />
          <span className="sidebar-context-button">
            <span className="row-text">
              <span className="mac-list-title row-label">{label}</span>
            </span>
          </span>
        </div>
      </div>
    </li>
  );
}

/** The task held for a run slot whose start is prepared in `workspaceId`. */
function queuedStartIn(
  board: SidebarValue["board"],
  workspaceId: WorkspaceId,
): TaskNumber | undefined {
  const id = board.startsIn?.[workspaceId];
  return board.tasks.find((task) => task.id === id && task.queued === true)
    ?.number;
}

/**
 * The task whose member ran in `workspaceId` and has stopped, and whether it
 * can go on.
 */
function stoppedWorkAt(
  board: SidebarValue["board"],
  workspaceId: WorkspaceId,
): { readonly facts: readonly { readonly text: string }[] } | undefined {
  for (const task of board.tasks) {
    const agent = memberAgent(task);
    if (agent?.workspaceId !== workspaceId || agent.live) continue;
    return {
      facts: [
        { text: `${taskMark(task.number)}: ${task.title}` },
        { text: stoppedSaid(agent.name, agent).sentence },
      ],
    };
  }
  return undefined;
}
