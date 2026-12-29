/**
 * A transcript drawn on its own: its scroll, which follows the end while it is
 * there (`followScroll.ts`), and the way back down while it is not. A
 * subagent's pane, 横の質問 and the group chat are this; the conversation's
 * own is the same parts with its entries' chunks and its find
 * (`ConversationSurface.tsx`).
 */

import { useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import { BackToEnd } from "../components/BackToEnd";
import { useFollowScroll } from "./followScroll";
import { useFreshEntries } from "./freshEntries";

export interface TranscriptEnd {
  /** Go to the end, and follow it: what a message sent does. */
  readonly jump: () => void;
}

export function FollowedTranscript({
  end,
  revision,
  hidden,
  folded = hidden,
  kept,
  log,
  className = "",
  empty,
  children,
}: {
  readonly end?: Ref<TranscriptEnd>;
  /** Changes whenever what it draws does. */
  readonly revision: unknown;
  /** Not on view. */
  readonly hidden: boolean;
  /** Drawn nowhere, though what it is in is on view. */
  readonly folded?: boolean;
  /** The name its place is kept under while it is not mounted (`keptViews.ts`). */
  readonly kept?: string;
  /** What it is a log of, where nothing around it says so. */
  readonly log?: string;
  readonly className?: string;
  /** Drawn in its place while there is nothing in it. */
  readonly empty?: ReactNode;
  readonly children: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const arrivals = useFreshEntries(content, revision);
  const { following, unseen, jumpToLatest } = useFollowScroll({
    scroller,
    content,
    hidden,
    revision,
    arrivals,
    ...(kept === undefined ? {} : { kept }),
  });
  useImperativeHandle(end, () => ({ jump: jumpToLatest }), [jumpToLatest]);
  return (
    <div className="conversation-body" hidden={folded}>
      <div
        className="conversation-scroll"
        ref={scroller}
        {...(log === undefined ? {} : { role: "log", "aria-label": log })}
      >
        {empty}
        <div className="conversation-follow">
          <div
            className={`conversation-transcript conversation-selectable ${className}`.trim()}
            ref={content}
          >
            {children}
          </div>
        </div>
      </div>
      {following ? null : <BackToEnd unseen={unseen} onPress={jumpToLatest} />}
    </div>
  );
}
