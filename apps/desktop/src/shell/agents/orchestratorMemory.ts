/**
 * Where the Orchestrator screen's left pane was, for the next time it is
 * shown: the tab, the task open over the questions or the diagram, how far
 * it was scrolled, and which question each unsent answer is to. The words are
 * in the page's book of drafts (`draftBook.ts`).
 *
 * The left pane unmounts whenever the Orchestrator row is not selected
 * (`AgentsApp`), but this page lives for the session, so a module is enough:
 * coming back — Back (prefix+h), the Sidebar's row, `focus orchestrator` —
 * mounts the pane again, and it reads this. A restart starts on the board; of
 * all this only the words the person has not sent are there again, which main
 * keeps (`boardDrafts.ts`). Only the tab is also kept in `sessionStorage`, so it
 * survives a reload of the page as it did before.
 *
 * A task open here is a place of its own in Back and
 * Forward (`orchestratorHistory.ts`, `docs/window-and-pages.md`): the model
 * keeps which one each entry showed, and this memory is what the pane draws
 * from when no snapshot says otherwise.
 */

import type { TaskId, EscalationId } from "../../model/orchestrationIds";
import type {
  EscalationWire,
  OrchestratorBoardWire,
  TaskWire,
} from "../../ipc/orchestratorBoard";
import {
  draftKey,
  isBoardDraft,
  keyedDraft,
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
  /** The task whose full page is open over the diagram, and whether it was done then. */
  drawn: { readonly id: number; readonly done: boolean } | undefined;
  /** Per task. */
  readonly scroll: Map<TaskId, ThreadScroll>;
  /** What main kept of the board's drafts is in the page's book (`takeBoardDrafts`). */
  told: boolean;
  /**
   * Each question the person has an unsent answer to, as the board had it last:
   * one held is not on the wire until it stands again.
   */
  readonly questions: Map<EscalationId, EscalationWire>;
  /**
   * The answers put aside by the person while the question is held
   * (「あとで続ける」): kept, but not what the composer is about until it
   * stands again.
   */
  readonly parked: Set<EscalationId>;
  /**
   * The tasks whose popover sent an instruction, until the person writes
   * the next: the composer says it went, though the popover's foot was drawn
   * anew (a question withdrawn by it, the node's state changed). With each,
   * the troubles the task had then: what is said of one raised since is not
   * that it was answered.
   */
  readonly instructed: Map<TaskId, ReadonlySet<number>>;
}

function fresh(): OrchestratorMemory {
  return {
    told: false,
    drawn: undefined,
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

/** What main kept of the board's drafts, as the page starts. */
export function takeBoardDrafts(kept: readonly BoardDraft[]): void {
  for (const { of, words, pictures } of kept) {
    wordsWritten(draftKey(of), words);
    picturesAttached(of, pictures);
  }
  memory.told = true;
}

/** The board's drafts the page has. */
export function boardDraftsHere(): readonly BoardDraft[] {
  return draftsHere().flatMap(([key, draft]) => {
    const of = keyedDraft(key);
    return of !== undefined && isBoardDraft(of) ? [{ of, ...draft }] : [];
  });
}

/**
 * What a finished task left here, let go: everything kept per task (its
 * scroll, its unsent words and their pictures, its "sent") is kept only
 * while the board still shows that task. A done task holds nothing
 * (docs/orchestrator.md, "Completion"). The task whose page is open
 * (`memory.drawn`) is one entry and stays: its page says it is done. A
 * board main has not published yet (revision 0: the page's first, or no
 * orchestrator) says nothing of what is open, and lets nothing go.
 *
 * An unsent answer is the person's: it goes with its task, never with its
 * question leaving the board (held behind something stronger, it is not on
 * the wire; it comes back). What it is about is said in its composer
 * (`answerSubject`). That a task ended with words unsent is main's to know and
 * to say, whose drafts they are (`main/drafts/leftUnsent.ts`); here only the
 * page's own copy goes. Its pictures are answered, for the page to let go of.
 */
export function releaseOrchestratorMemory(
  board: Pick<OrchestratorBoardWire, "revision" | "tasks">,
): readonly DraftPicture[] {
  if (board.revision === 0) return [];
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
    if ("task" in draft.of && gone(draft.of.task)) {
      pictures.push(...draft.pictures);
      forgetDraft(draft.of);
    }
  return pictures;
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
 * question stands, never which one is drawn.
 * Read at each drawing from the page's book (`draftBook.ts`).
 */
export function answerSubject(
  task: TaskWire,
  standing: EscalationWire | undefined,
): AnswerSubject | undefined {
  const drafts: EscalationWire[] = [];
  for (const { of } of boardDraftsHere()) {
    if (of.kind !== "escalation" || of.task !== task.id) continue;
    const id = of.escalation;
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
