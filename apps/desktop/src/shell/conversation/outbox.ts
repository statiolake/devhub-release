/**
 * What the person asked for from this page that its transcript does not show
 * yet: the messages they sent, and what they asked of the session
 * (docs/agent-gui.md, "The page waits for none of this" and "What is asked of
 * the session is Busy until it is so").
 *
 * It is only what is drawn over the transcript (`over`), and decides nothing
 * about a message but how it looks meanwhile. One that DevHub could not hold is
 * no message: it is let go of, and whoever sent it is told (`send` rejects) and
 * has the words again.
 *
 * A goal typed is asked of the CLI and never held (`model/goal.ts`), and is
 * drawn the same way: its line, on its way until the CLI has been asked, or the
 * transcript shows the line as one written.
 */

import type { ConversationSnapshot } from "../../ipc/conversation";
import {
  WAITING,
  newPendingId,
  type HeldReceipt,
  type SentImage,
  type PendingId,
  type SentMessage,
  type SessionControl,
  type Transcript,
} from "../../model/conversation";
import { clearOf, standingOf } from "../../model/conversationStanding";
import type { DraftLeft } from "../../model/draft";

/** What a page draws of a conversation: which of its attachments', and how far that is folded. */
export interface Drawn extends ConversationSnapshot {
  /**
   * Counts the page's attachments: each starts from a snapshot of its own,
   * and revisions, one engine's, are compared within one only.
   */
  readonly attachment: number;
}

/** What is drawn of it: a message, or a control that is Busy. */
type AskedFor =
  | {
      readonly kind: "message";
      readonly message: SentMessage;
      /** Nothing the Agent is doing is in its way: a goal. */
      readonly atOnce: boolean;
    }
  | { readonly kind: "control"; readonly control: SessionControl };

interface Asked {
  /** The message's own, which the conversation holds it by; a control's is this page's. */
  readonly id: PendingId;
  readonly what: AskedFor;
  /** The attachment the page had when it was sent. */
  readonly attachment: number;
  /**
   * The revision by which the transcript has shown it, once DevHub holds it;
   * `Infinity` when only the next attachment's transcript does.
   */
  readonly shownBy: number | undefined;
}

/** Whether what is drawn has shown it itself, and says now what became of it. */
function shown(asked: Asked, drawn: Drawn): boolean {
  const { pending, sending } = drawn.transcript;
  const { what } = asked;
  if (
    what.kind === "message" &&
    (what.atOnce
      ? sending.some((each) => each.text === what.message.text)
      : pending.some((each) => each.id === asked.id))
  )
    return true;
  return (
    asked.shownBy !== undefined &&
    (drawn.attachment > asked.attachment || drawn.revision >= asked.shownBy)
  );
}

