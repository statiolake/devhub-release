/**
 * Where a subagent's work is drawn: in the card of the call that started it, in
 * the column beside the conversation, or filling the pane (`docs/agent-gui.md`,
 * "Subagents" and "An Agent shown as a subagent"). Its entries are drawn in
 * exactly one of those places at a time, so a request card, a selection or a
 * find hit is never in two of them.
 *
 * A subagent is a vendor's (`SubagentEntry`), an Agent shown in this
 * conversation (`ChildAgent`) or the conversation's side questions
 * (`SidePane`). All are placed, listed, folded, maximized and left by the same
 * acts; what differs is only what is under the header.
 */

import { useWithin } from "./ConversationContext";
import {
  WORK_ENDED,
  type EntryId,
  type ToolEntry,
  type Transcript,
  isSpawn,
} from "../../model/conversation";
import type { SaidStatus } from "../components/StatusMark";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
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
import { sameList } from "../../model/sameList";

/** How wide the pane must be for a column beside the conversation. */
export const WIDE_PANE_PX = 1040;

export type SubagentPlace = "inline" | "beside" | "maximized";

export type SubagentEntry = ToolEntry & {
  readonly spawns: NonNullable<ToolEntry["spawns"]>;
};

/** An Agent shown in this conversation (`shell/agents/childAgents.tsx`). */
export interface ChildAgent {
  readonly kind: "agent";
  /**
   * The Agent's id: no entry of the transcript has it, and no call started it,
   * so it has no card.
   */
  readonly id: EntryId;
  readonly spawns: Pick<SubagentEntry["spawns"], "label" | "state">;
  readonly mark: SaidStatus;
  /** What the mark does not say of it, while its Agent is there. */
  readonly note: string | undefined;
  /** It needs the person: a question, a permission, a secret. */
  readonly asking: boolean;
  /** It is the side conversation (`/btw`): the person ends it with this. */
  readonly end?: (() => void) | undefined;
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
 * What other Agents asked of the conversation (`SideQuestions.tsx`). It never
 * ends, so it stays until the person closes it.
 */
export interface SidePane {
  readonly kind: "aside";
  readonly id: EntryId;
  readonly spawns: Pick<SubagentEntry["spawns"], "label" | "state">;
  /** What the one that answers may do, in a word. */
  readonly tag: string | undefined;
  /** In its header. */
  readonly acts: ReactNode;
  readonly close: () => void;
  /** What is under the header; `hidden`: the conversation is, or the pane is folded. */
  readonly body: (hidden: boolean) => ReactNode;
}

export type Subagent = SubagentEntry | ChildAgent | SidePane;

/** The side conversation (`/btw`), while it is open. */
export function isSide(one: Subagent): boolean {
  return one.kind === "agent" && one.end !== undefined;
}

export const NO_CHILD_AGENTS: readonly ChildAgent[] = [];

function endedChild(child: ChildAgent): ChildAgent {
  return child.ended
    ? child
    : {
        ...child,
        spawns: { ...child.spawns, state: "unknown" },
        asking: false,
        end: undefined,
        ended: true,
      };
}

export function subagentsOf(transcript: Transcript): readonly SubagentEntry[] {
  return transcript.entries.filter((entry): entry is SubagentEntry =>
    isSpawn(entry),
  );
}

/** The subagents the column lists; `chosen`: what the person put in or took out. */
export function listedSubagents<S extends Subagent>(
  subagents: readonly S[],
  chosen: ReadonlyMap<EntryId, boolean>,
): readonly S[] {
  return subagents.filter(
    (each) => !WORK_ENDED[each.spawns.state] && (chosen.get(each.id) ?? true),
  );
}

export interface SubagentLayout {
  readonly wide: boolean;
  readonly all: readonly Subagent[];
  readonly listed: readonly Subagent[];
  /** Undefined while the conversation fills the pane. */
  readonly maximized: Subagent | undefined;
  readonly beside: readonly Subagent[];
  readonly placeOf: (id: EntryId) => SubagentPlace;
  readonly maximize: (id: EntryId | undefined) => void;
  readonly setBeside: (id: EntryId, beside: boolean) => void;
  readonly column: ColumnState;
  readonly changeColumn: (change: (state: ColumnState) => ColumnState) => void;
}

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
    if (sameList(next, before)) return before;
    previousSubagents.current = next;
    return next;
  }, [transcript, others]);
  const [maximizedId, maximize] = useState<EntryId | undefined>(undefined);
  const [chosen, setChosen] = useState<ReadonlyMap<EntryId, boolean>>(
    () => new Map(),
  );

  // A vendor's is still a call of the transcript, unless its turn was taken
  // back, and then it fills nothing; a child Agent is gone, and is kept here.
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
  return useWithin(SubagentLayoutContext, "a subagent");
}

export function useSubagentPlacement(): SubagentLayout {
  const store = useLayoutStore();
  return useSyncExternalStore(store.subscribe, store.get);
}

export function useSubagentPlace(id: EntryId): SubagentPlace {
  const store = useLayoutStore();
  return useSyncExternalStore(store.subscribe, () => store.get().placeOf(id));
}

export function useSubagentsWide(): boolean {
  const store = useLayoutStore();
  return useSyncExternalStore(store.subscribe, () => store.get().wide);
}
