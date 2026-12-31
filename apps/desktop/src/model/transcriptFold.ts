/**
 * How a conversation's events become its `Transcript`: the one fold, main's and
 * the page's (which takes a snapshot and folds what follows into its copy): a
 * second reducer on the page would drift.
 *
 * An event that cannot be true of the Transcript it lands on (a delta for an
 * entry that does not exist, an entry that changes its kind) is refused with
 * `TranscriptInvariantError` rather than drawn as something plausible. What the
 * CLI says that DevHub does not understand is no such event: the adapter
 * reports it, as a `notice` entry or `state: broken`.
 *
 * The fold infers nothing: a `turn-end` entry does not end the turn in `state`,
 * a finished tool does not close the request about it. The adapter sends each
 * fact it knows, so each comes from one place.
 */

import {
  WORK_ENDED,
  type TurnEndEntry,
  type Transcript,
  type ConversationEvent,
  type TranscriptEntry,
  type EntryId,
  EMPTY_TRANSCRIPT,
  NOTHING_ASKED,
  askedIn,
  entryParent,
  withThoseUnder,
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
  isTold,
  isRunning,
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
 * The adapter's bookkeeping broke, never the CLI's output, so nothing recovers
 * from it in place: its caller breaks the conversation.
 */
export class TranscriptInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptInvariantError";
  }
}

export function ledgerBreakSaying(refusal: string): string {
  return `the send ledger broke: it refused (${refusal}), which the whole transcript does not; it was rebuilt from the transcript, and the line let through`;
}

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
 * `events` of one, copying the entries it changes: a loop over a stream folds
 * with `TranscriptFold` instead.
 */
export function applyEvent(
  transcript: Transcript,
  event: ConversationEvent,
): Transcript {
  const fold = new TranscriptFold(transcript, { index: false });
  fold.apply(event);
  return fold.snapshot();
}

export function applyEvents(
  transcript: Transcript,
  events: Iterable<ConversationEvent>,
): Transcript {
  const fold = new TranscriptFold(transcript);
  for (const event of events) fold.apply(event);
  return fold.snapshot();
}

function listedOnce(
  what: string,
  tasks: readonly { readonly id: string }[],
): void {
  const seen = new Set<string>();
  for (const { id } of tasks) {
    if (seen.has(id))
      throw new TranscriptInvariantError(`${what} ${id} is listed twice`);
    seen.add(id);
  }
}

/**
 * The fold of a stream of events, at a cost per event that does not grow with
 * the transcript: with a long conversation, each streamed delta cost a copy and
 * a scan of every entry. Its entries array is its own between snapshots and
 * changed in place; a snapshot makes it the snapshot's for good, and the next
 * change starts a copy.
 *
 * `apply` checks everything an event must be true of before it changes
 * anything, so an event that throws leaves the fold as it was.
 */
export class TranscriptFold {
  #transcript: Transcript;
  #entries: TranscriptEntry[];
  /** Whether `#entries` is this fold's alone: not a snapshot's, not the caller's. */
  #owned = false;
  /** Built at the first lookup, when indexing. */
  #index: Map<EntryId, number> | undefined;
  readonly #indexed: boolean;
  /** Built the first time an event touches a message DevHub wrote. */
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

  /**
   * The transcript now. Its entries may be changed in place by the next
   * `apply`: read it at once, never keep it.
   */
  get current(): Transcript {
    return this.#transcript;
  }

  entry(id: EntryId): TranscriptEntry | undefined {
    const index = this.#indexOf(id);
    return index < 0 ? undefined : this.#entries[index];
  }

  account(): SendAccount {
    return this.#ledger().account();
  }

  /** The messages written that nothing has become of yet, oldest first. */
  unanswered(): readonly string[] {
    return this.#ledger().open;
  }

  /**
   * The transcript now, never to change again: the same object until an event
   * is applied.
   */
  snapshot(): Transcript {
    this.#owned = false;
    return this.#transcript;
  }

