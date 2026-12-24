/**
 * How a conversation's events become its `Transcript`: the one fold.
 *
 * main holds the true Transcript and folds every event into it; the page takes
 * a snapshot and folds the events that follow into its copy — with this same
 * function, because a second reducer on the page would be a second path that
 * says the same thing, and one of the two would drift.
 *
 * # What the fold refuses
 *
 * An event is the adapter's claim about the conversation. An event that cannot
 * be true of the Transcript it lands on — a delta for an entry that does not
 * exist, an entry that changes its kind, a request about a tool call nobody
 * made — means the adapter's bookkeeping has broken, and the fold throws
 * `TranscriptInvariantError` rather than drawing something plausible. The
 * adapter's caller turns that into a broken conversation at its one root.
 *
 * What the *CLI* says that DevHub does not understand is a different thing
 * and is not refused here: the adapter reports it as a `notice` entry (an
 * unknown event) or as `state: broken` (a known event of the wrong shape).
 * Both arrive as ordinary events, and the fold records them like any other.
 *
 * # What the fold does not infer
 *
 * Every event says one thing and the fold records exactly that thing. A
 * `turn-end` entry does not end the turn in `state`; a finished tool does not
 * close the request about it. The adapter sends each fact it knows, so there
 * is one place each fact comes from.
 */

import {
  type TurnEndEntry,
  type Transcript,
  type ConversationEvent,
  type TranscriptEntry,
  type EntryId,
  EMPTY_TRANSCRIPT,
  NOTHING_ASKED,
  entryParent,
  type SendingMessage,
  type DropReason,
  type AssistantBlock,
  type PendingRequest,
  type RunningTask,
  type ForegroundTask,
  type ToolEntry,
  type RequestId,
  turnOf,
  type HeldState,
  pendingId,
} from "./conversation.js";
import {
  type WholeRead,
  SendLedger,
  type SendAccount,
  sendOf,
  wholeReadOf,
} from "./sendLedger.js";
import { withAside, asideLeft } from "./aside.js";

/**
 * An event that cannot be true of the Transcript it was applied to. It is the
 * adapter's bookkeeping that broke, never the CLI's output, so nothing
 * recovers from it in place.
 */
export class TranscriptInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptInvariantError";
  }
}

/**
 * What is said when the fold's ledger of the messages DevHub wrote refused
 * an event that the whole transcript, read afresh (`wholeReadOf`), does not:
 * the ledger is an index of the transcript and never overrides it, so it is
 * rebuilt from the transcript and the event goes through — DevHub's bug in
 * the fold, said loudly (`TranscriptFold.takeLedgerBreaks`).
 */
export function ledgerBreakSaying(refusal: string): string {
  return `the send ledger broke: it refused (${refusal}), which the whole transcript does not; it was rebuilt from the transcript, and the line let through`;
}

/** Why `end` cannot answer `send`, by `read` (the ledger's, or the whole transcript's). */
function answerProblem(
  end: TurnEndEntry,
  send: string,
  read: WholeRead,
): string | undefined {
  const answered = read.answeredBy(send);
  return !read.entered(send)
    ? "which is no entry"
    : read.dropped(send)
      ? "which was dropped"
      : answered !== undefined && answered !== end.id
        ? `which turn ${answered} answered`
        : undefined;
}

/**
 * The one fold, as a pure function: returns a new Transcript; the one passed
 * in is not touched. It copies the entries for each event it changes them
 * by, so a loop over a stream folds with `TranscriptFold` instead.
 */
export function applyEvent(
  transcript: Transcript,
  event: ConversationEvent,
): Transcript {
  const fold = new TranscriptFold(transcript, { index: false });
  fold.apply(event);
  return fold.snapshot();
}

/** `applyEvent` over a sequence, in order: a replayed journal, a batch off the wire. */
export function applyEvents(
  transcript: Transcript,
  events: Iterable<ConversationEvent>,
): Transcript {
  const fold = new TranscriptFold(transcript);
  for (const event of events) fold.apply(event);
  return fold.snapshot();
}

