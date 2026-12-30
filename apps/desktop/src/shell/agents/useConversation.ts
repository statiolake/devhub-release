import { oncePerFrame } from "../oncePerFrame";
import type { AgentId, WorkspaceId } from "../../model/ids";
import { selectedWorkspace } from "../../model/sidebarOrder";
import { eventPlace } from "../../ipc/conversation";
import { type Drawn, Outbox } from "../conversation/outbox";
import {
  type ConversationEvent,
  type Transcript,
  UNREAD_TRANSCRIPT,
} from "../../model/conversation";
import { TranscriptFold } from "../../model/transcriptFold";
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { Unread } from "../useReading";
import { shellBridge } from "../window/bridge";
import { useRenderService } from "../conversation/render/useRendered";
import { keptEntry } from "../conversation/followScroll";
import { contextOf, useModel } from "../model/documentModel";
import { flushSync } from "react-dom";
import { prepareAhead } from "../conversation/prepareAhead";
import { openingAnswers } from "../conversation/entryChunks";
import { perfProbe } from "../perfProbe";
import { startupMark } from "../startupMarks";
import { sourceClockLead } from "../conversation/sourceClock";
import { failureWords } from "../failure";

/**
 * What is drawn until the first attachment answers: `connecting`, its past
 * still to be read, which is what the Agent is to this page until then.
 */
const UNREAD: Drawn & { readonly partial: boolean } = {
  partial: false,
  transcript: UNREAD_TRANSCRIPT,
  attachment: 0,
  revision: -1,
};

/**
 * The Agent's transcript as main holds it, kept current, with what was sent and
 * asked from here that it does not show yet (`Outbox`).
 *
 * `draft` is the unsent one main kept for this Agent, `undefined` until the
 * attachment answers. It is the first attachment's: from then on what is typed
 * is this page's to know, and attaching again brings nothing back.
 *
 * Events that arrive before the answer are held and folded after it. A gap in
 * the revisions is a broken promise of main's, reported rather than folded
 * over.
 *
 * Every event is folded the moment it arrives, so an event the fold refuses is
 * refused at that event and not a frame later. What is drawn is published at
 * most once per animation frame, as a streaming answer sends a delta per token.
 *
 * A hidden pane folds and publishes nothing (`docs/process-model.md`, "What
 * keeps the idle cost down"); coming on screen publishes what the fold holds
 * then, in the same render. What it would open on is made ready while the page
 * is idle (`prepareAhead.ts`), from the fold: `kept` names the place it opens
 * at.
 */
