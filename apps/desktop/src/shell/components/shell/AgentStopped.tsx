/**
 * Why an Agent does not go on, where it would be: the page's own state for as
 * long as it holds. Its page's notice (`model/agentFailureNotice.ts`) says the
 * same as it happens and goes; both are drawn from the same words, and an
 * answer is the same operation.
 */

import type {
  AgentFailureNotice,
  AgentFailureRemedy,
} from "../../../model/agentFailureNotice";
import { Failure, type SurfaceAction } from "./SurfaceState";

/** An Agent's failure as its page draws it. The same object while it says the same. */
export interface Stopped extends AgentFailureNotice {
  /** Carry out one of `remedies`. */
  readonly answer: (remedy: AgentFailureRemedy) => void;
}

export function AgentStopped({
  stopped: { remedies, answer, ...words },
  keysElsewhere = false,
}: {
  readonly stopped: Stopped;
  /** As `Failure`'s. */
  readonly keysElsewhere?: boolean;
}) {
  const action = (one: (typeof remedies)[number]): SurfaceAction => ({
    label: one.label,
    run: () => answer(one.remedy),
  });
  // The way on and the way out: the first, and the last where there is another.
  const [on, ...others] = remedies;
  const out = others.at(-1);
  return (
    <Failure
      {...words}
      actions={{
        ...(on === undefined ? {} : { primary: action(on) }),
        ...(out === undefined ? {} : { quiet: action(out) }),
      }}
      keysElsewhere={keysElsewhere}
    />
  );
}