/**
 * The fold of a stream of events, at a cost per event that does not grow
 * with the transcript.
 *
 * `applyEvent` has to copy the entries array for every event that touches
 * it and look the entry up by scanning: with a long conversation, each
 * streamed delta cost a copy and a scan of every entry. A `TranscriptFold`
 * owns its entries array between snapshots and changes it in place, and
 * keeps an id → index map beside it, so an event costs a map lookup and a
 * write; a snapshot makes the array the snapshot's for good, and the next
 * event that changes the entries starts a copy of its own (one copy per
 * snapshot, not per event).
 *
 * - `snapshot()` is a Transcript that never changes again: what may be kept,
 *   handed to React, compared by identity with an earlier one (it is the
 *   same object until an event is applied).
 * - `current` is the Transcript now, without that promise: its entries
 *   array may be changed in place by the next `apply`. It is for reading at
 *   once — what a caller works out from it between two events — never for
 *   keeping.
 *
 * `apply` checks everything an event must be true of before it changes
 * anything, so an event that throws `TranscriptInvariantError` leaves the
 * fold as it was.
 */
export class TranscriptFold {
  #transcript: Transcript;
  #entries: TranscriptEntry[];
  /** Whether `#entries` is this fold's alone: not a snapshot's, not the caller's. */
  #owned = false;
  /** Each entry's index in `#entries`; built at the first lookup, when indexing. */
  #index: Map<EntryId, number> | undefined;
  readonly #indexed: boolean;
  /**
   * The account of the messages DevHub wrote (`SendLedger`), built from the
   * transcript the first time an event touches one, and kept from then on.
   */
  #ledgerValue: SendLedger | undefined;
  #ledgerBreaks: string[] = [];

  constructor(
    start: Transcript = EMPTY_TRANSCRIPT,
    options: {
      /** `false` looks entries up by scanning from the end instead (one event, no map to build). */
      readonly index?: boolean;
    } = {},
  ) {
    this.#transcript = start;
    this.#entries = start.entries as TranscriptEntry[];
    this.#indexed = options.index ?? true;
  }

  /** The transcript now; read it at once, do not keep it (see the class's doc). */
  get current(): Transcript {
    return this.#transcript;
  }

  /** The entry with `id` now, if there is one. */
  entry(id: EntryId): TranscriptEntry | undefined {
    const index = this.#indexOf(id);
    return index < 0 ? undefined : this.#entries[index];
  }

  /**
   * The account of the messages DevHub wrote, now (`SendLedger.account`):
   * the index the conservation walks hold to `sendAccountOf`.
   */
  account(): SendAccount {
    return this.#ledger().account();
  }

  /** The messages written that nothing has become of yet, sending or taken, oldest first. */
  unanswered(): readonly string[] {
    return this.#ledger().open;
  }

  /** The transcript now, never to change again. */
  snapshot(): Transcript {
    this.#owned = false;
    return this.#transcript;
  }

