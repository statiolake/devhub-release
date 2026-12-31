/**
 * The leader's memory (`docs/orchestrator.md`, "The leader's memory"; what it
 * is made of and how it is worded: `model/leaderMemory.ts`).
 */

import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { contextText } from "../../model/modelContext.js";
import { noPurposeProfile } from "../../model/orchestratorPurposes.js";
import { OneByOne } from "./oneByOne.js";
import { sameJson } from "../../model/jsonValue.js";
import { leaderLeftAlone } from "./leaderRoom.js";
import { agentMark } from "../../model/idNames.js";
import type { AgentId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import type { DirectTalk } from "./directTalk.js";
import { failureText, reasonOf } from "../../model/failure.js";
import { EscalationError } from "../../model/escalationChecks.js";
import type { Escalation } from "../../model/escalations.js";
import { NetworkWatch } from "./networkWatch.js";
import type { TaskStore } from "./taskStore.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import { OrchestratorModeControl } from "./mode.js";
import type { AgentMessage } from "./forks.js";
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

export interface LeaderMemoryPorts
	extends Pick<OrchestratorLoop, "now" | "leader" | "observe"> {
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "deliver" | "agent" | "memoryReading"
	>;
	readonly store: Pick<
		TaskStore,
		| "escalationMark"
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
	readonly directTalk: () => DirectTalk;
}

/**
 * Every message DevHub sends an agent goes through `deliver`, which adds the
 * memory to the main leader's when its context lacks it.
 */
export class LeaderMemory {
	constructor(private readonly ports: LeaderMemoryPorts) {}

	/**
	 * None reaches an agent in direct talk but direct talk's own notice
	 * (`ofDirectTalk`).
	 */
	deliver(
		agentId: AgentId,
		message: AgentMessage,
		options: { readonly ofDirectTalk?: true } = {},
	): WordsOutcome | Promise<WordsOutcome> {
		if (
			this.ports.directTalk().isDirectTalk(agentId) &&
			options.ofDirectTalk !== true
		) {
			this.ports.host.log(
				`[devhub] ${agentMark(agentId)} is in direct talk: a message to it held back`,
			);
			// Never sent: a router turn on it is lost (`ForkPool`).
			return Promise.resolve({ kind: "failed" });
		}
		const memory =
			message.origin === "person-words" ? undefined : this.#memoryFor(agentId);
		const taken = this.ports.host.deliver(
			agentId,
			memory === undefined
				? message
				: { ...message, text: withAdded(message.text, memory.text) },
		);
		if (memory !== undefined) this.#memoryGivenOnce(memory.next, taken);
		return taken;
	}

	#checked(leaderId: AgentId) {
		const { store, host } = this.ports;
		const lessons = store.lessons();
		const now = host.agent(leaderId)?.reading.modelContext;
		const check = memoryCheck(store.memoryGiven(), leaderId, now, lessons);
		return { lessons, now, check };
	}

	/**
	 * The memory to go with DevHub's message to `agentId` now, with what to record
	 * once it took it. Nothing to give in a new context (an empty list) is
	 * recorded as given here, as is a context it had it in whose session DevHub
	 * learnt since.
	 */
	#memoryFor(
		agentId: AgentId,
	): { readonly text: string; readonly next: MemoryGiven } | undefined {
		if (agentId !== this.ports.leader()) return undefined;
		const { lessons, now, check } = this.#checked(agentId);
		if (check.due === undefined) {
			this.ports.store.setMemoryGiven(check.next);
			return undefined;
		}
		this.ports.host.log(
			`[memory] the leader's memory (${String(lessons.length)} lines) goes to the main leader (${check.due}, context ${now === undefined ? "unknown" : contextText(now)})`,
		);
		return {
			text: memoryGiving(lessons, { ...check, due: check.due }),
			next: check.next,
		};
	}

	/**
	 * The memory as a message of its own to the main leader, from each pass: not
	 * waiting for DevHub's next message, which may be long in coming. A new
	 * conversation gets it with its first message instead (`deliver`: the start's
	 * `devhub.init`). Not while off (it would wake the leader).
	 */
	giveMemory(agents: readonly Agent[]): void {
		const router = this.ports.leader();
		if (
			router === undefined ||
			this.#memoryGiving ||
			leaderLeftAlone(this.ports, router)
		)
			return;
		const now = agents.find((one) => one.id === router)?.reading.modelContext;
		if (now?.session === undefined) return;
		const store = this.ports.store;
		const lessons = store.lessons();
		const check = memoryCheck(store.memoryGiven(), router, now, lessons);
		if (check.due === undefined) {
			store.setMemoryGiven(check.next);
			return;
		}
		if (check.due === "context") return;
		const attempt = `${contextText(now)} ${memoryDigest(lessons)}`;
		if (this.#memoryRefused === attempt) return;
		this.ports.host.log(
			`[memory] the leader's memory (${String(lessons.length)} lines) goes to the main leader as a message of its own (${check.due}, context ${contextText(now)})`,
		);
		this.#memoryGiving = true;
		const taken = this.ports.host.deliver(router, {
			text: memoryNotice(
				memoryGiving(lessons, { ...check, due: check.due }),
				check.due,
			),
		});
		this.#memoryGivenOnce(check.next, taken, () => {
			this.#memoryRefused = attempt;
		});
		void Promise.resolve(taken).finally(() => {
			this.#memoryGiving = false;
		});
	}

	/** On its way. */
	#memoryGiving = false;

	/** The context and list whose give the CLI did not take: not tried again until either changes. */
	#memoryRefused: string | undefined;

	withForkMemory(text: string): string {
		const router = this.ports.leader();
		if (router === undefined) return text;
		const { lessons, check } = this.#checked(router);
		if (check.due === undefined) return text;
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
		taken: WordsOutcome | Promise<WordsOutcome>,
		refused?: () => void,
	): void {
		const store = this.ports.store;
		const before = store.memoryGiven();
		store.setMemoryGiven(next);
		const notTaken = (): void => {
			refused?.();
			if (!sameJson(store.memoryGiven(), next)) return;
			store.setMemoryGiven(before);
			this.ports.host.log(
				"[memory] the message the leader's memory went with was not taken: it goes again in the next context or change",
			);
		};
		// A failed send is the caller's to say (it has the same promise);
		// here it only means the memory was not given.
		void Promise.resolve(taken).then(({ kind }) => {
			if (kind !== "written") notTaken();
		}, notTaken);
	}

	lessons(): readonly MemoryLesson[] {
		return this.ports.store.lessons();
	}

	/**
	 * `digest`: of the list the edit was made on; refused when it changed
	 * meanwhile. `by`: who edited, for the log.
	 */
	editMemory(text: string, digest: string, by = "the person"): void {
		const store = this.ports.store;
		const before = store.lessons();
		if (memoryDigest(before) !== digest)
			throw new EscalationError(
				"開いている間にリーダーの記憶が変わりました。開き直してから書き直してください。",
			);
		const read = lessonsFromText(text, before, this.ports.now());
		if (read.kind === "refused") throw new EscalationError(read.refusal);
		if (memoryDigest(read.value) === digest) return;
		store.setLessons(read.value);
		this.ports.host.log(
			`[memory] ${by} edited the leader's memory: ${String(before.length)} → ${String(read.value.length)} lines`,
		);
		this.ports.observe();
	}

	/** One at a time, so each reads the list as the last left it. */
	readonly #lessons = new OneByOne();

	/**
	 * The master's answer to `escalation` read for a lesson
	 * (docs/orchestrator.md, "The leader's memory").
	 */
	learnFrom(escalation: Escalation): void {
		const read = this.ports.host.memoryReading;
		const ref = this.ports.store.escalationMark(escalation.id);
		const skip = lessonSkip(escalation);
		if (skip !== undefined) {
			this.ports.host.log(`[memory] ${ref}: not read for a lesson: ${skip}`);
			return;
		}
		const run = (): void => {
			/** The reading over: `failed`, why it failed for the person; absent, it read. */
			const finish = (how: string, failed?: string): void => {
				this.ports.host.log(`[memory] ${ref}: ${how}`);
				const store = this.ports.store;
				const had = store.lessonFailure();
				store.setLessonFailure(
					failed === undefined
						? undefined
						: { at: this.ports.now(), reason: failed, fromId: escalation.id },
				);
				if (had !== undefined || failed !== undefined) this.ports.observe();
				this.#lessons.next();
			};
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
						if (reply === undefined) {
							finish(
								"not read: no usable quick_text profile: nothing learned",
								noPurposeProfile("quick_text"),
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
						if (made.kind === "refused") {
							finish(
								`its lesson was not kept (${made.refusal}): ${change.text}`,
							);
							return;
						}
						this.ports.store.setLessons(made.value);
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
		this.#lessons.push(run);
	}
}
