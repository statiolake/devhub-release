/**
 * What the Agents' panes read besides the snapshot, and the calls they make.
 *
 * The appearance its terminals are drawn at, and what the Smart Buttons
 * read: the repository status their conditions are decided from and the
 * configured actions they say; the Orchestrator's board. All of it is the
 * document's Model's (`model/documentModel.ts`); what of the snapshot a
 * pane draws it selects from the Model itself (`AgentPane.tsx`). Nothing else — no agent profiles, no workspace picker, no
 * window title, no notices. Its bridge
 * cannot spell those either; see `AgentsBridge` in `ipc/contract.ts` and
 * `preload/agents.ts`.
 *
 * The terminal transport is not here and does not need to be: frames arrive
 * per surface, `channelId` is the routing key, and `terminal/client.ts` reads
 * the same bridge directly from wherever a pane is mounted.
 */

import {
  createContext,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { AppAppearance, AppIntent, AppOutcome } from "../../ipc/appShell";
import type {
  AgentActionWire,
  OrchestratorBoardWire,
  RepositoryStatusWire,
} from "../../ipc/contract";
import type { AgentFailureRemedy } from "../../model/agentFailureNotice";
import { usePublishedStore } from "../model/publishedValue";
import { shellBridge } from "../window/bridge";
import { documentModel, type Model, type Part } from "../model/documentModel";
import { ItemKinds, ItemKindsProvider } from "../conversation/itemKinds";

export interface AgentsValue {
  readonly appearance: AppAppearance | undefined;
  readonly dispatch: (intent: AppIntent) => Promise<AppOutcome | undefined>;
  /** What the Smart Buttons' conditions are read from. */
  readonly repositoryStatus: RepositoryStatusWire;
  /**
   * The configured actions, kept current: a row of buttons stands for as long
   * as its pane does, so an action renamed in Settings must reach it.
   */
  readonly agentActions: readonly AgentActionWire[];
  /** Say one of them to a running Agent. Queued, not sent. */
  readonly runAgentAction: (
    agentId: string,
    actionId: string,
  ) => Promise<AppOutcome>;
  /** A remedy pressed on an Agent's failure notice (`model/agentFailureNotice.ts`), carried out in main. */
  readonly answerAgentFailure: (
    agentId: string,
    remedy: AgentFailureRemedy,
  ) => Promise<void>;
  /** Hand a failure to main. What arrived is never raised again. */
  readonly reportFailure: (error: unknown) => void;
  /** The Orchestrator board, for the Orchestrator screen. */
  readonly board: OrchestratorBoardWire;
}

/**
 * Where the value is read from: the document's Model, or what a test put
 * under `AgentsValueProvider`. A reader takes one part of it and is drawn
 * again only when that part changes (`useAgentsPart`).
 */
interface AgentsSource {
  readonly get: () => AgentsValue;
  readonly subscribe: (heard: () => void) => () => void;
}

const AgentsContext = createContext<AgentsSource | undefined>(undefined);

/** The parts of the Model the value holds. */
const PARTS: readonly Part[] = [
  "appearance",
  "repositoryStatus",
  "agentActions",
  "board",
];

const sources = new WeakMap<object, AgentsSource>();

/** The value, from the document's Model: a new object only when a part moved. */
function modelSource(): AgentsSource {
  const bridge = shellBridge();
  const known = sources.get(bridge);
  if (known !== undefined) return known;
  const model = documentModel(bridge);
  const calls = {
    dispatch: (intent: AppIntent) => model.dispatch(intent),
    /**
     * The snapshot comes back because queueing changes the Agent's
     * `injection`, which is what the pane's corner reads to say a message
     * is waiting.
     */
    runAgentAction: async (agentId: string, actionId: string) => {
      const outcome = await bridge.runAgentAction(agentId, actionId);
      model.applySnapshot(outcome.snapshot);
      return outcome;
    },
    answerAgentFailure: (agentId: string, remedy: AgentFailureRemedy) =>
      bridge.answerAgentFailure(agentId, remedy),
    reportFailure: model.raise,
  };
  let held: { from: Model; value: AgentsValue } | undefined;
  const source: AgentsSource = {
    get: () => {
      const now = model.get();
      if (
        held !== undefined &&
        held.from.appearance === now.appearance &&
        held.from.repositoryStatus === now.repositoryStatus &&
        held.from.agentActions === now.agentActions &&
        held.from.board === now.board
      )
        return held.value;
      held = {
        from: now,
        value: {
          ...calls,
          appearance: now.appearance,
          repositoryStatus: now.repositoryStatus,
          agentActions: now.agentActions,
          board: now.board,
        },
      };
      return held.value;
    },
    subscribe: (heard) => model.subscribe(PARTS, heard),
  };
  sources.set(bridge, source);
  return source;
}

const itemKinds = new WeakMap<object, ItemKinds>();

/**
 * The document's one reader of what GitHub references are
 * (`conversation/itemKinds.ts`): a number is a pull request or an Issue for
 * good, so every surface of the document shares what was read.
 */
function documentItemKinds(): ItemKinds {
  const bridge = shellBridge();
  const known = itemKinds.get(bridge);
  if (known !== undefined) return known;
  const made = new ItemKinds(
    (items) => bridge.resolveItemKinds(items),
    documentModel(bridge).raise,
  );
  itemKinds.set(bridge, made);
  return made;
}

/** The Agents' value for everything under it, read from the document's Model. */
export function AgentsProvider({ children }: { children: ReactNode }) {
  return (
    <AgentsContext.Provider value={modelSource()}>
      <ItemKindsProvider value={documentItemKinds()}>
        {children}
      </ItemKindsProvider>
    </AgentsContext.Provider>
  );
}

/** A value of its own for what is under it: a test's. */
export function AgentsValueProvider({
  value,
  children,
}: {
  readonly value: AgentsValue;
  readonly children: ReactNode;
}) {
  const store = usePublishedStore(value);
  return (
    <AgentsContext.Provider value={store}>{children}</AgentsContext.Provider>
  );
}

const noSubscribe = () => () => undefined;

export function useAgents(): AgentsValue {
  const source = useContext(AgentsContext);
  if (!source) throw new Error("useAgents must be used inside AgentsProvider");
  return useSyncExternalStore(source.subscribe, source.get);
}

/**
 * One part of `useAgents()`: its reader is drawn again only when that part
 * changes, not when another does.
 */
export function useAgentsPart<K extends keyof AgentsValue>(
  key: K,
): AgentsValue[K] {
  const source = useContext(AgentsContext);
  if (!source)
    throw new Error("useAgentsPart must be used inside AgentsProvider");
  return useSyncExternalStore(source.subscribe, () => source.get()[key]);
}

/**
 * `useAgentsPart`, or undefined outside the provider: for a part drawn
 * both on the screen and alone (a fork's row in a test).
 */
export function useAgentsPartIfAny<K extends keyof AgentsValue>(
  key: K,
): AgentsValue[K] | undefined {
  const source = useContext(AgentsContext);
  return useSyncExternalStore(source?.subscribe ?? noSubscribe, () =>
    source === undefined ? undefined : source.get()[key],
  );
}
