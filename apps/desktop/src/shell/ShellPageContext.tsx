/**
 * The shell region's calls: the four the three empty states and the title
 * bar make. What the region draws — the title bar's name, the projection
 * the states are read off — each part reads from the document's Model
 * where it is drawn, so a change of one redraws only its reader.
 */

import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import { shellBridge } from "./window/bridge";
import { windowCalls, type WindowCalls } from "./model/windowCalls";

/**
 * The calls the shell region makes. What it draws it reads from the
 * document's Model (`model/documentModel.ts`), each part where it is drawn.
 */
export interface ShellPageValue extends WindowCalls {
  readonly chooseWorkspaceFolder: () => Promise<string | undefined>;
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
  const value = useMemo<ShellPageValue>(
    () => ({
      ...windowCalls(),
      chooseWorkspaceFolder: () => shellBridge().chooseWorkspaceFolder(),
    }),
    [],
  );
  return (
    <ShellPageContext.Provider value={value}>
      {children}
    </ShellPageContext.Provider>
  );
}
