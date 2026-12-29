import { SeverityMark } from "../components/SeverityMark";
import {
  TROUBLE_STOPPED_WORD,
  troubleStoppedTasks,
} from "../components/StatusMark";
import { useRef, type RefObject } from "react";
import {
  QUEUED_WORDS,
  byState,
  TASK_STATE_DISPLAY_WORDS,
  type TaskStateKind,
} from "../../model/taskState";
import { useStatusItems, type StatusItem } from "../statusBar/registry";
import { revealNode } from "./revealNode";
import type { PlannedBoard } from "./planGraph";
import { RUNG_WORDS } from "../../model/row.js";
import { ringPlace } from "../../model/ringPlace.js";

/**
 * The counts over the diagram, by who has the next move
 * (`docs/orchestrator.md`, "What the board shows"), said as short as they go:
 * `回答待ち 1  ⟳ メンバー 2/2  ⟳ リーダー 1/3`. It is the page's status bar
 * (`shell/statusBar`): the count that calls the person, the members and the
 * leaders. The counts of waiting, unread, gates and abandoned tasks are not
 * shown.
 * A queue is what runs of its limit (the spinner turns while something
 * does): the tasks holding a run slot; the orchestrator's handlers (not
 * tasks; with `fork_deliveries` off, the 確認中 tasks, and no limit). How
 * many wait for one is in its tooltip. No task's state says it waits in one:
 * a task 処理中 held for a run slot carries only its Queued mark beside its
 * state (`TaskWire.queued`, `docs/orchestrator.md`, "Concurrency:
 * `run_background`"). Done tasks are not on the board, so they are not
 * counted.
 *
 * Each count is a button: it goes to the first node in that state
 * (`revealNode`: the keys on it, the diagram glides to it, it beats once)
 * and, pressed again, to the next one, round. A zero says so and goes
 * nowhere.
 */

interface Count {
  /** The nodes it goes to. */
  readonly state: TaskStateKind;
  readonly count: number;
  readonly text: string;
  readonly title: string;
  /** It calls the person: its number is a badge of its own. */
  readonly calls?: true;
  /** Of a queue: how many wait beside what runs, said in the tooltip. */
  readonly queued?: number;
}

export function summaryCounts(board: PlannedBoard): readonly Count[] {
  const tally = new Map(
    byState(board.tasks).map((one) => [one.state, one.tasks.length]),
  );
  const of = (state: TaskStateKind): number => tally.get(state) ?? 0;
  const { run } = board.plan;
  const checks = run?.checks;
  // `2/2`: what runs of its limit.
  const queue = (
    name: string,
    state: TaskStateKind,
    count: number,
    limit: number | undefined,
  ) => ({
    state,
    count,
    text: `${name} ${String(count)}${limit === undefined ? "" : `/${String(limit)}`}`,
  });
  return [
    {
      state: "answer",
      count: of("answer"),
      text: TASK_STATE_DISPLAY_WORDS.answer,
      title: "あなた待ち: 回答するエスカレーション",
      calls: true,
    },
    {
      ...queue(
        RUNG_WORDS.member,
        "processing",
        run?.running.length ?? of("processing"),
        run?.limit,
      ),
      title: "タスクのエージェント: 実行中の数 / 上限",
      queued: run?.accepted?.length ?? 0,
    },
    {
      // With no forks' counts (`fork_deliveries` off): the 確認中 tasks,
      // none of them said to wait (`run_background` is invisible but here).
      ...queue(
        RUNG_WORDS.leader,
        "checking",
        checks?.running ?? of("checking"),
        checks?.limit,
      ),
      title: "Orchestrator: 実行中のリーダーのターン数 / 上限",
      queued: checks?.waiting ?? 0,
    },
  ];
}

export function GraphSummary({
  board,
  graph,
}: {
  readonly board: PlannedBoard;
  readonly graph: RefObject<HTMLElement | null>;
}) {
  // The node a count last put the keys on, so the next press goes on.
  const last = useRef(new Map<TaskStateKind, string>());
  const jump = (state: TaskStateKind) => {
    const nodes = [
      ...(graph.current?.querySelectorAll<HTMLElement>(
        `.orchestrator-node[data-state="${state}"]`,
      ) ?? []),
    ];
    if (nodes.length === 0) return;
    const at = nodes.findIndex(
      (one) => one.dataset["ref"] === last.current.get(state),
    );
    const next = nodes[ringPlace(at + 1, nodes.length)]!;
    last.current.set(state, next.dataset["ref"] ?? "");
    const pane = graph.current;
    if (pane) revealNode(pane, next);
  };
  const items: StatusItem[] = [];
  for (const one of summaryCounts(board)) {
    const { state, count, text, title, queued = 0 } = one;
    const badged = one.calls === true;
    const calls = badged && count > 0;
    items.push({
      id: `orchestrator.${state}`,
      side: "left",
      order: items.length,
      ...(calls
        ? {
            icon: <SeverityMark level="warning" />,
            tone: "warning" as const,
          }
        : !badged && count > 0
          ? { icon: <span className="mac-spinner" aria-hidden="true" /> }
          : {}),
      text,
      ...(badged ? { count } : {}),
      tooltip: `${title}${queued > 0 ? `。${QUEUED_WORDS} ${String(queued)} 件` : ""}${
        count === 0 ? "。いまはなし" : "。押すと次のノードに移動"
      }`,
      press: () => {
        jump(state);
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
      icon: <SeverityMark level="error" />,
      tone: "error",
      text: TROUBLE_STOPPED_WORD,
      count: stopped,
      tooltip: `${TROUBLE_STOPPED_WORD}のタスク ${String(stopped)} 件。困りごとに回答すると再開します。`,
    });
  useStatusItems("orchestrator-counts", items);
  return null;
}
