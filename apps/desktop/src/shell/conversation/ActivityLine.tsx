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
 * The time is counted from the turn's recorded start
 * (`Transcript.turnStartedAt`), so it reads the same on a page opened in the
 * middle of the turn.
 *
 * While what the conversation waits for is not there (`awaited`) the wait
 * stands here in place of any turn's line: a conversation opened again, or gone
 * on with by `/resume`, never looks whole while it is not.
 */
export function ActivityLine({
  transcript,
  partial,
  awaited,
}: {
  readonly transcript: Transcript;
  readonly partial: boolean;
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
  // Idle, its room is kept (`docs/motion.md`, "What comes and goes with a state
  // keeps its room").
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
