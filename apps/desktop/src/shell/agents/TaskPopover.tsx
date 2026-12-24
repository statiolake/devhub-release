/**
 * What a task's popover holds: what is raised to the person on it, or the
 * task itself.
 */

import { taskMark } from "../../model/orchestrationIds";
import { TASK_WORKSPACE_KEY } from "../../model/extensions/manifest";
import { typesText } from "../typesText";
import { gitHubItemUrl } from "../../model/github";
import { escalationRef } from "../../model/raised";
import type { TaskWire } from "../../ipc/orchestratorBoard";
import {
  taskPlaces,
  useTaskLinks,
  useTaskWorkspaces,
  type TaskWorkspace,
} from "./taskPlaces";
import { useItemMenus } from "./OrchestratorLinks";
import { linksBesides, taskItems } from "./taskItems";
import { TaskPlaceChips } from "./TaskAgents";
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
import { QuestionBody, QuestionCard } from "./QuestionReport";

/**
 * Where a task is and what it is about, under its popover's head, in one
 * wrapping line and nothing else: its Workspaces and its Agents as place
 * chips, its Issue and its pull requests as item links. What is absent is
 * not there; there are no labels.
 */
function TaskFacts({
  task,
  workspaces,
  onFocusAgent,
  onFocusWorkspace,
  shortcut,
  contact,
}: {
  readonly task: TaskWire;
  /** Where it is worked (`useTaskWorkspaces`): each selects it. */
  readonly workspaces: readonly TaskWorkspace[];
  readonly onFocusAgent: (agentId: string) => void;
  readonly onFocusWorkspace: (workspaceId: string) => void;
  /** `TASK_WORKSPACE_KEY` selects the first Workspace (the popover's own key). */
  readonly shortcut: boolean;
  /** An open question's agent: first of the task's, and where its links open. */
  readonly contact?: string;
}) {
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
      aria-label={`タスク ${taskMark(task.id)}`}
    >
      <TaskPlaceChips
        task={task}
        workspaces={workspaces}
        contact={contact}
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

/**
 * Any task over the diagram: its head, its places and items (`t` goes to
 * the first Workspace), and the one composer at its foot.
 */
function TaskDetails({
  task,
  onFocusAgent,
  onFocusWorkspace,
  onOpenTask,
}: {
  readonly task: TaskWire;
  readonly onFocusAgent: (agentId: string) => void;
  readonly onFocusWorkspace: (workspaceId: string) => void;
  readonly onOpenTask: (task: TaskWire) => void;
}) {
  const workspaces = useTaskWorkspaces(task, undefined);
  const first = workspaces[0];
  const offers = useTaskOffers(task);
  const reportFailure = useAgentsPart("reportFailure");
  return (
    <div
      className="orchestrator-popover-body"
      onKeyDown={(event) => {
        // An extension's entry by its key (never this one: the manifest refuses it).
        if (takeTaskKey(event, task, offers, reportFailure)) return;
        // `TASK_WORKSPACE_KEY`: its Workspace, from anywhere in the popover but a field (it
        // has none; a pill's own keys are Enter).
        if (
          event.key !== TASK_WORKSPACE_KEY ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          first === undefined ||
          typesText(event.target)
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
      />
      {/* The instruction, always at the popover's foot. */}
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

/** A popover with no question takes no answer. */
function noAnswer(): void {
  throw new Error("a task popover with no question was answered");
}

/**
 * A task's popover: what is raised to the person on it — the question
 * answered (`answerSubject`: an open one, or one the person is writing
 * to, whatever the node says since), else its trouble
 * — or, when nothing is, the task itself.
 */
export function TaskPopoverBody({
  task,
  now,
  workspaces,
  root,
  onAnswered,
  onFocusAgent,
  onFocusWorkspace,
  onOpenTask,
}: {
  readonly task: TaskWire;
  readonly now: number;
  /** For what is raised's body: where its relative paths and pictures are. */
  readonly workspaces: AppSnapshotWire["workspaces"];
  readonly root: string | undefined;
  readonly onOpenTask: (task: TaskWire) => void;
  readonly onAnswered: () => void;
  readonly onFocusAgent: (agentId: string) => void;
  readonly onFocusWorkspace: (workspaceId: string) => void;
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
      places={taskPlaces(task, workspaces, root)}
      onAnswered={onAnswered}
      onFocusAgent={onFocusAgent}
      onFocusWorkspace={onFocusWorkspace}
      onOpenTask={onOpenTask}
    />
  );
}

/**
 * The question a node awaits, in one popover that scrolls as one, in the
 * order it is decided in: the head — the task's (as any task popover's),
 * then the question's kind, title, who raised it and when, what DevHub
 * recorded about it; its whole body by the full view's renderer (every
 * section, its pictures and links); the choices and the composer, with
 * 開く for the full view; then the task's facts, secondary, each once.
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
}: {
  readonly task: TaskWire;
  /** The question answered (`useAnswerSubject`), when one is. */
  readonly subject: AnswerSubject | undefined;
  /** Else the trouble that stands. */
  readonly trouble: NonNullable<TaskWire["troubles"]>[number] | undefined;
  /** The person sent, discarded or put aside the answer. */
  readonly onSettled: () => void;
  readonly now: number;
  readonly places: ThreadPlaces;
  readonly onOpenTask: (task: TaskWire) => void;
  readonly onAnswered: () => void;
  /** An agent pill: jump to it (the popover stays its entry's). */
  readonly onFocusAgent: (agentId: string) => void;
  /** Its Workspace selected, as the sidebar does. */
  readonly onFocusWorkspace: (workspaceId: string) => void;
}) {
  const links = useTaskLinks(task);
  // The question answered, else the trouble that stands — never both.
  // Either is drawn the same way, in this one popover.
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
        {...(question?.agentId === undefined
          ? {}
          : { contact: question.agentId })}
      />
      {question === undefined ? null : (
        <QuestionCard
          question={question}
          place="popover"
          // Less its task's Issue and pull requests, whatever URL names
          // them: those are the task's rows, above, once.
          links={linksBesides(question.links, taskItems(task).keys)}
          now={now}
          places={places}
          target={links(question.agentId)}
        />
      )}
      {trouble === undefined ? null : (
        <Troubles
          reports={[trouble]}
          now={now}
          place="popover"
          body={(markdown) => (
            <QuestionBody
              markdown={markdown}
              places={places}
              linkTarget={links(undefined)}
            />
          )}
        />
      )}
      {/* Held at the popover's foot while what was raised scrolls above
          it: its quick replies — an escalation's options, a trouble's
          special actions — the words and the pictures together, so it
          reads while one types. */}
      <PopoverFoot
        key={
          trouble === undefined
            ? escalationRef(question!.id)
            : `trouble ${String(trouble.id)}`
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
