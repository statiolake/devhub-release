/**
 * What DevHub means to say to an Agent, and when it is safe to say it.
 *
 * **An intent, not a string.** What is queued is not text but a *decision to
 * say something*, and that decision has a life: it is composed from a template,
 * it may still be under the person's eye in the review sheet, and only once
 * they have confirmed the wording is it something DevHub is entitled to type.
 * So an intent is `pending-review` or `confirmed`, and the idle gate below acts
 * on `confirmed` intents only. The two waits are independent and either may
 * finish first — a person who confirms while the Agent is still booting has
 * their text go the moment the prompt settles, and a prompt that settled
 * minutes ago sends on the round after the sheet is confirmed.
 *
 * There is one state machine here and not a flag per caller. A caller that
 * could choose "send this one without asking" by taking a different code path
 * would be a second description of the same act; what a caller may vary is only
 * the state an intent *starts* in, which is a setting (`confirm_before_send`)
 * and not a branch.
 *
 * Something in DevHub — a template, a flow, a person clicking once — decides
 * an Agent should be told something. That text cannot simply be typed into the
 * pane: an Agent's terminal is a live UI, and what a keystroke means depends
 * entirely on what is on screen at that moment. So this is a queue with a
 * gate, and the gate is the status detector.
 *
 * **Only into an idle prompt.** `idle` is the one state where the Agent is
 * showing a prompt box and waiting for a person to type, which is the only
 * screen on which a sentence is a sentence — and `background` is that same
 * prompt, with something the Agent started still working beside it (a GUI
 * Agent's conversation says so; `agentAtPrompt`).
 *
 * - `background` — the turn is over and the CLI reads what is sent: it starts
 *   a turn exactly as the person's own message would, and the tasks go on
 *   untouched. It is sent into. Holding it until they end would hold it for
 *   good behind a dev server or a watcher, which never end on their own.
 * - `working` — a turn is running. The box accepts text, but the Agent is not
 *   reading it, and the text would sit there until the turn ended and then be
 *   submitted with whatever else had been typed.
 * - `waiting` — the Agent has stopped to ask a question. That screen wants
 *   `y`, or a number, or Enter; free text answers nothing and, worse, the
 *   first character may *be* the answer to a menu. Nothing is ever sent here.
 * - `unknown` — the screen is one no manifest describes, which is exactly the
 *   case where DevHub does not know what a keystroke would mean. A custom
 *   runtime lives here permanently and is never typed into.
 *
 * **And only after it has settled.** One idle reading is not an idle Agent: a
 * CLI redraws constantly and a frame caught between two states can read as
 * anything, so the text goes only after several consecutive rounds of idle.
 * The detector already debounces a state change; this waits again on top of
 * that, because the cost of the two mistakes is not symmetric. Waiting a
 * second longer costs nothing. Typing into a turn that had not finished puts
 * DevHub's words in the middle of somebody's work.
 *
 * Nothing here talks to tmux. It decides *whether* and *what*; the caller
 * sends and reports back, so the rule can be tested without a terminal.
 *
 * **Kept across a restart of DevHub.** A confirmed intent nobody waits on
 * (no `settled`, no `delivered`) is the queue's alone: its caller — a
 * template, an extension, `devhub tell`, a fork's first words — has let go
 * of it, so it is kept in `injections.json` beside `state.json`
 * (`agentRecords.ts`), written on every change to it, and read back into the
 * queue when the Agent's queue is first touched. One somebody waits on is
 * that caller's: the orchestrator keeps what it is to deliver on its tasks
 * and says it again after a restart (docs/orchestrator.md), so keeping it
 * here too would say it twice; an intent still under review is the sheet's,
 * which a quit closes. Before an intent is handed out to be sent (`due`) its
 * record is marked `sending`, and it goes only when the send is over: one
 * read back still marked may or may not have arrived, so it is not sent
 * again but said, with its words, for the person to send again if it did
 * not (`unfinishedSends`).
 */

