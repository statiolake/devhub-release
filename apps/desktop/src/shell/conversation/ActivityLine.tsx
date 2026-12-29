import { useEffect, useRef, useState } from "react";
import { timeLength, tokenWords } from "../../model/amounts";
import type { Transcript } from "../../model/conversation";
import {
  type Activity,
  activityLabel,
  deriveActivity,
  estimateTokens,
} from "./activity";
import { Waiting } from "../components/shell/SurfaceState";
import { useSourceNow } from "./sourceClock";
import { motionMs } from "../motion";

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
 * While what the conversation waits for is not there (its Agent's start, its
 * past being read: `isRestoring`) the wait stands here in place of any turn's
 * line: a conversation opened again, or gone on with by `/resume`, never
 * looks whole while it is not. Before anything of it is drawn the wait is the
 * transcript's own, in its middle (`ConversationSurface`), and nothing is
 * said here.
 */
export function ActivityLine({
  transcript,
  partial,
  awaited,
}: {
  readonly transcript: Transcript;
  /** The page has only its end (`isRestoring`). */
  readonly partial: boolean;
  /** What the conversation waits for, said here; absent: nothing is. */
  readonly awaited: string | undefined;
}) {
  const activity = deriveActivity(transcript, partial);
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
    }, motionMs("--motion-exit"));
    return () => clearTimeout(timer);
  }, [running]);
  if (awaited !== undefined)
    return (
      <div className="conversation-activity-slot">
        <Waiting key={awaited} line label={awaited} />
      </div>
    );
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
  const meta = [
    ...(startedAt === undefined
      ? []
      : [timeLength(now - startedAt, { running: true })]),
    ...(tokens > 0 ? [`↓ ~${tokenWords(tokens)}`] : []),
  ].map((fact, index) => (index === 0 ? fact : ` · ${fact}`));
  return (
    <div
      className="conversation-activity"
      data-phase={shown.phase}
      data-leaving={activity === undefined || undefined}
      role="status"
      aria-live="off"
    >
      <ActivityMark waiting={shown.phase === "asking"} />
      {/* Keyed by its words, so a new phase fades in rather than snapping. */}
      <span key={label} className="conversation-activity-label">
        {label}
      </span>
      <span className="conversation-activity-facts">
        {meta.map((fact, index) => (
          <span key={index}>{fact}</span>
        ))}
      </span>
    </div>
  );
}

/** The mark an activity line starts with: at work, or waiting for someone. */
export function ActivityMark({ waiting }: { readonly waiting: boolean }) {
  return waiting ? (
    <span
      className="mac-dot conversation-activity-waiting"
      aria-hidden="true"
    />
  ) : (
    <span className="mac-spinner" aria-hidden="true" />
  );
}
