import { useRef, type RefObject } from "react";
import type { OrchestratorBoardWire } from "../../ipc/contract";
import {
  TASK_STATE_DISPLAY_WORDS,
  type TaskStateKind,
} from "../../model/taskState";

/**
 * The counts over the diagram, by who has the next move
 * (`docs/orchestrator.md`, "Task states"): the master's (回答待ち), the
 * members' (the task agents: 処理中 of the limit, 処理待ち), the leader's
 * (the orchestrator's handlers: 確認中, 確認待ち), and what waits on
 * something else (待機, the open gates). 放置 shows only when there is
 * one: it lasts a moment at most, longer is a DevHub bug. Done tasks are
 * not on the board, so they are not counted.
 *
 * Each count is a button: it puts the keys on the first node in that state
 * and, pressed again, on the next one, round. A zero says so and goes
 * nowhere.
 */

type Shown = Exclude<TaskStateKind, "done"> | "gate";

interface Count {
  readonly state: Shown;
  readonly label: string;
  readonly count: number;
  /** `1/5`: the running against the limit. */
  readonly text?: string;
  readonly tone?: "call" | "warning";
}

interface Group {
  readonly who: string;
  readonly title: string;
  readonly counts: readonly Count[];
}

export function summaryGroups(
  board: Pick<
    OrchestratorBoardWire,
    "answer" | "inProgress" | "waiting" | "plan"
  >,
): readonly Group[] {
  const tally = new Map<string, number>();
  for (const task of [...board.answer, ...board.inProgress, ...board.waiting]) {
    const kind = task.plan.place?.kind;
    if (kind === undefined) continue;
    tally.set(kind, (tally.get(kind) ?? 0) + 1);
  }
  const of = (state: Exclude<TaskStateKind, "done">): Count => ({
    state,
    label: TASK_STATE_DISPLAY_WORDS[state],
    count: tally.get(state) ?? 0,
  });
  const run = board.plan.run;
  const running = of("processing");
  const answer = of("answer");
  const neglected = of("neglected");
  return [
    {
      who: "マスター",
      title: "Waiting on you: escalations to answer",
      counts: [{ ...answer, tone: answer.count > 0 ? "call" : undefined }],
    },
    {
      who: "メンバー",
      title: "The task agents: running against the limit, and starts queued",
      counts: [
        {
          ...running,
          label: "Running",
          ...(run === undefined
            ? {}
            : { text: `${String(running.count)}/${String(run.limit)}` }),
        },
        of("queued"),
      ],
    },
    {
      who: "リーダー",
      title:
        "The orchestrator: deliveries being checked, and those waiting in the event queue",
      counts: [of("checking"), of("pending")],
    },
    {
      who: "待機",
      title: "Held by a gate, a predecessor or their cards",
      counts: [
        of("waiting"),
        { state: "gate", label: "Gates", count: board.plan.gates.length },
        ...(neglected.count > 0
          ? [{ ...neglected, tone: "warning" as const }]
          : []),
      ],
    },
  ];
}

export function GraphSummary({
  board,
  graph,
}: {
  readonly board: Pick<
    OrchestratorBoardWire,
    "answer" | "inProgress" | "waiting" | "plan"
  >;
  readonly graph: RefObject<HTMLElement | null>;
}) {
  // The node a count last put the keys on, so the next press goes on.
  const last = useRef(new Map<Shown, string>());
  const jump = (state: Shown) => {
    const nodes = [
      ...(graph.current?.querySelectorAll<HTMLElement>(
        `.orchestrator-node[data-state="${state}"]`,
      ) ?? []),
    ];
    if (nodes.length === 0) return;
    const at = nodes.findIndex(
      (one) => one.dataset["ref"] === last.current.get(state),
    );
    const next = nodes[(at + 1) % nodes.length]!;
    last.current.set(state, next.dataset["ref"] ?? "");
    next.focus();
    next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // The bar is sticky over the pane's top: a node brought in at the top
    // would lie under it, so it is brought down past the bar.
    const pane = graph.current;
    const bar = pane?.querySelector<HTMLElement>(
      ":scope > .orchestrator-summary",
    );
    if (pane && bar) {
      const covered =
        bar.getBoundingClientRect().bottom - next.getBoundingClientRect().top;
      if (covered > 0) pane.scrollTop -= covered + 8;
    }
  };
  return (
    <div
      className="orchestrator-summary"
      data-run=""
      role="group"
      aria-label="Counts"
    >
      {summaryGroups(board).map((group) => (
        <div
          key={group.who}
          className="orchestrator-summary-group"
          role="group"
          aria-label={group.who}
          title={group.title}
        >
          <span className="orchestrator-summary-who">{group.who}</span>
          {group.counts.map((one) => (
            <button
              key={one.state}
              type="button"
              className="orchestrator-summary-count"
              data-state={one.state}
              data-tone={one.tone}
              data-zero={one.count === 0 || undefined}
              aria-disabled={one.count === 0 || undefined}
              aria-label={`${one.label} ${one.text ?? String(one.count)}`}
              title={
                one.count === 0
                  ? `No task is ${one.label.toLowerCase()}`
                  : `Go to the next node: ${one.label}`
              }
              onClick={() => {
                jump(one.state);
              }}
            >
              <span className="orchestrator-summary-label">{one.label}</span>
              <span className="orchestrator-summary-number">
                {one.text ?? String(one.count)}
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
