/**
 * The leader's memory (`docs/orchestrator.md`, "The leader's memory"; what
 * it is made of and how it is worded: `model/leaderMemory.ts`): when the
 * main leader is given it, what the person's answers add to it, and the
 * person's own edits.
 */

import type { AgentId } from "../../model/ids.js";
import { escalationRef } from "../../model/raised.js";
import type { Agent } from "../../model/agent.js";
import type { DirectTalk } from "./directTalk.js";
import { directEnterMessage, directLeaveMessage } from "./memberMessages.js";
import { failureText, reasonOf } from "../../model/failure.js";
import { EscalationError } from "../../model/escalationChecks.js";
import type { Escalation } from "../../model/escalations.js";
import { NetworkWatch } from "./networkWatch.js";
import type { TaskStore } from "./taskStore.js";
import { shortId } from "./eventWords.js";
import type { RouterSend } from "./eventDispatcher.js";
import { OrchestratorModeControl } from "./mode.js";
import { QUICK_ASK_TIMEOUT_MS } from "./quickAsk.js";
import type { RouterMessage } from "./forks.js";
import {
	lessonPrompt,
	lessonReplyOf,
	lessonSkip,
	lessonsFromText,
	memoryCheck,
	memoryDigest,
	memoryGiving,
	memoryNotice,
	withLesson,
	type MemoryGiven,
	type MemoryLesson,
} from "../../model/leaderMemory.js";
import { withAdded } from "../../model/injectedTexts.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";

/**
 * The longest a lesson reading for the leader's memory (`learnFrom`) is
 * waited for: the `quick_text` step's own bound and the same margin, so a
 * run that hangs never holds the next reading.
 */
export const LESSON_READING_MS = QUICK_ASK_TIMEOUT_MS + 15_000;

export interface LeaderMemoryPorts {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "deliver" | "agents" | "memoryReading" | "setTimer"
	>;
	readonly store: Pick<
		TaskStore,
		| "escalations"
		| "lessonFailure"
		| "lessons"
		| "memoryGiven"
		| "setLessonFailure"
		| "setLessons"
		| "setMemoryGiven"
	>;
	readonly network: NetworkWatch;
	readonly mode: OrchestratorModeControl;
	readonly now: () => number;
	/** The main leader, when there is one. */
	readonly leader: () => AgentId | undefined;
	readonly directTalk: () => DirectTalk;
	/** What was learned or edited is to be looked at by the loop. */
	readonly observe: () => void;
}

/**
 * What the leader remembers. Every message DevHub sends an agent goes through
 * `deliver`, which adds the memory to the main leader's when its context
 * lacks it.
 */
export class LeaderMemory {
	constructor(private readonly ports: LeaderMemoryPorts) {}

	/**
	 * DevHub's and the orchestrator's message to `agentId`: none reaches an
	 * agent in direct talk but direct talk's own notices.
	 */
	deliver(
		agentId: AgentId,
		message: string | RouterMessage,
		pictures: readonly string[] = [],
	): RouterSend {
		// Words alone are DevHub's events; anything else comes with its
		// origin (`RouterMessage`).
		const { text, origin } =
			typeof message === "string"
				? { text: message, origin: undefined }
				: message;
		if (
			this.ports.directTalk().isDirectTalk(agentId) &&
			!text.startsWith(directEnterMessage()) &&
			text !== directLeaveMessage()
		) {
			this.ports.host.log(
				`[devhub] agent=${shortId(agentId)} is in direct talk: a message to it held back`,
			);
			// Never sent: a router turn on it is lost (`ForkPool`).
			return Promise.resolve(false);
		}
		const memory =
			origin === "person-words" ? undefined : this.#memoryFor(agentId);
		const sent = memory === undefined ? text : withAdded(text, memory.text);
		const taken =
			origin === undefined
				? this.ports.host.deliver(agentId, sent, pictures)
				: this.ports.host.deliver(agentId, sent, pictures, origin);
		if (memory !== undefined) this.#memoryGivenOnce(memory.next, taken);
		return taken;
	}