  apply(event: ConversationEvent): void {
    const transcript = this.#transcript;
    switch (event.kind) {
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
        this.#appendDelta(event.entryId, event.block, event.text);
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
          requests: closeRequest(transcript.requests, event.requestId),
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
          compacting: running ? transcript.compacting : false,
          asked: askedIn(event.state, transcript.asked),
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
        const gone = withThoseUnder(event.entryIds, this.#entries);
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
              request.entryId === undefined || !gone.has(request.entryId),
          ),
          foregroundTasks: transcript.foregroundTasks.filter(
            (task) => !gone.has(task.callId),
          ),
        };
        return;
      }
      case "session-switched": {
        const open = transcript.requests[0];
        if (open !== undefined) {
          throw new TranscriptInvariantError(
            `a switch to session ${event.sessionId} while request ${open.id} is open`,
          );
        }
        const running = transcript.backgroundTasks[0];
        if (running !== undefined) {
          throw new TranscriptInvariantError(
            `a switch to session ${event.sessionId} while background task ${running.id} is running`,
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
          session: { ...transcript.session, sessionId: event.sessionId },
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

  /** Each that leaves `sending` became an entry or was dropped. */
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
   * The ledger refuses an event: an invariant error when the whole transcript
   * says the same (`confirmed`). When it does not, DevHub's ledger broke: it is
   * only an index of the transcript, so it is rebuilt from it, the break kept
   * to be said, and the event goes through.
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

  /** Those since the last call, for the caller to say. */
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
      const twice = `message ${send} was dropped twice`;
      if (gone.has(send)) throw new TranscriptInvariantError(twice);
      gone.add(send);
      // Read afresh each time: a break rebuilds it (`#refuse`).
      if (this.#ledger().isDropped(send))
        this.#refuse(transcript, twice, (whole) => whole.dropped(send));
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
   * Drops the messages that were entries of `before` and are none now (a
   * rewind, a switch of session took them), or were answered by a turn's end
   * that is none now.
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

  #ledger(): SendLedger {
    this.#ledgerValue ??= SendLedger.of(this.#transcript);
    return this.#ledgerValue;
  }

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
      const parentId = entryParent(entry);
      // A child arrives after the call that started it: the parent must
      // already be here, which is also what keeps the tree free of cycles.
      if (parentId !== null)
        this.#requireToolEntry(parentId, `parent of ${entry.id}`);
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
    if (request.entryId !== undefined) {
      this.#requireToolEntry(
        request.entryId,
        `subject of request ${request.id}`,
      );
    }
    return [...requests, request];
  }

  #backgroundTasks(tasks: readonly RunningTask[]): readonly RunningTask[] {
    listedOnce("background task", tasks);
    for (const task of tasks) {
      if (task.callId !== undefined)
        this.#requireToolEntry(
          task.callId,
          `call of background task ${task.id}`,
        );
    }
    return tasks;
  }

  #foregroundTasks(
    tasks: readonly ForegroundTask[],
  ): readonly ForegroundTask[] {
    listedOnce("foreground task", tasks);
    for (const task of tasks) {
      this.#requireToolEntry(task.callId, `call of foreground task ${task.id}`);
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
    if (!isTold(entry)) {
      throw new TranscriptInvariantError(
        `a rewind to ${from}: ${from} is a ${entry.kind} entry, not a message the person sent`,
      );
    }
    const orphan = transcript.backgroundTasks.find((task) => {
      if (task.callId === undefined) return false;
      const call = this.#indexOf(task.callId);
      return call < 0 || call >= index;
    });
    if (orphan !== undefined) {
      throw new TranscriptInvariantError(
        `a rewind to ${from} takes back ${orphan.callId}, which started background task ${orphan.id}, still running`,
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
 * `entry` once the CLI process that ran what it started has ended: how that
 * ended nobody recorded, unless news of it says so later.
 */
export function withWorkEnded(entry: ToolEntry): ToolEntry {
  const spawns =
    entry.spawns !== undefined && !WORK_ENDED[entry.spawns.state]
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
 * still running was interrupted, since nobody said how it went. What a call
 * started is as it was: that can outlive the turn.
 */
export function withTurnEnded(entry: TranscriptEntry): TranscriptEntry {
  if (entry.kind === "assistant" && entry.streaming)
    return { ...entry, streaming: false };
  if (isRunning(entry)) return { ...entry, status: "interrupted" };
  return entry;
}

/**
 * `entry` once the CLI process that was running it has ended: it was replaced,
 * or the entry is read back from a session file.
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
 * restart leaves it (`restarted`).
 */
export function endedTranscript(transcript: Transcript): Transcript {
  const { state, sending, pending } = transcript;
  const unsent = (failure: string): HeldState => ({ kind: "stands", failure });
  return {
    ...transcript,
    ...WITH_THE_CLI,
    entries: transcript.entries.map(withProcessEnded),
    state: state.kind === "broken" ? state : { kind: "ready", turn: "none" },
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