import {
	agentAtPrompt,
	NO_INJECTION,
	type AgentInjection,
	type AgentInjectionResult,
	type AgentInjectionWait,
	type AgentStatus,
} from "../../model/domain.js";
import {
	INJECTED_ORIGINS,
	type InjectedOrigin,
} from "../../model/conversation.js";
import {
	RecordRefused,
	type AgentRecords,
	type AgentRecordsKind,
	type AgentRecordStore,
} from "./conversation/agentRecords.js";

/**
 * How long a prompt must have been continuously idle before anything is sent.
 *
 * A clock rather than a count of rounds. The reconcile cadence is an
 * implementation detail that has changed before, and "three readings" means a
 * different amount of patience at 300ms than at 50ms — but what the Agent
 * needs is *time*: a CLI that is starting up flickers through screens, and a
 * prompt that has looked free for a full second is one that is actually free
 * rather than one caught between two frames.
 */
export const IDLE_SETTLE_MS = 1_000;

/**
 * And it has to have been *watched* for that second, not merely dated.
 *
 * Elapsed time alone is a reading about the clock, not about the Agent. If the
 * rounds stop — the app is suspended, the machine sleeps, a capture hangs —
 * and one idle frame arrives ten seconds after the last one, the wall clock
 * says "idle for ten seconds" about nine seconds nobody looked at. So the
 * settle window must also contain at least two observations, which is what
 * makes "continuously idle" a statement about the screen.
 */
export const IDLE_READINGS_BEFORE_SEND = 2;

/*
 * The shape a row reads — `AgentInjection` in `model/domain.ts` — is the one
 * this returns. There is no second vocabulary for the same fact here: a queue
 * state that had to be translated on the way out would be two descriptions of
 * one thing, and one of them would drift.
 */

/** One thing DevHub means to say, and how far along saying it is. */
export interface AgentInjectionIntent {
	/** Names this intent for the sheet that is reviewing it. */
	readonly id: string;
	/** The wording as it stands: rendered from the template, then edited. */
	readonly text: string;
	/** Who had it queued, as the conversation labels it once sent. */
	readonly origin: InjectedOrigin;
	/**
	 * `pending-review` is a sentence nobody has agreed to yet.
	 *
	 * It is not sent, however idle the Agent gets. Confirming is the only thing
	 * that moves it on, and cancelling is the only thing that removes it —
	 * there is no timeout, because a sheet that gave up on its own would send
	 * nothing and say nothing.
	 */
	readonly state: "pending-review" | "confirmed";
	/**
	 * Say it now, over the turn the Agent is running: the delivery interrupts
	 * the turn first. For words nobody will edit and that must not wait behind
	 * the work they are about — the leader's instructions.
	 */
	readonly interrupts?: boolean;
	/**
	 * Told once what became of it: `true` when it was sent (the CLI took
	 * it), `false` when it never will be (cancelled, the Agent ended). The
	 * orchestrator's loop clears what it delivered only on `true`.
	 */
	readonly settled?: (sent: boolean) => void;
	/**
	 * Told once what became of it, and where it went (`DeliveryResult`):
	 * written into a GUI Agent's conversation, typed into a terminal Agent's
	 * prompt, or never delivered. Beside `settled`, which says only whether.
	 */
	readonly delivered?: (result: DeliveryResult) => void;
	/**
	 * The person's pictures that go with the text: the paths of their kept
	 * copies, read as the message's image blocks when it is sent. Absent: none.
	 */
	readonly pictures?: readonly string[];
}

/**
 * What became of an intent, once it is settled:
 * - `written`: written into a GUI Agent's conversation. Its CLI has the
 *   line, and the conversation says from here what became of it — taken,
 *   answered by a turn's end, or dropped (`Transcript.dropped`).
 * - `terminal`: typed into a terminal Agent's prompt. Nothing reads back
 *   what became of it: there is no conversation to account for it.
 * - `failed`: never delivered — cancelled, or the Agent ended first.
 */
export type DeliveryResult = Delivered | { readonly kind: "failed" };

/**
 * Where a delivery went: into a conversation, with the conversation's
 * `written` after it (`WriteReceipt`), or a terminal's prompt.
 */
export type Delivered =
	| { readonly kind: "written"; readonly written: number }
	| { readonly kind: "terminal" };