	/**
	 * The leader's memory (`model/leaderMemory.ts`) to go with DevHub's message
	 * to `agentId` now: only to the main leader, and only when its context
	 * lacks the memory as it is (`memoryCheck`: a new session, a compaction,
	 * the list changed) — with what to record once it took it. Nothing to
	 * give in a new context (an empty list) is recorded as given here, as is
	 * a context it had it in whose session DevHub learnt since.
	 */
	#memoryFor(
		agentId: AgentId,
	): { readonly text: string; readonly next: MemoryGiven } | undefined {
		if (agentId !== this.ports.leader()) return undefined;
		const store = this.ports.store;
		const lessons = store.lessons();
		const key = this.ports.host.agents().find((one) => one.id === agentId)
			?.reading.contextKey;
		const check = memoryCheck(store.memoryGiven(), agentId, key, lessons);
		if (
			check.due === undefined ||
			(lessons.length === 0 && check.due !== "changed")
		) {
			store.setMemoryGiven(check.next);
			return undefined;
		}
		this.ports.host.log(
			`[memory] the leader's memory (${String(lessons.length)} lines) goes to the main leader (${check.due}, context ${key ?? "unknown"})`,
		);
		return {
			text: memoryGiving(lessons, { ...check, due: check.due }),
			next: check.next,
		};
	}

	/**
	 * The memory as a message of its own to the main leader (`memoryNotice`),
	 * from each pass: once its conversation was compacted, or the list
	 * changed, since it was last given — not waiting for DevHub's next
	 * message, which may be long in coming. A new conversation gets it with
	 * its first message instead (`deliver`: the start's `devhub.init`).
	 * Not while off (it would wake the leader), in direct talk, before its
	 * session is known, while a give is on its way, or again in a context
	 * whose give the CLI did not take (said once).
	 */
	giveMemory(agents: readonly Agent[]): void {
		const router = this.ports.leader();
		if (
			router === undefined ||
			this.ports.network.away ||
			this.#memoryGiving ||
			this.ports.mode.mode === "off" ||
			this.ports.directTalk().isDirectTalk(router)
		)
			return;
		const key = agents.find((one) => one.id === router)?.reading.contextKey;
		if (key === undefined || key.startsWith("-:")) return;
		const store = this.ports.store;
		const lessons = store.lessons();
		const check = memoryCheck(store.memoryGiven(), router, key, lessons);
		if (check.due === undefined || check.due === "context") return;
		if (lessons.length === 0 && check.due === "compaction") {
			store.setMemoryGiven(check.next);
			return;
		}
		const attempt = `${key} ${memoryDigest(lessons)}`;
		if (this.#memoryRefused === attempt) return;
		this.ports.host.log(
			`[memory] the leader's memory (${String(lessons.length)} lines) goes to the main leader as a message of its own (${check.due}, context ${key})`,
		);
		this.#memoryGiving = true;
		const taken = this.ports.host.deliver(
			router,
			memoryNotice(
				memoryGiving(lessons, { ...check, due: check.due }),
				check.due,
			),
			[],
			"event",
		);
		this.#memoryGivenOnce(check.next, taken, () => {
			this.#memoryRefused = attempt;
		});
		void Promise.resolve(taken).finally(() => {
			this.#memoryGiving = false;
		});
	}

	/** A give of the memory on its way (`giveMemory`). */
	#memoryGiving = false;

	/** The context and list whose give the CLI did not take: not tried again until either changes. */
	#memoryRefused: string | undefined;

	/** A fork's first message `text`, with the memory when the main leader's context lacks it. */
	withForkMemory(text: string): string {
		const router = this.ports.leader();
		if (router === undefined) return text;
		const store = this.ports.store;
		const lessons = store.lessons();
		const key = this.ports.host.agents().find((one) => one.id === router)
			?.reading.contextKey;
		const check = memoryCheck(store.memoryGiven(), router, key, lessons);
		if (
			check.due === undefined ||
			(lessons.length === 0 && check.due !== "changed")
		)
			return text;
		// A fork starts from the main leader's conversation: what that holds.
		return withAdded(text, memoryGiving(lessons, { ...check, due: check.due }));
	}

	/**
	 * The memory went with a message: recorded as given at once, so a second
	 * message meanwhile does not carry it again; put back if the CLI never
	 * took the message (and `refused` told).
	 */
	#memoryGivenOnce(
		next: MemoryGiven,
		taken: RouterSend,
		refused?: () => void,
	): void {
		const store = this.ports.store;
		const before = store.memoryGiven();
		store.setMemoryGiven(next);
		if (!(taken instanceof Promise)) return;
		const notTaken = (): void => {
			refused?.();
			if (JSON.stringify(store.memoryGiven()) !== JSON.stringify(next)) return;
			store.setMemoryGiven(before);
			this.ports.host.log(
				"[memory] the message the leader's memory went with was not taken: it goes again in the next context or change",
			);
		};
		// A failed send is the caller's to say (it has the same promise);
		// here it only means the memory was not given.
		void taken.then((result) => {
			if (result === false || result === "withdrawn") notTaken();
		}, notTaken);
	}

	/** The leader's memory: its lessons, in order. */
	lessons(): readonly MemoryLesson[] {
		return this.ports.store.lessons();
	}

	/**
	 * The person's edit of the leader's memory (`lessonsFromText`), made on
	 * the list whose digest was `digest`: refused, in their words, when the
	 * list changed meanwhile (the light step wrote) or the text does not
	 * fit. The main leader is given the new list as a message of its own
	 * (`giveMemory`). `by`: who edited, for the log — the person on the
	 * Orchestrator screen unless said (`memory edit|forget`: the leader).
	 */
	editMemory(text: string, digest: string, by = "the person"): void {
		const store = this.ports.store;
		const before = store.lessons();
		if (memoryDigest(before) !== digest)
			throw new EscalationError(
				"開いている間にリーダーの記憶が変わりました。開き直してから書き直してください。",
			);
		const read = lessonsFromText(text, before, this.ports.now());
		if ("refused" in read) throw new EscalationError(read.refused);
		if (memoryDigest(read.lessons) === digest) return;
		store.setLessons(read.lessons);
		this.ports.host.log(
			`[memory] ${by} edited the leader's memory: ${String(before.length)} → ${String(read.lessons.length)} lines`,
		);
		this.ports.observe();
	}

	/** The lesson readings waiting for the one running (`learnFrom`), oldest first. */
	readonly #lessonQueue: (() => void)[] = [];

	/** Whether a lesson reading runs: one at a time, so each reads the list as the last left it. */
	#lessonRuns = false;

	/**
	 * The master's answer to `escalation` read for a lesson for the leader's
	 * memory (`docs/orchestrator.md`, "The leader's memory"): unless it is
	 * not read at all (`lessonSkip`), one `quick_text` step (`memoryReading`)
	 * is given the case — what was asked, the leader's stance, the master's
	 * answer — and the list as it is when it starts, and says nothing, adds
	 * a line, or rewrites one (`lessonReplyOf`, `withLesson`; a full list,
	 * only rewrites). Never awaited by the answer, bounded by
	 * `LESSON_READING_MS`, one at a time. A step that fails, does not read
	 * (an `ADD` to a full list among them), does not come in time or has no
	 * profile is logged and recorded as the last failure
	 * (`TasksFile.lessonFailure`, shown in the person's view of the memory;
	 * a later step that reads clears it), and nothing is learned: never a
	 * report, a notification or an escalation of its own.
	 */
	learnFrom(escalation: Escalation): void {
		const read = this.ports.host.memoryReading;
		const ref = escalationRef(escalation.id);
		const skip = lessonSkip(escalation);
		if (skip !== undefined) {
			this.ports.host.log(`[memory] ${ref}: not read for a lesson: ${skip}`);
			return;
		}
		const run = (): void => {
			this.#lessonRuns = true;
			let over = false;
			/** The reading over: `failed`, why it failed for the person; absent, it read. */
			const finish = (how: string, failed?: string): void => {
				if (over) return;
				over = true;
				bound.cancel();
				this.ports.host.log(`[memory] ${ref}: ${how}`);
				const store = this.ports.store;
				const had = store.lessonFailure();
				store.setLessonFailure(
					failed === undefined
						? undefined
						: { at: this.ports.now(), reason: failed, from: escalation.id },
				);
				if (had !== undefined || failed !== undefined) this.ports.observe();
				this.#nextLesson();
			};
			const bound = this.ports.host.setTimer(LESSON_READING_MS, () => {
				finish(
					`its lesson reading did not come in ${String(LESSON_READING_MS / 1000)} s: nothing learned`,
					`${String(LESSON_READING_MS / 1000)} 秒以内に答えが返りませんでした`,
				);
			});
			const store = this.ports.store;
			const asked = store.lessons();
			const prompt = lessonPrompt(
				escalation,
				store.escalations().filter((one) => one.taskId === escalation.taskId),
				asked,
			);
			void Promise.resolve()
				.then(() => read(prompt))
				.then(
					(reply) => {
						if (over) {
							this.ports.host.log(
								`[memory] ${ref}: its lesson reading came after its bound: not used`,
							);
							return;
						}
						if (reply === undefined) {
							finish(
								"not read: no usable quick_text profile: nothing learned",
								"短い問いに使えるプロファイルがありません",
							);
							return;
						}
						const change = lessonReplyOf(reply, asked.length);
						if (change.kind === "unreadable") {
							finish(
								`its lesson reading does not read (${change.reason}): nothing learned`,
								change.reason,
							);
							return;
						}
						if (change.kind === "none") {
							finish("read: nothing to learn");
							return;
						}
						const made = withLesson(
							this.ports.store.lessons(),
							asked,
							change,
							escalation.id,
							this.ports.now(),
						);
						if ("refused" in made) {
							finish(
								`its lesson was not kept (${made.refused}): ${change.text}`,
							);
							return;
						}
						this.ports.store.setLessons(made.lessons);
						finish(
							`learned (${change.kind === "add" ? "added" : `rewrote line ${String(change.line)}`}): ${change.text}`,
						);
						this.ports.observe();
					},
					(error: unknown) => {
						finish(
							`its lesson reading failed (${failureText(error)}): nothing learned`,
							reasonOf(error).shown,
						);
					},
				);
		};
		this.#lessonQueue.push(run);
		if (!this.#lessonRuns) this.#nextLesson();
	}

	/** The next lesson reading waiting, started; none: none runs. */
	#nextLesson(): void {
		this.#lessonRuns = false;
		this.#lessonQueue.shift()?.();
	}
}