  apply(event: ConversationEvent): void {
    const transcript = this.#transcript;
    switch (event.type) {
      case "entry":
        this.#putEntry(
          event.entry,
          sendOf(event.entry) !== undefined || event.entry.kind === "turn-end"
            ? this.#ledger()
            : this.#ledgerValue,
        );
        this.#transcript = { ...transcript, entries: this.#entries };
        return;
      case "text-delta":
        this.#appendDelta(event.entry, event.block, event.text);
        this.#transcript = { ...transcript, entries: this.#entries };
        return;
      case "request-opened":
        this.#transcript = {
          ...transcript,
          requests: this.#openRequest(event.request),
        };
        return;
      case "request-closed":
        this.#transcript = {
          ...transcript,
          requests: closeRequest(transcript.requests, event.request),
        };
        return;
      case "session":
        this.#transcript = { ...transcript, session: event.session };
        return;
      case "state": {
        const running = turnOf(event.state) === "running";
        this.#transcript = {
          ...transcript,
          state: event.state,
          // A compaction is part of a turn: no turn running, none going on.
          compacting: running ? transcript.compacting : false,
          // Nothing is on its way to a CLI that is not there.
          asked:
            event.state.phase === "ready" ? transcript.asked : NOTHING_ASKED,
          // The first instant known of the turn, kept while it runs.
          turnStartedAt: running
            ? (transcript.turnStartedAt ?? event.at)
            : undefined,
        };
        return;
      }
      case "usage":
        this.#transcript = { ...transcript, usage: event.usage };
        return;
      case "pending":
        this.#transcript = { ...transcript, pending: event.pending };
        return;
      case "unasked":
        this.#transcript = { ...transcript, unasked: event.unasked };
        return;
      case "withheld":
        this.#transcript = { ...transcript, withheld: event.withheld };
        return;
      case "sending":
        this.#leaveSending(event.sending);
        this.#ledger().sending(event.sending.map((each) => each.id));
        this.#transcript = { ...transcript, sending: event.sending };
        return;
      case "dropped":
        this.#transcript = this.#drop(transcript, event.sends, event.reason);
        return;
      case "turn-open":
        this.#transcript = { ...transcript, turnOpen: event.open };
        return;
      case "restoring":
        this.#transcript = { ...transcript, restoring: event.restoring };
        return;
      case "background-tasks":
        this.#transcript = {
          ...transcript,
          backgroundTasks: this.#backgroundTasks(event.tasks),
        };
        return;
      case "foreground-tasks":
        this.#transcript = {
          ...transcript,
          foregroundTasks: this.#foregroundTasks(event.tasks),
        };
        return;
      case "mcp":
        this.#transcript = { ...transcript, mcp: event.mcp };
        return;
      case "mcp-sign-in":
        this.#transcript = { ...transcript, mcpSignIn: event.signIn };
        return;
      case "goal":
        this.#transcript = { ...transcript, goal: event.goal };
        return;
      case "asides":
        this.#transcript = { ...transcript, asides: event.asides };
        return;
      case "loop":
        this.#transcript = { ...transcript, loop: event.loop };
        return;
      case "aside-answer": {
        const asked = transcript.asides.find((each) => each.id === event.id);
        if (asked === undefined) return;
        this.#transcript = {
          ...transcript,
          asides: withAside(transcript.asides, {
            ...asked,
            outcome: event.outcome,
          }),
        };
        return;
      }
      case "limit-resume":
        this.#transcript = { ...transcript, limitResume: event.resume };
        return;
      case "compacting": {
        const { state } = transcript;
        if (event.compacting && turnOf(state) !== "running") {
          throw new TranscriptInvariantError(
            "a compaction started while no turn is running",
          );
        }
        this.#transcript = { ...transcript, compacting: event.compacting };
        return;
      }
      case "asked":
        this.#transcript = { ...transcript, asked: event.asked };
        return;
      case "rewound": {
        // A copy: the rewind may cut the entries in place.
        const before = [...this.#entries];
        const ledger = this.#ledger();
        this.#rewind(event.from);
        ledger.retain(this.#entries);
        // No turn waits on a call once the turns are taken back.
        this.#transcript = {
          ...this.#dropTaken(transcript, before),
          entries: this.#entries,
          foregroundTasks: [],
        };
        return;
      }
      case "retracted": {
        const ledger = this.#ledger();
        const gone = new Set(event.entries);
        // An entry under a call that goes, goes with it.
        for (const entry of this.#entries) {
          const parent = entryParent(entry);
          if (parent !== null && gone.has(parent)) gone.add(entry.id);
        }
        // A refused answer is the model's, a notice DevHub's: never a message.
        for (const entry of this.#entries) {
          if (gone.has(entry.id) && sendOf(entry) !== undefined) {
            throw new TranscriptInvariantError(
              `entry ${entry.id}, which message ${sendOf(entry)!} became, was retracted`,
            );
          }
        }
        this.#entries = this.#entries.filter((entry) => !gone.has(entry.id));
        this.#owned = true;
        this.#index = undefined;
        ledger.retain(this.#entries);
        this.#transcript = {
          ...transcript,
          entries: this.#entries,
          requests: transcript.requests.filter(
            (request) =>
              request.entry === undefined || !gone.has(request.entry),
          ),
          foregroundTasks: transcript.foregroundTasks.filter(
            (task) => !gone.has(task.call),
          ),
        };
        return;
      }
      case "session-switched": {
        const open = transcript.requests[0];
        if (open !== undefined) {
          throw new TranscriptInvariantError(
            `a switch to session ${event.session} while request ${open.id} is open`,
          );
        }
        const running = transcript.backgroundTasks[0];
        if (running !== undefined) {
          throw new TranscriptInvariantError(
            `a switch to session ${event.session} while background task ${running.id} is running`,
          );
        }
        const ledger = this.#ledger();
        const before = this.#entries;
        this.#entries = [];
        this.#owned = true;
        this.#index = undefined;
        ledger.retain(this.#entries);
        this.#transcript = {
          ...this.#dropTaken(transcript, before),
          entries: this.#entries,
          usage: undefined,
          asides: [],
          foregroundTasks: [],
          session: { ...transcript.session, sessionId: event.session },
        };
        return;
      }
      case "restarted":
        // The adapter names what the stopped CLI had not taken (`dropped`)
        // before it says the CLI was started again.
        if (transcript.sending.length > 0) {
          throw new TranscriptInvariantError(
            `the CLI was started again with message ${transcript.sending[0]!.id} still sending and not dropped`,
          );
        }
        this.#own();
        for (let index = 0; index < this.#entries.length; index += 1) {
          this.#entries[index] = withProcessEnded(this.#entries[index]!);
        }
        this.#transcript = {
          ...transcript,
          entries: this.#entries,
          ...WITH_THE_CLI,
        };
        return;
      default:
        unknownEvent(event);
    }
  }

  /**
   * The messages that leave `sending` for `next`: each became an entry, or
   * was dropped. One that went nowhere is the adapter's bookkeeping broken.
   */
  #leaveSending(next: readonly SendingMessage[]): void {
    const kept = new Set(next.map((each) => each.id));
    const left = this.#transcript.sending.filter((each) => !kept.has(each.id));
    if (left.length === 0) return;
    const ledger = this.#ledger();
    const lost = left.find(
      (each) => !ledger.isDropped(each.id) && !ledger.isEntered(each.id),
    );
    if (lost !== undefined) {
      this.#refuse(
        this.#transcript,
        `message ${lost.id} left sending, but no entry is it and it was not dropped`,
        (whole) => !whole.dropped(lost.id) && !whole.entered(lost.id),
      );
    }
  }

  /**
   * The ledger refuses an event: an invariant error when the whole
   * transcript (`wholeReadOf`) says the same (`confirmed`). When it does
   * not, the ledger broke: it is rebuilt from the transcript, the break is
   * kept to be said (`takeLedgerBreaks`), and the event goes through — the
   * transcript is the source, the ledger only its index.
   */
  #refuse(
    transcript: Transcript,
    refusal: string,
    confirmed: (whole: WholeRead) => boolean,
  ): void {
    if (confirmed(wholeReadOf(transcript)))
      throw new TranscriptInvariantError(refusal);
    this.#ledgerValue = SendLedger.of(transcript);
    this.#ledgerBreaks.push(ledgerBreakSaying(refusal));
  }

  /** The ledger breaks since the last call (`#refuse`), each said once; the caller says them. */
  takeLedgerBreaks(): readonly string[] {
    if (this.#ledgerBreaks.length === 0) return [];
    const taken = this.#ledgerBreaks;
    this.#ledgerBreaks = [];
    return taken;
  }

  #drop(
    transcript: Transcript,
    sends: readonly string[],
    reason: DropReason,
  ): Transcript {
    if (sends.length === 0) return transcript;
    const gone = new Set<string>();
    for (const send of sends) {
      if (gone.has(send))
        throw new TranscriptInvariantError(`message ${send} was dropped twice`);
      gone.add(send);
      // Read afresh each time: a break rebuilds it (`#refuse`).
      if (this.#ledger().isDropped(send))
        this.#refuse(transcript, `message ${send} was dropped twice`, (whole) =>
          whole.dropped(send),
        );
      const answered = this.#ledger().answeredBy(send);
      if (answered !== undefined)
        this.#refuse(
          transcript,
          `message ${send} was dropped, but turn ${answered} answered it`,
          (whole) => whole.answeredBy(send) !== undefined,
        );
    }
    const dropped = [
      ...transcript.dropped,
      ...sends.map((send) => ({ send, reason })),
    ];
    this.#ledger().drop(sends, dropped);
    return {
      ...transcript,
      sending: transcript.sending.some((each) => gone.has(each.id))
        ? transcript.sending.filter((each) => !gone.has(each.id))
        : transcript.sending,
      dropped,
    };
  }

  /**
   * The messages DevHub wrote that were entries of `before` and are not of
   * the entries now (a rewind, a switch of session took them), or were
   * answered by a turn's end that is not, dropped unless they were already.
   */
  #dropTaken(
    transcript: Transcript,
    before: readonly TranscriptEntry[],
  ): Transcript {
    // Already `#entries`' (`SendLedger.retain`).
    const ledger = this.#ledger();
    const gone = new Set<string>();
    for (const entry of before) {
      // A message whose entry went; or one that stays, whose answer went
      // with the end of the turn that gave it: nothing answers it again.
      const sends =
        entry.kind === "turn-end"
          ? entry.answers
          : [sendOf(entry) ?? []].flat();
      for (const send of sends) {
        if (ledger.isDropped(send) || ledger.answeredBy(send) !== undefined)
          continue;
        if (entry.kind === "turn-end" || !ledger.isEntered(send))
          gone.add(send);
      }
    }
    return this.#drop(transcript, [...gone], "left");
  }

  /**
   * A turn answers only messages the CLI took (entries), not dropped, that
   * no other turn answered.
   */
  #checkAnswers(end: TurnEndEntry): void {
    for (const send of end.answers) {
      const ledger = this.#ledger();
      const problem = answerProblem(end, send, {
        entered: (one) => ledger.isEntered(one),
        dropped: (one) => ledger.isDropped(one),
        answeredBy: (one) => ledger.answeredBy(one),
      });
      if (problem !== undefined)
        this.#refuse(
          this.#transcript,
          `turn ${end.id} answers message ${send}, ${problem}`,
          (whole) => answerProblem(end, send, whole) !== undefined,
        );
    }
  }

  /** The ledger, built from the transcript as it stands if it is not yet. */
  #ledger(): SendLedger {
    this.#ledgerValue ??= SendLedger.of(this.#transcript);
    return this.#ledgerValue;
  }

  /** Make `#entries` this fold's own to change: a copy, once per snapshot. */
  #own(): void {
    if (this.#owned) return;
    this.#entries = [...this.#entries];
    this.#owned = true;
  }

  #indexOf(id: EntryId): number {
    if (!this.#indexed) {
      // Searched from the end: the entries events touch — the one streaming,
      // the tool running — are almost always the last few.
      const entries = this.#entries;
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        if (entries[index]!.id === id) return index;
      }
      return -1;
    }
    let map = this.#index;
    if (map === undefined) {
      map = new Map();
      this.#entries.forEach((entry, index) => map!.set(entry.id, index));
      this.#index = map;
    }
    return map.get(id) ?? -1;
  }

  #requireToolEntry(id: EntryId, role: string): void {
    const index = this.#indexOf(id);
    if (index < 0) {
      throw new TranscriptInvariantError(`${role} ${id} is not an entry`);
    }
    const kind = this.#entries[index]!.kind;
    if (kind !== "tool") {
      throw new TranscriptInvariantError(
        `${role} ${id} is a ${kind} entry, not a tool call`,
      );
    }
  }

  /** `ledger`: the fold's, when it is built or `entry` touches it. */
  #putEntry(entry: TranscriptEntry, ledger: SendLedger | undefined): void {
    if (
      ledger !== undefined &&
      entry.kind === "turn-end" &&
      entry.answers.length > 0
    ) {
      this.#checkAnswers(entry);
      // A break rebuilt it.
      ledger = this.#ledger();
    }
    const index = this.#indexOf(entry.id);
    if (index < 0) {
      const parent = entryParent(entry);
      // A child arrives after the call that started it: the parent must
      // already be here, which is also what keeps the tree free of cycles.
      if (parent !== null)
        this.#requireToolEntry(parent, `parent of ${entry.id}`);
      this.#own();
      this.#entries.push(entry);
      this.#index?.set(entry.id, this.#entries.length - 1);
      ledger?.put(entry, undefined);
      return;
    }
    const previous = this.#entries[index]!;
    if (previous.kind !== entry.kind) {
      throw new TranscriptInvariantError(
        `entry ${entry.id} was a ${previous.kind} and cannot become a ${entry.kind}`,
      );
    }
    if (entryParent(previous) !== entryParent(entry)) {
      throw new TranscriptInvariantError(
        `entry ${entry.id} cannot move from parent ${entryParent(previous)} to ${entryParent(entry)}`,
      );
    }
    // Which message DevHub wrote an entry is stays (`Transcript.dropped`).
    if (sendOf(previous) !== undefined && sendOf(previous) !== sendOf(entry)) {
      throw new TranscriptInvariantError(
        `entry ${entry.id} was message ${sendOf(previous)!} and cannot become ${String(sendOf(entry))}`,
      );
    }
    this.#own();
    this.#entries[index] = entry;
    ledger?.put(entry, previous);
  }

  #appendDelta(id: EntryId, block: number, text: string): void {
    const index = this.#indexOf(id);
    if (index < 0) {
      throw new TranscriptInvariantError(
        `text delta for ${id}, which is not an entry`,
      );
    }
    const entry = this.#entries[index]!;
    if (entry.kind !== "assistant") {
      throw new TranscriptInvariantError(
        `text delta for ${id}, which is a ${entry.kind} entry`,
      );
    }
    if (!entry.streaming) {
      throw new TranscriptInvariantError(
        `text delta for ${id}, which is no longer streaming`,
      );
    }
    const target = entry.blocks[block];
    if (target === undefined) {
      throw new TranscriptInvariantError(
        `text delta for block ${block} of ${id}, which has ${entry.blocks.length}`,
      );
    }
    let grown: AssistantBlock;
    switch (target.kind) {
      case "text":
        grown = { ...target, markdown: target.markdown + text };
        break;
      case "thinking":
        grown = { ...target, text: target.text + text };
        break;
      case "plan":
        throw new TranscriptInvariantError(
          `text delta for block ${block} of ${id}, which is a plan`,
        );
    }
    const blocks = [...entry.blocks];
    blocks[block] = grown;
    this.#own();
    this.#entries[index] = { ...entry, blocks };
  }

  #openRequest(request: PendingRequest): readonly PendingRequest[] {
    const { requests } = this.#transcript;
    if (requests.some((pending) => pending.id === request.id)) {
      throw new TranscriptInvariantError(
        `request ${request.id} is already open`,
      );
    }
    if (request.entry !== undefined) {
      this.#requireToolEntry(request.entry, `subject of request ${request.id}`);
    }
    return [...requests, request];
  }

  #backgroundTasks(tasks: readonly RunningTask[]): readonly RunningTask[] {
    const seen = new Set<string>();
    for (const task of tasks) {
      if (seen.has(task.id)) {
        throw new TranscriptInvariantError(
          `background task ${task.id} is listed twice`,
        );
      }
      seen.add(task.id);
      if (task.call !== undefined)
        this.#requireToolEntry(task.call, `call of background task ${task.id}`);
    }
    return tasks;
  }

  #foregroundTasks(
    tasks: readonly ForegroundTask[],
  ): readonly ForegroundTask[] {
    const seen = new Set<string>();
    for (const task of tasks) {
      if (seen.has(task.id)) {
        throw new TranscriptInvariantError(
          `foreground task ${task.id} is listed twice`,
        );
      }
      seen.add(task.id);
      this.#requireToolEntry(task.call, `call of foreground task ${task.id}`);
    }
    return tasks;
  }

  #rewind(from: EntryId): void {
    const transcript = this.#transcript;
    const open = transcript.requests[0];
    if (open !== undefined) {
      throw new TranscriptInvariantError(
        `a rewind to ${from} while request ${open.id} is open`,
      );
    }
    const index = this.#indexOf(from);
    if (index < 0) {
      throw new TranscriptInvariantError(
        `a rewind to ${from}, which is not an entry`,
      );
    }
    const entry = this.#entries[index]!;
    if (entry.kind !== "user" || entry.parent !== null) {
      throw new TranscriptInvariantError(
        `a rewind to ${from}: ${from} is a ${entry.kind} entry, not a message the person sent`,
      );
    }
    const orphan = transcript.backgroundTasks.find((task) => {
      if (task.call === undefined) return false;
      const call = this.#indexOf(task.call);
      return call < 0 || call >= index;
    });
    if (orphan !== undefined) {
      throw new TranscriptInvariantError(
        `a rewind to ${from} takes back ${orphan.call}, which started background task ${orphan.id}, still running`,
      );
    }
    for (let at = index; at < this.#entries.length; at += 1) {
      this.#index?.delete(this.#entries[at]!.id);
    }
    if (this.#owned) this.#entries.length = index;
    else {
      this.#entries = this.#entries.slice(0, index);
      this.#owned = true;
    }
  }
}

