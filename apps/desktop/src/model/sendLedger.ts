/**
 * The account of the messages DevHub wrote to a conversation's CLI, kept a
 * step at a time beside the fold (`TranscriptFold`) instead of read again
 * from every entry: which are open (sending, or taken and not answered),
 * which turn's end answered each, which were dropped, in the order they
 * were settled. Every fact here is the transcript's (`Transcript.sending`,
 * `UserEntry.send`, `TurnEndEntry.answers`, `Transcript.dropped`); this only
 * indexes it, and `sendAccountOf` reads the same from a transcript whole —
 * the two agree after every event, which the conservation walks check.
 */
import type {
  DroppedSend,
  EntryId,
  Transcript,
  TranscriptEntry,
  TurnOutcome,
  TurnEndEntry,
} from "./conversation.js";

/** A turn's end that answered messages DevHub wrote. */
export type SettledEnd = Pick<TurnEndEntry, "id" | "answers" | "outcome">;

export interface SendAccount {
  /** The last turn's end of the entries, answering or not. */
  readonly lastTurnEnd: EntryId | undefined;
  /** Taken (an entry), not answered by a turn's end, not dropped. */
  readonly taken: readonly string[];
  /** The turns' ends that answered a message DevHub wrote, oldest first. */
  readonly ends: readonly SettledEnd[];
  /** `Transcript.dropped`, oldest first. */
  readonly dropped: readonly DroppedSend[];
}

/** The message DevHub wrote that `entry` is, if it is one. */
export function sendOf(entry: TranscriptEntry): string | undefined {
  return entry.kind === "user" || entry.kind === "command"
    ? entry.send
    : undefined;
}

/** The account read whole from `transcript`: what `SendLedger.account()` is to equal. */
export function sendAccountOf(transcript: Transcript): SendAccount {
  const answered = new Set<string>();
  const ends: SettledEnd[] = [];
  let lastTurnEnd: EntryId | undefined;
  for (const entry of transcript.entries) {
    if (entry.kind !== "turn-end") continue;
    lastTurnEnd = entry.id;
    for (const send of entry.answers) answered.add(send);
    if (entry.answers.length > 0)
      ends.push({
        id: entry.id,
        answers: entry.answers,
        outcome: entry.outcome,
      });
  }
  const dropped = new Set(transcript.dropped.map((each) => each.send));
  const taken = transcript.entries.flatMap((entry) => {
    const send = sendOf(entry);
    return send === undefined || answered.has(send) || dropped.has(send)
      ? []
      : [send];
  });
  return { lastTurnEnd, taken, ends, dropped: transcript.dropped };
}

/** What the whole of a transcript says of one message DevHub wrote (`wholeReadOf`). */
export interface WholeRead {
  /** An entry is it. */
  entered(send: string): boolean;
  dropped(send: string): boolean;
  /** The first turn's end that answered it. */
  answeredBy(send: string): EntryId | undefined;
}

/**
 * What the whole of `transcript` says of the messages DevHub wrote, one at a
 * time — its entries and `sendAccountOf`, read afresh: the reference a
 * refusal made on the ledger's word is checked against (the fold's
 * `LedgerBroken`). Read only when the ledger refuses, never on the way that
 * accepts, so it costs nothing while the account holds.
 */
export function wholeReadOf(transcript: Transcript): WholeRead {
  const account = sendAccountOf(transcript);
  const entered = new Set(
    transcript.entries.flatMap((entry) => {
      const send = sendOf(entry);
      return send === undefined ? [] : [send];
    }),
  );
  const dropped = new Set(account.dropped.map((each) => each.send));
  const answeredBy = new Map<string, EntryId>();
  for (const end of account.ends)
    for (const send of end.answers)
      if (!answeredBy.has(send)) answeredBy.set(send, end.id);
  return {
    entered: (send) => entered.has(send),
    dropped: (send) => dropped.has(send),
    answeredBy: (send) => answeredBy.get(send),
  };
}

interface HeldEnd {
  readonly answers: readonly string[];
  readonly outcome: TurnOutcome;
}

/**
 * The fold's account, changed a step at a time. The fold calls it only once
 * an event has passed every check (`TranscriptFold.apply`), so an event the
 * fold refuses leaves it as it was.
 */
export class SendLedger {
  /** The messages open: sending, or taken and unsettled. */
  readonly #open = new Set<string>();
  /** The messages that are entries now. */
  readonly #entered = new Set<string>();
  /** The turns' ends of the entries that answered, in the order they first did. */
  readonly #ends = new Map<EntryId, HeldEnd>();
  readonly #answeredBy = new Map<string, EntryId>();
  readonly #dropped = new Set<string>();
  #droppedList: readonly DroppedSend[] = [];
  #lastTurnEnd: EntryId | undefined;

