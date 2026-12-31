/**
 * What a task's popover holds: what is raised to the person on it, or the
 * task itself.
 */

import { taskMark } from "../../model/orchestrationNumbers";
import { TASK_WORKSPACE_KEY } from "../../model/extensions/manifest";
import { characterKey } from "../typesText";
import { gitHubItemUrl } from "../../model/github";
import { escalationRef, troubleRef } from "../../model/raised";
import type { TaskWire, TroubleWire } from "../../ipc/orchestratorBoard";
import { taskPlaces, useTaskLinks, useTaskWorkspaces } from "./taskPlaces";
import { useItemMenus } from "./OrchestratorLinks";
import { linksBesides, taskItems } from "./taskItems";
import {
  TaskPlaceChips,
  type TaskPlaceChipsProps,
  type TaskPlacePresses,
} from "./TaskAgents";
import { IssueItemLink, PullItemLink } from "./ItemRow";
import { takeTaskKey, taskEntryButtons, useTaskOffers } from "./TaskEntries";
import { useAgentsPart } from "./AgentsContext";
import { TaskHead } from "./TaskHead";
import { PopoverFoot } from "./OrchestratorComposer";
import type { AppSnapshotWire } from "../../ipc/appShell";
import { useAnswerSubject } from "./taskQuestion";
import type { AnswerSubject } from "./orchestratorMemory";
import type { ThreadPlaces } from "./orchestratorRichText";
import { troubleActions, Troubles } from "./OrchestratorTroubles";
import { QuestionCard } from "./QuestionReport";

function TaskFacts({
  task,
  workspaces,
  onFocusAgent,
  onFocusWorkspace,
  shortcut,
  contactId: contact,
}: Required<TaskPlaceChipsProps>) {
  const links = useTaskLinks(task);
  const menuFor = useItemMenus(links(contact));
  const { issue, pulls } = taskItems(task);
  if (
    workspaces.length === 0 &&
    task.agents.length === 0 &&
    issue === undefined &&
    pulls.length === 0
  )
    return null;
  return (
    <section
      className="orchestrator-popover-places"
      aria-label={`タスク ${taskMark(task.number)}`}
    >
      <TaskPlaceChips
        task={task}
        workspaces={workspaces}
        contactId={contact}
        shortcut={shortcut}
        onFocusAgent={onFocusAgent}
        onFocusWorkspace={onFocusWorkspace}
      />
      {issue === undefined ? null : (
        <IssueItemLink issue={issue} menu={menuFor(gitHubItemUrl(issue))} />
      )}
      {pulls.map((pull) => (
        <PullItemLink
          key={gitHubItemUrl(pull)}
          pull={pull}
          menu={menuFor(gitHubItemUrl(pull))}
        />
      ))}
    </section>
  );
}

export interface TaskOpens extends TaskPlacePresses {
  readonly task: TaskWire;
  readonly onOpenTask: (task: TaskWire) => void;
}