/** What `due` hands the caller to send. */
export interface DueInjection {
	readonly text: string;
	readonly origin: InjectedOrigin;
	/** The person's pictures with it (`AgentInjectionIntent.pictures`). */
	readonly pictures: readonly string[];
	/** Interrupt the running turn before typing the text. */
	readonly interrupts: boolean;
}

/** A kept intent as `injections.json` has it: confirmed, and nobody waits on it. */
export interface InjectionRecord {
	readonly id: string;
	readonly text: string;
	readonly origin: InjectedOrigin;
	readonly interrupts?: true;
	readonly pictures?: readonly string[];
	/** Handed out to be sent (`due`), and not yet said to have gone or failed. */
	readonly sending?: true;
}

export const INJECTION_RECORDS: AgentRecordsKind<readonly InjectionRecord[]> = {
	key: "injections",
	lost: "what DevHub had queued to say to Agents is gone (its words are in the moved file)",
	decode: (value, agentId) => {
		if (!Array.isArray(value))
			throw new RecordRefused(`the queue of ${agentId} is not a list`);
		return value.map((each: unknown, index): InjectionRecord => {
			const record = each as Partial<
				Record<keyof InjectionRecord, unknown>
			> | null;
			if (
				typeof record !== "object" ||
				record === null ||
				typeof record.id !== "string" ||
				typeof record.text !== "string" ||
				!(INJECTED_ORIGINS as readonly unknown[]).includes(record.origin) ||
				!(record.interrupts === undefined || record.interrupts === true) ||
				!(record.sending === undefined || record.sending === true) ||
				!(
					record.pictures === undefined ||
					(Array.isArray(record.pictures) &&
						record.pictures.every((one) => typeof one === "string"))
				)
			) {
				throw new RecordRefused(
					`queued text ${String(index)} of ${agentId} is not an id, words, an origin and a state`,
				);
			}
			return {
				id: record.id,
				text: record.text,
				origin: record.origin as InjectedOrigin,
				...(record.interrupts === true ? { interrupts: true } : {}),
				...(record.pictures === undefined
					? {}
					: { pictures: record.pictures as readonly string[] }),
				...(record.sending === true ? { sending: true } : {}),
			};
		});
	},
};

/**
 * The kept intents a DevHub that quit was sending (`sending`): taken out of
 * the file, and said — the Agent, and the words — for the caller to tell the
 * person. Run once, at load, before the queue reads the file.
 */
export function unfinishedSends(
	records: AgentRecords<readonly InjectionRecord[]>,
): readonly { readonly agentId: string; readonly text: string }[] {
	const unfinished: { agentId: string; text: string }[] = [];
	for (const agentId of records.agents()) {
		const kept = records.get(agentId) ?? [];
		const left = kept.filter((each) => each.sending !== true);
		if (left.length === kept.length) continue;
		for (const each of kept)
			if (each.sending === true) unfinished.push({ agentId, text: each.text });
		records.set(agentId, left.length === 0 ? undefined : left);
	}
	return unfinished;
}

/** Whether the queue keeps `intent` across a restart (see the module's doc). */
function kept(intent: AgentInjectionIntent): boolean {
	return (
		intent.state === "confirmed" &&
		intent.settled === undefined &&
		intent.delivered === undefined
	);
}

/** A queue that keeps nothing across a restart: a test's. */
export function injectionsInMemory(): AgentRecordStore<
	readonly InjectionRecord[]
> {
	const records = new Map<string, readonly InjectionRecord[]>();
	return {
		get: (agentId) => records.get(agentId),
		set: (agentId, record) => {
			if (record === undefined) records.delete(agentId);
			else records.set(agentId, record);
		},
	};
}

