/**
 * The Orchestrator's board in Back and Forward (`docs/window-and-pages.md`,
 * "The Orchestrator pane and the model"). The pane keeps only how it got where
 * it is: the page still sliding out (`navStack.ts`), where a popover was moved
 * from.
 */

import type { TaskId } from "../../model/ids";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type {
  PageIntent,
  AppOutcomeWire,
  AppSnapshotWire,
  OrchestratorPlaceWire,
  OrchestratorViewStateWire,
} from "../../ipc/appShell";
import { placeView } from "../../model/orchestratorView";
import { useModel } from "../model/documentModel";
import type { NavStack } from "./navStack";

type Dispatch = (intent: PageIntent) => Promise<AppOutcomeWire | undefined>;

/**
 * Where the page is itself (the phone's address, `Here`), else what it was just
 * asked to show (`DocumentModel.foresee`), else the model's word, if the
 * snapshot carries one.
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

export function taskView(id: TaskId): OrchestratorPlaceWire {
  return { kind: "task", id };
}

export interface StackHistory<T> {
  /** A place of its own. */
  readonly open: (item: T) => void;
  /** Up to the page under. */
  readonly close: (returnTo?: T) => void;
  /** It went from under the pane: the entry on screen is written over. */
  readonly drop: () => void;
}

/**
 * `viewOf` names an item as a view, `under` is the page under it, and `find`
 * finds an item by a view of its kind (undefined: it is not there to show, and
 * the pane stays as it is).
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
  /** `usePaneView`'s. */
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
    (intent: PageIntent) => {
      // A pane without a model to tell (a test's) still draws.
      void dispatch(intent).catch(() => undefined);
    },
    [dispatch],
  );
  const open = useCallback(
    (item: T) => {
      own.current = { item };
      tell({
        kind: "show_orchestrator_view",
        view: viewOf(item),
        reason: "explicit",
      });
    },
    [tell, viewOf],
  );
  const close = useCallback(
    (returnTo?: T) => {
      own.current = returnTo === undefined ? {} : { returnTo };
      tell({ kind: "leave_orchestrator_view" });
    },
    [tell],
  );
  const drop = useCallback(() => {
    own.current = {};
    tell({ kind: "show_orchestrator_view", view: under });
  }, [tell, under]);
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

/** What is open over the page under is not part of it. */
function placeKey(view: OrchestratorPlaceWire): string {
  return JSON.stringify(placeView(view));
}

interface BoardEntryState {
  readonly top: number;
}

const boardEntries = new Map<number, BoardEntryState>();

/** For tests: as a fresh page has it. */
export function forgetEntryStates(): void {
  boardEntries.clear();
}

/**
 * The diagram's scroll, per history entry (`docs/window-and-pages.md`, "Back
 * restores the place as it was"). A task's page keeps its scroll per task
 * (`orchestratorMemory.ts`).
 */
export function useEntryState(
  entry: number | undefined,
  page: RefObject<HTMLElement | null>,
): void {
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
