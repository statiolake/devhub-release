import { useNow } from "../useNow";
import { createContext, useContext } from "react";

/**
 * The clock every duration the conversation draws is counted by: that of the
 * side which recorded the instants, not the page's own, which on a phone may be
 * minutes off. `lead` is how far it is ahead of the page's, in ms, learned
 * once, on attaching (`Transcript.asOf`).
 *
 * A readout never has a clock of its own: nothing starts counting when a
 * component mounts. And nothing counts off screen: a pane kept but hidden
 * (`shown` false) draws no readout, so its clock stands until it is shown.
 */
export const SourceClock = createContext<{
  readonly lead: number;
  readonly shown: boolean;
}>({ lead: 0, shown: true });

export function sourceClockLead(asOf: number | undefined): number {
  return asOf === undefined ? 0 : asOf - Date.now();
}

export function useSourceNow(ticking: boolean): number {
  const { lead, shown } = useContext(SourceClock);
  return useNow(1000, ticking && shown) + lead;
}