interface Entry {
	readonly intents: AgentInjectionIntent[];
	/** The intent `due` handed out to be sent, until it is said to have gone or failed. */
	sending: string | undefined;
	/** When the current unbroken run of idle readings began. */
	idleSince: number | undefined;
	/** How many idle readings that run contains. */
	idleReadings: number;
	/**
	 * What became of the last intent that stopped being queued.
	 *
	 * Kept so a row can say it. The rule for when it goes is the same wherever
	 * it came from — it is replaced by the next thing that happens to this
	 * Agent's queue, and cleared when something new is queued — so no caller has
	 * to choose whether its own failure is the kind that lingers.
	 */
	lastResult: AgentInjectionResult | undefined;
	/**
	 * Since when something has waited here while the Agent sat at its
	 * prompt (`due`), through failed sends: a send that went, the Agent at
	 * work, or nothing queued ends it. Not `idleSince`, which a failed send
	 * starts again.
	 */
	waitingSince: number | undefined;
	/** The conversation's `written` after the last words written here (their receipt). */
	taken: number | undefined;
}

/**
 * What the round read of a GUI Agent's conversation, with its status
 * (`ConversationFacts`): how many lines it has folded, whether a message
 * written waits untaken, and since when one has waited silent.
 */
export interface ConversationNow {
	readonly written: number;
	readonly sending: boolean;
	readonly silentSince?: number;
}

export class AgentInjectionQueue {
	readonly #entries = new Map<string, Entry>();
	/** Where the kept intents are (see the module's doc). */
	readonly #kept: AgentRecordStore<readonly InjectionRecord[]>;

	constructor(
		kept: AgentRecordStore<readonly InjectionRecord[]> = injectionsInMemory(),
	) {
		this.#kept = kept;
	}

	/**
	 * Hold an intent for an Agent until it is both agreed and deliverable.
	 *
	 * Empty text is refused rather than queued. A caller that computed an empty
	 * instruction has a bug, and sending a bare Enter into an Agent's prompt is
	 * not a harmless version of doing nothing.
	 *
	 * Queueing clears whatever the last one came to. A row that still said
	 * "cancelled" while a fresh sentence waited behind it would be describing
	 * the wrong intent.
	 */
	queue(agentId: string, intent: AgentInjectionIntent): void {
		if (intent.text.trim().length === 0) {
			throw new Error("an Agent cannot be sent empty text");
		}
		const entry = this.#entry(agentId);
		entry.intents.push(intent);
		entry.lastResult = undefined;
		this.#keep(agentId, entry);
	}

	/**
	 * The person has read the wording — this is what they settled on.
	 *
	 * The text comes back with the confirmation rather than being read from the
	 * sheet's own copy, because the sheet is where it was edited. Confirming
	 * does not send: it removes the only reason `due` was refusing to.
	 */
	confirm(agentId: string, intentId: string, text: string): boolean {
		if (text.trim().length === 0) {
			throw new Error("an Agent cannot be sent empty text");
		}
		const entry = this.#existing(agentId);
		const index = entry?.intents.findIndex((one) => one.id === intentId) ?? -1;
		if (entry === undefined || index === -1) return false;
		const before = entry.intents[index]!;
		entry.intents[index] = {
			id: intentId,
			text,
			origin: before.origin,
			state: "confirmed",
			...(before.settled === undefined ? {} : { settled: before.settled }),
			...(before.delivered === undefined
				? {}
				: { delivered: before.delivered }),
			...(before.pictures === undefined ? {} : { pictures: before.pictures }),
		};
		this.#keep(agentId, entry);
		return true;
	}

	/**
	 * The person closed the sheet without agreeing. Nothing is sent.
	 *
	 * The Agent stays exactly as it is — it was started for a reason and that
	 * reason has not gone away — and the cancellation is *recorded*, because an
	 * intent that vanished with no trace is indistinguishable from one still
	 * waiting for a prompt that never comes.
	 */
	cancel(agentId: string, intentId: string): boolean {
		const entry = this.#existing(agentId);
		const index = entry?.intents.findIndex((one) => one.id === intentId) ?? -1;
		if (entry === undefined || index === -1) return false;
		const [gone] = entry.intents.splice(index, 1);
		entry.lastResult = { kind: "cancelled" };
		this.#keep(agentId, entry);
		if (gone !== undefined) settle(gone, undefined);
		return true;
	}

	/** The intent under review for this Agent, if one is. */
	pending(agentId: string, intentId: string): AgentInjectionIntent | undefined {
		return this.#existing(agentId)?.intents.find((one) => one.id === intentId);
	}

