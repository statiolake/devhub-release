/**
 * What the Agents' panes read besides the snapshot, and the calls they make.
 *
 * All of it is the document's Model's (`model/documentModel.ts`); what of the
 * snapshot a pane draws it selects from the Model itself (`AgentPane.tsx`).
 */

import type { AgentId } from "../../model/ids";
import { type ReactNode } from "react";
import type { PageIntent } from "../../ipc/appShell";
import type { AgentsBridge } from "../../ipc/contract";
import type { WindowCalls } from "../model/windowCalls";
import type { AgentFailureRemedy } from "../../model/agentFailureNotice";
import {
  createPublishedContext,
  type PublishedSource,
} from "../model/publishedValue";
import {
  documentModel,
  partsOf,
  type Model,
  type DocumentPart,
  onePerDocument,
} from "../model/documentModel";
import { ItemKinds, ItemKindsProvider } from "../conversation/itemKinds";

/**
 * A row of Smart Buttons stands for as long as its pane does, so the configured
 * actions are read as they are now.
 */
const PARTS = [
  "appearance",
  "repositoryStatus",
  "agentActions",
  "board",
  "githubStatus",
  "usageLimits",
] as const satisfies readonly DocumentPart[];

export interface AgentsValue
  extends Pick<Model, (typeof PARTS)[number]>,
    Pick<WindowCalls, "dispatch" | "reportFailure">,
    Pick<AgentsBridge, "runAgentAction" | "answerAgentFailure"> {}

/**
 * Read from the document's Model, or from what a test put under
 * `AgentsValueProvider`.
 */
const Agents = createPublishedContext<AgentsValue>();

/** A new object only when a part moved. */
const modelSource = onePerDocument((bridge): PublishedSource<AgentsValue> => {
  const model = documentModel(bridge);
  const calls = {
    dispatch: (intent: PageIntent) => model.dispatch(intent),
    /**
     * The snapshot comes back with the outcome, so what the action changed
     * is drawn by the time it is answered.
     */
    runAgentAction: async (agentId: AgentId, actionId: string) => {
      const outcome = await bridge.runAgentAction(agentId, actionId);
      model.applySnapshot(outcome.snapshot);
      return outcome;
    },
    answerAgentFailure: (agentId: AgentId, remedy: AgentFailureRemedy) =>
      bridge.answerAgentFailure(agentId, remedy),
    reportFailure: model.raise,
  };
  let held: { from: Model; value: AgentsValue } | undefined;
  const source: PublishedSource<AgentsValue> = {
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
  return source;
});

/** One for the document, so that every surface of it shares what was read. */
const documentItemKinds = onePerDocument(
  (bridge) =>
    new ItemKinds(
      (items) => bridge.resolveItemKinds(items),
      documentModel(bridge).raise,
    ),
);

export function AgentsProvider({ children }: { children: ReactNode }) {
  return (
    <Agents.Context.Provider value={modelSource()}>
      <ItemKindsProvider value={documentItemKinds()}>
        {children}
      </ItemKindsProvider>
    </Agents.Context.Provider>
  );
}

/** For a test. */
export const AgentsValueProvider = Agents.Provider;

export function useAgents(): AgentsValue {
  const value = Agents.useValue();
  if (value === undefined) throw new Error("no AgentsProvider is above this");
  return value;
}

export const { usePart: useAgentsPart, usePartIfAny: useAgentsPartIfAny } =
  Agents;
