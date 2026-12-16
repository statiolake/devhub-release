import { useEffect, useRef, useState } from "react";
import type { Transcript } from "../../model/conversation";
import {
  type Activity,
  activityLabel,
  deriveActivity,
  estimateTokens,
  formatElapsed,
  formatTokens,
} from "./activity";
import { useSourceNow } from "./sourceClock";

/** How long the line takes to fade out once the turn ends (`--motion-base`). */
export const ACTIVITY_EXIT_MS = 180;

/**
 * The line at the end of the transcript while a turn runs, as the CLI draws
 * it: a pulsing indicator, what the Agent is doing, how long the turn has
 * taken and roughly how much it has written. The time is counted from the
 * turn's recorded start (`Transcript.turnStartedAt`), so it reads the same
 * on a page opened in the middle of the turn; a turn whose start nothing
 * recorded shows none. It is the transcript's last
 * child, so a following transcript keeps it in view and one scrolled up is
 * not moved. When the turn ends it fades for a moment, then is gone, its
 * room kept empty for the next turn's line.
 *
 * While DevHub still reads the conversation's past (`isRestoring`) the line
 * says so in place of any turn's, and goes the same way once the reader says
 * the past is all there: a conversation opened again, or gone on with by
 * `/resume`, never looks whole while it is not. Before anything of it has
 * been read it is the transcript's only line.
 */
export function ActivityLine({
  transcript,
}: {
  readonly transcript: Transcript;
}) {
  const activity = deriveActivity(transcript);
  const running = activity !== undefined;
  const now = useSourceNow(running);
  // The last activity and its turn's start, kept through the fade-out after
  // the turn ends, so the fading line still says how long it took.
  const last = useRef<
    | { readonly activity: Activity; readonly startedAt: number | undefined }
    | undefined
  >(undefined);
  const [, setGone] = useState(0);
  if (activity !== undefined)
    last.current = { activity, startedAt: transcript.turnStartedAt };
  useEffect(() => {
    if (running || last.current === undefined) return;
    const timer = setTimeout(() => {
      last.current = undefined;
      setGone((count) => count + 1);
    }, ACTIVITY_EXIT_MS);
    return () => clearTimeout(timer);
  }, [running]);
  const shown = last.current?.activity;
  const startedAt = last.current?.startedAt;
  // Idle, its room is kept (`conversation-activity-slot`, as tall as the
  // line): a line that came and went with each turn lengthened the
  // transcript as the turn began and shortened it as it ended, and a
  // transcript followed to its end moved by that much both times.
  if (shown === undefined)
    return <div className="conversation-activity-slot" aria-hidden="true" />;
  const label = activityLabel(shown);
  const tokens = estimateTokens(transcript);
  // The past being read is no turn: nothing of one is counted.
  const meta =
    shown.phase === "restoring"
      ? ""
      : [
          ...(startedAt === undefined ? [] : [formatElapsed(now - startedAt)]),
          ...(tokens > 0 ? [`↓ ~${formatTokens(tokens)} トークン`] : []),
        ].join(" · ");
  return (
    <div
      className="conversation-activity"
      data-phase={shown.phase}
      data-leaving={activity === undefined || undefined}
      role="status"
      aria-live="off"
    >
      {shown.phase === "permission" ? (
        <span className="conversation-activity-waiting" aria-hidden="true" />
      ) : (
        <span className="mac-spinner" aria-hidden="true" />
      )}
      {/* Keyed by its words, so a new phase fades in rather than snapping. */}
      <span key={label} className="conversation-activity-label">
        {label}
      </span>
      <span className="conversation-activity-meta">{meta}</span>
    </div>
  );
}
