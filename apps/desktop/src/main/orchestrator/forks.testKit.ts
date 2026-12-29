/** A pool of forks on fake ports, and the deliveries its tests hand it. */

import { taskSubject } from "../../model/subject.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import type { EntryId } from "../../model/conversation.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import type { NetworkRead } from "../../model/memberState.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import type { AgentId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { agentAs } from "../../model/agents.testKit.js";
import type { TaskId, EscalationId } from "../../model/orchestrationIds.js";
import type { UnreadWords } from "./leaderWords.js";
import type { OrchestratorEvent } from "./events.js";
import { ForkPool, NoRouterSession, type ForkPorts } from "./forks.js";
import type { ForkDelivery } from "./forkDelivery.js";

export const ORCH = anAgentId("orch-0000");

export const tick = async () => {
	for (let at = 0; at < 5; at++) await nextMoment();
};

export function answered(
	id: EscalationId,
	task: TaskId,
	text: string,
): OrchestratorEvent {
	return {
		type: "person.answered",
		task: { id: task, title: "" },
		escalationId: id,
		title: "q",
		agents: [],
		answers: [{ text }],
	};
}

export function needs(task: TaskId): OrchestratorEvent {
	return {
		type: "task.notice",
		task: { id: task, title: `t${String(task)}` },
		text: "メンバーを付けて進める",
		conditions: [
			{
				subject: taskSubject(task),
				kind: "start_member",
				marks: null,
				text: "メンバーを付けて進める",
			},
		],
	};
}

/** The router's init, as the service offers it (`needsSession`, its start). */
export const INIT: ForkDelivery = {
	texts: ["init"],
	events: [{ type: "devhub.init" }],
};

export function delivery(...events: OrchestratorEvent[]): ForkDelivery {
	return { texts: events.map((one) => JSON.stringify(one)), events };
}

