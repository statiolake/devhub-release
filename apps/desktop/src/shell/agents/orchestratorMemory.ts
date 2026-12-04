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

import type { OrchestratorViewWire } from "../../ipc/contract";
import type { ImageRef } from "../../model/conversation";
import { devhub } from "./client";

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
  reported = undefined;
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

/**
 * What the left pane shows now, by id: the task whose page is open over the
 * diagram, else the board (the diagram, or the Terminal tab). Read off this
 * memory, which every move updates.
 */
export function orchestratorView(): OrchestratorViewWire {
  return memory.task === undefined || rememberedTab() !== "graph"
    ? { kind: "board" }
    : { kind: "task", id: memory.task.id };
}

let reported: string | undefined;

/**
 * Tell main what the pane shows, so the window's title follows
 * (`main/shell/shellTitle.ts`) — once per change: open, Back, Forward, a tab;
 * and `again` when the screen comes back, as it was left.
 */
export function reportOrchestratorView(again = false): void {
  const view = orchestratorView();
  const key = JSON.stringify(view);
  if (key === reported && !again) return;
  const bridge = devhub();
  if (typeof bridge.reportOrchestratorView !== "function") return;
  reported = key;
  bridge.reportOrchestratorView(view);
}
