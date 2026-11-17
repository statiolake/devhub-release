/**
 * The Orchestrator pane in Back and Forward: the hooks that keep its stack —
 * the questions or the plan's diagram with a task over either, and the
 * Terminal tab beside them — and the
 * window's history the same thing.
 *
 * The model holds the history (`model/navigationHistory.ts`); an entry on
 * the Orchestrator row is the selection and the pane's view
 * (`model/orchestratorView.ts`). The pane stays the one that draws, and
 * draws first: a click opens the card in the frame it happens and *then*
 * tells the model (`drawn`), so no input waits for a round trip. The other
 * way, the pane follows the model's `seq`, which moves only when the model
 * moved the pane — Back, Forward, a `devhub:task` link — so a word the
 * pane sent never comes back to it as an order.
 *
 * What the pane says, and what it means:
 *
 * - the person opens a card (a click, Enter, a link in a thread):
 *   a navigation, one entry;
 * - its own ‹, Esc, or an answer sent: "up to the page" — Back when Back
 *   leads to the page it was opened from, else a navigation to that page
 *   (`AppModel.leaveOrchestratorView`);
 * - a task that left the board while it was read, a tab chosen: the
 *   entry on screen written over, as `replaceState` does.
 *
 * And per entry, as a browser keeps scroll and form state per entry, the
 * page's scroll (`useEntryState`): Back to an entry
 * puts them back as that entry left them; a new entry starts from how the
 * page is now.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type {
  AppIntent,
  AppOutcome,
  AppSnapshot,
  OrchestratorPlaceWire,
  OrchestratorViewStateWire,
} from "../../ipc/appShell";
import type { NavStack } from "./navStack";
import { memory, rememberedTab, type BoardTab } from "./orchestratorMemory";

type Dispatch = (intent: AppIntent) => Promise<AppOutcome | undefined>;

/** The model's word on the pane, if the snapshot carries one. */
export function modelView(
  snapshot: AppSnapshot | undefined,
): OrchestratorViewStateWire | undefined {
  return snapshot?.orchestratorView;
}

/** The tab a view is on: a task, the page it was opened from. */
export function tabOfView(view: OrchestratorPlaceWire): BoardTab {
  switch (view.kind) {
    case "terminal":
      return "terminal";
    case "graph":
      return "graph";
    case "task":
      return view.from === "graph" ? "graph" : "board";
    case "board":
      return "board";
  }
}

/** The tab the screen opens on: the model's view's, else the one remembered. */
export function initialTab(snapshot: AppSnapshot | undefined): BoardTab {
  const state = modelView(snapshot);
  return state === undefined ? rememberedTab() : tabOfView(state.view);
}

/** What the pane shows on `tab`, read off its memory. */
export function paneViewOn(tab: BoardTab): OrchestratorPlaceWire {
  if (tab === "terminal") return { kind: "terminal" };
  const page: OrchestratorPlaceWire =
    tab === "graph" ? { kind: "graph" } : { kind: "board" };
  return memory.task === undefined || memory.task.from !== tab
    ? page
    : taskView(memory.task.id, tab);
}

/** A task as a view, opened from `from`. */
export function taskView(
  id: number,
  from: "board" | "graph",
): OrchestratorPlaceWire {
  return from === "graph"
    ? { kind: "task", id, from: "graph" }
    : { kind: "task", id };
}

/**
 * Call `follow` with the model's view each time the model moves the pane
 * (`seq`), never at mount: a page mounting reads the view itself.
 */