/** A pool on fake ports: forks start at once, each a fake agent. */
export function pool(
	options: {
		enabled?: boolean;
		problem?: string;
		startFails?: boolean;
		/** Each start settles when the test says (`heldStarts`). */
		startHeld?: boolean;
		/** The router assigned now. Absent: the one each delivery was offered to. */
		router?: ForkPorts["router"];
		/** The router has no session until `state.session` is set. */
		sessionless?: boolean;
		stale?: (events: readonly OrchestratorEvent[], queuedAt: number) => boolean;
		/** How many may run at once (saving's cap), for a delivery's events. */
		cap?: (events: readonly OrchestratorEvent[]) => number;
		/** Why a delivery waits for something past the pool (the mode, the network). */
		heldBack?: ForkPorts["heldBack"];
		/** This computer's network; absent: there, as it always was. */
		network?: NetworkRead;
		/** Which deliveries are about a pinned task. */
		pinned?: (events: readonly OrchestratorEvent[]) => boolean;
		/** What a send to the router settles to; absent: taken at once. */
		routerSend?: () => Promise<WordsOutcome>;
		/** The reading of a leader turn's last words for the master. */
		readWords?: ForkPorts["readWords"];
		/** What a delivery's fork is for, where it is no plain leader turn. */
		purposeFor?: ForkPorts["purposeFor"];
	} = {},
) {
	const inits: string[] = [];
	/** The starts waiting to settle (`startHeld`). */
	const heldStarts: {
		resolve: (id: AgentId) => void;
		reject: (why: Error) => void;
	}[] = [];
	/** Each fork that failed, by why (`failed`). */
	const forkFailures: string[] = [];
	const personDropped: OrchestratorEvent[] = [];
	const dropped: OrchestratorEvent[] = [];
	/** What waited when the orchestrator went (`release`): not consumed. */
	const letGo: OrchestratorEvent[] = [];
	/** The router each message to it went to. */
	const routedTo: AgentId[] = [];
	/** The events of each turn over, as the service counts their rows. */
	const overs: OrchestratorEvent[][] = [];
	/** The events of each router turn that failed (`failed`): nothing of them consumed. */
	const failedOvers: OrchestratorEvent[][] = [];
	/** The router's turns that failed, by kind. */
	const failed: string[] = [];
	const started: {
		id: AgentId;
		label: string;
		text: string;
		pictures: readonly string[];
	}[] = [];
	const closed: string[] = [];
	const routed: string[] = [];
	/** The origin each message to the router was written with (absent: `event`). */
	const routedOrigins: (string | undefined)[] = [];
	/** The person's pictures with each message routed to the router. */
	const routedPictures: (readonly string[])[] = [];
	const summaries = new Map<string, string | undefined>();
	/** The message each fork's turn is on (`ForkTurn.asked`); absent: not said. */
	const asked = new Map<string, EntryId>();
	const logs: string[] = [];
	/** The last words that could not be checked, with the task each was on. */
	const unread: [UnreadWords, number][] = [];
	const clock = { now: 1_000_000 };
	const timers: { ms: number; run: () => void; live: boolean }[] = [];
	const state = {
		enabled: options.enabled ?? true,
		session: options.sessionless !== true,
	};
	const ports: ForkPorts = {
		...(options.cap === undefined ? {} : { cap: options.cap }),
		...(options.pinned === undefined ? {} : { pinned: options.pinned }),
		...(options.heldBack === undefined ? {} : { heldBack: options.heldBack }),
		network: options.network ?? { away: false, backAt: undefined },
		enabled: () => state.enabled,
		problem: () => options.problem,
		start: (request) => {
			if (options.startFails === true)
				return Promise.reject(new Error("no session yet"));
			if (options.startHeld === true)
				return new Promise<AgentId>((resolve, reject) => {
					heldStarts.push({ resolve, reject });
				});
			if (!state.session)
				return Promise.reject(
					new NoRouterSession("the orchestrator has no session yet"),
				);
			const id = anAgentId(`fork-${String(started.length + 1)}`);
			started.push({
				id,
				label: request.label,
				text: request.text,
				pictures: request.pictures ?? [],
			});
			return Promise.resolve(id);
		},
		// Its conversation: a turn over once the test ended it (`finish`).
		finished: (id) =>
			Promise.resolve({
				...(summaries.has(id)
					? { over: true, text: summaries.get(id) }
					: { over: false, text: undefined }),
				...(asked.has(id) ? { asked: asked.get(id)! } : {}),
			}),
		...(options.readWords === undefined
			? {}
			: { readWords: options.readWords }),
		...(options.purposeFor === undefined
			? {}
			: { purposeFor: options.purposeFor }),
		unread: (one, taskId) => unread.push([one, taskId]),
		log: (line) => logs.push(line),
		close: (id) => closed.push(id),
		now: () => clock.now,
		deliver: (agent, { text, pictures, origin }) => {
			routed.push(text);
			routedTo.push(agent);
			routedOrigins.push(origin);
			routedPictures.push(pictures ?? []);
			return options.routerSend?.() ?? { kind: "written", written: 0 };
		},
		...(options.router === undefined ? {} : { router: options.router }),
		routerFailed: (kind) => failed.push(kind),
		failed: (failure) => forkFailures.push(failure.reason.message),
		...(options.stale === undefined ? {} : { stale: options.stale }),
		// One port for every end (`TurnEnd`): stale, dropped by the person
		// (or the reviewer), done — each kept as the tests read it.
		over: (events, how) => {
			if (how === "stale") dropped.push(...events);
			else if (how === "failed") failedOvers.push([...events]);
			else overs.push([...events]);
			if (how === "dropped") personDropped.push(...events);
		},
		letGo: (events) => letGo.push(...events),
		// As the service does: the router's init, a turn of the pool.
		needsSession: (id) => {
			inits.push(id);
			forks.offer(id, INIT);
		},
		after: (ms, run) => {
			const timer = { ms, run, live: true };
			timers.push(timer);
			return () => {
				timer.live = false;
			};
		},
	};
	const forks = new ForkPool(ports);
	/** Fork `id` works, then ends its turn saying `text`. */
	const finish = async (id: string, text: string | undefined) => {
		summaries.set(id, text);
		const now = (status: AgentStatus) =>
			started.map((one) =>
				agentAs({ id: one.id, status: one.id === id ? status : "working" }),
			);
		forks.observe(now("working"));
		forks.observe(now("idle"));
		await tick();
	};
	/**
	 * Every fork running has had its first response, which wrote its
	 * conversation's prompt cache: the forks of the same conversation that
	 * waited for it start — and theirs in turn, until none is left waiting
	 * on one.
	 */
	const responded = async () => {
		await tick();
		for (let count = -1; count !== started.length; ) {
			count = started.length;
			forks.observe(
				started
					.filter((one) => !closed.includes(one.id))
					.map((one) =>
						agentAs({
							id: one.id,
							status: "working",
							cacheWrittenAt: clock.now,
						}),
					),
			);
			await tick();
		}
	};
	return {
		forks,
		responded,
		started,
		closed,
		routed,
		routedTo,
		routedOrigins,
		routedPictures,
		timers,
		state,
		finish,
		summaries,
		asked,
		logs,
		unread,
		clock,
		dropped,
		letGo,
		overs,
		failedOvers,
		failed,
		inits,
		heldStarts,
		forkFailures,
		personDropped,
	};
}
