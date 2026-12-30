/**
 * Why an Agent does not go on, where it would be, for as long as it holds. Its
 * page's notice (`model/agentFailureNotice.ts`) says the same; one that only
 * has not started has no notice, and is said here alone.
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

/** The same object while it says the same. */
export interface Stopped extends AgentFailureNotice {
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
