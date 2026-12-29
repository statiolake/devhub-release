/**
 * Why an Agent does not go on, where it would be: the page's own state for as
 * long as it holds. Its page's notice (`model/agentFailureNotice.ts`) says the
 * same as it happens and goes; both are drawn from the same words, and an
 * answer is the same operation. One that only has not started has no
 * notice: this is where it is said.
 */

import type {
  AgentFailureNotice,
  AgentFailureRemedy,
} from "../../../model/agentFailureNotice";
import { noticeLevelOf, type Wording } from "../../../model/notice";
import {
  Empty,
  Failure,
  type SurfaceAction,
  type SurfaceAnswers,
} from "./SurfaceState";

/** An Agent's failure as its page draws it. The same object while it says the same. */
export interface Stopped extends AgentFailureNotice {
  /** Carry out one of `remedies`. */
  readonly answer: (remedy: AgentFailureRemedy) => void;
}

/** `Failure`'s words and answers where nothing failed. */
function Unstarted({
  summary,
  detail,
  actions,
  keysElsewhere,
}: Wording & {
  readonly actions: SurfaceAnswers;
  readonly keysElsewhere: boolean;
}) {
  return (
    <Empty
      glyph={null}
      title={summary}
      message={detail}
      actions={actions}
      keysElsewhere={keysElsewhere}
    />
  );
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
  // Nothing failed where it is no error (`onlyNotStarted`): said quietly.
  const Said = noticeLevelOf(words) === "info" ? Unstarted : Failure;
  // The way on and the way out: the first, and the last where there is another.
  const [on, ...others] = remedies;
  const out = others.at(-1);
  return (
    <Said
      {...words}
      actions={{
        ...(on === undefined ? {} : { primary: action(on) }),
        ...(out === undefined ? {} : { quiet: action(out) }),
      }}
      keysElsewhere={keysElsewhere}
    />
  );
}
