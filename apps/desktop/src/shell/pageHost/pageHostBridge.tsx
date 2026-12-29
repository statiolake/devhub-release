/**
 * The page host a component is drawn in: its instance (`RegionInstanceWire`)
 * and the half of the window's bridge bound to it (`ShellBridge.pageHost`).
 *
 * One document draws every Workspace's page host, so what one of them asks
 * carries its instance, and what main pushes to one reaches that one only.
 */

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { PageHostBridge } from "../../ipc/contract";
import { shellBridge } from "../window/bridge";

export interface PageHostRegion {
  readonly instance: number;
  readonly bridge: PageHostBridge;
}

const PageHostContext = createContext<PageHostRegion | undefined>(undefined);

export function PageHostProvider({
  instance,
  bridge,
  children,
}: Pick<PageHostRegion, "instance"> & {
  /** A test's stand-in; the window's bridge for `instance` otherwise. */
  readonly bridge?: PageHostRegion["bridge"];
  readonly children: ReactNode;
}) {
  const value = useMemo(
    (): PageHostRegion => ({
      instance,
      bridge: bridge ?? shellBridge().pageHost(instance),
    }),
    [instance, bridge],
  );
  return (
    <PageHostContext.Provider value={value}>
      {children}
    </PageHostContext.Provider>
  );
}

/** The page host this is drawn in. */
export function usePageHost(): PageHostRegion {
  const region = useContext(PageHostContext);
  if (region === undefined)
    throw new Error("a page's part drawn outside its page host");
  return region;
}
