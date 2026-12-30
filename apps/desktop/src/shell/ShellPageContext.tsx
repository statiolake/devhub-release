/** The calls the shell region's empty states and title bar make. */

import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import { shellBridge } from "./window/bridge";
import { windowCalls, type WindowCalls } from "./model/windowCalls";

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
