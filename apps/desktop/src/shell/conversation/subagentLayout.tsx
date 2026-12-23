/**
 * Where a subagent's work is drawn: inline in the card of the call that
 * started it, in a column beside the conversation, or filling the pane.
 *
 * A subagent is a vendor's (`SubagentEntry`: a call of this conversation
 * started it and its entries are in this transcript) or an Agent shown in
 * this conversation (`ChildAgent`: DevHub started it, and it has a
 * conversation of its own), or the conversation's side questions
 * (`SidePane`), there while the person has them open. All are placed, listed,
 * folded, maximized and left by the same acts; what differs is only what is under the header. No
 * call started a child Agent, so it has no card: it is reached from the
 * background tasks, and is nowhere else while it is not in the column.
 *
 * One rule places every subagent, and its entries are drawn in exactly one
 * of those places at a time, so a request card, a selection or a Cmd+F hit is
 * never in two of them:
 *
 * - Maximized: the one subagent the person maximized fills the pane, the
 *   conversation and the column set aside until they switch back.
 * - Beside: when the pane is wide enough, a listed subagent is in the column.
 * - Inline: everywhere else, in its card, as it always was.
 *
 * One selection says which subagents the column lists, in transcript order: a
 * subagent until it ends (running, or idle and able to run again), unless
 * the person took it out with the card's Beside toggle. One that ends leaves,
 * whatever the person chose; it is reached from its card, as every other one
 * is, and one at work also from the background tasks under the composer.
 *
 * The column is laid out as VS Code lays out its views (`subagentColumn.ts`):
 * a sash on its edge sets its width, a sash between two open panes shares
 * their height, and a pane folds to its header in its place, the open ones
 * taking the room.
 *
 * A narrow pane has no column, so a subagent is either inline or maximized.
 * A maximized one's header has the way back to the conversation.
 */

import type { EntryId, ToolEntry, Transcript } from "../../model/conversation";
import type { SaidStatus } from "../components/StatusMark";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type ColumnState,
  INITIAL_COLUMN,
  withPanesOf,
} from "./subagentColumn";
import { usePublishedStore, type ValueStore } from "../model/publishedValue";

/** How wide the pane must be for a column beside the conversation. */
export const WIDE_PANE_PX = 1040;

export type SubagentPlace = "inline" | "beside" | "maximized";

export type SubagentEntry = ToolEntry & {
  readonly spawns: NonNullable<ToolEntry["spawns"]>;
};

/** An Agent shown in this conversation, as a subagent (`AgentWire.parent`). */
export interface ChildAgent {
  readonly kind: "agent";
  /** The Agent's id: no entry of the transcript has it. */
  readonly id: EntryId;
  readonly spawns: Pick<SubagentEntry["spawns"], "label" | "state">;
  /** Its status, and what the mark does not say of it, while its Agent is there. */
  readonly mark: SaidStatus;
  readonly note: string | undefined;
  /** It needs the person: a question, a permission, a secret. */
  readonly asking: boolean;
  /** Its Agent is gone, and it is here only to be read (`endedChild`). */
  readonly ended: boolean;
  /**
   * Its own conversation; `hidden`: this one is, or its pane is folded.
   * `ended`: as the page holds it, with nothing to send it.
   */
  readonly conversation: (hidden: boolean, ended: boolean) => ReactNode;
  /** While its conversation is drawn: bring what it asks into view. */
  readonly showRequest: RefObject<(() => void) | undefined>;
}

/**
 * The conversation's side questions (`SideQuestions.tsx`), placed as a
 * subagent while the person has them open. They never end, so they stay until
 * closed.
 */
export interface SidePane {
  readonly kind: "aside";
  readonly id: EntryId;
  readonly spawns: Pick<SubagentEntry["spawns"], "label" | "state">;
  /** What the one that answers may do, in a word. */
  readonly tag: string | undefined;
  /** What else its header offers. */
  readonly acts: ReactNode;
  readonly close: () => void;
  /** What is under the header; `hidden`: the conversation is, or the pane is folded. */
  readonly body: (hidden: boolean) => ReactNode;
}

export type Subagent = SubagentEntry | ChildAgent | SidePane;

export const NO_CHILD_AGENTS: readonly ChildAgent[] = [];

/** `child` once its Agent is gone. */
function endedChild(child: ChildAgent): ChildAgent {
  return child.ended
    ? child
    : {
        ...child,
        spawns: { ...child.spawns, state: "unknown" },
        asking: false,
        ended: true,
      };
}

/**
 * Whether a subagent has ended: it will not run again, so the column lets it
 * go. An idle one (a teammate waiting between tasks) has not.
 */
export const SUBAGENT_ENDED: Readonly<
  Record<SubagentEntry["spawns"]["state"], boolean>
> = {
  running: false,
  idle: false,
  succeeded: true,
  failed: true,
  interrupted: true,
  unknown: true,
};

/** Every call that started a subagent, at any depth, in transcript order. */
export function subagentsOf(transcript: Transcript): readonly SubagentEntry[] {
  return transcript.entries.filter(
    (entry): entry is SubagentEntry =>
      entry.kind === "tool" && entry.spawns !== undefined,
  );
}

/**
 * The subagents the column lists, in transcript order: each one that has not
 * ended, unless the person took it out.
 */
export function listedSubagents<S extends Subagent>(
  subagents: readonly S[],
  chosen: ReadonlyMap<EntryId, boolean>,
): readonly S[] {
  return subagents.filter(
    (each) =>
      !SUBAGENT_ENDED[each.spawns.state] && (chosen.get(each.id) ?? true),
  );
}

