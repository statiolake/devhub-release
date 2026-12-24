/**
 * A task's own page, pushed over the diagram.
 */

import { taskMark, type TaskId } from "../../model/orchestrationIds";
import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { TaskWire } from "../../ipc/orchestratorBoard";
import { pendingBefore } from "../../model/boardReading";
import type { AppSnapshotWire } from "../../ipc/appShell";
import { taskPlaces, useTaskLinks, useTaskWorkspaces } from "./taskPlaces";
import { RichText, type ThreadPlaces } from "./orchestratorRichText";
import { useAnswerSubject } from "./taskQuestion";
import { TaskPlaceChips } from "./TaskAgents";
import { taskItems } from "./taskItems";
import { memory } from "./orchestratorMemory";
import { focusIsOurs } from "./navStack";
import { BackButton, GRAPH } from "./BackButton";
import { TaskHead } from "./TaskHead";
import { NodeState, QueuedMark } from "./NodeState";
import {
  MAY_BE_STALE_SENTENCE,
  nothingToAnswer,
  taskStateDisplayWords,
  trustWaitWords,
  whyUnderState,
} from "../../model/taskState";
import { waitWords } from "../../model/wait";
import { retryWords } from "../../model/failedAct";
import { Titled } from "./orchestratorTitles";
import { TargetChips, useItemMenus } from "./OrchestratorLinks";
import { agoWords } from "../../model/clockTime";
import { troubleActions, Troubles } from "./OrchestratorTroubles";
import { raisedMark } from "../../model/raised";
import { TROUBLE_ENDED } from "../../model/troubles";
import { QuestionBody, QuestionCard } from "./QuestionReport";
import { TaskComposer } from "./OrchestratorComposer";
import { ItemRowsView } from "./ItemRow";