function unknownEvent(event: never): never {
  throw new TranscriptInvariantError(
    `unknown conversation event ${JSON.stringify((event as { type?: unknown }).type)}`,
  );
}

/**
 * `entry` once the CLI process that ran what it started has ended: a
 * subagent, a workflow with its agents, or any other background task cannot
 * run now, and how it ended nobody recorded, unless news of it says so
 * later. One that had ended is as it was, and so is the call itself.
 */
export function withWorkEnded(entry: ToolEntry): ToolEntry {
  const spawns =
    entry.spawns?.state === "running" || entry.spawns?.state === "idle"
      ? { ...entry.spawns, state: "unknown" as const }
      : entry.spawns;
  const background =
    entry.background?.state === "running"
      ? { state: "unknown" as const, summary: undefined }
      : entry.background;
  const workflow =
    entry.workflow?.state === "running"
      ? {
          ...entry.workflow,
          state: "unknown" as const,
          agents: entry.workflow.agents.map((agent) =>
            agent.state === "running" || agent.state === "queued"
              ? { ...agent, state: "unknown" as const }
              : agent,
          ),
        }
      : entry.workflow;
  return spawns === entry.spawns &&
    background === entry.background &&
    workflow === entry.workflow
    ? entry
    : { ...entry, spawns, background, workflow };
}

