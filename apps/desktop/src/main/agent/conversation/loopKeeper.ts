/**
 * The keeper of an Agent's loop (`model/agentLoop.ts`; `docs/agent-gui.md`,
 * "A loop"): when it comes, what holds it, and what ends it. The conversation
 * writes its message, as it does every message of DevHub's own.
 *
 * One rule (`look`), judged after every event and at the loop's time: a loop
 * whose time has come is sent once nothing is in its way — a turn, a card, a
 * usage limit, the person's own messages — and never more than once for all
 * the times it missed meanwhile. A sleeping Agent is woken for it.
 *
 * What passed while DevHub was not running is not made up for: the loop goes
 * on at its next time, so starting DevHub sends nothing. A program that was
 * gone leaves it paused until somebody resumes it: nothing starts one unasked.
 *
 * Every change is one whole `LoopRecord`, a line of DevHub's own in the
 * journal, and a run is recorded before its message is written: a DevHub that
 * dies between the two leaves a run out, and never sends one twice.
 */

import {
	loopHeldBy,
	loopMessage,
	loopRefused,
	newLoop,
	nextSlot,
	type AgentLoop,
	type LoopCaps,
	type LoopRequest,
	type LoopSetter,
	type ShownLoop,
} from "../../../model/agentLoop.js";
import type { ConversationEvent } from "../../../model/conversation.js";
import { failureReason } from "../../failureReason.js";
import type { WrittenWords } from "./heldQueue.js";
import { DueTimer } from "./dueSend.js";
import { ConversationRefused } from "./failures.js";
import { RecordKeeper, type KeeperPorts } from "./keeper.js";
import type { OwnLine } from "./ownLines.js";

export interface LoopRecord {
	/** Its place among the Agent's: a later one stands. */
	readonly n: number;
	/** None: it was stopped, or put away. */
	readonly loop: AgentLoop | undefined;
}

/** How soon a loop that is due and did not go is looked at again, whatever happens meanwhile. */
const RECHECK_MS = 60_000;

/** Whether it sends anything more by itself. */
function going(loop: AgentLoop | undefined): loop is AgentLoop {
	return (
		loop !== undefined && loop.paused === undefined && loop.ended === undefined
	);
}

export class LoopKeeper extends RecordKeeper<AgentLoop> {
	protected readonly origin = "loop";
	protected readonly shows = "loop";
	readonly #timer: DueTimer;
	#shown: ShownLoop | undefined;
	/** Judged once since the conversation was read up to now. */
	#begun = false;
	/** The Agent's program ended, and no later record of the loop answers it. */
	#programGone = false;
	/** The conversation was cut: the session it goes on in may have another name. */
	#cut = false;

	constructor(
		ports: KeeperPorts,
		private readonly caps: () => LoopCaps,
	) {
		super(ports);
		this.#timer = new DueTimer(ports.clock, () => this.look());
	}

	/** When the loop comes next by itself, if nothing but its time holds it. */
	override get comesAt(): number | undefined {
		const loop = this.value;
		return going(loop) && loopHeldBy(this.ports.transcript()) !== "limit"
			? loop.next
			: undefined;
	}

	/** It for the Agent opened again on its session: paused, till somebody resumes it. */
	get reopened(): LoopRecord | undefined {
		const loop = this.value;
		return loop === undefined || loop.ended !== undefined
			? undefined
			: { n: 1, loop: { ...loop, paused: loop.paused ?? "closed" } };
	}

	protected line(n: number, loop: AgentLoop | undefined): OwnLine {
		return { type: "devhub_loop", record: { n, loop } };
	}

	/** A record of the journal's, as it is read. */
	restore(record: LoopRecord): void {
		// Kept after the program's end, it already says what came of that.
		if (this.read(record.n, record.loop)) this.#programGone = false;
	}

	/** What the person, or an Agent, asks of the loop; kept when this resolves. */
	async request(request: LoopRequest, by: LoopSetter): Promise<void> {
		const caps = this.caps();
		const before = this.value;
		const refused = loopRefused(request, before, by, caps);
		if (refused !== undefined) throw new ConversationRefused(refused);
		const now = this.ports.clock.now();
		const loop = this.#wanted(request, by, caps, now);
		if (loop !== before) await this.asked(loop);
	}

