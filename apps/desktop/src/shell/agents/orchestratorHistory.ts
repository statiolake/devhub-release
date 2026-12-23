/**
 * The Orchestrator pane in Back and Forward: the hooks that keep its stack —
 * the plan's diagram with a popover or a task's page over it, and the
 * Terminal tab beside it — and the
 * window's history the same thing.
 *
 * The model holds the history (`model/navigationHistory.ts`); an entry on
 * the Orchestrator row is the selection and the pane's view
 * (`model/orchestratorView.ts`). Which view is open has that one holder, and
 * the pane keeps no copy: it draws what it is told to show (`usePaneView`).
 * No input waits for a round trip all the same: what the pane asks for is
 * drawn over main's word in the frame it is asked (`DocumentModel.foresee`),
 * until main has said it. The pane keeps only how it got there: the page
 * still sliding out (`navStack.ts`), where a popover was moved from.
 *
 * What the pane says, and what it means:
 *
 * - the person opens a card (a click, Enter, a link in a thread):
 *   a navigation, one entry;
 * - its own way back, Esc, or an answer sent: "up to the page" — Back when Back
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

import type { TaskId } from "../../model/orchestrationIds";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type {
  AppIntentWire,
  AppOutcomeWire,
  AppSnapshotWire,
  OrchestratorPlaceWire,
  OrchestratorViewStateWire,
} from "../../ipc/appShell";
import { placeView } from "../../model/orchestratorView";
import { useModel } from "../model/documentModel";
import type { NavStack } from "./navStack";

type Dispatch = (intent: AppIntentWire) => Promise<AppOutcomeWire | undefined>;

/**
 * What the pane is told to show: where the page is itself (the phone's
 * address, `Here`), else what it was just asked to show, else the model's
 * word, if the snapshot carries one.
 */
export function usePaneView(
  snapshot: AppSnapshotWire,
): OrchestratorViewStateWire | undefined {
  return useModel(
    ["preview"],
    ({ preview }) =>
      preview.here?.view ??
      preview.orchestratorView ??
      snapshot.orchestratorView,
  );
}

/** A task's full page, as a view. */
export function taskView(id: TaskId): OrchestratorPlaceWire {
  return { kind: "task", id };
}

export interface StackHistory<T> {
  /** The person opened it: a place of its own. */
  readonly open: (item: T) => void;
  /** Its own way back (its button, Esc, an answer): up to the page under. */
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
  told,
  dispatch,
  viewOf,
  under,
  find,
}: {
  readonly stack: NavStack<T>;
  /** What the pane is told to show (`usePaneView`). */
  readonly told: OrchestratorViewStateWire | undefined;
  readonly dispatch: Dispatch;
  readonly viewOf: (item: T) => OrchestratorPlaceWire;
  readonly under: OrchestratorPlaceWire;
  readonly find: (view: OrchestratorPlaceWire) => T | undefined;
}): StackHistory<T> {
  const live = useRef({ stack, find });
  live.current = { stack, find };
  /** What the pane itself asked for: the item opened, where focus lands on closing. */
  const own = useRef<{ readonly item?: T; readonly returnTo?: T }>({});
  const tell = useCallback(
    (intent: AppIntentWire) => {
      // A pane without a model to tell (a test's) still draws.
      void dispatch(intent).catch(() => undefined);
    },
    [dispatch],
  );
  const open = useCallback(
    (item: T) => {
      own.current = { item };
      tell({
        type: "show_orchestrator_view",
        view: viewOf(item),
        reason: "explicit",
      });
    },
    [tell, viewOf],
  );
  const close = useCallback(
    (returnTo?: T) => {
      own.current = returnTo === undefined ? {} : { returnTo };
      tell({ type: "leave_orchestrator_view" });
    },
    [tell],
  );
  const drop = useCallback(() => {
    own.current = {};
    tell({ type: "show_orchestrator_view", view: under });
  }, [tell, under]);
  // The stack goes where the pane is told to be, in the frame it is told.
  const at = told === undefined ? undefined : placeKey(told.view);
  const there =
    told?.view.kind === under.kind ||
    (told !== undefined && find(told.view) !== undefined);
  const seen = useRef(at);
  useLayoutEffect(() => {
    // An item that is not there yet is gone to once it is.
    if (told === undefined || !there || at === seen.current) return;
    seen.current = at;
    const { view, arrived } = told;
    const { stack: now, find: lookUp } = live.current;
    const { item, returnTo } = own.current;
    own.current = {};
    if (view.kind === under.kind) {
      if (now.nav === "push" && now.shown !== undefined)
        now.close(returnTo, arrived === "forward" ? "forward" : undefined);
      return;
    }
    const wanted =
      item !== undefined && placeKey(viewOf(item)) === at ? item : lookUp(view);
    if (wanted !== undefined)
      now.open(wanted, arrived === "back" ? "back" : undefined);
    // `told` is read at the place it moved to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, there]);
  return { open, close, drop };
}

/** A view as a place: what is open over the page under is not part of it. */
function placeKey(view: OrchestratorPlaceWire): string {
  return JSON.stringify(placeView(view));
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
 * The diagram's scroll, per history entry.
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