/** Drawn again only when what it shows changed, as `PlanGraphView`. */
export const TaskView = memo(function TaskView({
  task,
  now,
  leaving,
  onBack,
  orchestratorFolder,
  workspaces,
  onAnswered,
  onFocusAgent,
  onFocusWorkspace,
}: {
  readonly task: TaskWire;
  readonly now: number;
  /** Going back to the board: drawn while it slides out, and not used. */
  readonly leaving: boolean;
  readonly onBack: () => void;
  /** Where its relative paths are looked for when no Agent of it has a place (`taskFolders`). */
  readonly orchestratorFolder: string | undefined;
  readonly workspaces: AppSnapshotWire["workspaces"];
  /** The person's answer was sent: at the click, not its round trip. */
  readonly onAnswered: (taskId: TaskId) => void;
  readonly onFocusAgent: (agentId: string) => void;
  readonly onFocusWorkspace: (workspaceId: string) => void;
}) {
  const links = useTaskLinks(task);
  // The same places across the board's revisions, so the thread's links are
  // not asked about again each time the snapshot or the task changes.
  const placesKey = JSON.stringify(
    taskPlaces(task, workspaces, orchestratorFolder),
  );
  const places = useMemo(
    () => JSON.parse(placesKey) as ThreadPlaces,
    [placesKey],
  );
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // The question answered (`answerSubject`): an open one, or the one the
  // person is writing to, whatever the board says of it since.
  const { subject, settled } = useAnswerSubject(task);
  const questions = subject === undefined ? [] : [subject.question];
  // An open question names the one agent it is from and the answer is for:
  // first of the task's agents, and where the page's links open.
  const contact = questions.find((one) => one.agentId !== undefined)?.agentId;
  const jumps = useTaskWorkspaces(task, contact);
  // Its Issue and pull requests have rows of their own.
  const items = taskItems(task);
  const count = task.escalations.length;
  const under = whyUnderState(task);
  // Coming back to the same task, it is where it was left; a new question
  // since is read from the top, where the open questions are.
  const placed = useRef(false);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const left = placed.current ? undefined : memory.scroll.get(task.id);
    placed.current = true;
    element.scrollTop =
      left !== undefined && left.entries === count ? left.top : 0;
  }, [task.id, count]);
  // Opened: focus goes to the answer when one is asked for, else to the
  // view — and only from inside the board, never from elsewhere.
  useEffect(() => {
    const element = root.current;
    if (
      !focusIsOurs(element?.closest<HTMLElement>(".orchestrator-board") ?? null)
    )
      return;
    const target =
      questions.length > 0
        ? (element?.querySelector("textarea") ?? scroller.current)
        : scroller.current;
    target?.focus({ preventScroll: true });
    // Once, when the view opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      ref={root}
      className="orchestrator-reading orchestrator-layer"
      data-layer="over"
      inert={leaving}
      aria-hidden={leaving ? true : undefined}
      onKeyDown={(event) => {
        // Esc goes back; in a composer, only while nothing is written.
        if (
          event.key === "Escape" &&
          !(
            event.target instanceof HTMLTextAreaElement &&
            event.target.value !== ""
          )
        ) {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <div className="orchestrator-reading-head">
        <BackButton to={GRAPH} keys="⎋" onBack={onBack} />
        <TaskHead task={task} level="h2" />
        {/* Its state, as its node says it: the status primitive and the
            one flag. */}
        <div className="orchestrator-task-state" data-queued={task.queued}>
          <NodeState
            state={task.state.kind}
            queued={task.queued === true}
            words={taskStateDisplayWords(task.state)}
            task={task}
          />
          {task.queued === true ? <QueuedMark /> : null}
        </div>
        {/* Why its state is so, where nothing below says it. */}
        {under === undefined ? null : (
          <p
            className="orchestrator-reading-stale"
            data-state-why={task.state.kind}
          >
            {under}
          </p>
        )}
        {/* What DevHub failed to do for it, and when it tries again. */}
        {task.retry === undefined ? null : (
          <p className="orchestrator-reading-stale" data-retry={task.retry.act}>
            {retryWords(task.retry, now, "shown")}
          </p>
        )}
        {task.trustWait === undefined ? null : (
          <p className="orchestrator-reading-stale" data-trust-wait>
            {trustWaitWords(task.trustWait)}
          </p>
        )}
        {task.state.kind !== "done" && task.mayBeStale !== undefined ? (
          <p className="orchestrator-reading-stale">
            <span className="mac-flag" data-tone="warning">
              古い可能性あり
            </span>
            {task.mayBeStale.reasons.join("; ")}
            <span> — {MAY_BE_STALE_SENTENCE}</span>
          </p>
        ) : null}
        {jumps.length > 0 || task.agents.length > 0 ? (
          <div className="orchestrator-reading-refs">
            <TaskPlaceChips
              task={task}
              workspaces={jumps}
              contact={contact}
              onFocusAgent={onFocusAgent}
              onFocusWorkspace={onFocusWorkspace}
            />
          </div>
        ) : null}
        <ItemRows task={task} agentId={contact} />
      </div>
      <div
        className="orchestrator-thread conversation-selectable conversation-typeset"
        ref={scroller}
        tabIndex={-1}
        onScroll={(event) => {
          memory.scroll.set(task.id, {
            top: event.currentTarget.scrollTop,
            entries: count,
          });
        }}
        aria-label={`${taskMark(task.id)} ${task.title}`}
      >
        {/* What before it is still open, whatever its state: one started all
            the same is at work, and only its head says its state. */}
        {pendingBefore(task).length > 0 ? (
          <div className="orchestrator-task-wait">
            <span className="orchestrator-task-label">
              {waitWords({ kind: "gated" })}
            </span>
            {pendingBefore(task).map((one, index) => (
              <span key={one.ref}>
                {index === 0 ? "" : " / "}
                {one.kind === "task" ? (
                  <Titled title={one.title} id={one.short} />
                ) : (
                  one.short
                )}
                {one.by === undefined ? "" : `（${one.by}）`}
                <TargetChips
                  urls={one.urls}
                  target={links(contact)}
                  except={items.keys}
                />
              </span>
            ))}
          </div>
        ) : null}
        {task.request === undefined ? null : (
          <article className="orchestrator-entry" data-role="person">
            <div className="orchestrator-entry-byline">
              あなた · リクエスト
              <span className="orchestrator-entry-time">
                {agoWords(now - task.request.at)}
                {task.request.sentAt === undefined ? " · 送信待ち" : ""}
              </span>
            </div>
            <div className="orchestrator-entry-body">
              <RichText
                source={task.request.text}
                cwd={places.bases[0]}
                places={places}
                linkTarget={links(contact)}
              />
            </div>
          </article>
        )}
        {task.troubles === undefined ? null : (
          <Troubles
            reports={task.troubles}
            now={now}
            place="page"
            body={(markdown) => (
              <QuestionBody
                markdown={markdown}
                places={places}
                linkTarget={links(undefined)}
              />
            )}
          >
            {/* Under each, as an escalation's answer is under it: its
                special actions as quick replies, over the task's bar. */}
            {(report) => (
              <TaskComposer
                task={task}
                actions={troubleActions(report)}
                workspaceId={links()?.workspaceId}
              />
            )}
          </Troubles>
        )}
        {questions.map((one) => (
          <QuestionCard
            key={one.id}
            question={one}
            place="page"
            links={one.links}
            now={now}
            places={places}
            target={links(one.agentId)}
          >
            <TaskComposer
              key={one.id}
              question={one}
              workspaceId={links(one.agentId)?.workspaceId}
              {...(subject?.gone === undefined ? {} : { gone: subject.gone })}
              onAnswered={onAnswered}
              onSettled={settled}
            />
          </QuestionCard>
        ))}
        {task.done === undefined ? null : (
          <div className="orchestrator-closed-note">
            完了 {agoWords(now - task.done.at)}
            {task.done.note === undefined ? "" : ` — ${task.done.note}`}
          </div>
        )}
        {(task.pastTroubles ?? []).map((one) => (
          <div key={one.id} className="orchestrator-closed-note">
            {raisedMark({ kind: "trouble", id: one.id })}「{one.title}」は
            {TROUBLE_ENDED[one.how]}
            {one.reason === undefined ? "" : `: ${one.reason}`}（
            {agoWords(now - one.at)}）
          </div>
        ))}
        {questions.length === 0 &&
        task.troubles === undefined &&
        task.state.kind !== "done" ? (
          <div className="orchestrator-closed-note">
            {nothingToAnswer(task.state)}
          </div>
        ) : null}
      </div>
    </div>
  );
});

/** A task's Issue and its pull requests, as the shared rows (`ItemRow.tsx`). */
function ItemRows({
  task,
  agentId,
}: {
  readonly task: TaskWire;
  /** The Agent it is about, over the task's own (`taskLinkTarget`). */
  readonly agentId?: string;
}) {
  const links = useTaskLinks(task);
  const menuFor = useItemMenus(links(agentId));
  const { issue, pulls } = taskItems(task);
  return (
    <ItemRowsView
      issues={issue === undefined ? [] : [issue]}
      pulls={pulls}
      nested
      menuFor={menuFor}
    />
  );
}
