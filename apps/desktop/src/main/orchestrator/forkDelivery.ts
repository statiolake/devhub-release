/**
 * A delivery to the Orchestrator in words, and what it is about: the message
 * a fork or the gate checker is sent, what the turn is called, the subjects
 * one turn at a time is on (`forkSubjects`), and the line it leaves behind.
 * When a delivery starts, and who carries it, is the pool's (`forks.ts`).
 */

import { cutTo } from "../../model/cutText.js";
import {
	gateMark,
	taskMark,
	type EscalationId,
	type TaskId,
} from "../../model/orchestrationIds.js";
import { parseSubject, subjectKey } from "../../model/subject.js";
import { type AgentId } from "../../model/ids.js";
import { escalationRef } from "../../model/raised.js";
import { injected } from "../../model/injectedTexts.js";
import {
	gatesAsked,
	isStateEvent,
	subjectOf,
	type OrchestratorEvent,
} from "./events.js";

/** The most of a fork's last message kept as its summary. */
const SUMMARY_MAX_CHARS = 600;

/** One delivery, as the router would have been sent it. */
export interface ForkDelivery {
	/** The message(s) the router would have been sent, in order. */
	readonly texts: readonly string[];
	readonly events: readonly OrchestratorEvent[];
	/**
	 * How many of `texts`, from the first, are the person's own words
	 * (`carriesPersonWords`): written to the router as `person-words`, the
	 * rest — DevHub's events, a follow-up added later — as `event`. Absent: none.
	 */
	readonly words?: number;
}

/** Whether a delivery is the router's init (`devhub.init`). */
export function isInit(events: readonly OrchestratorEvent[]): boolean {
	return events.some((event) => event.type === "devhub.init");
}

/** What a fork is called in the Sidebar, and in its summary line. */
export function forkSubject(events: readonly OrchestratorEvent[]): {
	readonly key: string;
	readonly label: string;
} {
	const [only] = events;
	if (events.length === 1 && only !== undefined) {
		switch (only.type) {
			case "person.answered":
				return {
					key: escalationRef(only.escalationId),
					label: `${escalationRef(only.escalationId)} の対応`,
				};
			case "person.new_request":
				return {
					key: taskMark(only.task.id),
					label: `${taskMark(only.task.id)} の依頼の対応`,
				};
			case "person.instructed":
				return {
					key: taskMark(only.task.id),
					label: `${taskMark(only.task.id)} への指示の対応`,
				};
			case "person.manage_agent":
				return {
					key: `agent=${shortAgent(only.agent.id)}`,
					label: `agent=${shortAgent(only.agent.id)} の引き取り`,
				};
			case "timer.review_plan":
				return { key: "timer.review_plan", label: "計画の見直し" };
			default: {
				// About one task or gate: named by it; a check of several
				// gates, by its type alone.
				const subjects = [...forkSubjects([only])];
				const node =
					subjects.length === 1 ? parseSubject(subjects[0]!) : undefined;
				const key =
					node?.kind === "task"
						? `${taskMark(node.id)} [${only.type}]`
						: node?.kind === "gate"
							? `${gateMark(node.id)} [${only.type}]`
							: `[${only.type}]`;
				return { key, label: `${key} の対応` };
			}
		}
	}
	const key = `${String(events.length)} 件`;
	return { key: `イベント ${key}`, label: `イベント ${key}の対応` };
}

function shortAgent(id: string): string {
	return id.split("-")[0] ?? id;
}

/**
 * What a delivery is about, for one-fork-per-subject: its tasks (`task N`),
 * its agents and items with no task, each gate a `gate.check` asks about
 * or one past its time (`gate N`), and the plan review as its own
 * (`plan review`): it holds nothing back.
 */
export function forkSubjects(
	events: readonly OrchestratorEvent[],
): ReadonlySet<string> {
	const subjects = new Set<string>();
	for (const event of events) {
		if (event.type === "gate.check")
			for (const id of gatesAsked(event))
				subjects.add(subjectKey({ kind: "gate", id }));
		else subjects.add(subjectOf(event));
	}
	return subjects;
}

