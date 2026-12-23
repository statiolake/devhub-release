/**
 * The shell region's calls: the four the three empty states and the title
 * bar make. What the region draws — the title bar's name, the projection
 * the states are read off — each part reads from the document's Model
 * where it is drawn, so a change of one redraws only its reader.
 */

import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import type { AppIntentWire, AppOutcomeWire } from "../ipc/appShell";
import { shellBridge } from "./window/bridge";
import { documentModel } from "./model/documentModel";

/**
 * The calls the shell region makes. What it draws it reads from the
 * document's Model (`model/documentModel.ts`), each part where it is drawn.
 */
export interface ShellPageValue {
  readonly dispatch: (
    intent: AppIntentWire,
  ) => Promise<AppOutcomeWire | undefined>;
  /** Get rid of a workspace, whatever kind. **The one path**; see the bridge. */
  readonly closeWorkspace: (workspaceId: string) => void;
  readonly chooseWorkspaceFolder: () => Promise<string | undefined>;
  /** Hand a failure to main. What arrived is never raised again. */
  readonly reportFailure: (error: unknown) => void;
}

export const ShellPageContext = createContext<ShellPageValue | null>(null);

export function useShellPage(): ShellPageValue {
  const value = useContext(ShellPageContext);
  if (!value) {
    throw new Error("useShellPage must be used inside ShellPageProvider");
  }
  return value;
}

export function ShellPageProvider({ children }: { children: ReactNode }) {
  const value = useMemo<ShellPageValue>(() => {
    const bridge = shellBridge();
    const model = documentModel(bridge);
    return {
      // This page draws no modals; a confirmation goes to main, which puts
      // it on the modal layer (the Model's default).
      dispatch: (intent) => model.dispatch(intent),
      closeWorkspace: (workspaceId) => {
        void bridge.closeWorkspace(workspaceId).catch(model.raise);
      },
      chooseWorkspaceFolder: () => bridge.chooseWorkspaceFolder(),
      reportFailure: model.raise,
    };
  }, []);
  return (
    <ShellPageContext.Provider value={value}>
      {children}
    </ShellPageContext.Provider>
  );
}
