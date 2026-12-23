/**
 * The line under the composer's box: what the Agent has working in the
 * background, and beside it how full the context is.
 *
 * The CLI's own footer says it ("2 background tasks"), and so does this, in
 * the same place: a quiet line beside the context readout, drawn while there
 * is something to list. It says how many are at work and what they are, in
 * short; opened with none at work it says so (作業中のものはありません). Opened,
 * it lists each under that row, across the composer's whole width: its state
 * as the glyph a tool call's row has, its title, its kind (or what it is
 * doing), and how long it has run, ticking. A row that names a call opens it:
 * a subagent fills the pane (`SubagentPanes`), any other task's call is
 * brought into view in the conversation, opened — the same in a narrow pane
 * and a wide one. At its right end each has Stop, which asks once more; one
 * that cannot be stopped has it greyed, its tooltip saying why.
 *
 * What is listed is what works for this Agent, whoever started it: the CLI's
 * tasks (`Transcript.backgroundTasks`, `taskRow`), and the Agents shown in
 * this conversation with what waits to be one
 * (`shell/agents/childAgents.tsx`). One that ends leaves the list because
 * its owner's account of it says so. The side questions have a row too
 * (`asideRow`), which stays once they are answered: it is the way back to
 * them, and then counts for nothing at work.
 */

import {
  createContext,
  useContext,
  useId,
  useState,
  type ReactNode,
} from "react";
import { timeLength } from "../../model/amounts";
import { runningTaskWords } from "../../model/conversationReadings";
import {
  WORK_STATE_WORDS,
  type EntryId,
  type RunningTask,
} from "../../model/conversation";
import { Confirm } from "./Confirm";
import { useConversationActions } from "./ConversationContext";
import { StopIcon } from "./icons";
import { useSourceNow } from "./sourceClock";
import {
  StatusMark,
  workMark,
  type SaidStatus,
} from "../components/StatusMark";

/** One line of the list. */
export interface BackgroundRow {
  /** Unique in the list. */
  readonly id: string;
  readonly title: string;
  /** Its kind in a word, or what it is doing. */
  readonly kind: string;
  /**
   * Waiting to start, at work, or ended by a failure somebody has to see;
   * `done`: nothing is at work, and it is there to be opened.
   */
  readonly phase: "queued" | "running" | "failed" | "done";
  readonly mark: SaidStatus;
  /** When it started (or began to wait), by the conversation's clock. */
  readonly since: number | undefined;
  /** When it ended; absent: it still counts. */
  readonly until?: number | undefined;
  /** What pressing it opens (`openTask`); undefined: there is nowhere to go. */
  readonly call: EntryId | undefined;
  /** More of what is to be known, in full, under the line: why it failed. */
  readonly detail?: string | undefined;
  /** At its right end: Stop, for one at work. */
  readonly stop?: BackgroundStop;
  /** In Stop's place, for one that is not: what can be done about it. */
  readonly acts?: readonly BackgroundAct[];
}

export interface BackgroundStop {
  readonly stoppable: RunningTask["stoppable"];
  /** What is asked once more before it stops (`taskKind`). */
  readonly question: string;
  readonly run: () => Promise<void>;
}

/** A button of a row that is not at work. */
export interface BackgroundAct {
  readonly label: string;
  readonly tip: string;
  readonly run: () => Promise<void>;
}

/** A task of the CLI's, as its line. */
export function taskRow(
  task: RunningTask,
  stopTask: (id: string) => Promise<void>,
): BackgroundRow {
  return {
    id: task.id,
    title: runningTaskWords(task),
    kind: taskKind(task.kind).word,
    phase: "running",
    // At work, or ended with the Agent still to be told (`RunningTask.ended`):
    // that one is not timed on.
    mark: workMark("running"),
    since: task.ended === true ? undefined : task.startedAt,
    call: task.call,
    stop: {
      stoppable: task.stoppable,
      question: taskKind(task.kind).stop,
      run: () => stopTask(task.id),
    },
  };
}

/**
 * What a pane's owner puts in this footer, above its own row: that the
 * person is in direct talk with the Agent (`ConversationPane`).
 */
export const ComposerFooterExtra = createContext<ReactNode>(null);

/** A row's phase in a word, where it is not simply at work or done. */
export const PHASE_WORDS = {
  queued: "キュー待ち",
  failed: WORK_STATE_WORDS.failed,
} as const;

/**
 * How many there are, and how many of them wait or failed; undefined when
 * all that is listed is done.
 */
export function backgroundSentence(
  rows: readonly BackgroundRow[],
): string | undefined {
  const of = (phase: BackgroundRow["phase"]) =>
    rows.filter((row) => row.phase === phase).length;
  const apart = [
    [PHASE_WORDS.queued, of("queued")] as const,
    [PHASE_WORDS.failed, of("failed")] as const,
  ].flatMap(([word, count]) => (count === 0 ? [] : [`${word} ${count}`]));
  const tasks = rows.length - of("done");
  if (tasks === 0) return undefined;
  return `バックグラウンドタスク ${tasks} 件${apart.length === 0 ? "" : `（${apart.join("・")}）`}`;
}

