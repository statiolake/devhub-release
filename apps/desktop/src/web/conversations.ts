/**
 * The conversations the page's panes show, followed over a network that is slow
 * and breaks (`docs/web-ui.md`, "A conversation is sent once").
 *
 * A pane attaches to the end of a long one first
 * (`ConversationAttachment.partial`), and once the parts before it are read,
 * once more, to all of it (`next`).
 *
 * What comes on the stream meanwhile is held (`early`, `waiting`), and given
 * after what it follows.
 */

import type { AgentId } from "../model/ids";
import { eventPlace } from "../ipc/conversation";
import type {
  ConversationAttachment,
  ConversationApi,
  ConversationEventBatch,
  ConversationEventListener,
} from "../ipc/conversation";
import {
  CONVERSATION_EVENTS,
  CONVERSATION_RESTARTED,
  type ConversationAskWire,
  type ConversationHeldWire,
  PHONE_PAGE_CALLS,
  PHONE_STREAM_CALLS,
  type WebAttachmentWire,
} from "../ipc/webWire";
import type { TranscriptEntry } from "../model/conversation";
import type { CallTo, Transport } from "./calls";
import { inTurn } from "../model/inTurn";
import type { PushStream } from "./link";
import type { PhoneUi } from "./bridge";

type Read =
  | {
      readonly kind: "attached";
      readonly attachment: ConversationAttachment;
    }
  | { readonly kind: "failed"; readonly failure: unknown };

interface Followed {
  /**
   * Nothing between a pane's letting go and its attaching again in the same
   * breath.
   */
  pane:
    | {
        readonly onEvent: ConversationEventListener;
        readonly onRestarted: () => void;
      }
    | undefined;
  /**
   * Up to which event the page has it, given to the pane or not: nothing when
   * it cannot say.
   */
  has: ConversationHeldWire | undefined;
  /** What came on the stream since DevHub was asked what the page lacks; nothing when it is not being asked. */
  early: ConversationEventBatch[number][] | undefined;
  /** What came while the parts are read; nothing when each event goes to the pane as it comes. */
  waiting: ConversationEventBatch[number][] | undefined;
  /** What the pane is to attach to, which it was told to do again. */
  next: Read | undefined;
  /** What DevHub is asked for it: an answer to anything before that is dropped. */
  question: symbol;
  /** What is being read for it, in parts: a part of anything before that is dropped. */
  reading: symbol;
  /** How often the page's stream was lost since what the pane shows was last current. */
  breaks: number;
  /** Called once what the pane shows is current, or why it is not is said. */
  readonly current: (() => void)[];
}

type Anew = Extract<WebAttachmentWire, { readonly kind: "anew" }>;

/** How often the stream may be lost before a conversation is current, until the page says why that takes long. */
export const BREAKS_BEFORE_SAID = 3;

/**
 * How many parts of a conversation are asked for at once: one is on its way
 * while the next is asked for, and what the person asks meanwhile has the
 * rest of the page's connections (`calls.ts`).
 */
const PARTS_AT_ONCE = 2;