export class Outbox {
  readonly #hold: (
    message: SentMessage,
    left: DraftLeft,
  ) => Promise<HeldReceipt>;
  readonly #changed: () => void;
  readonly #answers = new Map<PendingId, Promise<boolean>>();
  #asked: readonly Asked[] = [];
  #attachment = 0;
  /** The last revision the attached conversation told the page of. */
  #seen = 0;

  constructor(
    hold: (message: SentMessage, left: DraftLeft) => Promise<HeldReceipt>,
    changed: () => void,
  ) {
    this.#hold = hold;
    this.#changed = changed;
  }

  /** A new list whenever it changes. */
  get asked(): readonly unknown[] {
    return this.#asked;
  }

  send(
    text: string,
    images: readonly SentImage[],
    left: DraftLeft,
  ): Promise<void> {
    const message: SentMessage = { id: newPendingId(), text, images };
    return this.#post(
      message.id,
      { kind: "message", message, atOnce: false },
      () => this.#hold(message, left),
    );
  }

  /** Ask for a goal, `line` as the CLI is asked it: drawn until it is answered. */
  goal(line: string, ask: () => Promise<void>): Promise<void> {
    const message = { id: newPendingId(), text: line, images: [] };
    return this.#post(
      message.id,
      { kind: "message", message, atOnce: true },
      () => this.#told(ask),
    );
  }

  /**
   * Ask something of the session with `control`: it is Busy from now on,
   * until DevHub has written it, and after that for as long as the transcript
   * says it is asked. Rejects when it could not be written, and then the
   * control is as it was.
   */
  control(control: SessionControl, ask: () => Promise<void>): Promise<void> {
    return this.#post(newPendingId(), { kind: "control", control }, () =>
      this.#told(ask),
    );
  }

  /** `ask`, answered with how far the page had been told of the conversation by then. */
  async #told(ask: () => Promise<void>): Promise<HeldReceipt> {
    await ask();
    return { revision: this.#seen };
  }

  #post(
    id: PendingId,
    what: AskedFor,
    ask: () => Promise<HeldReceipt>,
  ): Promise<void> {
    this.#set([
      ...this.#asked,
      { id, what, attachment: this.#attachment, shownBy: undefined },
    ]);
    const answer = ask().then(
      ({ revision }) => {
        this.#answers.delete(id);
        this.#shownBy([id], revision ?? Infinity);
      },
      (error: unknown) => {
        this.#answers.delete(id);
        this.#set(this.#asked.filter((each) => each.id !== id));
        throw error;
      },
    );
    this.#answers.set(
      id,
      answer.then(
        () => true,
        () => false,
      ),
    );
    return answer;
  }

  /**
   * Do something to a held message, once DevHub holds it: it may be drawn
   * before. One it could not hold is gone, and its words are back with the
   * person, who has been told: nothing is left to do to it.
   */
  async held(id: PendingId, act: () => Promise<void>): Promise<void> {
    if ((await this.#answers.get(id)) === false) return;
    await act();
  }

  /** The page attaches (again): what comes after is another attachment's. */
  attaching(attachment: number): void {
    this.#attachment = attachment;
    this.#seen = 0;
  }

  /** The conversation has come to `revision`; `held` is what it says it holds, when it says. */
  saw(revision: number, held: readonly { readonly id: PendingId }[]): void {
    this.#seen = revision;
    if (this.#asked.length === 0 || held.length === 0) return;
    this.#shownBy(
      held.map((each) => each.id),
      revision,
    );
  }

  #shownBy(ids: readonly PendingId[], revision: number): void {
    const newlyShown = (each: Asked) =>
      each.shownBy === undefined && ids.includes(each.id);
    if (!this.#asked.some(newlyShown)) return;
    this.#set(
      this.#asked.map((each) =>
        newlyShown(each) ? { ...each, shownBy: revision } : each,
      ),
    );
  }

  /**
   * The transcript to draw: with the messages it does not show yet, behind
   * those it does, and the controls asked with among those it says are. The
   * first message is on its way if nothing is before it and the Agent takes
   * a message now, as the conversation will say of it; a goal is whatever
   * the Agent does.
   */
  over(drawn: Drawn): Transcript {
    const { transcript } = drawn;
    const missing = this.#asked.flatMap((each) =>
      shown(each, drawn) ? [] : [each.what],
    );
    if (missing.length === 0) return transcript;
    const messages = missing.flatMap((each) =>
      each.kind === "message" ? [each] : [],
    );
    const next = clearOf("held", standingOf(transcript))
      ? messages.find((each) => !each.atOnce)
      : undefined;
    const controls = missing.flatMap((each) =>
      each.kind === "control" ? [{ control: each.control }] : [],
    );
    return {
      ...transcript,
      pending:
        messages.length === 0
          ? transcript.pending
          : [
              ...transcript.pending,
              ...messages.map((each) => ({
                ...each.message,
                state:
                  each.atOnce || each === next
                    ? { kind: "going" as const, writing: false, from: WAITING }
                    : WAITING,
              })),
            ],
      asked:
        controls.length === 0
          ? transcript.asked
          : [...transcript.asked, ...controls],
    };
  }

  /** `drawn` is on screen: what it shows itself is let go of. Nothing drawn changes. */
  drew(drawn: Drawn): void {
    if (this.#asked.some((each) => shown(each, drawn)))
      this.#asked = this.#asked.filter((each) => !shown(each, drawn));
  }

  #set(asked: readonly Asked[]): void {
    this.#asked = asked;
    this.#changed();
  }
}
