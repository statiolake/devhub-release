/**
 * Where the Orchestrator's board was, for the next time it is shown. The words
 * are in the page's book of drafts (`draftBook.ts`).
 *
 * The pane unmounts whenever the Orchestrator row is not selected, but the page
 * lives for the session, so a module is enough. After a restart only the words
 * the person has not sent are there again, which main keeps (`boardDrafts.ts`).
 */

import { boardPublished } from "../../ipc/boardReading";
import type { TaskId, EscalationId, TroubleId } from "../../model/ids";
import type {
  EscalationWire,
  OrchestratorBoardWire,
  TaskWire,
} from "../../ipc/orchestratorBoard";
import {
  isBoardDraft,
  type BoardDraft,
  type DraftPicture,
} from "../../model/draft";
import {
  draftsHere,
  forgetDraft,
  forgetDrafts,
  picturesAttached,
  wordsWritten,
} from "../draftBook";

/** The reading view's scroll, and how many questions it had then. */
export interface ThreadScroll {
  readonly top: number;
  readonly entries: number;
}

export interface OrchestratorMemory {
  readonly scroll: Map<TaskId, ThreadScroll>;
  /** What main kept of the board's drafts is in the page's book (`takeBoardDrafts`). */
  told: boolean;
  /**
   * The question of each unsent answer, as the board had it last: one held is
   * not on the wire until it stands again.
   */
  readonly questions: Map<EscalationId, EscalationWire>;
  /**
   * Put aside by the person while the question is held (「あとで続ける」):
   * kept, but not what the composer is about until it stands again.
   */
  readonly parked: Set<EscalationId>;
  /**
   * The tasks whose popover sent an instruction, until the person writes
   * the next: the composer says it went, though the popover's foot was drawn
   * anew (a question withdrawn by it, the node's state changed). With each,
   * the troubles the task had then: what is said of one raised since is not
   * that it was answered.
   */
  readonly instructed: Map<TaskId, ReadonlySet<TroubleId>>;
}

function fresh(): OrchestratorMemory {
  return {
    told: false,
    scroll: new Map(),
    questions: new Map(),
    parked: new Set(),
    instructed: new Map(),
  };
}

export const memory: OrchestratorMemory = fresh();

/** For tests: as a fresh page has it that main told of `kept`. */
export function forgetOrchestratorMemory(
  kept: readonly BoardDraft[] = [],
): void {
  Object.assign(memory, fresh());
  forgetDrafts();
  takeBoardDrafts(kept);
}

export function takeBoardDrafts(kept: readonly BoardDraft[]): void {
  for (const { of, words, pictures } of kept) {
    wordsWritten(of, words);
    picturesAttached(of, pictures);
  }
  memory.told = true;
}

export function boardDraftsHere(): readonly BoardDraft[] {
  return draftsHere().flatMap(({ at, words, pictures }) =>
    at.kind !== "field" && isBoardDraft(at)
      ? [{ of: at, words, pictures }]
      : [],
  );
}

/**
 * Everything kept per task is kept only while the board still shows that task
 * (`docs/orchestrator.md`, "Completion").
 *
 * An unsent answer goes with its task, never with its question leaving the
 * board. That a task ended with words unsent is main's to know and to say
 * (`main/drafts/leftUnsent.ts`); here only the page's own copy goes. Its
 * pictures are answered, for the page to let go of.
 */
export function releaseOrchestratorMemory(
  board: Pick<OrchestratorBoardWire, "revision" | "tasks">,
): readonly DraftPicture[] {
  if (!boardPublished(board)) return [];
  const open = new Set(board.tasks.map((one) => one.id));
  const gone = (taskId: TaskId) => !open.has(taskId);
  const pictures: DraftPicture[] = [];
  for (const id of [...memory.scroll.keys()])
    if (gone(id)) memory.scroll.delete(id);
  for (const id of [...memory.instructed.keys()])
    if (gone(id)) memory.instructed.delete(id);
  for (const [id, { taskId }] of [...memory.questions])
    if (gone(taskId)) {
      memory.questions.delete(id);
      memory.parked.delete(id);
    }
  for (const draft of boardDraftsHere())
    if ("taskId" in draft.of && gone(draft.of.taskId)) {
      pictures.push(...draft.pictures);
      forgetDraft(draft.of);
    }
  return pictures;
}

/** Why the question an unsent answer is about cannot take it now. */
export type AnswerGone = "held" | "answered" | "withdrawn";

export interface AnswerSubject {
  /** The question: as the board has it, else as it was written to. */
  readonly question: EscalationWire;
  /** Undefined: it stands open on the board, and the answer goes. */
  readonly gone?: AnswerGone;
}

/**
 * The question a task's composer answers: the one the person has an unsent
 * answer to (not put aside), else what stands (`standing`). Only the person
 * moves it off a question they are writing to, never an update of the board
 * (`docs/orchestrator.md`, "An answer being written is the person's until they
 * let it go").
 */
export function answerSubject(
  task: TaskWire,
  standing: EscalationWire | undefined,
): AnswerSubject | undefined {
  const drafts: EscalationWire[] = [];
  for (const { of } of boardDraftsHere()) {
    if (of.kind !== "escalation" || of.taskId !== task.id) continue;
    const id = of.escalationId;
    const now = task.escalations.find((one) => one.id === id);
    if (now !== undefined) memory.questions.set(id, now);
    // One the board has not shown since the page started has yet to stand.
    const question = memory.questions.get(id);
    if (question !== undefined && !memory.parked.has(id)) drafts.push(question);
  }
  const drafted = drafts.find((one) => one.id === standing?.id) ?? drafts[0];
  if (drafted === undefined)
    return standing === undefined ? undefined : { question: standing };
  if (drafted.id === standing?.id) return { question: standing };
  // Not what stands: closed since (the board keeps a closed question), or
  // held (a held one is not on the board until it stands again).
  const now = task.escalations.find((one) => one.id === drafted.id);
  return now === undefined
    ? { question: drafted, gone: "held" }
    : {
        question: now,
        gone:
          now.state === "answered" || now.state === "withdrawn"
            ? now.state
            : "held",
      };
}
