/**
 * What a session DevHub started is for: its role and its subject. The
 * environment it is started with tells the session (`DEVHUB_CONTEXT`), what
 * its acts lead to is judged by it (`cli/tell/mayRun.ts`), and the records of
 * what a call did carry it (`contextWords`, the one reader). It never fills an argument a call left out: the CLI is strict, every argument
 * given (docs/devhub-cli.md).
 *
 * `DEVHUB_CONTEXT` is space-separated `key=value` words:
 *
 *     role=worker task=12
 *     role=handler task=3 esc=5 delivery=fork-2
 *     role=gate-check gate=4 delivery=fork-3
 *     role=handler task=3 esc=5 screen=5 delivery=fork-4   (screening !5)
 *     role=router
 *
 * The variable is what the session itself is told at its start, and DevHub never
 * reads it back: who a caller is comes from the live state (the router's id, a
 * running leader turn's delivery, the open task an agent is bound to now:
 * `TellCall.sessionContext`), since a session may write its own environment.
 */

import { deliveryPurpose } from "../../model/orchestratorPurposes.js";
import type { Task } from "../../model/tasks.js";
import {
	gateMark,
	taskMark,
	type GateId,
	type TaskId,
	type EscalationId,
} from "../../model/orchestrationIds.js";
import { escalationRef } from "../../model/raised.js";
import {
	gatesAsked,
	isQuestion,
	isScreening,
	screeningIdOf,
	type OrchestratorEvent,
} from "./events.js";

/** The handler key of the router itself, where a fork's is its delivery (`fork-3`). */
export const ROUTER_KEY = "router";

export type SessionRole = "worker" | "handler" | "gate-check" | "router";

export interface SessionContext {
	readonly role: SessionRole;
	/**
	 * The escalations a leader turn screens (`screen=5`): while it does, no
	 * verb that reads an agent's conversation (`VerbCard.class` `transcript`).
	 */
	readonly screening?: readonly EscalationId[];
	readonly task?: TaskId;
	readonly escalation?: EscalationId;
	readonly gate?: GateId;
	/** A gate-check delivery's gates when it names several: each is its own. */
	readonly gates?: readonly GateId[];
	/** An Issue's or a pull request's URL. */
	readonly item?: string;
	/** The delivery a handler is handling (its fork key). */
	readonly delivery?: string;
	/**
	 * The delivery is a custom timer's (`timer.elapsed`): `task new
	 * --ephemeral` is its — a fork's, or the router's in the turn the timer
	 * was sent to it itself.
	 */
	readonly timer?: true;
}

/** All its gates, where it is about several: `gate` names the first alone. */
function gatesPart({ gates }: SessionContext): readonly string[] {
	return gates === undefined || gates.length < 2
		? []
		: [`gates=${gates.join(",")}`];
}

/** The variable's value. */
export function formatContext(context: SessionContext): string {
	return [
		`role=${context.role}`,
		...(context.task === undefined ? [] : [`task=${String(context.task)}`]),
		...(context.escalation === undefined
			? []
			: [`esc=${String(context.escalation)}`]),
		...(context.gate === undefined ? [] : [gateMark(context.gate)]),
		...gatesPart(context),
		...(context.screening === undefined || context.screening.length === 0
			? []
			: [`screen=${context.screening.join(",")}`]),
		...(context.item === undefined ? [] : [`item=${context.item}`]),
		...(context.delivery === undefined ? [] : [`delivery=${context.delivery}`]),
		...(context.timer === true ? ["timer=1"] : []),
	].join(" ");
}

/**
 * Why `context` may not make an ephemeral task, `inside` the task it is on.
 * Such a task is a custom timer's: made only while handling a
 * `timer.elapsed` (its fork, or the router in the turn the timer was sent to
 * it itself), and never inside an ephemeral task.
 */
export function ephemeralRefusal(
	context: SessionContext | undefined,
	inside: Pick<Task, "id" | "ephemeral"> | undefined,
): string | undefined {
	if (inside?.ephemeral === true)
		return `使い捨てのタスク ${taskMark(inside.id)} の中では task new --ephemeral は使えません。--ephemeral を外して普通のタスクを作ってください (見つけたことをマスターに届けるのは普通のタスクです)。`;
	if (
		(context?.role !== "handler" && context?.role !== "router") ||
		context.timer !== true
	)
		return "task new --ephemeral は、マスターのタイマー (timer.elapsed) の配信を処理している間だけ使えます。普通のタスクを作ってください。";
	return undefined;
}

