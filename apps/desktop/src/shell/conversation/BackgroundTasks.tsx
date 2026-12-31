/**
 * The line under the composer's box: what works for the Agent in the
 * background, whoever started it, and beside it how full the context is
 * (docs/agent-gui.md, "Background tasks").
 *
 * One that ends leaves the list because its owner's account of it says so. The
 * side questions have a row too (`asideRow`), which stays once they are
 * answered: it is the way back to them, and then counts for nothing at work.
 */

import { IconButton } from "../components/IconButton";
import { AskButton } from "../components/AskButton";
import {
  createContext,
  useContext,
  useId,
  useState,
  type ReactNode,
} from "react";
import { timeLength } from "../../model/amounts";
import {
  runningTaskWords,
  BACKGROUND_TASKS,
  backgroundTasksCounted,
} from "../../model/conversationReadings";
import {
  WORK_STATE_WORDS,
  type EntryId,
  type RunningTask,
  type RunningTaskKind,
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
import type { ComposerProps } from "./Composer";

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
  readonly callId: EntryId | undefined;
  /** More of what is to be known, in full, under the line: why it failed. */
  readonly detail?: string | undefined;
  /** At its right end: Stop, for one at work. */
  readonly stop?: BackgroundStop;
  /** In Stop's place, for one that is not: what can be done about it. */
  readonly acts?: readonly BackgroundAct[];
}

export interface BackgroundStop {
  readonly unstoppable?: string;
  readonly question: string;
  readonly run: () => Promise<void>;
}

export interface BackgroundAct {
  readonly label: string;
  readonly tip: string;
  readonly run: () => Promise<void>;
}

export function taskRow(
  task: RunningTask,
  stopTask: (id: string) => Promise<void>,
): BackgroundRow {
  return {
    id: task.id,
    title: runningTaskWords(task),
    kind: TASK_KINDS[task.kind].word,
    phase: "running",
    // At work, or ended with the Agent still to be told (`RunningTask.ended`):
    // that one is not timed on.
    mark: workMark("running"),
    since: task.ended === true ? undefined : task.startedAt,
    callId: task.callId,
    stop: {
      ...(task.unstoppable === undefined
        ? {}
        : { unstoppable: task.unstoppable }),
      question: TASK_KINDS[task.kind].stop,
      run: () => stopTask(task.id),
    },
  };
}

/**
 * What a pane's owner puts in this footer, above its own row: that the
 * person is in direct talk with the Agent (`ConversationPane`).
 */
export const ComposerFooterExtra = createContext<ReactNode>(null);

export const PHASE_WORDS = {
  queued: "キュー待ち",
  failed: WORK_STATE_WORDS.failed,
} as const;

/** when all that is listed is done. Undefined */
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
  return `${backgroundTasksCounted(tasks)}${apart.length === 0 ? "" : `（${apart.join("・")}）`}`;
}

export function ComposerFooter({
  rows,
  openTask,
  readout,
}: {
  readonly rows: readonly BackgroundRow[];
  readonly openTask: ComposerProps["openTask"];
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
                  className="mac-dot conversation-background-mark"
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
          aria-label={BACKGROUND_TASKS}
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

const STOP = "このバックグラウンドタスクを停止しますか？";

/**
 * Each kind of task to the person: its word, and what pressing Stop asks before
 * it stops, which is what stopping ends and what it leaves.
 */
export const TASK_KINDS: Readonly<
  Record<RunningTaskKind, { readonly word: string; readonly stop: string }>
> = {
  shell: {
    word: "シェル",
    stop: "このバックグラウンドシェルを停止しますか？ 実行中のコマンドは終了します。",
  },
  subagent: {
    word: "サブエージェント",
    stop: "このサブエージェントを停止しますか？ ここまでの作業は残り、自動では再開しません。",
  },
  teammate: { word: "チームメイト", stop: STOP },
  workflow: { word: "ワークフロー", stop: STOP },
  cloud: { word: "クラウドのエージェント", stop: STOP },
  other: { word: "タスク", stop: STOP },
};

interface RowProps {
  readonly row: BackgroundRow;
  readonly openTask: ComposerProps["openTask"];
  readonly now: number;
}

function RowLine({ row, openTask, now }: RowProps) {
  const { reportFailure } = useConversationActions();
  const [confirming, setConfirming] = useState(false);
  const { stop } = row;
  return (
    <>
      <div className="conversation-background-row">
        <RowWords row={row} openTask={openTask} now={now} />
        {stop === undefined ? null : (
          <IconButton
            small
            className="conversation-background-stop"
            label="停止"
            tip={stop.unstoppable ?? "このタスクを停止"}
            expanded={confirming}
            disabled={stop.unstoppable !== undefined}
            onPress={() => setConfirming(true)}
          >
            <StopIcon />
          </IconButton>
        )}
        {row.acts?.map((act) => (
          <AskButton
            key={act.label}
            data-size="small"
            aria-label={`${act.label}: ${row.title}`}
            title={act.tip}
            ask={act.run}
            failed={reportFailure}
          >
            {act.label}
          </AskButton>
        ))}
      </div>
      {row.detail === undefined ? null : (
        <p className="conversation-background-detail">{row.detail}</p>
      )}
      {/* The row leaves the list only when what it is about has ended: Stop
          asks, and it stays until then. */}
      {confirming && stop !== undefined && stop.unstoppable === undefined ? (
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

function RowWords({ row, openTask, now }: RowProps) {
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
  const { callId: call } = row;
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