/**
 * A delivery of one state line (`gate.check`, `agent.untasked` of an agent): its
 * type and subject — what a newer line of the same state replaces while it
 * waits. Anything else (the person's words, a notice): undefined.
 */
export function stateKey(
	events: readonly OrchestratorEvent[],
): string | undefined {
	const [only] = events;
	if (events.length !== 1 || only === undefined || !isStateEvent(only))
		return undefined;
	return `${only.type} ${subjectOf(only)}`;
}

export function haveCommon(
	a: ReadonlySet<string>,
	b: ReadonlySet<string>,
): boolean {
	for (const one of a) if (b.has(one)) return true;
	return false;
}

/**
 * The fork's first message: the delivery as the router would have read it
 * (the person's words first, exactly as typed), then DevHub's note — it is
 * the fork, it handles this delivery itself, and how to end. Nothing of
 * the other forks: each reads the state as it is now (`task show`).
 */
export function forkMessage(
	delivery: ForkDelivery,
	orchestratorId: AgentId,
): string {
	return [
		delivery.texts.join("\n\n"),
		"",
		injected("fork_note", { LEADER: orchestratorId }),
	].join("\n");
}

/** Whether a delivery goes to the gate checker, not a fork (`gate_checker`). */
export function isGateCheck(purpose: string | undefined): boolean {
	return purpose === "gate_checker";
}

/**
 * Whether a delivery is a short fresh session of its own (the gate
 * checker), not a fork of the router: it waits for no router session, and
 * its end tells the router nothing.
 */
export function isFreshSession(purpose: string | undefined): boolean {
	return isGateCheck(purpose);
}

/**
 * The gate checker's first message: the gates to check, and the one thing
 * it does — say whether each is met. No fork, no router context: a short
 * fresh session on a `gate_checker` profile (`orchestratorCharter.ts`, `gate`).
 */
export function gateCheckMessage(delivery: ForkDelivery): string {
	return [delivery.texts.join("\n\n"), "", injected("gate_check_note")].join(
		"\n",
	);
}

/**
 * A fork's last message as one summary line, `[リーダー] !12: …`: for the
 * log and the forks' list only — the router is not told it.
 */
export function summaryLine(key: string, text: string | undefined): string {
	const flat = (text ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		.join(" / ");
	const body =
		flat.length === 0 ? "(要約なし)" : cutTo(flat, SUMMARY_MAX_CHARS);
	return `[リーダー] ${key}: ${body}`;
}

export function tasksOf(subjects: ReadonlySet<string>): readonly TaskId[] {
	return [...subjects].flatMap((one) => {
		const subject = parseSubject(one);
		return subject?.kind === "task" ? [subject.id] : [];
	});
}

/** The tasks a delivery of these events is about (`forkSubjects`). */
export function eventTasks(
	events: readonly OrchestratorEvent[],
): readonly TaskId[] {
	return tasksOf(forkSubjects(events));
}

/** When a leader turn last acted on each task, and on each escalation. */
export interface HandledAt {
	readonly tasks: ReadonlyMap<TaskId, number>;
	readonly escalations: ReadonlyMap<EscalationId, number>;
}

/**
 * Whether a line queued at `queuedAt` was handled by a leader turn while it
 * waited, so starting it would do the work twice: the loop's ask for a
 * task's member (`task.notice`) after a leader turn acted on that task (nudged
 * its agent, replanned it), or the person's answer after a leader turn
 * answered, withdrew or edited that escalation. `handledAt` is when a
 * leader turn last acted on a subject (`task 7`, `escalation 5`).
 */
export function handledWhileQueued(
	event: OrchestratorEvent,
	queuedAt: number,
	handledAt: HandledAt,
): boolean {
	const since = (at: number | undefined) =>
		(at ?? Number.NEGATIVE_INFINITY) > queuedAt;
	if (event.type === "person.answered")
		return since(handledAt.escalations.get(event.escalationId));
	if (event.type === "task.notice" && event.left !== true)
		return since(handledAt.tasks.get(event.task.id));
	return false;
}
