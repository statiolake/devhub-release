/**
 * The keeper of an Agent's loop (`docs/agent-gui.md`, "A loop").
 *
 * A run is recorded before its message is written: a DevHub that dies between
 * the two leaves a run out, and never sends one twice.
 */

import {
	loopGoesOn,
	loopHeldBy,
	loopMessage,
	loopRefused,
	newLoop,
	nextSlot,
	type AgentLoop,
	type LoopCaps,
	type LoopLimit,
	type LoopRequest,
	type LoopSetter,
	type ShownLoop,
	liveLoop,
	comesOnce,
	isLastRun,
} from "../../../model/agentLoop.js";
import { sameJson } from "../../../model/jsonValue.js";
import type { ConversationEvent } from "../../../model/conversation.js";
import { failureReason } from "../../failureReason.js";
import type { WrittenWords } from "./heldQueue.js";
import { DueTimer } from "./dueSend.js";
import { ConversationRefused } from "./failures.js";
import { RecordKeeper, type KeeperPorts, type KeptRecord } from "./keeper.js";
import type { OwnLine } from "./ownLines.js";

export interface LoopRecord extends KeptRecord {
	/** None: it was stopped, or put away. */
	readonly loop: AgentLoop | undefined;
}

/** How soon a loop that is due and did not go is looked at again, whatever happens meanwhile. */
const RECHECK_MS = 60_000;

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
		private readonly limit: () => LoopLimit | undefined,
	) {
		super(ports);
		this.#timer = new DueTimer(ports.clock, () => this.look());
	}

	override get comesAt(): number | undefined {
		const loop = this.value;
		return loopGoesOn(loop) && this.limit() === undefined
			? loop.next
			: undefined;
	}

	get reopened(): LoopRecord | undefined {
		const loop = liveLoop(this.value);
		return loop === undefined
			? undefined
			: { n: 1, loop: { ...loop, paused: loop.paused ?? "closed" } };
	}

	protected line(n: number, loop: AgentLoop | undefined): OwnLine {
		return { type: "devhub_loop", record: { n, loop } };
	}

	restore(record: LoopRecord): void {
		// Kept after the program's end, it already says what came of that.
		if (this.read(record.n, record.loop)) this.#programGone = false;
	}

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
		if (request.kind === "set")
			return newLoop(
				request,
				by,
				this.ports.transcript().session.sessionId,
				caps,
				now,
			);
		const loop = this.value!;
		switch (request.kind) {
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

	look(events: readonly ConversationEvent[] = []): void {
		if (events.some(({ kind: type }) => type === "rewound")) this.#cut = true;
		if (!this.judges) return;
		const first = !this.#begun;
		this.#begun = true;
		const gone = this.#programGone;
		this.#programGone = false;
		const now = this.ports.clock.now();
		const loop = liveLoop(this.value);
		if (loop !== undefined) {
			const { sessionId } = this.ports.transcript().session;
			if (sessionId !== undefined && sessionId !== loop.session) {
				if (loop.session !== undefined && !this.#cut)
					return this.#change({ ...loop, ended: "session" });
				this.#cut = false;
				return this.#change({ ...loop, session: sessionId });
			}
		}
		if (loopGoesOn(loop)) {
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
				(event) => event.kind === "entry" && event.entry.kind === "turn-end",
			)
		)
			this.#cut = false;
		this.#rest();
	}

	get #come(): boolean {
		const loop = this.value;
		return loopGoesOn(loop) && this.ports.clock.now() >= loop.next;
	}

	get isDue(): boolean {
		return (
			this.#come &&
			loopHeldBy(this.ports.transcript(), this.limit()) === undefined &&
			this.ports.free()
		);
	}

	#rest(): void {
		this.draw();
		const loop = this.value;
		if (!this.followed || !loopGoesOn(loop)) return this.#timer.disarm();
		const now = this.ports.clock.now();
		const at =
			loop.next > now ? Math.min(loop.next, loop.until) : now + RECHECK_MS;
		// One that waits is looked at every `RECHECK_MS`, not that long after every event.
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

	#after(loop: AgentLoop, now: number): number {
		return loop.paced === "agent"
			? now + loop.every
			: nextSlot(loop.next, loop.every, now);
	}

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
		const after = !isLastRun(run)
			? run
			: comesOnce(run)
				? undefined
				: { ...run, ended: "runs" as const };
		this.#taken = { after };
		return {
			text: loopMessage(run),
			own: this.become(after),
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
		const due = this.#come;
		const shown =
			loop === undefined
				? undefined
				: { ...loop, due, limit: due ? this.limit() : undefined };
		if (sameJson(shown, this.#shown)) return;
		this.#shown = shown;
		this.ports.show({ kind: "loop", loop: this.#shown });
	}
}