/**
 * `entry` once the turn that was running it is over, however it ended: a call
 * still running was interrupted, since nobody said how it went, and a message
 * still streaming ends where it got to. Anything else is as it was, what a
 * call started among it: that can outlive the turn.
 */
export function withTurnEnded(entry: TranscriptEntry): TranscriptEntry {
  if (entry.kind === "assistant" && entry.streaming)
    return { ...entry, streaming: false };
  if (entry.kind === "tool" && entry.status === "running")
    return { ...entry, status: "interrupted" };
  return entry;
}

/**
 * `entry` once the CLI process that was running it has ended (it was
 * replaced, or the entry is read back from a session file): its turn is over
 * (`withTurnEnded`), and what a call started is as `withWorkEnded` says.
 */
export function withProcessEnded(entry: TranscriptEntry): TranscriptEntry {
  const over = withTurnEnded(entry);
  return over.kind === "tool" ? withWorkEnded(over) : over;
}

function closeRequest(
  requests: readonly PendingRequest[],
  id: RequestId,
): readonly PendingRequest[] {
  const remaining = requests.filter((pending) => pending.id !== id);
  if (remaining.length === requests.length) {
    throw new TranscriptInvariantError(`request ${id} is not open`);
  }
  return remaining;
}

/** What goes with the CLI that had it, whatever becomes of its conversation. */
const WITH_THE_CLI = {
  requests: [],
  sending: [],
  backgroundTasks: [],
  foregroundTasks: [],
  compacting: false,
  asked: NOTHING_ASKED,
} satisfies Partial<Transcript>;

/**
 * `transcript`, as it was last held, once its Agent has ended: every word
 * stays, and nothing in it goes on or waits. What was going is left as a
 * restart leaves it (`restarted`), with no CLI after it; what the person said
 * that did not get through says so.
 */
export function endedTranscript(transcript: Transcript): Transcript {
  const { state, sending, pending } = transcript;
  const unsent = (failure: string): HeldState => ({ kind: "stands", failure });
  return {
    ...transcript,
    ...WITH_THE_CLI,
    entries: transcript.entries.map(withProcessEnded),
    state: state.phase === "broken" ? state : { phase: "ready", turn: "none" },
    pending: [
      ...sending.map(({ id, text, images }) => ({
        id: pendingId(id),
        text,
        images,
        state: unsent("届いたか確かめられないまま、エージェントが停止しました"),
      })),
      ...pending.map((each) => ({
        ...each,
        state: unsent("送る前にエージェントが停止しました"),
      })),
    ],
    unasked: false,
    withheld: undefined,
    goal: undefined,
    loop: undefined,
    asides: transcript.asides.map(asideLeft),
    limitResume: undefined,
    turnOpen: false,
    turnStartedAt: undefined,
    restoring: false,
  };
}