	/**
	 * This round's reading, and the text that is now due — if any.
	 *
	 * Called once per Agent per reconcile round with the status that round
	 * settled on. Returns the text the caller should send; the caller then says
	 * whether it went, because only the caller knows.
	 *
	 * The idle run is counted before the head intent's state is looked at, and
	 * that ordering is the whole of "either wait may finish first": the screen's
	 * settle is a fact about the screen, true whether or not anybody has agreed
	 * to a sentence yet, so an Agent that sat idle through the whole review
	 * sends on the very next round after the sheet is confirmed.
	 */
	due(
		agentId: string,
		status: AgentStatus,
		now: number = Date.now(),
	): DueInjection | undefined {
		const entry = this.#existing(agentId);
		if (entry === undefined) return undefined;
		const first = entry.intents[0];
		// An interrupting intent does not wait for the turn to end — that is
		// what it is for — and a turn that is running has no settle to wait
		// out. A screen that is asking something, or unreadable, is still
		// never typed into.
		if (
			status === "working" &&
			first?.interrupts === true &&
			first.state === "confirmed"
		) {
			this.#handOut(agentId, entry, first);
			return {
				text: first.text,
				origin: first.origin,
				interrupts: true,
				pictures: first.pictures ?? [],
			};
		}
		if (!agentAtPrompt(status)) {
			// Any reading that is not at the prompt starts the wait over. The
			// Agent has to be *continuously* idle, not idle as often as not.
			entry.idleSince = undefined;
			entry.idleReadings = 0;
			entry.waitingSince = undefined;
			return undefined;
		}
		entry.waitingSince =
			first?.state === "confirmed" ? (entry.waitingSince ?? now) : undefined;
		entry.idleSince ??= now;
		entry.idleReadings += 1;
		if (entry.idleReadings < IDLE_READINGS_BEFORE_SEND) return undefined;
		if (now - entry.idleSince < IDLE_SETTLE_MS) return undefined;
		const head = entry.intents[0];
		if (head === undefined || head.state !== "confirmed") return undefined;
		this.#handOut(agentId, entry, head);
		return {
			text: head.text,
			origin: head.origin,
			interrupts: false,
			pictures: head.pictures ?? [],
		};
	}

	/** The text went, `how`. Drop the intent and say so. */
	sent(agentId: string, how: Delivered): void {
		const entry = this.#existing(agentId);
		if (entry === undefined) return;
		const sent = entry.intents.shift();
		entry.sending = undefined;
		this.#keep(agentId, entry);
		entry.lastResult = { kind: "sent" };
		entry.waitingSince = undefined;
		if (how.kind === "written") entry.taken = how.written;
		if (sent !== undefined) settle(sent, how);
		// The next text does not follow immediately: the Agent has just been
		// given something to do, so it has to be seen idle again on its own,
		// for the whole settle window.
		entry.idleSince = undefined;
		entry.idleReadings = 0;
	}

	/**
	 * The send failed. The intent stays queued and the reason is kept.
	 *
	 * Not dropped: a failure to deliver is not a delivery, and a queue that
	 * quietly discarded what it could not send would leave a person waiting for
	 * something that will never arrive with nothing to read about it.
	 */
	failed(agentId: string, reason: string): void {
		const entry = this.#existing(agentId);
		if (entry === undefined) return;
		entry.sending = undefined;
		this.#keep(agentId, entry);
		entry.lastResult = { kind: "failed", reason };
		entry.idleSince = undefined;
		entry.idleReadings = 0;
	}

