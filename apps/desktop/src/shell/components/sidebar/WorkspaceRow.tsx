/**
 * A Workspace's row, whichever part of the Sidebar it is in, with its
 * Agents' under it; and the row's last frame once it has closed.
 */

import type { AgentId, WorkspaceId } from "../../../model/ids";
import type { WorkspaceRepository } from "../../../model/workspaceRepository";
import { type TaskId, taskMark } from "../../../model/orchestrationIds";
import { itemGlyph } from "../itemGlyph";
import { gitHubItemUrl } from "../../../model/github";
import { memo, useMemo, type CSSProperties, type ReactElement } from "react";
import { type AgentWire, type WorkspaceWire } from "../../../ipc/appShell";
import { listedAgents, orchestratorsAgent } from "../../../model/sidebarOrder";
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
 * What a row reads of the projection beyond its own Workspace, as scalars:
 * the rows are memoised (`memo`), and a scalar that did not move is what
 * lets a row that did not change skip a snapshot (`sharedStructure.ts`).
 */
export interface RowSelection {
  /** This Workspace's row is the selection. */
  readonly selected: boolean;
  /** The selected Agent, when it is one of this Workspace's. */
  readonly selectedAgentId: AgentId | undefined;
  /**
   * The keys are in the Sidebar and the selection is in this row: its
   * selected row is then the current one (`data-current` on the row's tree
   * item; the row primitive draws it). False for every other row, so the
   * keys coming and going redraw the one row that shows it.
   */
  readonly keyed: boolean;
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
}: {
  /**
   * Which of a managed Workspace's agents this row lists, when it holds
   * both kinds (`holdsOwnAgents`): under the Orchestrator row the managed
   * ones, among the person's rows the person's own. One Workspace in two
   * rows, not a copy: either selects it, and both show it selected.
   *
   * Under the Orchestrator row it is in a lane: where it stands is the lanes'
   * to say, so it is not picked up, and its managed Agents wear no wash.
   */
  readonly side?: "orchestrator" | "own" | undefined;
  /** The digit that selects this row while the prefix is armed, if it has one. */
  readonly chordDigit?: number | undefined;
  readonly workspace: WorkspaceWire;
  /** Its mark, and whether it is Scratch. See `rowIdentity`. */
  readonly identity: RowIdentity;
  /** What it is working on, as of the last look. Absent until the first one. */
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

  // A Workspace on its way out takes no instructions. This is the view half
  // of a fact the model already enforces — a close that is running refuses the
  // operations underneath anyway — and it is here so that the refusal is never
  // something a person has to run into: the row goes quiet at the same moment
  // it stops being able to answer. It covers the Agents as well as the
  // Workspace because they are going with it.
  const closing = isClosing(workspace);
  // The orchestrator agent is drawn on its own row, above Scratch, and not
  // here as well; nor is one shown in another's conversation.
  // The same list while the Agents are: a new one would draw them again.
  const rowAgents = useMemo(
    () =>
      listedAgents(workspace.agents).filter(
        (agent) =>
          agent.id !== orchestratorAgentId &&
          (side === undefined ||
            orchestratorsAgent(agent) === (side === "orchestrator")),
      ),
    [workspace.agents, orchestratorAgentId, side],
  );
  const itemId = treeItemId(side === "own" ? "own" : "workspace", workspace.id);

  // It can be put elsewhere and closed: not Scratch, nor one closing already.
  const leaves = !closing && !identity.fixed;

  // What the close button is about to do, read from the same rule main uses to
  // decide it (`closingDeletesWorktree`). A second copy of the rule here is how
  // a button ends up promising a close and performing a deletion.
  const deletesWorktree = closingDeletesWorktree(repository, workspace.root);

  // What this row says, for whoever is not reading the row. One list of facts
  // (`rowDescription`) rendered twice: as the sentence a screen reader hears,
  // and as the lines the tooltip page draws behind the row's own marks. Two
  // compositions of the same facts is how a row comes to name its Issue to one
  // reader and not the other, with neither able to tell.
  // A managed Workspace whose agent is stopped: the task its agent worked
  // on and the agent that can be brought back with its conversation — said
  // in the tooltip.
  const resumable =
    underOrchestrator && rowAgents.length === 0
      ? stoppedWorkAt(board, workspace.id)
      : undefined;
  // Done, and not closed by DevHub because something would be lost: Needs tidying,
  // and why (`board.tidy`; the person closes it by hand).
  const tidy = underOrchestrator ? board.tidy?.[workspace.id] : undefined;
  // Prepared for an agent whose start waits for a run slot.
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
  // The Issue takes the branch's place once it is known (below).
  const branch =
    repository?.branch === undefined || issue
      ? undefined
      : `${repository.branch}${repository.unborn ? " · 空" : ""}`;
  const description = rowSpoken(facts);
  // What the Workspace's own terminals are doing — absent when idle and read,
  // which is drawn as nothing (there is no "finished" check for a terminal).
  const terminals = workspace.terminals;
  const silence = workspace.silence;

  return (
    <li
      className={`sidebar-tree-item${closing ? " is-closing" : ""}`}
      role="treeitem"
      {...reorder.rowProps({ kind: "workspace", id: workspace.id })}
      // A Workspace on its way out is not somewhere to put anything, and is
      // not something to pick up: it is leaving. Scratch is not picked up
      // either: it is first because it is Scratch, not because it was put there.
      draggable={leaves && !underOrchestrator}
      aria-level={level}
      aria-selected={selected}
      data-current={keyed ? "" : undefined}
      aria-busy={closing || undefined}
      // A Workspace is always open, under the Orchestrator row too (the
      // person: 「ワークスペースまで畳まれるとは思わなんだ…そこはたためない
      // 仕様でよいよ」). The attribute states that, and nothing can change it.
      aria-expanded={rowAgents.length > 0 ? true : undefined}
      data-side={side}
    >
      <div
        className={`mac-list-row sidebar-row workspace-row${identity.fixed ? " is-scratch" : ""}${terminals !== undefined && unreadShows(terminals.status, terminals.unread) ? " is-unread" : ""}`}
        data-state={workspace.state.kind}
        // The same facts, drawn. The expanded row shows two of them and the
        // rail shows none, and this is where all of them are — which is why it
        // is the same list and not a shorter version of it.
        //
        // On the row, because the row is what the tooltip is about and what
        // the pointer is on: the select button's hit area is stretched over
        // the whole row (`.sidebar-context-button::after`), so what a person
        // is pointing at is the row whichever part of it they are over, and
        // the box goes beside the row and not beside the button. Nothing inside
        // the row has a tooltip of its own — not the Issue or pull request
        // mark, not the unavailable mark, not +, × or the
        // spinner — so the pointer on any of them is the pointer on the row,
        // and what they would have said is a line here. Scratch has always
        // stated it here.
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
            // Which kind of Workspace this is, in the one column every row's
            // mark is in.
            glyph={
              <WorkspaceGlyph glyphName={identity.glyph} digit={chordDigit} />
            }
            treeItemId={itemId}
            workspaceId={workspace.id}
            issueTitled={issue !== undefined}
            context={{ kind: "workspace", workspaceId: workspace.id }}
            selected={selected}
            // A Workspace has no status of its own. Its Agents each carry
            // theirs on their own row, and rolling four of them into one mark
            // only produced a fifth thing to read that named none of them.
            // A close that stopped is said, not only drawn: the row's colour
            // is what a sighted reader sees and this is the same statement
            // for everyone else.
            label={description}
            disabled={closing}
          >
            {/* The name, then the branch, on one line that fades out under the
                marks rather than ellipsising into them — see `.row-text`. */}
            <span className="row-text">
              <span className="mac-list-title row-label">
                {workspace.label}
              </span>
              {/* It is not open. Its machine's silence, below, says more than
                  that it is being opened. */}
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
              {/* Its machine does not answer: said in the place of the
                  branch, which is of then. */}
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
          {/* When the Issue is known it takes the branch's place after the
              name — as its icon, and only its icon. The title used to follow
              it as a quiet note, and a title is a sentence: on a line about
              twenty characters wide it pushed the name and the marks around
              and was faded out half-read anyway. So the words live where there
              is room for all of them, in the row's tooltip (number, title,
              repository, Projects) and in this mark's accessible name; the row says
              *that* it has an Issue and in which state. The branch is what the
              Issue was read *from*, so once the Issue is known the Issue is
              still the better answer to "what is this". A button and not part
              of the select button, because a button cannot go inside a button;
              it is raised above the select button's hit area like every other
              mark — see `.row-issue-title`. */}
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
          {/* The trailing group: what this row is, as marks, none with a
              hover of its own. Nothing here is words — the numbers and the titles are in
              the tooltip, where there is room for all of them at once. */}
          {/* Not drawn in the rail at all, rather than drawn and hidden: the
              rail's rule is that the whole entry is the select control, and a
              link that is merely invisible is still a link the pointer can
              find. */}
          {/* The Workspace's terminals, in the mark an Agent's row leads with:
              working while a command in one of its tmux panes is printing,
              unread once one finished (or went quiet) unseen, and not known
              while their machine does not answer, which the words after the
              name have no room to say beside a long one. Before the trailing
              group, so the pull request stays the last column. */}
          {collapsed ||
          (terminals === undefined && silence === undefined) ? null : (
            <span className="row-terminal-activity">
              {terminals !== undefined ? (
                <StatusMark
                  status={agentStatus(terminals.status, terminals.unread)}
                  word={agentWord(
                    terminals.status,
                    terminals.unread,
                    "ターミナル",
                  )}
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
          {/* The links trail the label rather than leading it, which is the one
            place this differs from the sketch: they are buttons, a button
            cannot go inside the row's own button, and putting them before it
            would move the glyph column that every other row lines up with. */}
          {/* Which machine the folder is on is not one of the conditions.
              An Agent runs where its Workspace is, on this Mac or on a host,
              so the row offers it either way; a host DevHub cannot reach says
              so as a failure that names it, which is a different sentence from
              a button that was never there. A closing row still hides it: that
              one is about to stop existing. */}
          {workspace.canCreateAgent && !closing && (
            <CreateAgentButton
              workspaceId={workspace.id}
              where={workspace.label}
            />
          )}
          {/* One close, whatever state the Workspace is in: a close that failed
            is retried by asking for the same thing again, not by a second
            icon that means the same thing. Scratch has none: it is today's
            folder, and tomorrow replaces it without anybody closing it.

            It says which of the two closes it is, because on a worktree row
            closing deletes the folder (`closingDeletesWorktree`). The ellipsis
            is the rest of that promise: a question may follow, and does
            whenever there is anything in the folder to lose. */}
          {leaves && (
            <button
              className="mac-icon-button row-action-button"
              data-size="small"
              type="button"
              aria-label={
                deletesWorktree
                  ? `ワークツリー ${workspace.label} を閉じる`
                  : `${workspace.label} を閉じる`
              }
              // No hover of its own. That the last close stopped, or that
              // this one removes a worktree and asks first, is a line in the
              // row's tooltip.
              // One close, whichever state the row is in. The page used to
              // read `closing-failed` here and dispatch a different intent —
              // a rule the sidebar knew and the surface pane did not, which is
              // how closing the same workspace from two places did two things.
              // Whether this is a first attempt or a retry is main's to decide,
              // from state main already holds.
              onClick={() => {
                closeWorkspace(workspace.id);
              }}
            >
              <Glyph name="close" />
            </button>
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

/**
 * A Workspace's Agents, under its row: Scratch's, an ordinary Workspace's,
 * and a Workspace's under the Orchestrator row. One tree, so indentation,
 * status marks, unread and the drag rules are the same wherever an Agent is
 * listed.
 */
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
  /** The Agents drawn: the orchestrator agent is drawn on its own row. */
  readonly agents: readonly AgentWire[];
  readonly identity: RowIdentity;
  /** The selected Agent, when it is one of these. */
  readonly selectedAgentId: AgentId | undefined;
  /** The keys are in the Sidebar, and the selected Agent is one of these. */
  readonly keyed: boolean;
  readonly closing: boolean;
  /** `aria-level` of the Agents: their Workspace's, and one. */
  readonly level: number;
  /** Drawn under the Orchestrator row: the place says "managed". */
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
 * The Issue's Projects lane as one letter in a small rounded square, beside
 * the Issue icon. Fixed size, so it moves nothing; coloured from the lane's
 * GitHub colour where known, muted otherwise. Drawn only when a lane is known.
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

/**
 * What a Workspace row ends with: marks, and only marks.
 *
 * The row's words are its name and its branch — or, once the Issue is known, its
 * name and the Issue's title, which takes the branch's place and is not in this
 * group (see `.row-issue-title`). What is left is how the row is going out: the
 * pull request, always last so that it is one column down the Sidebar.
 *
 * What this is a checkout of is not here: it is the folder glyph at the row's
 * leading edge (`WorkspaceGlyph`, an inert mark), and the repository is a line
 * in the row's tooltip. The machine is not here for the same reason — a
 * Workspace on another machine wears the `remote` silhouette in that one
 * column — and which machine it is, like which worktree this is, is a line in
 * the row's tooltip.
 *
 * They are marks and not words because there is one line now and a line is
 * about twenty characters wide. A number and a title beside them would be
 * spending that line on what the tooltip says in full a moment later — and it
 * is the row's tooltip that says it. No mark has a hover of its own: the
 * pointer on any of them is the pointer on the row, and the row's tooltip has
 * a line for each — and the links to the repository, the Issue and the pull
 * request.
 */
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
      {/* Asking. The branch is read every couple of seconds and GitHub once a
          minute, so a branch just switched to is on screen well before what it
          is about — and without this the gap looks exactly like a branch that
          is about no Issue. One that GitHub's limit holds back is not being
          asked about: the row's tooltip says from when it is. */}
      {repository?.pending && repository.pending.until === undefined ? (
        <span
          className="mac-spinner"
          role="status"
          aria-label={pendingText(repository.pending)}
        />
      ) : null}
      {/* The row cannot say what it is working on, and this is why. It is a
          mark rather than a sentence now, and it is still on the row rather
          than only in the tooltip: a failure nobody can see without hovering
          is a failure nobody sees. It wears the danger ink at rest — the one
          thing in this group that is coloured before it is asked — because it
          is the one thing here that is not simply context. */}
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
      {/* Last, so the pull request is always the group's last mark and so in
          one column down the Sidebar whatever else a row has to show. */}
      {pullRequest && repository ? (
        <button
          className="mac-icon-button row-link-button"
          data-mark={itemGlyph(pullRequest)}
          data-size="small"
          type="button"
          aria-label={rowSpoken(pullRequestFacts(pullRequest))}
          onClick={() => {
            openLink(gitHubItemUrl(pullRequest), repository.workspaceId);
          }}
        >
          <Glyph name={itemGlyph(pullRequest)} />
          {/* Somebody is waiting on an answer in it. On the mark and not
              beside it, because it is about this pull request and nothing
              else on the row; coloured at rest, because a conversation you
              have to hover to find out about is one nobody answers. The count
              is in the words above. */}
          {hasUnresolvedConversations(pullRequest) ? (
            <Glyph name="conversation" className="row-mark-badge" />
          ) : null}
          {/* What its CI says, at the opposite corner, and for the same
              reasons: about this pull request alone, and coloured at rest.
              Only a failure or a run still going is drawn; the counts are in
              the words above. */}
          {ciBadge === undefined ? null : (
            <Glyph name={ciBadge} className="row-mark-badge" />
          )}
        </button>
      ) : null}
    </span>
  );
}

/**
 * A row that has finished closing, on its way off the list.
 *
 * Deliberately not a `treeitem`: it is not an item, it is the picture of one
 * that has just stopped existing, and putting it in the tree would give a
 * screen reader a row to land on that answers nothing. `aria-hidden` says so,
 * and the tree's own arrow-key walk skips it for the same reason — it carries
 * no `data-tree-item-id`.
 */
export function ClosingGhostRow({ label }: { label: string }) {
  return (
    <li className="sidebar-tree-item is-exiting" aria-hidden="true">
      <div
        className="mac-list-row sidebar-row workspace-row"
        data-state="closing"
      >
        <div className="row-head">
          {/* Empty, and still here: the row is the picture of one that has just
              stopped existing, so its name has to stay on the column the names
              above and below it are on. */}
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

/**
 * The task held for a run slot (`TaskWire.queued`) whose start is prepared in
 * `workspaceId` (`OrchestratorBoardWire.startsIn`). Undefined: none.
 */
function queuedStartIn(
  board: SidebarValue["board"],
  workspaceId: WorkspaceId,
): TaskId | undefined {
  const id = board.startsIn?.[workspaceId];
  return id !== undefined &&
    board.tasks.some((task) => task.id === id && task.queued === true)
    ? id
    : undefined;
}

/**
 * The task whose member ran in `workspaceId` and has stopped
 * (`TaskAgentWire.workspaceId`), as the Workspace row's tooltip says it:
 * the task, the agent and whether it can go on. Undefined: none.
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
        { text: `${taskMark(task.id)}: ${task.title}` },
        { text: stoppedSaid(agent.name, agent).sentence },
      ],
    };
  }
  return undefined;
}
