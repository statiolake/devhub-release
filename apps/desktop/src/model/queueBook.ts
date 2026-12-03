/**
 * The queue book: DevHub's one record of where every open task is, read
 * off one moment (`docs/orchestrator.md`, "The queue book"). Every state
 * (`taskStateOf`), every count (the slots n/m, the starts given past them,
 * the deliveries waiting, 放置),
 * the run queue, the slots and what is scheduled are derived here, from
 * the same facts, by one function (`queueBookOf`). Nothing else counts:
 * the header, `task plan`, `orchestrator status`, the invariant, the
 * admission of a start (`admit`) and the overrun report all read the book,
 * so they cannot disagree.
 *
 * - **A slot is held by exactly the tasks with an agent at work or a start
 *   admitted** (`reserved`: its agent not at work yet), whatever else
 *   holds (an open question too). A task cannot run without being counted.
 * - **The queue is transparent** (`docs/orchestrator.md`): a start given
 *   and waiting for a slot (`queuedStart`) is 処理中 like an admitted one —
 *   the state never says a task is in a queue — but holds no slot (it
 *   could never start if it did). `running` (the slots) is a subset of
 *   `processing`; the rest are tasks whose start is in `startQueue`.
 * - **Every start goes through `admit`** (`admitOf`): the one decision
 *   whether a task may set an agent to work now. A task already holding a
 *   slot always may; any other needs a free slot and its turn (a pinned
 *   task: past the slots, and it counts).
 * - **The check queue** is the event queue (`eventOrder`, `handling`:
 *   確認中 either way); **the start queue** is the starts given past the
 *   slots (`queuedStart`, in the plan order, the order they launch in). A
 *   task in neither, runnable and nothing at work, is 放置.
 *
 * Pure.
 */

import type { CardsState } from "./cardTree.js";
import { cardsHold, taskStateOf, type TaskState } from "./taskState.js";

/** One open (or done) task's facts at this moment. */
export interface BookTask {
  readonly id: number;
  readonly done: boolean;
  readonly pinned: boolean;
  /** An escalation of it is open. */
  readonly answer: boolean;
  /** A gate or a predecessor before it is not satisfied. */
  readonly waiting: boolean;
  /** A start of it is held for a slot (`Task.queuedStart`). */
  readonly queuedStart: boolean;
  /** An agent of it at work (working or background, not stopping, not upkeep). */
  readonly atWork: boolean;
  /** A start admitted for it, its agent not at work yet: holds its slot. */
  readonly reserved: boolean;
  /** An agent of it is open (live), at work or not. */
  readonly liveAgent: boolean;
  /** A handler is on a delivery about it now (確認中). */
  readonly handling: boolean;
  /** A handler made it and is still at it (`TaskStateFacts.made`). */
  readonly made?: boolean;
  /** Its first delivery's place in the event queue (1: next). */
  readonly eventOrder?: number;
  /** Its standing from its cards (`cardsStateOf`): blocked or held waits. */
  readonly cards?: CardsState;
}

export interface QueueBookInput {
  /** Every task, in the plan order (the open ones first as ranked). */
  readonly tasks: readonly BookTask[];
  /** The slot limit now (`max_running`, lowered in saving and off). */
  readonly limit: number;
}

export interface QueueBook {
  /** Every task's state, by the one function. */
  readonly states: ReadonlyMap<number, TaskState>;
  /** Holding a slot (an agent at work, a start admitted), in the plan order. */
  readonly running: readonly number[];
  /** 処理中: an agent at work, a start admitted, or a start given past the slots. */
  readonly processing: readonly number[];
  /** Runnable (no question, no gate), an agent open, none at work. */
  readonly idle: readonly number[];
  /** Runnable with no agent open and no slot: the run queue, in order. */
  readonly queue: readonly number[];
  readonly limit: number;
  /** Free slots now (never below 0). */
  readonly free: number;
  /** Due a slot: every pinned task queued, then the head of the rest. */
  readonly scheduled: ReadonlySet<number>;
  /** Every open task in the plan order. */
  readonly order: readonly number[];
  /** The starts given past the slots, in the order they launch (the plan order). */
  readonly startQueue: readonly number[];
  /** A delivery about each waits for a handler, in their place in the event queue. */
  readonly pending: readonly number[];
  readonly checking: readonly number[];
  readonly answer: readonly number[];
  readonly waiting: readonly number[];
  readonly neglected: readonly number[];
  /** More holding a slot than the limit. */
  readonly over: boolean;
}