export function followConversations(options: {
  readonly transport: Transport;
  readonly stream: PushStream;
  readonly draft: {
    /** Settles once what was typed here is what DevHub has. */
    readonly told: (agentId: AgentId) => Promise<unknown> | undefined;
    readonly given: (agentId: AgentId, draft: string) => string;
    readonly left: (agentId: AgentId) => void;
  };
  readonly say: PhoneUi["say"];
}): Pick<ConversationApi, "attach" | "detach"> {
  const { transport, stream, draft, say } = options;
  const followed = new Map<AgentId, Followed>();
  let turns = new Map<string, Promise<unknown>>();

  /** Nobody waits for it any more: it is current, or why not is said, or no pane shows it. */
  const waitedFor = (each: Followed) => {
    each.breaks = 0;
    for (const said of each.current.splice(0)) said();
  };

  const isOnItsWay = ({ early, waiting }: Followed) =>
    early !== undefined || waiting !== undefined;

  /** The next events, whichever way they came; those the page has are not given again. */
  const take = (each: Followed, events: ConversationEventBatch) => {
    for (const entry of events) {
      const [, revision, event] = entry;
      const { has } = each;
      if (has !== undefined) {
        const place = eventPlace(has.revision, revision);
        if (place === "held") continue;
        // The pane says so when an event is missing, and stops there: what
        // the page has is gone on from no more.
        each.has = place === "next" ? { run: has.run, revision } : undefined;
      }
      if (each.waiting !== undefined) each.waiting.push(entry);
      else each.pane?.onEvent(revision, event);
    }
  };

  const giveWaiting = (each: Followed) => {
    const waited = each.waiting ?? [];
    each.waiting = undefined;
    for (const [, revision, event] of waited)
      each.pane?.onEvent(revision, event);
    if (!isOnItsWay(each)) waitedFor(each);
  };

  const ask = async <T>(
    wanted: () => boolean,
    asked: (to: CallTo) => Promise<T>,
  ): Promise<T | undefined> => {
    const id = await stream.id();
    return wanted() ? asked({ stream: id }) : undefined;
  };

  /** What `asked` comes to; what nobody waits for any more never does. */
  const ifWanted = async <T>(
    wanted: () => boolean,
    asked: Promise<T | undefined>,
  ): Promise<T> => {
    try {
      const answer = await asked;
      if (wanted()) return answer as T;
    } catch (failure: unknown) {
      if (wanted()) throw failure;
    }
    return new Promise<T>(() => undefined);
  };

  /** What was asked of an earlier stream is of no use. */
  const askFor = async (
    agentId: AgentId,
    each: Followed,
    lacks: ConversationAskWire,
  ): Promise<WebAttachmentWire> => {
    const question = Symbol(agentId);
    each.question = question;
    each.early = [];
    const wanted = () =>
      followed.get(agentId) === each && each.question === question;
    const answer = await ifWanted(
      wanted,
      inTurn(turns, agentId, () =>
        ask(wanted, (to) =>
          transport.call(PHONE_STREAM_CALLS.attach, [agentId, lacks], to),
        ),
      ),
    );
    if (answer.kind === "anew") {
      // The page has nothing of it but this, and what comes after it.
      each.has = { run: answer.run, revision: answer.revision };
      each.waiting = [];
      each.next = undefined;
      each.reading = Symbol(agentId);
    } else take(each, answer.events);
    const { early } = each;
    each.early = undefined;
    take(each, early ?? []);
    return answer;
  };

  /** Nothing when DevHub does not have the parts any more. */
  const whole = async (
    { revision, transcript, draft, earlier }: Anew,
    wanted: () => boolean,
  ): Promise<Read | undefined> => {
    const answered = Date.now();
    const parts: (readonly TranscriptEntry[])[] = [];
    if (earlier !== undefined) {
      let next = 0;
      let gone = false;
      const readOn = async () => {
        while (next < earlier.parts && !gone) {
          const at = next;
          next += 1;
          const part = await ifWanted(
            wanted,
            transport.call(PHONE_PAGE_CALLS.earlier, [earlier.id, at]),
          );
          if (part === null) gone = true;
          else parts[at] = part;
        }
      };
      await Promise.all(Array.from({ length: PARTS_AT_ONCE }, readOn));
      if (gone) return undefined;
    }
    return {
      kind: "attached",
      attachment: {
        transcript: {
          ...transcript,
          entries: [...parts.flat(), ...transcript.entries],
          // The conversation's clock ran on while the rest was on its way.
          ...(transcript.asOf === undefined || earlier === undefined
            ? {}
            : { asOf: transcript.asOf + Date.now() - answered }),
        },
        revision,
        draft,
      },
    };
  };

  const readForPane = async (
    agentId: AgentId,
    each: Followed,
    answer: Anew,
  ): Promise<void> => {
    const { reading } = each;
    const wanted = () =>
      followed.get(agentId) === each && each.reading === reading;
    const read = await whole(answer, wanted).catch(
      (failure: unknown): Read => ({ kind: "failed", failure }),
    );
    if (!wanted()) return;
    // DevHub let go of the parts: the page was away for too long.
    if (read === undefined) await goOnWith(agentId, each, {});
    else attachAgain(each, read);
  };

  const attachAgain = (each: Followed, next: Read) => {
    each.next = next;
    each.pane?.onRestarted();
  };

  const goOnWith = async (
    agentId: AgentId,
    each: Followed,
    lacks: ConversationAskWire,
  ): Promise<void> => {
    try {
      const answer = await askFor(agentId, each, lacks);
      if (answer.kind === "anew") await readForPane(agentId, each, answer);
      else if (!isOnItsWay(each)) waitedFor(each);
    } catch (failure: unknown) {
      attachAgain(each, { kind: "failed", failure });
    }
  };

  const goOn = (): Promise<unknown> =>
    Promise.all(
      [...followed].map(
        ([agentId, each]) =>
          new Promise<void>((resolve) => {
            each.current.push(resolve);
            if (each.has === undefined) {
              // The pane asks afresh: what it had asked is of no use.
              each.question = Symbol(agentId);
              each.pane?.onRestarted();
            } else void goOnWith(agentId, each, { held: each.has });
          }),
      ),
    );

  const countBreak = () => {
    for (const each of followed.values()) {
      if (!isOnItsWay(each)) continue;
      each.breaks += 1;
      if (each.breaks === BREAKS_BEFORE_SAID)
        say(
          "通信が何度も途切れているため、会話の読み込みに時間がかかっています。届いた分は残して、続きから読み込んでいます。",
          new Promise<void>((resolve) => each.current.push(resolve)),
        );
    }
  };

  stream.on(CONVERSATION_EVENTS, (payload) => {
    for (const entry of payload as ConversationEventBatch) {
      const each = followed.get(entry[0]);
      if (each?.early !== undefined) each.early.push(entry);
      else if (each !== undefined) take(each, [entry]);
    }
  });
  stream.on(CONVERSATION_RESTARTED, () => void goOn());
  stream.onReopened(() => {
    turns = new Map();
    countBreak();
    return goOn();
  });
  return {
    attach: async (agentId, onEvent, onRestarted, opensAt) => {
      const known = followed.get(agentId);
      const next = known?.next;
      if (known !== undefined && next?.kind === "attached") {
        known.next = undefined;
        known.pane = { onEvent, onRestarted };
        giveWaiting(known);
        return next.attachment;
      }
      const each: Followed = {
        pane: { onEvent, onRestarted },
        has: undefined,
        early: [],
        waiting: undefined,
        next: undefined,
        question: Symbol(agentId),
        reading: Symbol(agentId),
        breaks: known?.breaks ?? 0,
        current: known?.current.splice(0) ?? [],
      };
      followed.set(agentId, each);
      try {
        if (next?.kind === "failed") throw next.failure;
        await draft.told(agentId);
        const answer = await askFor(
          agentId,
          each,
          opensAt === undefined ? {} : { opensAt },
        );
        if (answer.kind !== "anew")
          throw new Error(
            "DevHub answered with the rest of a conversation this page has none of.",
          );
        const { revision, transcript, earlier } = answer;
        const given = draft.given(agentId, answer.draft);
        if (earlier !== undefined) void readForPane(agentId, each, answer);
        else giveWaiting(each);
        return {
          transcript,
          ...(earlier === undefined ? {} : { partial: true as const }),
          revision,
          draft: given,
        };
      } catch (failure: unknown) {
        // The pane says why, and is told to attach again if the stream or
        // the engine is another: that may be why.
        each.has = undefined;
        each.early = undefined;
        each.waiting = undefined;
        waitedFor(each);
        throw failure;
      }
    },
    detach: async (agentId) => {
      const each = followed.get(agentId);
      if (each !== undefined) each.pane = undefined;
      // A pane that attaches afresh lets go first and follows in the same
      // breath: the one request does both.
      await new Promise((resolve) => setTimeout(resolve));
      const now = followed.get(agentId);
      if (now?.pane !== undefined) return;
      followed.delete(agentId);
      if (now !== undefined) waitedFor(now);
      draft.left(agentId);
      const of = turns;
      await inTurn(turns, agentId, async () => {
        const id = await stream.id();
        // A new stream never followed it.
        if (of !== turns) return;
        await transport.call(PHONE_STREAM_CALLS.detach, [agentId], {
          stream: id,
        });
      });
    },
  };
}
