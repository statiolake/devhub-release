/**
 * Status (`docs/design-language.md`, "Status, flag, place chip, item
 * link"): one vocabulary for every state DevHub shows (a Sidebar row, a
 * tab, a task in the plan, an Agent named as a value, a tool's row). A 12
 * mark in a 16 box with a shape no other state has and a colour, and its
 * word beside it where there is room. No state is told by colour alone.
 *
 * What an Agent, a task and a call's work each call their states is theirs
 * (`AgentStatus`, `TaskStateKind`, `WorkState`), the word included
 * (`agentStatusWord`, `TASK_STATE_DISPLAY_WORDS`, `WORK_STATE_WORDS`);
 * the vocabulary has the shapes. `agentStatus`, `taskStatus` and
 * `workStatus` say which shape each state is, so the same state is the same
 * mark wherever it is drawn.
 *
 * The word is handed in and is the mark's accessible name and its tooltip,
 * with why it is so where that is known (`why`). A surface that shows the
 * mark alone (the Sidebar, the tab strip) leaves `worded` out.
 */

import { useRef, useState, type ReactNode } from "react";
import type { AgentStatus } from "../../model/agentStatus";
import type {
  OrchestratorBoardWire,
  TaskWire,
} from "../../ipc/orchestratorBoard";
import { WORK_STATE_WORDS, type WorkState } from "../../model/conversation";
import { whatStands } from "../../model/forMaster";
import type { TaskStateKind } from "../../model/taskState";
import { motionMs } from "../motion";

/** Every state DevHub shows. */
export type Status =
  | "working"
  | "background"
  | "asking"
  | "idle"
  | "done"
  | "failed"
  | "held"
  | "unseen"
  | "neglected"
  | "gate"
  | "unread"
  | "direct"
  | "checking"
  | "denied"
  | "interrupted"
  | "unknown";

/** Each state's shape, by name. */
export const STATUS_SHAPES: Readonly<Record<Status, string>> = {
  working: "spinner",
  // Its turn is over and something it started still goes: the ring in
  // four arcs, turning at a walk.
  background: "arcs",
  asking: "disc",
  idle: "ring",
  done: "check",
  failed: "cross",
  held: "bars",
  unseen: "dashed-ring",
  neglected: "triangle",
  gate: "diamond",
  unread: "dot",
  direct: "bubble",
  checking: "ring-dot",
  denied: "slash",
  interrupted: "square",
  unknown: "dash",
};

/** A mark and the word it says, as one thing: what a row hands its mark. */
export type SaidStatus = Pick<StatusMarkProps, "status" | "word">;

