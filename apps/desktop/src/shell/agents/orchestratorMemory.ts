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
import { devhub } from "./client";

/** The questions, the Terminal, the plan's diagram. */
export type BoardTab = "board" | "terminal" | "graph";

const TABS: readonly BoardTab[] = ["board", "terminal", "graph"];

const TAB_KEY = "devhub.orchestrator.tab";

/** The reading view's scroll, and how many questions it had then. */
export interface ThreadScroll {
  readonly top: number;
  readonly entries: number;
}

export interface OrchestratorMemory {
  tab: BoardTab | undefined;
  /**
   * The task open over a page, whether it was done then, and the page it
   * was opened from.
   */
  task:
    | {
        readonly id: number;
        readonly done: boolean;
        readonly from: "board" | "graph";
      }
    | undefined;
  /** Per `task:<id>`. */
  readonly scroll: Map<string, ThreadScroll>;
  /** The unsent answer, per escalation (one question each). */
  readonly drafts: Map<number, string>;
}

function fresh(): OrchestratorMemory {
  return {
    tab: undefined,
    task: undefined,
    scroll: new Map(),
    drafts: new Map(),
  };
}

export const memory: OrchestratorMemory = fresh();

/** For tests: as a fresh page has it. */
export function forgetOrchestratorMemory(): void {
  Object.assign(memory, fresh());
  reported = undefined;
}

/** The tab chosen in this session. */
export function rememberedTab(): BoardTab {
  if (memory.tab !== undefined) return memory.tab;
  try {
    const kept = window.sessionStorage.getItem(TAB_KEY);
    return TABS.find((one) => one === kept) ?? "board";
  } catch {
    return "board";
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
 * What the left pane shows now, by id: the task open over the tab in front
 * (the Terminal tab and the diagram are named as the questions are). Read
 * off this memory, which every move updates.
 */
export function orchestratorView(): OrchestratorViewWire {
  const tab = rememberedTab();
  return memory.task === undefined ||
    tab === "terminal" ||
    memory.task.from !== tab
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