	#wanted(
		request: LoopRequest,
		by: LoopSetter,
		caps: LoopCaps,
		now: number,
	): AgentLoop | undefined {
		if (request.action === "set")
			return newLoop(
				request,
				by,
				this.ports.transcript().session.sessionId,
				caps,
				now,
			);
		const loop = this.value!;
		switch (request.action) {
			case "next":
				return { ...loop, every: request.every, next: now + request.every };
			case "pause":
				return loop.paused === undefined ? { ...loop, paused: "asked" } : loop;
			case "resume":
				// One whose time passed meanwhile comes now: somebody is asking for it.
				return loop.paused === undefined
					? loop
					: { ...loop, paused: undefined, next: Math.max(loop.next, now) };
			case "stop":
				// The person sees it go; what an Agent did is said to them.
				if (by.kind === "person") return undefined;
				return loop.ended === undefined
					? { ...loop, paused: undefined, ended: "agent" }
					: loop;
		}
	}

	override programGone(): void {
		this.#programGone = true;
		this.look();
	}

	/** The one rule (see the module's doc), after `events`, all of what one line came to, or at the loop's time. */
	look(events: readonly ConversationEvent[] = []): void {
		if (events.some(({ type }) => type === "rewound")) this.#cut = true;
		if (!this.followed || !this.ports.live()) return;
		const first = !this.#begun;
		this.#begun = true;
		const gone = this.#programGone;
		this.#programGone = false;
		const now = this.ports.clock.now();
		const loop = this.value;
		if (loop !== undefined && loop.ended === undefined) {
			const { sessionId } = this.ports.transcript().session;
			if (sessionId !== undefined && sessionId !== loop.session) {
				if (loop.session !== undefined && !this.#cut)
					return this.#change({ ...loop, ended: "session" });
				this.#cut = false;
				return this.#change({ ...loop, session: sessionId });
			}
		}
		if (going(loop)) {
			if (now >= loop.until) return this.#change({ ...loop, ended: "days" });
			if (gone) return this.#change({ ...loop, paused: "program" });
			if (first && loop.next <= now)
				return this.#change({
					...loop,
					next: nextSlot(loop.next, loop.every, now),
				});
			if (!this.saying && this.isDue) return this.#send(loop);
		}
		if (
			events.some(
				(event) => event.type === "entry" && event.entry.kind === "turn-end",
			)
		)
			this.#cut = false;
		this.#rest();
	}

	/** Whether it goes now. */
	get isDue(): boolean {
		const loop = this.value;
		return (
			going(loop) &&
			this.ports.clock.now() >= loop.next &&
			loopHeldBy(this.ports.transcript()) === undefined &&
			this.ports.free()
		);
	}

	/** Nothing to do now: shown as it is, and timed for what comes next. */
	#rest(): void {
		this.draw();
		const loop = this.value;
		if (!this.followed || !going(loop)) return this.#timer.disarm();
		const now = this.ports.clock.now();
		const at =
			loop.next > now ? Math.min(loop.next, loop.until) : now + RECHECK_MS;
		// One that waits is looked at once a minute, not a minute after every event.
		const armed = this.#timer.at;
		if (
			armed === at ||
			(loop.next <= now && armed !== undefined && armed > now)
		)
			return;
		this.#timer.arm(at);
	}

	#send(loop: AgentLoop): void {
		this.#timer.disarm();
		void this.say({ due: () => this.isDue, take: () => this.take() })
			.catch((failure: unknown) => {
				const why = failureReason(failure, "a loop's message was not sent");
				// Somebody asked something of it meanwhile: theirs stands.
				if (this.value === loop || this.value === this.#taken?.after)
					this.#notSent(loop, why);
			})
			.finally(() => {
				this.#taken = undefined;
				this.#rest();
			});
	}

	/** The run of `loop` that was due did not go: it comes at its next time, and says `failure` till then. */
	#notSent(loop: AgentLoop, failure: string): void {
		const next = this.#after(loop, this.ports.clock.now());
		this.#change({ ...loop, next, failure });
	}

	/** What `take` made of the loop, until it is known to be written. */
	#taken: { readonly after: AgentLoop | undefined } | undefined;

	/** When it comes after a run at `now`. */
	#after(loop: AgentLoop, now: number): number {
		return loop.paced === "agent"
			? now + loop.every
			: nextSlot(loop.next, loop.every, now);
	}

	/**
	 * In the turnstile, as the message is written: its words, and the record
	 * to keep before it is; nothing when it is not due after all (the person
	 * spoke, or paused or stopped it meanwhile).
	 */
	take(): WrittenWords | undefined {
		const loop = this.value;
		if (loop === undefined || !this.isDue) return undefined;
		const now = this.ports.clock.now();
		const run: AgentLoop = {
			...loop,
			runs: loop.runs + 1,
			next: this.#after(loop, now),
			failure: undefined,
		};
		// What was to come once has come: the message says so itself.
		const after =
			run.runs < run.maxRuns
				? run
				: run.maxRuns === 1
					? undefined
					: { ...run, ended: "runs" as const };
		this.#taken = { after };
		return {
			text: loopMessage(run),
			own: this.become(after),
			// Somebody asked something of it meanwhile: theirs stands.
			refusal: {
				again: () => this.value === after,
				stands: (why) => {
					if (this.value === after) this.#notSent(loop, why);
				},
			},
		};
	}

	protected halt(): void {
		this.#timer.disarm();
	}

	#change(loop: AgentLoop): void {
		this.decide(loop);
		this.look();
	}

	protected draw(): void {
		const loop = this.value;
		const due = going(loop) && this.ports.clock.now() >= loop.next;
		if (
			this.#shown === undefined
				? loop === undefined
				: this.#shown.due === due && sameLoop(this.#shown, loop)
		)
			return;
		this.#shown = loop === undefined ? undefined : { ...loop, due };
		this.ports.show({ type: "loop", loop: this.#shown });
	}
}

/** Whether what is shown was made of `loop`. */
function sameLoop(shown: ShownLoop, loop: AgentLoop | undefined): boolean {
	return (
		loop !== undefined &&
		(Object.keys(loop) as (keyof AgentLoop)[]).every(
			(key) => shown[key] === loop[key],
		)
	);
}
