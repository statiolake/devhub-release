/**
 * The right area a component is drawn in: its instance (`RegionInstanceWire`)
 * and the half of the window's bridge bound to it (`ShellBridge.side`).
 *
 * One document draws every Workspace's right area, so what one of them asks
 * carries its instance, and what main pushes to one reaches that one only.
 */

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { SideBridge } from "../../ipc/contract";
import { shellBridge } from "../window/bridge";

export interface SideRegion {
  readonly instance: number;
  readonly bridge: SideBridge;
  /**
   * The browser's page slot was drawn (or went): where the tab in front is
   * seen (`webviewLayer.ts`).
   */
  readonly slot: (element: HTMLElement | null) => void;
}

const SideRegionContext = createContext<SideRegion | undefined>(undefined);

/** No page slot: a test's area, drawn without the window's webviews. */
const NO_SLOT = (): void => undefined;

export function SideRegionProvider({
  instance,
  bridge,
  slot = NO_SLOT,
  children,
}: {
  readonly instance: number;
  /** A test's stand-in; the window's bridge for `instance` otherwise. */
  readonly bridge?: SideBridge;
  readonly slot?: (element: HTMLElement | null) => void;
  readonly children: ReactNode;
}) {
  const value = useMemo(
    (): SideRegion => ({
      instance,
      bridge: bridge ?? shellBridge().side(instance),
      slot,
    }),
    [instance, bridge, slot],
  );
  return (
    <SideRegionContext.Provider value={value}>
      {children}
    </SideRegionContext.Provider>
  );
}

/** The right area this is drawn in. */
export function useSideRegion(): SideRegion {
  const region = useContext(SideRegionContext);
  if (region === undefined)
    throw new Error("a right area's part drawn outside its right area");
  return region;
}
