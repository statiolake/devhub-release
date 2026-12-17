import {
  TROUBLE_STOPPED_WORD,
  troubleStoppedTasks,
} from "../components/StatusMark";
import { useRef, type RefObject } from "react";
import type { OrchestratorBoardWire } from "../../ipc/contract";
import {
  TASK_STATE_DISPLAY_WORDS,
  type TaskStateKind,
} from "../../model/taskState";
import { useStatusItems, type StatusItem } from "../statusBar/registry";
import { revealNode } from "./revealNode";

/**
 * The counts over the diagram, by who has the next move
 * (`docs/orchestrator.md`, "What the board shows"), said as short as they go:
 * `Needs answer 1  Member: ⟳ 2/2 of 4  Leader: ⟳ 1/3 of 5`. It is the page's
 * status bar (`shell/statusBar`): the count that calls the person, the
 * members and the leaders. The counts of waiting, unread, gates and
 * abandoned tasks are not shown.
 * A queue is what runs of its limit (the spinner turns while something
 * does), `of` what it holds in all, waiting included: the tasks holding a
 * run slot, of all 処理中 (a start given past the slots is 処理中 too); the
 * orchestrator's handlers and the deliveries waiting for one (not tasks;
 * with `fork_deliveries` off, the 確認中 tasks, and no limit). No task's
 * state says it waits in one: a task 処理中 held for a run slot carries
 * only its Queued mark beside its state (`TaskWire.queued`,
 * `docs/orchestrator.md`, "Concurrency: `run_background`"). Done tasks are
 * not on the board, so they are not counted.
 *
 * Each count is a button: it goes to the first node in that state
 * (`revealNode`: the keys on it, the diagram glides to it, it beats once)
 * and, pressed again, to the next one, round. A zero says so and goes
 * nowhere.
 */

type Shown = Exclude<TaskStateKind, "done">;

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
  readonly tone?: "call";
}

interface Group {
  readonly name: string;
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
  const checks = run?.checks;
  // With no forks' counts (`fork_deliveries` off): the 確認中 tasks, none
  // of them said to wait (`run_background` is invisible but here).
  const checking = checks?.running ?? of("checking").count;
  const pending = checks?.waiting ?? 0;
  // `2/2`: what runs of its limit. What the queue holds beside is the
  // second count, said in the tooltip (the design language, "Status bar":
  // 「メンバー a/b」, how many are queued in the tooltip).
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
      { ...waiting, key: `${waiting.state}-of` },
    ];
  };
  return [
    {
      name: "マスター",
      title: "あなた待ち: 回答するエスカレーション",
      counts: [{ ...answer, tone: answer.count > 0 ? "call" : undefined }],
    },
    {
      name: "メンバー",
      title: "タスクのエージェント: 実行中の数 / 上限",
      counts: queue(
        { ...processing, label: "実行中", count: slots },
        run?.limit,
        { ...processing, count: accepted },
      ),
    },
    {
      name: "リーダー",
      title: "Orchestrator: 実行中のリーダーのターン数 / 上限",
      counts: queue({ ...of("checking"), count: checking }, checks?.limit, {
        ...of("checking"),
        count: pending,
      }),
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
    const pane = graph.current;
    if (pane) revealNode(pane, next);
  };
  const items: StatusItem[] = [];
  for (const group of summaryGroups(board)) {
    const first = group.counts[0]!;
    const queued =
      first.short === undefined ? 0 : (group.counts[1]?.count ?? 0);
    const calls = first.tone === "call";
    items.push({
      id: `orchestrator.${first.state}`,
      side: "left",
      order: items.length,
      ...(first.spins === true
        ? {
            icon: <span className="mac-spinner" aria-hidden="true" />,
          }
        : calls
          ? { icon: <span className="mac-severity mac-severity-warning" /> }
          : {}),
      ...(calls ? { tone: "warning" as const } : {}),
      ...(first.short === undefined
        ? { text: first.label, count: first.count }
        : { text: `${group.name} ${first.short}` }),
      tooltip: `${group.title}${queued > 0 ? `。キュー待ち ${String(queued)} 件` : ""}${
        first.count === 0 ? "（なし）" : "。押すと次のノードに移動"
      }`,
      press: () => {
        jump(first.state);
      },
    });
  }
  // Tasks stopped on a trouble wait for the person as an escalation
  // does, and are in no state's count: said by an item of their own.
  const stopped = troubleStoppedTasks(board).length;
  if (stopped > 0)
    items.push({
      id: "orchestrator.trouble-stopped",
      side: "left",
      order: items.length,
      icon: <span className="mac-severity mac-severity-error" />,
      tone: "error",
      text: TROUBLE_STOPPED_WORD,
      count: stopped,
      tooltip: `${TROUBLE_STOPPED_WORD}のタスク ${String(stopped)} 件。困りごとに回答すると再開します。`,
    });
  useStatusItems("orchestrator-counts", items);
  return null;
}