const SHAPES: Readonly<Record<string, ReactNode>> = {
  arcs: (
    <path d="M9.62 3.01A5.25 5.25 0 0 1 12.99 6.38M12.99 9.62A5.25 5.25 0 0 1 9.62 12.99M6.38 12.99A5.25 5.25 0 0 1 3.01 9.62M3.01 6.38A5.25 5.25 0 0 1 6.38 3.01" />
  ),
  disc: <circle cx="8" cy="8" r="5" fill="currentColor" stroke="none" />,
  ring: <circle cx="8" cy="8" r="5.25" />,
  check: <path d="m3 8.5 3.2 3.2L13 4.8" />,
  cross: <path d="m4 4 8 8M12 4l-8 8" />,
  bars: <path d="M6 3.5v9M10 3.5v9" />,
  "dashed-ring": <circle cx="8" cy="8" r="5.25" strokeDasharray="2.2 2.2" />,
  triangle: <path d="M8 2.5 14 13H2Z" />,
  diamond: <path d="M8 2 14 8 8 14 2 8Z" />,
  dot: <circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />,
  bubble: (
    <path d="M3 4.5a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 13 4.5v4a1.5 1.5 0 0 1-1.5 1.5H8l-3 2.5V10h-.5A1.5 1.5 0 0 1 3 8.5Z" />
  ),
  "ring-dot": (
    <>
      <circle cx="8" cy="8" r="5.25" />
      <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
  slash: (
    <>
      <circle cx="8" cy="8" r="5.25" />
      <path d="m4.3 11.7 7.4-7.4" />
    </>
  ),
  square: <rect x="4" y="4" width="8" height="8" rx="1" />,
  dash: <path d="M4 8h8" />,
};

/**
 * An Agent's status as the vocabulary says it. An Agent owed a look is
 * unread where its status says nothing to look at: it is idle, or what it is
 * doing is not known (not read yet since DevHub started), which takes nothing
 * from the look it is owed. Any other status already says what to look at, so
 * being unread adds nothing to it.
 */
export function agentStatus(
  status: AgentStatus,
  unread?: AgentStatus | undefined,
): Status {
  switch (status) {
    case "working":
      return "working";
    case "background":
      return "background";
    case "waiting":
      return "asking";
    case "idle":
      return unread === undefined ? "idle" : "unread";
    case "error":
      return "failed";
    case "unknown":
      return unread === undefined ? "unknown" : "unread";
  }
}

/** Whether an Agent's mark is the unread one (`agentStatus`). */
export function unreadShows(
  status: AgentStatus,
  unread: AgentStatus | undefined,
): boolean {
  return agentStatus(status, unread) === "unread";
}

/** What a task stopped on a trouble it raised is called. */
export const TROUBLE_STOPPED_WORD = "困りごとで停止中";

/**
 * Whether a task is stopped on a trouble raised on it: an open blocking
 * report stands on it before the person (`whatStands`, its error state) — one
 * they said they know of is why it is 待機, no more. The one
 * fact the Orchestrator's node, the Sidebar's Agent row and the status
 * bar's count say it from.
 */
export function troubleStopped(
  task: Pick<TaskWire, "done" | "troubles"> | undefined,
): boolean {
  return (
    task !== undefined &&
    task.done === undefined &&
    whatStands([], task.troubles ?? []).troubles.some(
      (report) => report.blocking,
    )
  );
}

/** The open tasks a board holds that are stopped on a trouble. */
export function troubleStoppedTasks(
  board: Pick<OrchestratorBoardWire, "tasks">,
): readonly TaskWire[] {
  return board.tasks.filter(troubleStopped);
}

/**
 * A task's state in the plan, or a gate, as the vocabulary says it. One
 * stopped on a trouble raised on it (`troubleStopped`: an open blocking
 * report, its error state) has failed until the report is answered,
 * whatever the loop calls its waiting; its word is `TROUBLE_STOPPED_WORD`.
 */
export function taskStatus(
  state: TaskStateKind | "gate",
  troubleStopped = false,
): Status {
  if (troubleStopped && state !== "done" && state !== "gate") return "failed";
  switch (state) {
    case "processing":
      return "working";
    case "direct":
      return "direct";
    case "checking":
      return "checking";
    case "answer":
      return "asking";
    case "unread":
      return "unseen";
    case "waiting":
      return "held";
    case "neglected":
      return "neglected";
    case "done":
      return "done";
    case "gate":
      return "gate";
  }
}

/** The mark of a call's work, with its word. */
export function workMark(state: WorkState): SaidStatus {
  return { status: workStatus(state), word: WORK_STATE_WORDS[state] };
}

/** How a call's work is going, as the vocabulary says it. */
export function workStatus(state: WorkState): Status {
  switch (state) {
    case "running":
      return "working";
    case "succeeded":
      return "done";
    case "failed":
      return "failed";
    case "denied":
      return "denied";
    case "interrupted":
      return "interrupted";
    case "idle":
      return "idle";
    case "unknown":
      return "unknown";
  }
}

function Mark({
  status,
  was,
  turned,
  onGone,
}: {
  readonly status: Status;
  readonly was?: boolean;
  readonly turned?: boolean;
  readonly onGone?: () => void;
}) {
  const shape = STATUS_SHAPES[status];
  // What turns is this box and not an svg: Chromium cannot run a transform
  // animation of an svg on the compositor (docs/motion.md). The spinner is
  // the one spinner (`.mac-spinner`).
  return (
    <span
      className={[
        "mac-status-mark",
        ...(shape === "spinner" ? ["mac-spinner"] : []),
        ...(was === true ? ["mac-status-was"] : []),
      ].join(" ")}
      data-shape={shape}
      data-turned={turned === true ? "" : undefined}
      aria-hidden="true"
      onAnimationEnd={onGone}
    >
      {shape === "spinner" ? null : (
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          focusable="false"
        >
          {SHAPES[shape]}
        </svg>
      )}
    </span>
  );
}

/** A state's mark where its words are said beside it already: a tooltip's line. */
export function StatusPicture({ status }: { readonly status: Status }) {
  return (
    <span className="mac-status" data-status={status} aria-hidden="true">
      <Mark status={status} />
    </span>
  );
}

export interface StatusMarkProps {
  readonly status: Status;
  /**
   * The state's word, from what it is the state of. It is the mark's
   * accessible name and tooltip, and what is drawn beside it when `worded`.
   */
  readonly word: string;
  /** Why it is so: said with the word in its name and its tooltip, never drawn. */
  readonly why?: string | undefined;
  /** Draw the word beside the mark: where there is room for it. */
  readonly worded?: boolean;
}

/**
 * A state's mark and, where there is room, its word. A state that changes
 * turns in the mark's box: the old mark fades out over the new one fading
 * in; the check of done pops in (`macos.css`, `.mac-status`).
 */
export function StatusMark({ status, word, why, worded }: StatusMarkProps) {
  const shown = useRef(status);
  const [was, setWas] = useState<Status>();
  if (shown.current !== status) {
    const old = shown.current;
    shown.current = status;
    setWas(motionMs("--motion-fast") === 0 ? undefined : old);
  }
  const whole = why === undefined ? word : `${word}: ${why}`;
  return (
    <span
      className="mac-status"
      data-status={status}
      role="img"
      aria-label={whole}
      title={whole}
    >
      <span className="mac-status-marks">
        <Mark key={status} status={status} turned={was !== undefined} />
        {was === undefined ? null : (
          <Mark
            key={`was:${was}`}
            status={was}
            was
            onGone={() => {
              setWas(undefined);
            }}
          />
        )}
      </span>
      {worded === true ? (
        <span className="mac-status-word" aria-hidden="true">
          {word}
        </span>
      ) : null}
    </span>
  );
}
