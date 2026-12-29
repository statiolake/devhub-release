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
 * `preload/shell.ts`.
 *
 * The terminal transport is not here and does not need to be: frames arrive
 * per surface, `channelId` is the routing key, and `terminal/client.ts` reads
 * the same bridge directly from wherever a pane is mounted.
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

export interface AgentsValue
  extends Pick<Model, (typeof PARTS)[number]>,
    Pick<WindowCalls, "dispatch" | "reportFailure">,
    Pick<AgentsBridge, "runAgentAction" | "answerAgentFailure"> {}

/**
 * The value read from the document's Model, or from what a test put under
 * `AgentsValueProvider`. A reader takes one part of it and is drawn again
 * only when that part changes (`useAgentsPart`).
 */
const Agents = createPublishedContext<AgentsValue>();

/** The value, from the document's Model: a new object only when a part moved. */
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

/**
 * The document's one reader of what GitHub references are
 * (`conversation/itemKinds.ts`): a number is a pull request or an Issue for
 * good, so every surface of the document shares what was read.
 */
const documentItemKinds = onePerDocument(
  (bridge) =>
    new ItemKinds(
      (items) => bridge.resolveItemKinds(items),
      documentModel(bridge).raise,
    ),
);

/** The Agents' value for everything under it, read from the document's Model. */
export function AgentsProvider({ children }: { children: ReactNode }) {
  return (
    <Agents.Context.Provider value={modelSource()}>
      <ItemKindsProvider value={documentItemKinds()}>
        {children}
      </ItemKindsProvider>
    </Agents.Context.Provider>
  );
}

/** A value of its own for what is under it: a test's. */
export const AgentsValueProvider = Agents.Provider;

export function useAgents(): AgentsValue {
  const value = Agents.useValue();
  if (value === undefined) throw new Error("no AgentsProvider is above this");
  return value;
}

export const { usePart: useAgentsPart, usePartIfAny: useAgentsPartIfAny } =
  Agents;