export function queueBookOf(input: QueueBookInput): QueueBook {
  const open = input.tasks.filter((one) => !one.done);
  const holdsSlot = (one: BookTask) => one.atWork || one.reserved;
  const startQueue = open.filter((one) => one.queuedStart).map((one) => one.id);
  const states = new Map<number, TaskState>();
  for (const one of input.tasks)
    states.set(
      one.id,
      taskStateOf({
        done: one.done,
        atWork: holdsSlot(one),
        ...(one.queuedStart ? { startGiven: true } : {}),
        handling: one.handling,
        ...(one.eventOrder === undefined ? {} : { delivery: true }),
        ...(one.made === true ? { made: true } : {}),
        answer: one.answer,
        waiting: one.waiting,
        ...(one.cards === undefined ? {} : { cards: one.cards }),
      }),
    );
  const kind = (id: number) => states.get(id)?.kind;
  const ids = (k: TaskState["kind"]) =>
    open.filter((one) => kind(one.id) === k).map((one) => one.id);
  const running = open.filter(holdsSlot).map((one) => one.id);
  const runnable = open.filter(
    (one) =>
      !one.answer && !one.waiting && !cardsHold(one.cards) && !holdsSlot(one),
  );
  const idle = runnable.filter((one) => one.liveAgent).map((one) => one.id);
  const queue = runnable.filter((one) => !one.liveAgent).map((one) => one.id);
  const pinned = new Set(open.filter((one) => one.pinned).map((one) => one.id));
  const free = Math.max(
    0,
    input.limit - running.length - queue.filter((id) => pinned.has(id)).length,
  );
  const pending = open
    .filter((one) => one.eventOrder !== undefined && !one.handling)
    .sort((a, b) => (a.eventOrder ?? 0) - (b.eventOrder ?? 0))
    .map((one) => one.id);
  return {
    states,
    running,
    processing: ids("processing"),
    idle,
    queue,
    limit: input.limit,
    free: Math.max(0, input.limit - running.length),
    scheduled: new Set([
      ...queue.filter((id) => pinned.has(id)),
      ...queue.filter((id) => !pinned.has(id)).slice(0, free),
    ]),
    order: open.map((one) => one.id),
    startQueue,
    pending,
    checking: ids("checking"),
    answer: ids("answer"),
    waiting: ids("waiting"),
    neglected: ids("neglected"),
    over: running.length > input.limit,
  };
}

/**
 * The one admission (`OrchestratorService.admit`): may task `id` set an
 * agent to work now? The same decision whether the start was just typed or
 * was given earlier and waits in the start queue (`#startQueued`): the
 * queue only delays *when* (`docs/orchestrator.md`, "The queue is
 * transparent"). It reads the slots and the turn only — never an open
 * escalation, the mode or the plan, which are decided where the start is
 * typed, once. Already holding a slot: yes, it takes no new
 * one. Pinned: yes, past the slots (it counts). Otherwise only with a slot
 * free and its turn: no runnable task ahead of it in the run queue is due
 * first (a task outside the run queue — idle, or waiting for an answer —
 * has no turn to wait for, only the slot).
 */
export function admitOf(
  book: QueueBook,
  id: number,
  pinned: boolean,
): { readonly ok: boolean; readonly why: string } {
  const words = `実行枠 ${String(book.running.length)}/${String(book.limit)}`;
  if (book.running.includes(id))
    return { ok: true, why: `already holds a slot (${words})` };
  if (pinned) return { ok: true, why: `pinned: past the slots (${words})` };
  if (book.free <= 0) return { ok: false, why: `no slot free (${words})` };
  const at = book.queue.indexOf(id);
  if (at >= 0 && !book.scheduled.has(id)) {
    // Name who holds the turn: a turn held by a task nobody starts is
    // otherwise invisible (the free slots show, and nothing runs).
    const ahead = [...book.scheduled].filter((one) => one !== id);
    return {
      ok: false,
      why: `not its turn in the run queue: the free slots are ${ahead.length === 0 ? "held" : `for ${ahead.map((one) => `%${String(one)}`).join(", ")}`} (${words})`,
    };
  }
  return { ok: true, why: `a slot is free (${words})` };
}