/**
 * A member's context: the task it is started for, or bound to, and that
 * task's Issue. The one place a member's context is made — the start that
 * creates it says it (`cli/tell/starts.ts`, `starting`), and a relaunch reads it off
 * the task it is bound to.
 */
export function memberContext(task: {
	readonly id: TaskId;
	readonly issue?: string | undefined;
}): SessionContext {
	return {
		role: "worker",
		task: task.id,
		...(task.issue === undefined ? {} : { item: task.issue }),
	};
}

/**
 * The one reader of a recorded context, for the board
 * and anything later: `worker %12`, `handler %3 !5 (fork-2)`,
 * and `, also acted on %7` when the act was about another subject
 * as well (a leader turn's subject is a focus, not a limit).
 */
export function contextWords(
	context: SessionContext,
	about?: { readonly also?: boolean; readonly tasks?: readonly TaskId[] },
): string {
	const subject = [
		context.task === undefined ? undefined : taskMark(context.task),
		context.escalation === undefined
			? undefined
			: escalationRef(context.escalation),
		context.gate === undefined ? undefined : gateMark(context.gate),
		...gatesPart(context),
		context.item,
	].filter((one) => one !== undefined);
	const head = [context.role, ...subject].join(" ");
	const delivery =
		context.delivery === undefined ? "" : ` (${context.delivery})`;
	const also =
		about?.also === true && (about.tasks?.length ?? 0) > 0
			? `, also acted on ${about.tasks!.map(taskMark).join(", ")}`
			: about?.also === true
				? ", also acted on another subject"
				: "";
	return `${head}${delivery}${also}`;
}

// --- a delivery's context ----------------------------------------------------

export function screeningContext(
	events: readonly OrchestratorEvent[],
): readonly EscalationId[] | undefined {
	if (events.length === 0) return undefined;
	const ids = events.map(screeningIdOf);
	return ids.every((id) => id !== undefined) ? ids : undefined;
}

/**
 * A leader turn's context, from its delivery's events: `gate-check` when every
 * event is a gate.check, else `handler`; each subject (task, escalation,
 * gate, item) only when the delivery names exactly one — a delivery about
 * several tasks, or none, has no task.
 */
export function deliveryContext(
	delivery: string,
	events: readonly OrchestratorEvent[],
): SessionContext {
	const tasks = new Set<TaskId>();
	const escalations = new Set<EscalationId>();
	const gates = new Set<GateId>();
	const items = new Set<string>();
	for (const event of events) {
		if (event.type === "person.answered") {
			tasks.add(event.task.id);
			escalations.add(event.escalationId);
		} else if (
			event.type === "person.new_request" ||
			event.type === "person.instructed"
		)
			tasks.add(event.task.id);
		else if (isScreening(event) || isQuestion(event)) tasks.add(event.task.id);
		else if (event.type === "gate.check")
			for (const gate of gatesAsked(event)) gates.add(gate);
	}
	const only = <T>(set: ReadonlySet<T>): T | undefined =>
		set.size === 1 ? [...set][0] : undefined;
	const task = only(tasks);
	const screened = screeningContext(events);
	const escalation = screened?.length === 1 ? screened[0] : only(escalations);
	const gate = only(gates);
	const item = only(items);
	const checking =
		deliveryPurpose(events.map((one) => one.type)) === "gate_checker";
	const screening = screened;
	return {
		role: checking ? "gate-check" : "handler",
		...(task === undefined ? {} : { task }),
		...(escalation === undefined ? {} : { escalation }),
		...(gate === undefined ? {} : { gate }),
		...(checking && gates.size > 1 ? { gates: [...gates] } : {}),
		...(item === undefined ? {} : { item }),
		...(screening === undefined ? {} : { screening }),
		delivery,
		...(events.length > 0 && events.every((one) => one.type === "timer.elapsed")
			? { timer: true as const }
			: {}),
	};
}
