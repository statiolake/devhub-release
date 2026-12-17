/**
 * Status (`docs/design-language.md`, "Status, flag, place chip, item
 * link"): one vocabulary for every state DevHub shows (a Sidebar row, a
 * tab, a task in the plan, an Agent named as a value, a tool's row). A 12
 * mark in a 16 box with a shape no other state has and a colour, and its
 * word beside it where there is room. No state is told by colour alone.
 *
 * Its word is its accessible name and its tooltip. A surface that shows
 * the mark alone (the Sidebar, the tab strip) leaves `worded` out.
 *
 * What an Agent, a task and a call's work each call their states is theirs
 * (`AgentStatus`, `TaskStateKind`, `WorkState`); `agentStatus`, `taskStatus`
 * and `workStatus` say which state of the vocabulary each is, so the same
 * state is the same mark wherever it is drawn.
 */

import { useRef, useState, type ReactNode } from "react";
import type { AgentStatus } from "../../ipc/appShell";
import type { OrchestratorBoardWire, TaskWire } from "../../ipc/contract";
import type { WorkState } from "../../model/conversation";
import { DIRECT_TALK_STATE } from "../../model/directTalk";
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

/** Each state's shape, by name, and its word. */
export const STATUSES: Readonly<
  Record<Status, { readonly shape: string; readonly word: string }>
> = {
  working: { shape: "spinner", word: "処理中" },
  // Its turn is over and something it started still goes: the ring in
  // four arcs, turning at a walk.
  background: { shape: "arcs", word: "バックグラウンド" },
  asking: { shape: "disc", word: "応答待ち" },
  idle: { shape: "ring", word: "待機" },
  done: { shape: "check", word: "完了" },
  failed: { shape: "cross", word: "失敗" },
  held: { shape: "bars", word: "保留" },
  unseen: { shape: "dashed-ring", word: "未読込" },
  neglected: { shape: "triangle", word: "放置" },
  gate: { shape: "diamond", word: "ゲート" },
  unread: { shape: "dot", word: "未読" },
  direct: { shape: "bubble", word: DIRECT_TALK_STATE },
  checking: { shape: "ring-dot", word: "確認中" },
  denied: { shape: "slash", word: "拒否" },
  interrupted: { shape: "square", word: "中断" },
  unknown: { shape: "dash", word: "不明" },
};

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
 * An Agent's status as the vocabulary says it. An idle Agent that went
 * idle while nobody watched is unread; any other status already says what
 * to look at, so being unread adds nothing to it.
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
      return "unknown";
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
 * report stands on it (`TaskWire.troubles`, its error state). The one
 * fact the Orchestrator's node, the Sidebar's Agent row and the status
 * bar's count say it from.
 */
export function troubleStopped(
  task: Pick<TaskWire, "done" | "troubles"> | undefined,
): boolean {
  return (
    task !== undefined &&
    task.done === undefined &&
    (task.troubles ?? []).some((report) => report.blocking)
  );
}

/** The open tasks a board holds that are stopped on a trouble. */
export function troubleStoppedTasks(
  board: Pick<OrchestratorBoardWire, "answer" | "inProgress" | "waiting">,
): readonly TaskWire[] {
  return [...board.answer, ...board.inProgress, ...board.waiting].filter(
    troubleStopped,
  );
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
  const shape = STATUSES[status].shape;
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

export interface StatusMarkProps {
  readonly status: Status;
  /**
   * The state's word where the surface has a more exact one than the
   * vocabulary's (`待機 (オフ)`, `エラー`). It is the mark's accessible
   * name and tooltip, and what is drawn beside it when `worded`.
   */
  readonly word?: string;
  /** Draw the word beside the mark: where there is room for it. */
  readonly worded?: boolean;
}

/**
 * A state's mark and, where there is room, its word. A state that changes
 * turns in the mark's box: the old mark fades out over the new one fading
 * in; the check of done pops in (`macos.css`, `.mac-status`).
 */
export function StatusMark({ status, word, worded }: StatusMarkProps) {
  const shown = useRef(status);
  const [was, setWas] = useState<Status>();
  if (shown.current !== status) {
    const old = shown.current;
    shown.current = status;
    setWas(motionMs("--motion-fast") === 0 ? undefined : old);
  }
  const said = word ?? STATUSES[status].word;
  return (
    <span
      className="mac-status"
      data-status={status}
      role="img"
      aria-label={said}
      title={said}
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
          {said}
        </span>
      ) : null}
    </span>
  );
}