export function useFollowModelView(
  snapshot: AppSnapshot | undefined,
  follow: (state: OrchestratorViewStateWire) => void,
): void {
  const state = modelView(snapshot);
  const seen = useRef(state?.seq);
  const latest = useRef(follow);
  latest.current = follow;
  const seq = state?.seq;
  useEffect(() => {
    if (state === undefined || seq === seen.current) return;
    seen.current = seq;
    latest.current(state);
    // `state` is read at the `seq` it came with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);
}

export interface StackHistory<T> {
  /** The person opened it: a place of its own. */
  readonly open: (item: T) => void;
  /** Its own way back (‹, Esc, an answer): up to the page under. */
  readonly close: (returnTo?: T) => void;
  /** It went from under the pane: the entry on screen is written over. */
  readonly drop: () => void;
}

/**
 * One stack in the history: `viewOf` names an item as a view, `under` is the
 * page under it, and `find` an item by a view of its kind (undefined: it is
 * not there to show, and the pane stays as it is).
 */
export function useStackHistory<T>({
  stack,
  snapshot,
  dispatch,
  viewOf,
  under,
  find,
}: {
  readonly stack: NavStack<T>;
  readonly snapshot: AppSnapshot | undefined;
  readonly dispatch: Dispatch;
  readonly viewOf: (item: T) => OrchestratorPlaceWire;
  readonly under: OrchestratorPlaceWire;
  readonly find: (view: OrchestratorPlaceWire) => T | undefined;
}): StackHistory<T> {
  const live = useRef({ stack, find, viewOf });
  live.current = { stack, find, viewOf };
  const tell = useCallback(
    (intent: AppIntent) => {
      // A pane without a model to tell (a test's) still draws.
      void dispatch(intent).catch(() => undefined);
    },
    [dispatch],
  );
  const open = useCallback(
    (item: T) => {
      live.current.stack.open(item);
      tell({
        type: "show_orchestrator_view",
        view: live.current.viewOf(item),
        reason: "explicit",
        drawn: true,
      });
    },
    [tell],
  );
  const close = useCallback(
    (returnTo?: T) => {
      live.current.stack.close(returnTo);
      tell({ type: "leave_orchestrator_view", drawn: true });
    },
    [tell],
  );
  const drop = useCallback(() => {
    live.current.stack.close();
    tell({ type: "show_orchestrator_view", view: under, drawn: true });
  }, [tell, under]);
  useFollowModelView(snapshot, ({ view, arrived }) => {
    const { stack: now, find: lookUp, viewOf: name } = live.current;
    if (view.kind === under.kind) {
      if (now.nav === "push" && now.shown !== undefined)
        now.close(undefined, arrived === "forward" ? "forward" : undefined);
      return;
    }
    const item = lookUp(view);
    if (item === undefined) return;
    if (
      now.nav === "push" &&
      now.shown !== undefined &&
      JSON.stringify(name(now.shown)) === JSON.stringify(view)
    )
      return;
    now.open(item, arrived === "back" ? "back" : undefined);
  });
  return { open, close, drop };
}

/** How a page looked at one entry: how far it was scrolled. */
interface BoardEntryState {
  readonly top: number;
}

const boardEntries = new Map<number, BoardEntryState>();

/** For tests: as a fresh page has it. */
export function forgetEntryStates(): void {
  boardEntries.clear();
}

/**
 * A page's scroll (the questions, the diagram), per history entry.
 *
 * Written while the entry is on screen, under its id; read back when an
 * entry that has some comes on screen again — Back, Forward, the pane
 * mounting on it. An entry with nothing written yet (a new navigation)
 * takes the page as it is. Only the page's own: a task's view keeps its
 * scroll per task (`orchestratorMemory.ts`).
 */
export function useEntryState(
  entry: number | undefined,
  page: RefObject<HTMLElement | null>,
): void {
  // An entry comes on screen: put back where it was, or file where it is.
  useLayoutEffect(() => {
    if (entry === undefined) return;
    const saved = boardEntries.get(entry);
    if (saved === undefined) {
      boardEntries.set(entry, { top: page.current?.scrollTop ?? 0 });
      return;
    }
    if (page.current) page.current.scrollTop = saved.top;
  }, [entry, page]);
  useEffect(() => {
    const element = page.current;
    if (!element || entry === undefined) return;
    const onScroll = () => {
      boardEntries.set(entry, { top: element.scrollTop });
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("scroll", onScroll);
    };
  }, [entry, page]);
}
