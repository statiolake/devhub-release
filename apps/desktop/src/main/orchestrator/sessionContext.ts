/**
 * What a session DevHub started is for: its role and its subject. The
 * environment it is started with tells the session (`DEVHUB_CONTEXT`), what its
 * acts lead to is judged by it (`cli/tell/mayRun.ts`), and the records of what
 * a call did carry it (`contextWords`). It never fills an argument a call left
 * out: the CLI is strict, every argument given (docs/devhub-cli.md).
 *
 * `DEVHUB_CONTEXT` is space-separated `key=value` words:
 *
 *     role=worker task=12
 *     role=handler task=3 esc=5 delivery=fork-2
 *     role=gate-check gate=4 delivery=fork-3
 *     role=handler task=3 esc=5 screen=5 delivery=fork-4   (screening !5)
 *     role=router
 *
 * The variable is what the session itself is told at its start, and DevHub
 * never reads it back (`docs/orchestrator.md`): who a caller is comes from the
 * live state (`TellCall.sessionContext`).
 */

import { type GitHubItem, gitHubItemUrl } from "../../model/github.js";
import { deliveryPurpose } from "../../model/orchestratorPurposes.js";
import type { Task } from "../../model/tasks.js";
import type { GateId, TaskId, EscalationId } from "../../model/ids.js";
import { taskMark } from "../../model/orchestrationNumbers.js";
import type { Marks } from "./taskStore.js";
import {
	gatesAsked,
	isQuestion,
	isScreening,
	screeningIdOf,
	type OrchestratorEvent,
} from "./events.js";

/** The handler key of the router itself, where a fork's is its delivery (`fork-3`). */
export const ROUTER_KEY = "router";

export const MEMBER_ROLE = "worker";

export type SessionRole =
	| typeof MEMBER_ROLE
	| "handler"
	| "gate-check"
	| "router";

export interface SessionContext {
	readonly role: SessionRole;
	/**
	 * The escalations a leader turn screens (`screen=5`): while it does, no
	 * verb that reads an agent's conversation (`VerbCard.class` `transcript`).
	 */
	readonly screening?: readonly EscalationId[];
	readonly taskId?: TaskId;
	readonly escalationId?: EscalationId;
	readonly gateId?: GateId;
	/** A gate-check delivery's gates when it names several: each is its own. */
	readonly gateIds?: readonly GateId[];
	/** Its task's Issue. */
	readonly item?: GitHubItem;
	/** The delivery a handler is handling (its fork key). */
	readonly delivery?: string;
	/**
	 * The delivery is a custom timer's (`timer.elapsed`), where a throwaway task
	 * may be made (`ephemeralRefusal`).
	 */
	readonly timer?: true;
}

/** `key=3,4`; nothing, for none. A subject closed and gone has no number to say. */
function part(
	key: string,
	numbers: readonly (number | undefined)[],
): readonly string[] {
	const known = numbers.filter((one) => one !== undefined);
	return known.length === 0 ? [] : [`${key}=${known.join(",")}`];
}

/** All its gates, where it is about several: `gate` names the first alone. */
const gatesPart = ({ gateIds: gates = [] }: SessionContext, marks: Marks) =>
	gates.length < 2
		? []
		: part(
				"gates",
				gates.map((id) => marks.gateNumber(id)),
			);

/** The variable's value. */
export function formatContext(context: SessionContext, marks: Marks): string {
	const {
		taskId: task,
		escalationId: escalation,
		gateId: gate,
		screening = [],
	} = context;
	return [
		`role=${context.role}`,
		...part("task", [task && marks.taskNumber(task)]),
		...part("esc", [escalation && marks.escalationNumber(escalation)]),
		...part("gate", [gate && marks.gateNumber(gate)]),
		...gatesPart(context, marks),
		...part(
			"screen",
			screening.map((id) => marks.escalationNumber(id)),
		),
		...(context.item === undefined
			? []
			: [`item=${gitHubItemUrl(context.item)}`]),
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
	inside: Pick<Task, "number" | "ephemeral"> | undefined,
): string | undefined {
	if (inside?.ephemeral === true)
		return `使い捨てのタスク ${taskMark(inside.number)} の中では task new --ephemeral は使えません。--ephemeral を外して普通のタスクを作ってください (見つけたことをマスターに届けるのは普通のタスクです)。`;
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
export function memberContext(
	task: Pick<Task, "id" | "issue">,
): SessionContext {
	return {
		role: MEMBER_ROLE,
		taskId: task.id,
		...(task.issue === undefined ? {} : { item: task.issue }),
	};
}

/** What an act of a session was about. */
export interface ActedOn {
	/** Another subject as well as its session's own. */
	readonly also: boolean;
	readonly taskIds: readonly TaskId[];
}

/**
 * The one reader of a recorded context, for the board
 * and anything later: `worker %12`, `handler %3 !5 (fork-2)`,
 * and `, also acted on %7` when the act was about another subject
 * as well (a leader turn's subject is a focus, not a limit).
 */
export function contextWords(
	context: SessionContext,
	marks: Marks,
	about?: ActedOn,
): string {
	const subject = [
		context.taskId === undefined ? undefined : marks.taskMark(context.taskId),
		context.escalationId === undefined
			? undefined
			: marks.escalationMark(context.escalationId),
		context.gateId === undefined ? undefined : marks.gateMark(context.gateId),
		...gatesPart(context, marks),
		context.item && gitHubItemUrl(context.item),
	].filter((one) => one !== undefined);
	const head = [context.role, ...subject].join(" ");
	const delivery =
		context.delivery === undefined ? "" : ` (${context.delivery})`;
	const also =
		about?.also === true && about.taskIds.length > 0
			? `, also acted on ${about.taskIds.map((id) => marks.taskMark(id)).join(", ")}`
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
 * gate) only when the delivery names exactly one — a delivery about
 * several tasks, or none, has no task.
 */
export function deliveryContext(
	delivery: string,
	events: readonly OrchestratorEvent[],
): SessionContext {
	const taskIds = new Set<TaskId>();
	const escalationIds = new Set<EscalationId>();
	const gateIds = new Set<GateId>();
	for (const event of events) {
		if (event.type === "person.answered") {
			taskIds.add(event.task.id);
			escalationIds.add(event.escalationId);
		} else if (
			event.type === "person.new_request" ||
			event.type === "person.instructed"
		)
			taskIds.add(event.task.id);
		else if (isScreening(event) || isQuestion(event))
			taskIds.add(event.task.id);
		else if (event.type === "gate.check")
			for (const gateId of gatesAsked(event)) gateIds.add(gateId);
	}
	const only = <T>(set: ReadonlySet<T>): T | undefined =>
		set.size === 1 ? [...set][0] : undefined;
	const taskId = only(taskIds);
	const screened = screeningContext(events);
	const escalationId =
		screened?.length === 1 ? screened[0] : only(escalationIds);
	const gateId = only(gateIds);
	const checking =
		deliveryPurpose(events.map((one) => one.type)) === "gate_checker";
	const screening = screened;
	return {
		role: checking ? "gate-check" : "handler",
		...(taskId === undefined ? {} : { taskId }),
		...(escalationId === undefined ? {} : { escalationId }),
		...(gateId === undefined ? {} : { gateId }),
		...(checking && gateIds.size > 1 ? { gateIds: [...gateIds] } : {}),
		...(screening === undefined ? {} : { screening }),
		delivery,
		...(events.length > 0 && events.every((one) => one.type === "timer.elapsed")
			? { timer: true as const }
			: {}),
	};
}
