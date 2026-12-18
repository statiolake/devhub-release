/**
 * Where the Orchestrator screen's left pane was, for the next time it is
 * shown: the tab, the task open over the questions or the diagram, how far
 * it was scrolled, and the answers being written.
 *
 * The left pane unmounts whenever the Orchestrator row is not selected
 * (`AgentsApp`), but this page lives for the session, so a module is enough:
 * coming back — Back (prefix+h), the Sidebar's row, `focus orchestrator` —
 * mounts the pane again, and it reads this. Nothing goes to disk; a restart
 * starts on the board. Only the tab is also kept in `sessionStorage`, so it
 * survives a reload of the page as it did before.
 *
 * A task open here is a place of its own in Back and
 * Forward (`orchestratorHistory.ts`, `docs/window-and-pages.md`): the model
 * keeps which one each entry showed, and this memory is what the pane draws
 * from when no snapshot says otherwise.
 */

import type {
  EscalationWire,
  OrchestratorBoardWire,
  TaskWire,
} from "../../ipc/contract";
import type { ImageRef } from "../../model/conversation";

/** The reading view's scroll, and how many questions it had then. */
export interface ThreadScroll {
  readonly top: number;
  readonly entries: number;
}

/**
 * An unsent answer: the question as it was when the person wrote to it,
 * and their words. It is what a task's composer is about while it lasts
 * (`answerSubject`), whatever the board says of the question since — held
 * behind something stronger, withdrawn, answered elsewhere. It ends only
 * when it is sent or the person discards it (statiolake/project-items#110),
 * or when its task leaves the board, which is said (`releaseOrchestratorMemory`).
 */
export interface AnswerDraft {
  readonly question: EscalationWire;
  /** The words; "" while only pictures are attached (`pictures`). */
  readonly text: string;
  /**
   * Put aside by the person while the question is held (「あとで続ける」):
   * kept, but not what the composer is about until it stands again.
   */
  readonly parked: boolean;
}

export interface OrchestratorMemory {
  /** The task whose full page is open over the diagram, and whether it was done then. */
  task: { readonly id: number; readonly done: boolean } | undefined;
  /** Per `task:<id>`. */
  readonly scroll: Map<string, ThreadScroll>;
  /** The unsent answer, per escalation (one question each). */
  readonly drafts: Map<number, AnswerDraft>;
  /** The unsent instruction, per task (its popover's composer). */
  readonly instructions: Map<number, string>;
  /**
   * The tasks whose popover sent an instruction, until the person writes
   * the next: the composer says it went, though the popover's foot was drawn
   * anew (a question withdrawn by it, the node's state changed).
   */
  readonly instructed: Set<number>;
  /**
   * The pictures attached to an unsent answer (`answer <id>`) or
   * instruction (`instruct <task>`): the page's own, kept only here.
   */
  readonly pictures: Map<string, readonly ImageRef[]>;
}

function fresh(): OrchestratorMemory {
  return {
    task: undefined,
    scroll: new Map(),
    drafts: new Map(),
    instructions: new Map(),
    instructed: new Set(),
    pictures: new Map(),
  };
}

export const memory: OrchestratorMemory = fresh();

/** For tests: as a fresh page has it. */
export function forgetOrchestratorMemory(): void {
  Object.assign(memory, fresh());
}

/**
 * What a finished task left here, let go: everything kept per task (its
 * scroll, its unsent instruction and its pictures, its "sent") is kept only
 * while the board still shows that task. A done task holds nothing
 * (docs/orchestrator.md, "Completion"). The task whose page is open
 * (`memory.task`) is one entry and stays: its page says it is done. A
 * board main has not published yet (revision 0: the page's first, or no
 * orchestrator) says nothing of what is open, and lets nothing go.
 *
 * An unsent answer is the person's: it goes with its task, never with its
 * question leaving the board (held behind something stronger, it is not on
 * the wire; it comes back). What it is about is said in its composer
 * (`answerSubject`). The answers let go here are returned, for the board to
 * say: the person's words are never dropped silently.
 */
export function releaseOrchestratorMemory(
  board: Pick<
    OrchestratorBoardWire,
    "revision" | "answer" | "inProgress" | "waiting"
  >,
): readonly AnswerDraft[] {
  if (board.revision === 0) return [];
  const tasks = [...board.answer, ...board.inProgress, ...board.waiting];
  const taskIds = new Set(tasks.map((one) => one.id));
  for (const key of [...memory.scroll.keys()])
    if (!taskIds.has(Number(key.slice("task:".length))))
      memory.scroll.delete(key);
  for (const id of [...memory.instructions.keys()])
    if (!taskIds.has(id)) memory.instructions.delete(id);
  for (const id of [...memory.instructed])
    if (!taskIds.has(id)) memory.instructed.delete(id);
  const dropped: AnswerDraft[] = [];
  for (const [id, draft] of [...memory.drafts])
    if (!taskIds.has(draft.question.taskId)) {
      memory.drafts.delete(id);
      dropped.push(draft);
    }
  for (const key of [...memory.pictures.keys()]) {
    const [kind, id] = key.split(" ");
    const kept =
      kind === "instruct"
        ? taskIds.has(Number(id))
        : memory.drafts.has(Number(id));
    if (!kept) memory.pictures.delete(key);
  }
  return dropped;
}

/** Why the question an unsent answer is about cannot take it now. */
export type AnswerGone = "held" | "answered" | "withdrawn";

/** What a task's composer answers, and whether it can be sent now. */
export interface AnswerSubject {
  /** The question: as the board has it, else as it was written to. */
  readonly question: EscalationWire;
  /** Undefined: it stands open on the board, and the answer goes. */
  readonly gone?: AnswerGone;
}

/**
 * The question a task's composer answers (`QuestionDetails`, `TaskView`):
 * the one the person has an unsent answer to (not put aside), whatever
 * stands on the task now; else what stands (`standing`). Only the person
 * moves it off a question they are writing to — sending, or discarding
 * or putting aside their words; an update of the board changes how the
 * question stands, never which one is drawn
 * (statiolake/project-items#110). Read at each drawing from `memory`, the
 * one place the unsent answers live.
 */
export function answerSubject(
  task: TaskWire,
  standing: EscalationWire | undefined,
): AnswerSubject | undefined {
  const drafts = [...memory.drafts.values()].filter(
    (one) => one.question.taskId === task.id && !one.parked,
  );
  const drafted =
    drafts.find((one) => one.question.id === standing?.id) ?? drafts[0];
  if (drafted === undefined)
    return standing === undefined ? undefined : { question: standing };
  if (drafted.question.id === standing?.id) return { question: standing };
  // Not what stands: closed since (the board keeps a closed question), or
  // held (a held one is not on the board until it stands again).
  const now = task.escalations.find((one) => one.id === drafted.question.id);
  return now === undefined
    ? { question: drafted.question, gone: "held" }
    : {
        question: now,
        gone:
          now.state === "answered" || now.state === "withdrawn"
            ? now.state
            : "held",
      };
}
