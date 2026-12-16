import { createContext, useContext, useEffect, useState } from "react";

/**
 * The clock every duration the conversation draws is counted by.
 *
 * An instant in a transcript (a turn's start, a background task's, a
 * workflow agent's) is recorded where the event happened, by that side's
 * clock. A readout is that instant taken from now — by the same clock, not
 * the page's own, which on a phone may be minutes off. The page learns the
 * difference once, on attaching (`Transcript.asOf`), and this is it: how far
 * the conversation's clock is ahead of the page's, in ms.
 *
 * A readout never has a clock of its own: nothing here starts counting when
 * a component mounts. And nothing counts off screen: a pane kept but hidden
 * (`shown` false) draws no readout, so its clock stands until it is shown.
 */
export const SourceClock = createContext<{
  readonly lead: number;
  readonly shown: boolean;
}>({ lead: 0, shown: true });

/** `asOf` (`Transcript.asOf`) read now: how far its clock is ahead of the page's. */
export function sourceClockLead(asOf: number | undefined): number {
  return asOf === undefined ? 0 : asOf - Date.now();
}

/**
 * The time now by the conversation's clock, moving once a second while
 * `ticking` and on screen.
 */
export function useSourceNow(ticking: boolean): number {
  const { lead, shown } = useContext(SourceClock);
  const [now, setNow] = useState(() => Date.now() + lead);
  const counting = ticking && shown;
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now() + lead);
    const timer = window.setInterval(() => setNow(Date.now() + lead), 1000);
    return () => window.clearInterval(timer);
  }, [counting, lead]);
  return now;
}