export interface SubagentLayout {
  readonly wide: boolean;
  /** Every subagent: the calls that started one (`subagentsOf`), then the child Agents and the side questions. */
  readonly all: readonly Subagent[];
  /** The subagents the column lists: `listedSubagents`. */
  readonly listed: readonly Subagent[];
  /** The subagent filling the pane, or undefined while the conversation does. */
  readonly maximized: Subagent | undefined;
  /** The subagents in the column: the listed ones, while it is shown. */
  readonly beside: readonly Subagent[];
  readonly placeOf: (id: EntryId) => SubagentPlace;
  /** Fill the pane with a subagent, or with the conversation (undefined). */
  readonly maximize: (id: EntryId | undefined) => void;
  /** Put a subagent in the column, or take it out. */
  readonly setBeside: (id: EntryId, beside: boolean) => void;
  /** The column's sizes and folds. */
  readonly column: ColumnState;
  readonly changeColumn: (change: (state: ColumnState) => ColumnState) => void;
}

/** The pane's width, as the browser lays it out. */
function useWide(surface: RefObject<HTMLElement | null>): boolean {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) {
      throw new Error("the conversation's surface was not mounted");
    }
    const observer = new ResizeObserver((entries) => {
      const last = entries.at(-1);
      // A parked surface has no box: its width says nothing about the pane.
      if (!last || last.contentRect.width === 0) return;
      setWide(last.contentRect.width >= WIDE_PANE_PX);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [surface]);
  return wide;
}

const NO_SUBAGENTS: readonly Subagent[] = [];

export function useSubagentLayout(
  transcript: Transcript,
  others: readonly (ChildAgent | SidePane)[],
  surface: RefObject<HTMLElement | null>,
): SubagentLayout {
  const wide = useWide(surface);
  // The same list while the calls in it are the same: every tool call reads
  // this layout, and a new one each frame drew every one of them again
  // (docs/decisions/processes.md, record 3).
  const previousSubagents = useRef<readonly Subagent[]>(NO_SUBAGENTS);
  const subagents = useMemo(() => {
    const next = [...subagentsOf(transcript), ...others];
    const before = previousSubagents.current;
    if (
      next.length === before.length &&
      next.every((each, index) => each === before[index])
    ) {
      return before;
    }
    previousSubagents.current = next;
    return next;
  }, [transcript, others]);
  const [maximizedId, maximize] = useState<EntryId | undefined>(undefined);
  const [chosen, setChosen] = useState<ReadonlyMap<EntryId, boolean>>(
    () => new Map(),
  );

  // One that ends while it fills the pane is being read: it stays until the
  // person leaves. A vendor's is still a call of the transcript, unless its
  // turn was taken back, and then it fills nothing; a child Agent is gone,
  // and is kept here.
  const filling = useRef<Subagent | undefined>(undefined);
  const maximized = useMemo(() => {
    const last = filling.current;
    filling.current =
      subagents.find((each) => each.id === maximizedId) ??
      (last?.kind === "agent" && last.id === maximizedId
        ? endedChild(last)
        : undefined);
    return filling.current;
  }, [subagents, maximizedId]);
  const listed = useMemo(
    () => listedSubagents(subagents, chosen),
    [subagents, chosen],
  );
  const beside = wide && maximized === undefined ? listed : NO_SUBAGENTS;

  const placeOf = useCallback(
    (id: EntryId): SubagentPlace =>
      maximized?.id === id
        ? "maximized"
        : beside.some((each) => each.id === id)
          ? "beside"
          : "inline",
    [maximized, beside],
  );

  const setBeside = useCallback((id: EntryId, value: boolean) => {
    setChosen((current) => new Map(current).set(id, value));
  }, []);

  const [storedColumn, changeColumn] = useState<ColumnState>(INITIAL_COLUMN);
  // A pane that left the column takes its size and fold with it, now, so it
  // comes back open at an ordinary size.
  const column = withPanesOf(
    storedColumn,
    new Set(listed.map((each) => each.id)),
  );
  if (column !== storedColumn) changeColumn(column);

  return useMemo(
    () => ({
      wide,
      all: subagents,
      listed,
      maximized,
      beside,
      placeOf,
      maximize,
      setBeside,
      column,
      changeColumn,
    }),
    [wide, subagents, listed, maximized, beside, placeOf, setBeside, column],
  );
}

/**
 * The layout, handed down as a store (`publishedValue.tsx`): it changes as
 * the subagents run, which is every frame of a busy conversation, and every
 * tool call reads where its subagent is drawn — by its own subscription
 * (`useSubagentPlace`), so only a call whose place changed draws again.
 */
const SubagentLayoutContext = createContext<
  ValueStore<SubagentLayout> | undefined
>(undefined);

export function SubagentLayoutProvider({
  value,
  children,
}: {
  readonly value: SubagentLayout;
  readonly children: ReactNode;
}) {
  const store = usePublishedStore(value);
  return (
    <SubagentLayoutContext.Provider value={store}>
      {children}
    </SubagentLayoutContext.Provider>
  );
}

export function useLayoutStore(): ValueStore<SubagentLayout> {
  const store = useContext(SubagentLayoutContext);
  if (!store) {
    throw new Error("a subagent was drawn outside a ConversationSurface");
  }
  return store;
}

/** The whole layout, drawn again whenever any of it changes. */
export function useSubagentPlacement(): SubagentLayout {
  const store = useLayoutStore();
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Where the call `id`'s subagent is drawn, drawn again only when that changes. */
export function useSubagentPlace(id: EntryId): SubagentPlace {
  const store = useLayoutStore();
  return useSyncExternalStore(store.subscribe, () => store.get().placeOf(id));
}

/** Whether the pane is wide enough for the column. */
export function useSubagentsWide(): boolean {
  const store = useLayoutStore();
  return useSyncExternalStore(store.subscribe, () => store.get().wide);
}
