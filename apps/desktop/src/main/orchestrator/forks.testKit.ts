/** `pool`: forks on fake ports, and the deliveries its tests hand it. */

import { taskSubject } from "../../model/subject.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import type { EntryId } from "../../model/conversation.js";
import type { WordsOutcome } from "../agent/conversation/heldRecord.js";
import type { NetworkRead } from "../../model/memberState.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import type { AgentId, EscalationId, TaskId } from "../../model/ids.js";
import { anAgentId, numberOf } from "../../model/ids.testKit.js";
import { agentAs } from "../../model/agents.testKit.js";
import type { UnreadWords } from "./leaderWords.js";
import type { OrchestratorEvent } from "./events.js";
import { ForkPool, NoRouterSession, type ForkPorts } from "./forks.js";
import type { ForkDelivery } from "./forkDelivery.js";

export const ORCH = anAgentId("0c0c0c0c-0000-4000-8000-000000000000");

export const tick = async () => {
	for (let at = 0; at < 5; at++) await nextMoment();
};

export function answered(
	id: EscalationId,
	taskId: TaskId,
	text: string,
): OrchestratorEvent {
	return {
		type: "person.answered",
		task: { id: taskId, number: numberOf(taskId), title: "" },
		escalationId: id,
		number: numberOf(id),
		title: "q",
		agents: [],
		answers: [{ text }],
	};
}

export function needs(taskId: TaskId): OrchestratorEvent {
	return {
		type: "task.notice",
		task: {
			id: taskId,
			number: numberOf(taskId),
			title: `t${String(numberOf(taskId))}`,
		},
		text: "メンバーを付けて進める",
		conditions: [
			{
				subject: taskSubject(taskId),
				kind: "start_member",
				marks: null,
				text: "メンバーを付けて進める",
			},
		],
	};
}

/** As the service offers it (`needsSession`, its start). */
export const INIT: ForkDelivery = {
	texts: ["init"],
	events: [{ type: "devhub.init" }],
};

export function delivery(...events: OrchestratorEvent[]): ForkDelivery {
	return { texts: events.map((one) => JSON.stringify(one)), events };
}

/** On fake ports: forks start at once, each a fake agent. */
export function pool(
	options: {
		enabled?: boolean;
		problem?: string;
		startFails?: boolean;
		/** Each start settles when the test says (`heldStarts`). */
		startHeld?: boolean;
		router?: ForkPorts["router"];
		/** The router has no session until `state.session` is set. */
		sessionless?: boolean;
		stale?: (events: readonly OrchestratorEvent[], queuedAt: number) => boolean;
		/** How many may run at once (saving's cap), for a delivery's events. */
		cap?: (events: readonly OrchestratorEvent[]) => number;
		heldBack?: ForkPorts["heldBack"];
		/** Absent: there, as it always was. */
		network?: NetworkRead;
		pinned?: (events: readonly OrchestratorEvent[]) => boolean;
		/** Absent: taken at once. */
		routerSend?: () => Promise<WordsOutcome>;
		readWords?: ForkPorts["readWords"];
		purposeFor?: ForkPorts["purposeFor"];
	} = {},
) {
	const inits: string[] = [];
	const heldStarts: {
		resolve: (id: AgentId) => void;
		reject: (why: Error) => void;
	}[] = [];
	/** By why it failed. */
	const forkFailures: string[] = [];
	const personDropped: OrchestratorEvent[] = [];
	const dropped: OrchestratorEvent[] = [];
	/** When the orchestrator went: not consumed. */
	const letGo: OrchestratorEvent[] = [];
	const routedTo: AgentId[] = [];
	/** As the service counts their rows. */
	const overs: OrchestratorEvent[][] = [];
	const failedOvers: OrchestratorEvent[][] = [];
	/** By kind. */
	const failed: string[] = [];
	const started: {
		id: AgentId;
		label: string;
		text: string;
		pictures: readonly string[];
	}[] = [];
	const closed: string[] = [];
	const routed: string[] = [];
	/** Absent: `event`. */
	const routedOrigins: (string | undefined)[] = [];
	const routedPictures: (readonly string[])[] = [];
	const summaries = new Map<string, string | undefined>();
	/** Absent: not said. */
	const asked = new Map<string, EntryId>();
	const logs: string[] = [];
	/** With the task each was on. */
	const unread: [UnreadWords, TaskId | undefined][] = [];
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
		// Over once the test ended it (`finish`).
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
		deliver: (agentId, { text, pictures, origin }) => {
			routed.push(text);
			routedTo.push(agentId);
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
		// As the service does.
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
	/** It works, then ends its turn. */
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
