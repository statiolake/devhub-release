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

import type { OrchestratorBoardWire } from "../../ipc/contract";
import type { ImageRef } from "../../model/conversation";

/** The plan's diagram, the Terminal, the Editor. */
export type BoardTab = "graph" | "terminal" | "editor";

const TABS: readonly BoardTab[] = ["graph", "terminal", "editor"];

const TAB_KEY = "devhub.orchestrator.tab";

/** The reading view's scroll, and how many questions it had then. */
export interface ThreadScroll {
  readonly top: number;
  readonly entries: number;
}

export interface OrchestratorMemory {
  tab: BoardTab | undefined;
  /** The task whose full page is open over the diagram, and whether it was done then. */
  task: { readonly id: number; readonly done: boolean } | undefined;
  /** Per `task:<id>`. */
  readonly scroll: Map<string, ThreadScroll>;
  /** The unsent answer, per escalation (one question each). */
  readonly drafts: Map<number, string>;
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
    tab: undefined,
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
 * scroll, its unsent instruction and its pictures, its "sent") and per
 * escalation (an unsent answer and its pictures) is kept only while the
 * board still shows that task or escalation. A done task holds nothing
 * (docs/orchestrator.md, "Completion"). The task whose page is open
 * (`memory.task`) is one entry and stays: its page says it is done. A
 * board main has not published yet (revision 0: the page's first, or no
 * orchestrator) says nothing of what is open, and lets nothing go.
 * Whether the unsent answers changed (main is told which are being typed).
 */
export function releaseOrchestratorMemory(
  board: Pick<
    OrchestratorBoardWire,
    "revision" | "answer" | "inProgress" | "waiting"
  >,
): boolean {
  if (board.revision === 0) return false;
  const tasks = [...board.answer, ...board.inProgress, ...board.waiting];
  const taskIds = new Set(tasks.map((one) => one.id));
  const escalationIds = new Set(
    tasks.flatMap((one) => one.escalations).map((one) => one.id),
  );
  for (const key of [...memory.scroll.keys()])
    if (!taskIds.has(Number(key.slice("task:".length))))
      memory.scroll.delete(key);
  for (const id of [...memory.instructions.keys()])
    if (!taskIds.has(id)) memory.instructions.delete(id);
  for (const id of [...memory.instructed])
    if (!taskIds.has(id)) memory.instructed.delete(id);
  for (const key of [...memory.pictures.keys()]) {
    const [kind, id] = key.split(" ");
    const kept =
      kind === "instruct"
        ? taskIds.has(Number(id))
        : escalationIds.has(Number(id));
    if (!kept) memory.pictures.delete(key);
  }
  let drafts = false;
  for (const id of [...memory.drafts.keys()])
    if (!escalationIds.has(id)) {
      memory.drafts.delete(id);
      drafts = true;
    }
  return drafts;
}

/**
 * The tab chosen in this session; the diagram when none was (or the one
 * kept is one there is no longer, as the questions' was).
 */
export function rememberedTab(): BoardTab {
  if (memory.tab !== undefined) return memory.tab;
  try {
    const kept = window.sessionStorage.getItem(TAB_KEY);
    return TABS.find((one) => one === kept) ?? "graph";
  } catch {
    return "graph";
  }
}

export function rememberTab(tab: BoardTab): void {
  memory.tab = tab;
  try {
    window.sessionStorage.setItem(TAB_KEY, tab);
  } catch {
    // Remembering across a reload is a convenience.
  }
}
