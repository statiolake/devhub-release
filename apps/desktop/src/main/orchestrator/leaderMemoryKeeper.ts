/**
 * The leader's memory (`docs/orchestrator.md`, "The leader's memory"; what
 * it is made of and how it is worded: `model/leaderMemory.ts`): when the
 * main leader is given it, what the person's answers add to it, and the
 * person's own edits.
 */

import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { contextText } from "../../model/modelContext.js";
import { noPurposeProfile } from "../../model/orchestratorPurposes.js";
import { OneByOne } from "./oneByOne.js";
import { sameJson } from "../../model/jsonValue.js";
import { leaderLeftAlone } from "./leaderRoom.js";
import { agentMark } from "../../model/idNames.js";
import type { AgentId } from "../../model/ids.js";
import { escalationRef } from "../../model/raised.js";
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
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "deliver" | "agent" | "memoryReading"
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
	readonly directTalk: () => DirectTalk;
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
	 * agent in direct talk but direct talk's own notice (`ofDirectTalk`).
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

	/** The lessons, and whether the context `leader` has now lacks them. */
	#checked(leader: AgentId) {
		const { store, host } = this.ports;
		const lessons = store.lessons();
		const now = host.agent(leader)?.reading.modelContext;
		const check = memoryCheck(store.memoryGiven(), leader, now, lessons);
		return { lessons, now, check };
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

	/** A give of the memory on its way (`giveMemory`). */
	#memoryGiving = false;

	/** The context and list whose give the CLI did not take: not tried again until either changes. */
	#memoryRefused: string | undefined;

	/** A fork's first message `text`, with the memory when the main leader's context lacks it. */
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

	/** The lesson readings (`learnFrom`), one at a time, so each reads the list as the last left it. */
	readonly #lessons = new OneByOne();

	/**
	 * The master's answer to `escalation` read for a lesson for the leader's
	 * memory (`docs/orchestrator.md`, "The leader's memory"): unless it is
	 * not read at all (`lessonSkip`), one `quick_text` step (`memoryReading`)
	 * is given the case — what was asked, the leader's stance, the master's
	 * answer — and the list as it is when it starts, and says nothing, adds
	 * a line, or rewrites one (`lessonReplyOf`, `withLesson`; a full list,
	 * only rewrites). Never awaited by the answer, one at a time, each
	 * within the step's own bound (`withinStep`). A step that fails, does not read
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
			/** The reading over: `failed`, why it failed for the person; absent, it read. */
			const finish = (how: string, failed?: string): void => {
				this.ports.host.log(`[memory] ${ref}: ${how}`);
				const store = this.ports.store;
				const had = store.lessonFailure();
				store.setLessonFailure(
					failed === undefined
						? undefined
						: { at: this.ports.now(), reason: failed, from: escalation.id },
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
		this.#lessons.push(run);
	}
}