export function useConversation(
  agentId: AgentId,
  workspaceId: WorkspaceId,
  reportFailure: (error: unknown) => void,
  hidden: boolean,
  kept: string,
  /** There is nothing to attach to. */
  ended: boolean,
  /** `ended`, for what runs later. */
  gone: RefObject<boolean>,
): {
  readonly transcript: Transcript;
  /** The page has only its end yet (`ConversationAttachment.partial`). */
  readonly partial: boolean;
  readonly unread: Unread | undefined;
  readonly outbox: Outbox;
  readonly draft: string | undefined;
  /** How far the conversation's clock is ahead of this page's (`sourceClock`). */
  readonly clockLead: number;
} {
  const [drawn, setDrawn] = useState(UNREAD);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const outbox = useMemo(
    () =>
      new Outbox(
        (message, left) =>
          shellBridge().conversation.send(agentId, message, left),
        redraw,
      ),
    [agentId],
  );
  const [clockLead, setClockLead] = useState(0);
  const [draft, setDraft] = useState<string | undefined>(undefined);
  /**
   * Bumped to attach afresh: the attachment is over (`ConversationApi`), or the
   * person asked for it again after it could not be read.
   */
  const [attachments, setAttachments] = useState(0);
  // One that is there again (its Workspace was away) is attached to afresh:
  // nothing was heard of it meanwhile.
  const [wasEnded, setWasEnded] = useState(ended);
  if (wasEnded !== ended) {
    setWasEnded(ended);
    if (!ended) setAttachments((count) => count + 1);
  }
  const [failed, setFailed] = useState<
    (Pick<Unread, "failure"> & { readonly attachment: number }) | undefined
  >(undefined);
  const failure =
    failed?.attachment === attachments ? failed.failure : undefined;
  const unread = useMemo(
    (): Unread | undefined =>
      failure === undefined
        ? undefined
        : { failure, again: () => setAttachments((count) => count + 1) },
    [failure],
  );
  const hiddenRef = useRef(hidden);
  const publishRef = useRef<() => void>(() => undefined);
  const aheadRef = useRef<() => void>(() => undefined);
  // Before the frame it is shown in is painted, so that what came while it was
  // hidden is in it.
  useLayoutEffect(() => {
    hiddenRef.current = hidden;
    if (hidden) aheadRef.current();
    else publishRef.current();
  }, [hidden]);
  const service = useRenderService();
  // Read before the surface takes it.
  const [opensAt] = useState(() => keptEntry(kept));
  const near = useModel(
    ["snapshot", "preview"],
    ({ snapshot, preview }) =>
      snapshot !== undefined &&
      selectedWorkspace(snapshot, contextOf(snapshot, preview))?.id ===
        workspaceId,
  );
  const nearRef = useRef(near);
  nearRef.current = near;
  useEffect(() => {
    // What the page holds of it stays.
    if (gone.current) return;
    const bridge = shellBridge();
    /** Changed in place between frames (`TranscriptFold`). */
    let current:
      | { fold: TranscriptFold; revision: number; readonly partial: boolean }
      | undefined;
    outbox.attaching(attachments);
    let broken = false;
    /** The transcript last handed to React. */
    let last: Transcript | undefined;
    const hand = (next: Transcript, revision: number, partial: boolean) => {
      last = next;
      setDrawn({
        transcript: next,
        attachment: attachments,
        revision,
        partial,
      });
    };
    const draw = () => {
      if (current === undefined || current.fold.current === last) return;
      // What costs is laid off the document's thread (the render workers), so a
      // key in between still reaches the screen in time
      // (`docs/decisions/window.md`, the latency guard).
      hand(current.fold.snapshot(), current.revision, current.partial);
    };
    const drawing = oncePerFrame(() => {
      // Committed in this frame, before its style and layout: set and
      // left to React's scheduler, the render ran in a task after the
      // frame, and every delta cost a frame that drew nothing and a
      // second that drew it, a frame late.
      flushSync(draw);
    });
    const publish = () => {
      if (!hiddenRef.current) drawing.ask();
    };
    publishRef.current = draw;
    const ahead = prepareAhead.add({
      near: () => nearRef.current,
      answers: () =>
        hiddenRef.current && current !== undefined
          ? openingAnswers(current.fold.current, opensAt)
          : [],
      format: (answer) => service.markdown(answer, "settled"),
    });
    const changed = () => {
      if (hiddenRef.current) ahead.changed();
    };
    aheadRef.current = changed;
    const early: [number, ConversationEvent][] = [];
    const fold = (revision: number, event: ConversationEvent) => {
      if (broken) return;
      if (current === undefined) {
        early.push([revision, event]);
        return;
      }
      const place = eventPlace(current.revision, revision);
      if (place === "held") return;
      try {
        if (place === "gap") {
          throw new Error(
            `the conversation of Agent ${agentId} skipped from event ${current.revision} to ${revision}`,
          );
        }
        current.fold.apply(event);
        current.revision = revision;
        outbox.saw(revision, event.kind === "pending" ? event.pending : []);
        perfProbe("conversation-event", agentId);
        startupMark("conversation:first-event");
        prepareAhead.disturb();
        changed();
      } catch (error: unknown) {
        // What is drawn stops where it was still true.
        broken = true;
        reportFailure(error);
        return;
      }
      publish();
    };
    let attached = true;
    bridge.conversation
      .attach(
        agentId,
        fold,
        () => {
          if (attached) setAttachments((count) => count + 1);
        },
        opensAt,
      )
      .then((attachment) => {
        if (!attached) return;
        current = {
          fold: new TranscriptFold(attachment.transcript),
          revision: attachment.revision,
          partial: attachment.partial === true,
        };
        outbox.saw(attachment.revision, attachment.transcript.pending);
        hand(attachment.transcript, attachment.revision, current.partial);
        changed();
        setClockLead(sourceClockLead(attachment.transcript.asOf));
        setDraft((known) => known ?? attachment.draft);
        for (const [revision, event] of early.splice(0)) fold(revision, event);
      })
      .catch((error: unknown) => {
        if (attached)
          setFailed({ attachment: attachments, failure: failureWords(error) });
      });
    return () => {
      attached = false;
      broken = true;
      drawing.stop();
      publishRef.current = () => undefined;
      ahead.remove();
      aheadRef.current = () => undefined;
      // A detach that fails has nothing left to tell: the Agent may already
      // be gone, and main lets go of the page's attachments by itself.
      bridge.conversation.detach(agentId).catch(() => undefined);
    };
  }, [agentId, reportFailure, attachments, outbox, service, opensAt, gone]);
  const { asked } = outbox;
  const transcript = useMemo(
    () => outbox.over(drawn),
    // `asked` is what of the outbox is drawn: another list, another transcript.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [outbox, asked, drawn],
  );
  useEffect(() => outbox.drew(drawn), [outbox, drawn]);
  return {
    transcript,
    partial: drawn.partial,
    unread,
    outbox,
    draft,
    clockLead,
  };
}