  /** The ledger of `transcript` as it stands. */
  static of(transcript: Transcript): SendLedger {
    const ledger = new SendLedger();
    for (const entry of transcript.entries) ledger.#enter(entry);
    for (const each of transcript.sending) ledger.#appear(each.id);
    ledger.#droppedList = transcript.dropped;
    for (const each of transcript.dropped) {
      ledger.#dropped.add(each.send);
      ledger.#open.delete(each.send);
    }
    return ledger;
  }

  /** The turn that answered `send`, if one of the entries did. */
  answeredBy(send: string): EntryId | undefined {
    return this.#answeredBy.get(send);
  }

  isDropped(send: string): boolean {
    return this.#dropped.has(send);
  }

  isEntered(send: string): boolean {
    return this.#entered.has(send);
  }

  /** The messages open, in the order they were written. */
  get open(): readonly string[] {
    return [...this.#open];
  }

  /** The last turn's end of the entries, answering or not. */
  get lastTurnEnd(): EntryId | undefined {
    return this.#lastTurnEnd;
  }

  /** `Transcript.sending` is now `ids`: one not seen before is open from now. */
  sending(ids: readonly string[]): void {
    for (const id of ids) this.#appear(id);
  }

  /** `entry` was put: new, or in place of the entry with its id. */
  put(entry: TranscriptEntry, replaced: TranscriptEntry | undefined): void {
    if (replaced === undefined) {
      this.#enter(entry);
      return;
    }
    // An entry may become the message DevHub wrote (never another one).
    const send = sendOf(entry);
    if (send !== undefined && sendOf(replaced) === undefined) {
      this.#entered.add(send);
      this.#appear(send);
    }
    if (entry.kind === "turn-end" && replaced.kind === "turn-end")
      this.#reanswer(entry.id, entry.answers, entry.outcome);
  }

  /** `dropped` is now `list`, the messages `sends` added to it. */
  drop(sends: readonly string[], list: readonly DroppedSend[]): void {
    for (const send of sends) {
      this.#dropped.add(send);
      this.#open.delete(send);
    }
    this.#droppedList = list;
  }

  /**
   * The entries are now `entries` (a rewind, a retraction, a switch of
   * session took some): what they took is no entry, and no answer, now. A
   * message whose answer went is open again, until the fold names it
   * dropped.
   */
  retain(entries: readonly TranscriptEntry[]): void {
    const kept = new Set<EntryId>();
    this.#entered.clear();
    this.#lastTurnEnd = undefined;
    for (const entry of entries) {
      kept.add(entry.id);
      const send = sendOf(entry);
      if (send !== undefined) this.#entered.add(send);
      if (entry.kind === "turn-end") this.#lastTurnEnd = entry.id;
    }
    for (const [id, end] of this.#ends) {
      if (kept.has(id)) continue;
      this.#ends.delete(id);
      this.#unanswer(end.answers);
    }
    // A message open that was an entry and is not is the fold's to drop
    // next (`TranscriptFold`, `#dropTaken`); one sending stays open.
  }

  /** The account: the open messages taken, every end that answered, every drop. */
  account(): SendAccount {
    const ends: SettledEnd[] = [];
    for (const [id, end] of this.#ends)
      ends.push({ id, answers: end.answers, outcome: end.outcome });
    const taken = [...this.#open].filter((send) => this.#entered.has(send));
    return {
      lastTurnEnd: this.#lastTurnEnd,
      taken,
      ends,
      dropped: this.#droppedList,
    };
  }

  #appear(send: string): void {
    if (
      this.#open.has(send) ||
      this.#answeredBy.has(send) ||
      this.#dropped.has(send)
    )
      return;
    this.#open.add(send);
  }

  #enter(entry: TranscriptEntry): void {
    const send = sendOf(entry);
    if (send !== undefined) {
      this.#entered.add(send);
      this.#appear(send);
    }
    if (entry.kind !== "turn-end") return;
    this.#lastTurnEnd = entry.id;
    this.#reanswer(entry.id, entry.answers, entry.outcome);
  }

  /** `sends` have no answer any more: open again, but for the dropped. */
  #unanswer(sends: readonly string[]): void {
    for (const send of sends) {
      this.#answeredBy.delete(send);
      if (!this.#dropped.has(send)) this.#open.add(send);
    }
  }

  /** The turn's end `id` answers `answers` now (none: it answers nothing). */
  #reanswer(
    id: EntryId,
    answers: readonly string[],
    outcome: TurnOutcome,
  ): void {
    const before = this.#ends.get(id);
    this.#unanswer(before?.answers ?? []);
    if (answers.length === 0) {
      this.#ends.delete(id);
      return;
    }
    this.#ends.set(id, { answers, outcome });
    for (const send of answers) {
      this.#answeredBy.set(send, id);
      this.#open.delete(send);
    }
  }
}