	/**
	 * What this Agent's queue is doing, for the row to show, with what the
	 * round read of its conversation (`conversation`, a GUI Agent's): words
	 * are in flight (`inFlight`) from the write until the conversation's
	 * turn takes them — written past what its facts have folded (the round
	 * read them before it wrote), or folded and still sending. One fact, read
	 * off the reading the status came from: never a status made up after a
	 * send.
	 */
	state(
		agentId: string,
		status: AgentStatus,
		conversation?: ConversationNow,
	): AgentInjection {
		const entry = this.#existing(agentId);
		const head = entry?.intents[0];
		const queue: AgentInjection =
			entry === undefined
				? NO_INJECTION
				: {
						queued: entry.intents.length,
						waitingFor:
							head === undefined
								? "nothing_queued"
								: head.state === "pending-review"
									? "awaiting_review"
									: waitFor(status),
						lastResult: entry.lastResult,
					};
		if (conversation === undefined)
			return entry?.waitingSince === undefined
				? queue
				: { ...queue, silentSince: entry.waitingSince };
		const silentSince = earlier(entry?.waitingSince, conversation.silentSince);
		const inFlight =
			conversation.sending || (entry?.taken ?? 0) > conversation.written;
		return {
			...queue,
			written: conversation.written,
			...(silentSince === undefined ? {} : { silentSince }),
			...(inFlight ? { inFlight: true as const } : {}),
		};
	}

	/**
	 * An Agent that ended, and whatever it was never told.
	 *
	 * The undelivered intents come back rather than being dropped, because the
	 * session going away is the one failure the queue cannot retry: there is no
	 * longer anything to send to. The caller is the only place that can still
	 * say so where a person will see it.
	 */
	forget(agentId: string): readonly AgentInjectionIntent[] {
		const entry = this.#existing(agentId);
		this.#entries.delete(agentId);
		this.#kept.set(agentId, undefined);
		for (const one of entry?.intents ?? []) settle(one, undefined);
		return entry?.intents ?? [];
	}

	/** `intent`, the head, is handed out to be sent: kept marked so first. */
	#handOut(agentId: string, entry: Entry, intent: AgentInjectionIntent): void {
		entry.sending = intent.id;
		this.#keep(agentId, entry);
	}

	/** Keep what of the Agent's queue is kept (see the module's doc), as it is now. */
	#keep(agentId: string, entry: Entry): void {
		const records = entry.intents.filter(kept).map(
			(intent): InjectionRecord => ({
				id: intent.id,
				text: intent.text,
				origin: intent.origin,
				...(intent.interrupts === true ? { interrupts: true } : {}),
				...(intent.pictures === undefined ? {} : { pictures: intent.pictures }),
				...(intent.id === entry.sending ? { sending: true } : {}),
			}),
		);
		this.#kept.set(agentId, records.length === 0 ? undefined : records);
	}

	/**
	 * The Agent's entry, if it has one: what this queue holds for it, or,
	 * the first time it is asked after a restart, what was kept for it.
	 */
	#existing(agentId: string): Entry | undefined {
		const entry = this.#entries.get(agentId);
		if (entry !== undefined) return entry;
		const kept = this.#kept.get(agentId);
		if (kept === undefined || kept.length === 0) return undefined;
		return this.#entry(agentId);
	}

	#entry(agentId: string): Entry {
		const existing = this.#entries.get(agentId);
		if (existing) return existing;
		const created: Entry = {
			intents: (this.#kept.get(agentId) ?? []).map(
				(record): AgentInjectionIntent => ({
					id: record.id,
					text: record.text,
					origin: record.origin,
					state: "confirmed",
					...(record.interrupts === true ? { interrupts: true } : {}),
					...(record.pictures === undefined
						? {}
						: { pictures: record.pictures }),
				}),
			),
			sending: undefined,
			idleSince: undefined,
			idleReadings: 0,
			lastResult: undefined,
			waitingSince: undefined,
			taken: undefined,
		};
		this.#entries.set(agentId, created);
		return created;
	}
}

/** Tell `intent`'s callers what became of it: went `how`, or never (`undefined`). */
function settle(
	intent: AgentInjectionIntent,
	how: Delivered | undefined,
): void {
	intent.settled?.(how !== undefined);
	intent.delivered?.(how ?? { kind: "failed" });
}

function waitFor(status: AgentStatus): AgentInjectionWait {
	switch (status) {
		case "idle":
		case "background":
			return "settling";
		case "working":
			return "agent_busy";
		case "waiting":
			return "agent_asking";
		default:
			return "agent_unreadable";
	}
}

function earlier(
	a: number | undefined,
	b: number | undefined,
): number | undefined {
	return a === undefined ? b : b === undefined ? a : Math.min(a, b);
}
