import { Fragment, useRef, type RefObject } from "react";
import type { OrchestratorBoardWire } from "../../ipc/contract";
import {
  TASK_STATE_DISPLAY_WORDS,
  type TaskStateKind,
} from "../../model/taskState";

/**
 * The counts over the diagram, by who has the next move
 * (`docs/orchestrator.md`, "What the board shows"), said as short as they go:
 * `Needs answer 1  Member: ⟳ 2/2 of 4  Leader: ⟳ 1/3 of 5  Waiting 4`.
 * A queue is what runs of its limit (the spinner turns while something
 * does), `of` what it holds in all, waiting included: the tasks holding a
 * run slot, of all 処理中 (a start given past the slots is 処理中 too); the
 * orchestrator's handlers and the deliveries waiting for one (not tasks;
 * with `fork_deliveries` off, the 確認中 tasks, and no limit). These two
 * global counts are the only place the queues show: no task's state says
 * it waits in one (`docs/orchestrator.md`, "Concurrency: `run_background`"). 放置 shows only when there is one: it lasts
 * a moment at most, longer is a DevHub bug. Done tasks are not on the
 * board, so they are not counted.
 *
 * Each count is a button: it puts the keys on the first node in that state
 * and, pressed again, on the next one, round. A zero says so and goes
 * nowhere.
 */

type Shown = Exclude<TaskStateKind, "done"> | "gate";

interface Count {
  readonly state: Shown;
  /** Its key among the counts, when two count one state (a queue's `of`). */
  readonly key?: string;
  readonly label: string;
  readonly count: number;
  /** `1/5`: the running against the limit. */
  readonly text?: string;
  /** What is drawn instead of the label and number: a queue's short form. */
  readonly short?: string;
  /** Something of it runs now: a spinner before it. */
  readonly spins?: boolean;
  readonly tone?: "call" | "warning";
}

interface Group {
  readonly name: string;
  /** Written before its counts, where they do not say it themselves. */
  readonly who?: string;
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
  const processing = of("processing");
  const slots = run?.running.length ?? processing.count;
  const accepted = run?.accepted?.length ?? 0;
  const answer = of("answer");
  const neglected = of("neglected");
  const unread = of("unread");
  const checks = run?.checks;
  // With no forks' counts (`fork_deliveries` off): the 確認中 tasks, none
  // of them said to wait (`run_background` is invisible but here).
  const checking = checks?.running ?? of("checking").count;
  const pending = checks?.waiting ?? 0;
  // `2/2` then `of 4`: what runs of its limit, and all the queue holds.
  const queue = (
    run: Omit<Count, "text" | "short" | "spins">,
    limit: number | undefined,
    waiting: Omit<Count, "text" | "short" | "spins">,
  ): readonly Count[] => {
    const text =
      limit === undefined
        ? String(run.count)
        : `${String(run.count)}/${String(limit)}`;
    return [
      { ...run, text, short: text, spins: run.count > 0 },
      {
        ...waiting,
        key: `${waiting.state}-of`,
        short: `of ${String(run.count + waiting.count)}`,
      },
    ];
  };
  return [
    {
      name: "Master",
      title: "Waiting on you: escalations to answer",
      counts: [{ ...answer, tone: answer.count > 0 ? "call" : undefined }],
    },
    {
      name: "Member",
      who: "Member:",
      title: "The task agents: running of the limit, of all running and queued",
      counts: queue(
        { ...processing, label: "Running", count: slots },
        run?.limit,
        { ...processing, count: accepted },
      ),
    },
    {
      name: "Leader",
      who: "Leader:",
      title:
        "The orchestrator: leader turns running of the limit, of all running and waiting",
      counts: queue({ ...of("checking"), count: checking }, checks?.limit, {
        ...of("checking"),
        count: pending,
      }),
    },
    {
      name: "Waiting",
      title:
        "Held by a gate, a predecessor or their cards; or their cards not read yet",
      counts: [
        of("waiting"),
        ...(unread.count > 0 ? [unread] : []),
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
          key={group.name}
          className="orchestrator-summary-group"
          role="group"
          aria-label={group.name}
          title={group.title}
        >
          {group.who === undefined ? null : (
            <span className="orchestrator-summary-who">{group.who}</span>
          )}
          {group.counts.map((one, at) => (
            <Fragment key={one.key ?? one.state}>
              {at > 0 || group.who !== undefined ? " " : null}
              <button
                type="button"
                className="orchestrator-summary-count"
                data-state={one.state}
                data-tone={one.tone}
                data-zero={one.count === 0 || undefined}
                aria-disabled={one.count === 0 || undefined}
                aria-label={`${one.label} ${one.text ?? String(one.count)}`}
                title={
                  one.count === 0
                    ? `Nothing is ${one.label.toLowerCase()}`
                    : `Go to the next node: ${one.label}`
                }
                onClick={() => {
                  jump(one.state);
                }}
              >
                {one.spins === true ? (
                  <>
                    <span
                      className="orchestrator-summary-spinner"
                      aria-hidden="true"
                    />{" "}
                  </>
                ) : null}
                {one.short === undefined ? (
                  <>
                    <span className="orchestrator-summary-label">
                      {one.label}
                    </span>{" "}
                  </>
                ) : null}
                <span className="orchestrator-summary-number">
                  {one.short ?? one.text ?? String(one.count)}
                </span>
              </button>
            </Fragment>
          ))}
        </div>
      ))}
    </div>
  );
}
