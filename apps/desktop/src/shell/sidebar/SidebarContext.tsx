/**
 * What the Sidebar holds, and the whole of it.
 *
 * The projection it lists, the appearance it draws at, the agent profiles its
 * `+` offers, the repository status its rows letter, and the four calls a row
 * makes. Nothing else — no notices, no modal set, no workspace picker
 * candidates, no window title. Its bridge cannot spell those either; see
 * `SidebarBridge` in `ipc/contract.ts` and `preload/sidebar.ts`.
 *
 * What is *not* here and used to be: `subscribeNativeError`. Every page took
 * it while one provider served them all, and a page that is told a failure and
 * has nowhere to put it has only one thing left to do with it, which is hand
 * it back. The Sidebar raises what began here and draws none of it.
 */

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import type {
  AgentProfiles,
  AppAppearance,
  AppIntent,
  AppOutcome,
} from "../../ipc/appShell";
import type {
  OrchestratorBoardWire,
  RepositoryStatusWire,
  UsageLimitsWire,
} from "../../ipc/contract";
import { shellBridge } from "../window/bridge";
import { documentModel, useModel } from "../model/documentModel";

export interface SidebarValue {
  readonly appearance: AppAppearance | undefined;
  readonly dispatch: (intent: AppIntent) => Promise<AppOutcome | undefined>;
  readonly agentProfiles: AgentProfiles;
  readonly repositoryStatus: RepositoryStatusWire;
  /** Claude's and Codex's rate limits, for the readout at the foot. */
  readonly usageLimits: UsageLimitsWire;
  /** The Orchestrator board: what its row counts. */
  readonly board: OrchestratorBoardWire;
  /** Get rid of a workspace, whatever kind. **The one path**; see the bridge. */
  readonly closeWorkspace: (workspaceId: string) => void;
  /** A destination a row named, in that row's Workspace's browser. */
  readonly openLink: (url: string, workspaceId: string) => void;
  /** Carry an Agent on in its other presentation (the row menu's Continue in …). */
  readonly continueAgent: (agentId: string) => void;
  /** Row menu's Attach Container…: main asks which, on the machine. */
  readonly attachContainer: (workspaceId: string) => void;
  /** Hand a failure to main. What arrived is never raised again. */
  readonly reportFailure: (error: unknown) => void;
}

/** Whether the chord prefix is armed, as main last said. False until it does. */
export function useChordArmed(): boolean {
  return useModel(["chordArmed"], (model) => model.chordArmed);
}

export const SidebarContext = createContext<SidebarValue | null>(null);

export function useSidebar(): SidebarValue {
  const value = useContext(SidebarContext);
  if (!value) {
    throw new Error("useSidebar must be used inside SidebarProvider");
  }
  return value;
}

/**
 * The column's one way to raise an intent.
 *
 * Every control in the Sidebar raises intents and none of them waits for the
 * answer — the answer is the page's, not the button's: the model client
 * applies the snapshot, puts a `confirmation_required` on the modal layer and
 * hands a failure to main. So this is the whole of what a control needs, and
 * it is a hook rather than a prop threaded down from the page.
 *
 * It used to be a prop. `SidebarApp` built one out of the raw bridge and
 * passed it through five components, while `useSidebar().dispatch` sat beside
 * it saying the same thing — and the two disagreed, because only one of them
 * read the outcome. Stopping a busy Agent from its row was answered with a
 * confirmation that the prop threw away, so the question was never asked, the
 * one-shot confirmation was stranded in main and the button did nothing at all
 * (`ffe77f3`). One path cannot drift from itself.
 */
export function useSidebarDispatch(): (intent: AppIntent) => void {
  const { dispatch } = useSidebar();
  return useCallback(
    (intent: AppIntent) => {
      void dispatch(intent);
    },
    [dispatch],
  );
}

export function SidebarProvider({ children }: { children: ReactNode }) {
  // Each part of the Model the column reads besides the snapshot (which it
  // is handed by its page, `SidebarApp.tsx`).
  const appearance = useModel(["appearance"], (model) => model.appearance);
  const repositoryStatus = useModel(
    ["repositoryStatus"],
    (model) => model.repositoryStatus,
  );
  const agentProfiles = useModel(
    ["agentProfiles"],
    (model) => model.agentProfiles,
  );
  const usageLimits = useModel(["usageLimits"], (model) => model.usageLimits);
  const board = useModel(["board"], (model) => model.board);

  // The calls, the same for the column's life. This page draws no modals:
  // a confirmation goes to main, which puts it on the modal layer (the
  // Model's default).
  const calls = useMemo(() => {
    const bridge = shellBridge();
    const model = documentModel(bridge);
    return {
      dispatch: (intent: AppIntent) => model.dispatch(intent),
      closeWorkspace: (workspaceId: string) => {
        void bridge.closeWorkspace(workspaceId).catch(model.raise);
      },
      openLink: (url: string, workspaceId: string) => {
        void bridge.openLink(url, { workspaceId }).catch(model.raise);
      },
      continueAgent: (agentId: string) => {
        void bridge.continueAgent(agentId).catch(model.raise);
      },
      attachContainer: (workspaceId: string) => {
        void bridge.attachContainer(workspaceId).catch(model.raise);
      },
      reportFailure: model.raise,
    };
  }, []);

  const value = useMemo<SidebarValue>(
    () => ({
      ...calls,
      appearance,
      agentProfiles,
      repositoryStatus,
      usageLimits,
      board,
    }),
    [calls, agentProfiles, appearance, board, repositoryStatus, usageLimits],
  );

  return (
    <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>
  );
}