export function ComposerFooter({
  rows,
  openTask,
  readout,
}: {
  readonly rows: readonly BackgroundRow[];
  /** Open the call a row names: its subagent, or the call itself. */
  readonly openTask: (call: EntryId) => void;
  /** What stands at the right of the row: the context readout. */
  readonly readout: ReactNode;
}) {
  const extra = useContext(ComposerFooterExtra);
  const [open, setOpen] = useState(false);
  const list = useId();
  const sentence = backgroundSentence(rows);
  const titles = rows.map((row) => row.title).join(", ");
  const shown = open && rows.length > 0;
  const now = useSourceNow(
    shown &&
      rows.some((row) => row.since !== undefined && row.until === undefined),
  );
  return (
    <div className="conversation-footer">
      {extra}
      <div className="conversation-footer-row">
        {rows.length === 0 ? null : (
          <button
            type="button"
            className="conversation-background-toggle"
            aria-expanded={shown}
            aria-controls={list}
            aria-label={sentence ?? titles}
            onClick={() => setOpen((was) => !was)}
          >
            <span className="mac-twisty" aria-hidden="true" />
            {sentence === undefined ? null : (
              <>
                <span
                  className="conversation-background-mark"
                  aria-hidden="true"
                />
                <span className="conversation-background-count">
                  {sentence}
                </span>
              </>
            )}
            {shown ? (
              sentence === undefined ? (
                <span className="conversation-background-count">
                  作業中のものはありません
                </span>
              ) : null
            ) : (
              <span
                className="conversation-background-titles"
                aria-hidden="true"
              >
                {titles}
              </span>
            )}
          </button>
        )}
        {readout}
      </div>
      {shown ? (
        <ul
          id={list}
          className="conversation-background-list"
          aria-label="バックグラウンドタスク"
        >
          {rows.map((row) => (
            <li key={row.id} className="conversation-background-task">
              <RowLine row={row} openTask={openTask} now={now} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * A kind of task (`RunningTask.kind`) to the person: its word, and what
 * pressing Stop asks before it stops, which is what stopping ends and what it
 * leaves. A kind only the CLI has a name for is a task.
 */
export function taskKind(kind: string): {
  readonly word: string;
  readonly stop: string;
} {
  const stop = "このバックグラウンドタスクを停止しますか？";
  switch (kind) {
    case "shell":
      return {
        word: "シェル",
        stop: "このバックグラウンドシェルを停止しますか？ 実行中のコマンドは終了します。",
      };
    case "subagent":
      return {
        word: "サブエージェント",
        stop: "このサブエージェントを停止しますか？ ここまでの作業は残り、自動では再開しません。",
      };
    case "teammate":
      return { word: "チームメイト", stop };
    case "workflow":
      return { word: "ワークフロー", stop };
    case "cloud":
      return { word: "クラウドのエージェント", stop };
    default:
      return { word: "タスク", stop };
  }
}

function RowLine({
  row,
  openTask,
  now,
}: {
  readonly row: BackgroundRow;
  readonly openTask: (call: EntryId) => void;
  readonly now: number;
}) {
  const { reportFailure } = useConversationActions();
  const [confirming, setConfirming] = useState(false);
  const { stop } = row;
  return (
    <>
      <div className="conversation-background-row">
        <RowWords row={row} openTask={openTask} now={now} />
        {stop === undefined ? null : (
          <button
            type="button"
            className="mac-icon-button conversation-background-stop"
            data-size="small"
            aria-label="停止"
            title={
              stop.stoppable === true
                ? "このタスクを停止"
                : stop.stoppable.reason
            }
            disabled={stop.stoppable !== true}
            aria-expanded={confirming}
            onClick={() => setConfirming(true)}
          >
            <StopIcon />
          </button>
        )}
        {row.acts?.map((act) => (
          <button
            key={act.label}
            type="button"
            className="mac-button"
            data-size="small"
            aria-label={`${act.label}: ${row.title}`}
            title={act.tip}
            onClick={() => void act.run().catch(reportFailure)}
          >
            {act.label}
          </button>
        ))}
      </div>
      {row.detail === undefined ? null : (
        <p className="conversation-background-detail">{row.detail}</p>
      )}
      {/* The row leaves the list only when what it is about has ended: Stop
          asks, and it stays until then. */}
      {confirming && stop?.stoppable === true ? (
        <Confirm
          label="停止"
          note={stop.question}
          act="停止"
          onAct={() => {
            setConfirming(false);
            void stop.run().catch(reportFailure);
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </>
  );
}

function RowWords({
  row,
  openTask,
  now,
}: {
  readonly row: BackgroundRow;
  readonly openTask: (call: EntryId) => void;
  readonly now: number;
}) {
  const words = (
    <>
      <StatusMark {...row.mark} />
      <span className="conversation-background-title">{row.title}</span>
      <span className="conversation-background-kind" title={row.kind}>
        {row.kind}
      </span>
      {row.since === undefined ? null : (
        <span
          className="conversation-background-elapsed"
          title={row.phase === "queued" ? "待機時間" : "実行時間"}
        >
          {timeLength((row.until ?? now) - row.since, { running: true })}
        </span>
      )}
    </>
  );
  const { call } = row;
  // Until the CLI says which call started a task, there is nowhere to go.
  if (call === undefined)
    return <span className="conversation-background-line">{words}</span>;
  return (
    <button
      type="button"
      className="mac-hit conversation-background-line"
      title="起動元を開く"
      onClick={() => openTask(call)}
    >
      {words}
    </button>
  );
}
