/**
 * What the Agents' panes read besides the snapshot, and the calls they make.
 *
 * The appearance its terminals are drawn at, and what the Smart Buttons
 * read: the repository status their conditions are decided from and the
 * configured actions they say; the Orchestrator's board, with what its status
 * items say of GitHub and of the plan's limits. All of it is the document's
 * Model's (`model/documentModel.ts`); what of the snapshot a pane draws it
 * selects from the Model itself (`AgentPane.tsx`). Nothing else — no agent
 * profiles, no workspace picker, no window title, no notices. Its bridge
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
import type { AppIntentWire, AppOutcomeWire } from "../../ipc/appShell";
import type { AgentFailureRemedy } from "../../model/agentFailureNotice";
import { usePublishedStore } from "../model/publishedValue";
import { shellBridge } from "../window/bridge";
import {
  documentModel,
  partsOf,
  type Model,
  type DocumentPart,
} from "../model/documentModel";
import { ItemKinds, ItemKindsProvider } from "../conversation/itemKinds";

/**
 * The parts of the Model it holds: the Smart Buttons' conditions are read
 * from the repositories, and a row of buttons stands for as long as its pane
 * does, so the configured actions are read as they are now.
 */
const PARTS = [
  "appearance",
  "repositoryStatus",
  "agentActions",
  "board",
  "githubStatus",
  "usageLimits",
] as const satisfies readonly DocumentPart[];

export interface AgentsValue extends Pick<Model, (typeof PARTS)[number]> {
  readonly dispatch: (
    intent: AppIntentWire,
  ) => Promise<AppOutcomeWire | undefined>;
  /** Say one of the configured actions to a running Agent. Queued, not sent. */
  readonly runAgentAction: (
    agentId: string,
    actionId: string,
  ) => Promise<AppOutcomeWire>;
  /** A remedy pressed on an Agent's failure notice (`model/agentFailureNotice.ts`), carried out in main. */
  readonly answerAgentFailure: (
    agentId: string,
    remedy: AgentFailureRemedy,
  ) => Promise<void>;
  /** Hand a failure to main. What arrived is never raised again. */
  readonly reportFailure: (error: unknown) => void;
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

const sources = new WeakMap<object, AgentsSource>();

/** The value, from the document's Model: a new object only when a part moved. */
function modelSource(): AgentsSource {
  const bridge = shellBridge();
  const known = sources.get(bridge);
  if (known !== undefined) return known;
  const model = documentModel(bridge);
  const calls = {
    dispatch: (intent: AppIntentWire) => model.dispatch(intent),
    /**
     * The snapshot comes back with the outcome, so what the action changed
     * is drawn by the time it is answered.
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
      const from = held?.from;
      if (
        held !== undefined &&
        PARTS.every((part) => from?.[part] === now[part])
      )
        return held.value;
      held = {
        from: now,
        value: { ...calls, ...partsOf(now, PARTS) },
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
 * both on the screen and alone (words that name a task, in a test).
 */
export function useAgentsPartIfAny<K extends keyof AgentsValue>(
  key: K,
): AgentsValue[K] | undefined {
  const source = useContext(AgentsContext);
  return useSyncExternalStore(source?.subscribe ?? noSubscribe, () =>
    source === undefined ? undefined : source.get()[key],
  );
}