/** A task nothing is raised on. */
function TaskDetails({
  task,
  onFocusAgent,
  onFocusWorkspace,
  onOpenTask,
}: TaskOpens & {}) {
  const workspaces = useTaskWorkspaces(task, undefined);
  const first = workspaces[0];
  const offers = useTaskOffers(task);
  const reportFailure = useAgentsPart("reportFailure");
  return (
    <div
      className="orchestrator-popover-body"
      onKeyDown={(event) => {
        // Never `TASK_WORKSPACE_KEY`: the manifest refuses it.
        if (takeTaskKey(event, task, offers, reportFailure)) return;
        if (
          first === undefined ||
          characterKey(event, event.target) !== TASK_WORKSPACE_KEY
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onFocusWorkspace(first.id);
      }}
    >
      <TaskHead task={task} level="h3" onOpenTask={onOpenTask} />
      <TaskFacts
        task={task}
        workspaces={workspaces}
        onFocusAgent={onFocusAgent}
        onFocusWorkspace={onFocusWorkspace}
        shortcut
        contactId={undefined}
      />
      <PopoverFoot
        task={task}
        question={undefined}
        workspaceId={first?.id}
        entries={taskEntryButtons(task, offers, reportFailure)}
        onAnswered={noAnswer}
      />
    </div>
  );
}

function noAnswer(): void {
  throw new Error("a task popover with no question was answered");
}

export function TaskPopoverBody({
  task,
  now,
  workspaces,
  orchestratorFolder,
  onAnswered,
  onFocusAgent,
  onFocusWorkspace,
  onOpenTask,
}: TaskOpens & {
  readonly now: number;
  readonly workspaces: AppSnapshotWire["workspaces"];
  readonly orchestratorFolder: string | undefined;
  readonly onAnswered: () => void;
}) {
  const { subject, settled } = useAnswerSubject(task);
  const trouble = subject === undefined ? task.troubles?.[0] : undefined;
  if (subject === undefined && trouble === undefined)
    return (
      <TaskDetails
        task={task}
        onFocusAgent={onFocusAgent}
        onFocusWorkspace={onFocusWorkspace}
        onOpenTask={onOpenTask}
      />
    );
  return (
    <QuestionDetails
      task={task}
      subject={subject}
      trouble={trouble}
      onSettled={settled}
      now={now}
      places={taskPlaces(task, workspaces, orchestratorFolder)}
      onAnswered={onAnswered}
      onFocusAgent={onFocusAgent}
      onFocusWorkspace={onFocusWorkspace}
      onOpenTask={onOpenTask}
    />
  );
}

/**
 * What is raised on a task (`docs/orchestrator.md`, "Popovers over the
 * diagram"), in one popover that scrolls as one.
 */
function QuestionDetails({
  task,
  subject,
  trouble,
  onSettled,
  now,
  places,
  onAnswered,
  onFocusAgent,
  onFocusWorkspace,
  onOpenTask,
}: TaskOpens & {
  readonly subject: AnswerSubject | undefined;
  readonly trouble: TroubleWire | undefined;
  readonly onSettled: () => void;
  readonly now: number;
  readonly places: ThreadPlaces;
  readonly onAnswered: () => void;
}) {
  const links = useTaskLinks(task);
  // The question answered, else the trouble that stands: never both.
  const question = subject?.question;
  const workspaces = useTaskWorkspaces(task, question?.agentId);
  const offers = useTaskOffers(task);
  const reportFailure = useAgentsPart("reportFailure");
  if (question === undefined && trouble === undefined) return null;
  return (
    <div
      className="orchestrator-popover-body orchestrator-popover-question"
      onKeyDown={(event) => {
        takeTaskKey(event, task, offers, reportFailure);
      }}
    >
      <TaskHead task={task} level="h3" onOpenTask={onOpenTask} />
      <TaskFacts
        task={task}
        workspaces={workspaces}
        onFocusAgent={onFocusAgent}
        onFocusWorkspace={onFocusWorkspace}
        shortcut={false}
        contactId={question?.agentId}
      />
      {question === undefined ? null : (
        <QuestionCard
          question={question}
          place="popover"
          // Its task's Issue and pull requests are the task's rows, above,
          // once.
          links={linksBesides(question.links, taskItems(task).keys)}
          now={now}
          places={places}
          linkTarget={links(question.agentId)}
        />
      )}
      {trouble === undefined ? null : (
        <Troubles
          reports={[trouble]}
          now={now}
          place="popover"
          places={places}
          linkTarget={links(undefined)}
        />
      )}
      <PopoverFoot
        key={
          trouble === undefined
            ? escalationRef(question!.number)
            : `${troubleRef(trouble.number)}`
        }
        task={task}
        question={question}
        workspaceId={links(question?.agentId)?.workspaceId}
        entries={taskEntryButtons(task, offers, reportFailure)}
        {...(subject?.gone === undefined ? {} : { gone: subject.gone })}
        {...(trouble === undefined ? {} : { actions: troubleActions(trouble) })}
        onAnswered={onAnswered}
        onSettled={onSettled}
      />
    </div>
  );
}
