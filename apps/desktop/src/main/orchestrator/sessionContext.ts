/**
 * What a session DevHub started is for: its role and its subject. One
 * module, because three things read it the same way — the environment a
 * session is started with (`DEVHUB_CONTEXT`), the defaults a `devhub
 * --tell` from it gets (`withContextDefaults`), and the rule table of what
 * each role may do (`ROLE_RULES`, `judge`) — and the records of what a call
 * did carry it (`contextWords`, the one reader).
 *
 * `DEVHUB_CONTEXT` is space-separated `key=value` words:
 *
 *     role=worker task=12
 *     role=handler task=3 esc=5 delivery=fork-2
 *     role=gate-check gate=4 delivery=fork-3
 *     role=handler task=3 esc=5 screen=5 delivery=fork-4   (screening !5)
 *     role=router
 *
 * It is the start-time hint. The service reads the live state first — the
 * router's id, a running handler's delivery, the open task an agent is
 * bound to now — and the variable only where the live state says nothing
 * (`effectiveContext`): an agent bound to another task since its start is
 * that task's, whatever its environment still says.
 */

import type { TellCommand } from "../cli/tell/command.js";
import {
	isQuestion,
	isScreening,
	screeningIdOf,
	type OrchestratorEvent,
} from "./events.js";

export const DEVHUB_CONTEXT = "DEVHUB_CONTEXT";

/** The handler key of the router itself, where a fork's is its delivery (`fork-3`). */
export const ROUTER_KEY = "router";

export type SessionRole = "worker" | "handler" | "gate-check" | "router";

export interface SessionContext {
	readonly role: SessionRole;
	/**
	 * The escalations a leader turn screens (`screen=5`): while it does, no
	 * verb that reads an agent's conversation (`TRANSCRIPT_VERBS`).
	 */
	readonly screening?: readonly number[];
	readonly task?: number;
	readonly escalation?: number;
	readonly gate?: number;
	/** A gate-check delivery's gates when it names several: each is its own. */
	readonly gates?: readonly number[];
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

const ROLES: readonly SessionRole[] = [
	"worker",
	"handler",
	"gate-check",
	"router",
];

/** The variable's value. */
export function formatContext(context: SessionContext): string {
	return [
		`role=${context.role}`,
		...(context.task === undefined ? [] : [`task=${String(context.task)}`]),
		...(context.escalation === undefined
			? []
			: [`esc=${String(context.escalation)}`]),
		...(context.gate === undefined ? [] : [`gate=${String(context.gate)}`]),
		...(context.gates === undefined || context.gates.length < 2
			? []
			: [`gates=${context.gates.join(",")}`]),
		...(context.screening === undefined || context.screening.length === 0
			? []
			: [`screen=${context.screening.join(",")}`]),
		...(context.item === undefined ? [] : [`item=${context.item}`]),
		...(context.delivery === undefined ? [] : [`delivery=${context.delivery}`]),
		...(context.timer === true ? ["timer=1"] : []),
	].join(" ");
}

/**
 * A member's context: the task it is started for, or bound to, and that
 * task's Issue. The one place a worker's context is made — the start that
 * creates it says it (`TellService.starting`), and a relaunch reads it off
 * the task it is bound to.
 */
export function workerContext(task: {
	readonly id: number;
	readonly issue?: string | undefined;
}): SessionContext {
	return {
		role: "worker",
		task: task.id,
		...(task.issue === undefined ? {} : { item: task.issue }),
	};
}

/** The variable read; anything DevHub did not write reads as none. */
export function parseContext(
	value: string | undefined,
): SessionContext | undefined {
	if (value === undefined || value.trim() === "") return undefined;
	const fields = new Map<string, string>();
	for (const word of value.trim().split(/\s+/u)) {
		const at = word.indexOf("=");
		if (at <= 0) return undefined;
		fields.set(word.slice(0, at), word.slice(at + 1));
	}
	const role = fields.get("role") as SessionRole | undefined;
	if (role === undefined || !ROLES.includes(role)) return undefined;
	const number = (key: string): number | undefined => {
		const text = fields.get(key);
		return text !== undefined && /^\d+$/u.test(text) ? Number(text) : undefined;
	};
	const task = number("task");
	const escalation = number("esc");
	const gate = number("gate");
	const item = fields.get("item");
	const delivery = fields.get("delivery");
	const gatesText = fields.get("gates");
	const gates =
		gatesText !== undefined && /^\d+(,\d+)*$/u.test(gatesText)
			? gatesText.split(",").map(Number)
			: undefined;
	const screenText = fields.get("screen");
	const screening =
		screenText !== undefined && /^\d+(,\d+)*$/u.test(screenText)
			? screenText.split(",").map(Number)
			: undefined;
	return {
		role,
		...(task === undefined ? {} : { task }),
		...(escalation === undefined ? {} : { escalation }),
		...(gate === undefined ? {} : { gate }),
		...(gates === undefined ? {} : { gates }),
		...(screening === undefined ? {} : { screening }),
		...(item === undefined ? {} : { item }),
		...(delivery === undefined ? {} : { delivery }),
		...(fields.get("timer") === "1" ? { timer: true as const } : {}),
	};
}

/**
 * The one reader of a recorded context, for the board
 * and anything later: `worker %12`, `handler %3 !5 (fork-2)`,
 * and `, also acted on %7` when the act was about another subject
 * as well (a handler's subject is a focus, not a limit).
 */
export function contextWords(
	context: SessionContext,
	about?: { readonly also?: boolean; readonly tasks?: readonly number[] },
): string {
	const subject = [
		context.task === undefined ? undefined : `%${String(context.task)}`,
		context.escalation === undefined
			? undefined
			: `!${String(context.escalation)}`,
		context.gate === undefined ? undefined : `gate=${String(context.gate)}`,
		context.gates === undefined || context.gates.length < 2
			? undefined
			: `gates=${context.gates.join(",")}`,
		context.item,
	].filter((one) => one !== undefined);
	const head = [context.role, ...subject].join(" ");
	const delivery =
		context.delivery === undefined ? "" : ` (${context.delivery})`;
	const also =
		about?.also === true && (about.tasks?.length ?? 0) > 0
			? `, also acted on ${about.tasks!.map((one) => `%${String(one)}`).join(", ")}`
			: about?.also === true
				? ", also acted on another subject"
				: "";
	return `${head}${delivery}${also}`;
}

// --- the rule table --------------------------------------------------------

/**
 * What each role may do, in one place (summarised in docs/orchestrator.md
 * and in each role's charter section):
 *
 * - worker: anything about its own task (link, escalation new / reraise,
 *   task done, its own sub-agents); nothing about another task, no plan
 *   upkeep, no screening or withdrawing escalations, no orchestrator
 *   controls.
 * - gate-check: read; say a gate met or still waiting (pass / wait).
 *   Nothing else: whether a gate is right is the plan review's.
 * - handler: anything. Its subject is a focus (the default for what is left
 *   out, and what it must see handled), not a limit; an act on another
 *   subject is recorded as "also acted on". While it screens an escalation
 *   (`screening`), never an agent's conversation (`TRANSCRIPT_VERBS`): it
 *   judges the report from what it says.
 * - router: anything; recorded.
 */
export const ROLE_RULES: Readonly<Record<SessionRole, string>> = {
	worker:
		"its own task only: link, escalation new / reraise, task done, its own agents; no other task, no plan order, no escalation edit/withdraw/screen, no orchestrator controls",
	"gate-check":
		"whether each gate is met (task gate pass / wait); otherwise read-only — whether a gate is right is the plan review's",
	handler:
		"anything; its subject is the default and a focus, not a limit, and acts on other subjects are welcome (recorded as also acted on); while it screens an escalation, never an agent's conversation",
	router:
		"anything; every act recorded. As the main leader (its CLI's subagents too) it alone drops a task without the master's OK (task drop), for housekeeping that changes no work",
};

/** Verbs that change nothing. */
const READ_ONLY: ReadonlySet<string> = new Set([
	"help",
	"skill",
	"settings-check",
	"workspaces",
	"workspace-status",
	"agents",
	"agent-status",
	"agent-read",
	"agent-wait",
	"agent-wait-many",
	"agent-requests",
	"profiles",
	"issue-actions",
	"sessions",
	"status",
	"task-list",
	"task-show",
	"task-plan",
	"task-gate-show",
	"escalation-list",
	"escalation-show",
	"decisions-search",
	"decisions-show",
	"orchestrator-status",
	"orchestrator-events",
	"orchestrator-forks",
	"orchestrator-timer-list",
	"usage",
	"usage-tokens",
	"board",
	"commands",
	"terminal-status",
	"terminal-panes",
	"link",
]);

/**
 * Verbs that read an agent's conversation (its transcript, its waiting
 * questions, or wait on it): never a screening leader turn's, which judges
 * a report only from what it says.
 */
export const TRANSCRIPT_VERBS: ReadonlySet<string> = new Set([
	"agent-read",
	"agent-status",
	"agent-wait",
	"agent-wait-many",
	"agent-requests",
	"sessions",
	"usage-tokens",
]);

/** Verbs that are the orchestrator's upkeep, never a worker's. */
const UPKEEP: ReadonlySet<string> = new Set([
	"task-priority",
	"task-unqueue",
	"task-deadline",
	"task-after",
	"task-before",
	"task-deps-set",
	"task-gate-new",
	"task-gate-remove",
	"task-gate-pass",
	"task-gate-wait",
	"task-gate-edit",
	"task-bind",
	"task-unbind",
	"task-drop",
	"escalation-edit",
	"escalation-withdraw",
	"escalation-screen",
	"orchestrator-emit",
	"orchestrator-forks-drop",
	"orchestrator-forks-stop",
	"orchestrator-mode",
	"orchestrator-pause",
	"orchestrator-restart",
	"orchestrator-resume",
	"orchestrator-start",
	"orchestrator-stop",
	"agent-manage",
	"workspace-manage",
]);

/** The gate verbs a gate-check handler may use on its own gate. */
const GATE_VERBS: ReadonlySet<string> = new Set([
	"task-gate-pass",
	"task-gate-wait",
	"task-gate-edit",
]);

export function isReadOnly(command: TellCommand): boolean {
	return READ_ONLY.has(command.verb);
}

/** The subjects a command names: tasks, escalations, gates. */
export function commandSubjects(command: TellCommand): {
	readonly tasks: readonly number[];
	readonly escalations: readonly number[];
	readonly gates: readonly number[];
} {
	const tasks: number[] = [];
	const escalations: number[] = [];
	const gates: number[] = [];
	const c = command as unknown as Record<string, unknown>;
	if (GATE_VERBS.has(command.verb) || command.verb === "task-gate-remove")
		gates.push(c["id"] as number);
	else if (
		command.verb === "escalation-edit" ||
		command.verb === "escalation-reraise" ||
		command.verb === "escalation-withdraw" ||
		command.verb === "escalation-screen"
	)
		escalations.push(c["id"] as number);
	else if (command.verb === "task-priority") tasks.push(...command.order);
	else if (command.verb === "task-deps-set")
		tasks.push(
			...new Set(command.sets.flatMap((one) => [one.id, ...one.after])),
		);
	else if (command.verb.startsWith("task-") && typeof c["id"] === "number")
		tasks.push(c["id"]);
	else if (typeof c["task"] === "number") tasks.push(c["task"]);
	if (command.verb === "agent-resume") {
		const task = /^(?:task=|%)(\d+)$/u.exec(String(c["session"]))?.[1];
		if (task !== undefined) tasks.push(Number(task));
	}
	return { tasks, escalations, gates };
}

export interface Judgement {
	/** Set: the role may not do this; the words say why. */
	readonly refusal?: string;
	/** Allowed, and about another subject as well as the caller's own. */
	readonly also: boolean;
}

/** What the rule table says of `command` from a session of `context`. */
export function judge(
	context: SessionContext,
	command: TellCommand,
): Judgement {
	// A named wrong turn is anyone's to choose: its answer is the guidance.
	if (command.verb === "decoy") return { also: false };
	// A screening leader turn first: a read-only verb that reads a
	// conversation is still refused to it.
	if (
		(context.screening?.length ?? 0) > 0 &&
		TRANSCRIPT_VERBS.has(command.verb)
	) {
		const own = (context.screening ?? []).map(String);
		return {
			also: false,
			refusal: `a leader turn screening !${own.join(", !")} (${contextWords(context)}) does not read an agent's conversation (${command.verb}): judge the report from what it says, its attachments and links, the task's Issue and pull requests and the decision log. What the report lacks is for its member to add: escalation screen ${own.join(",")} send-back --reason "<what is missing>".`,
		};
	}
	if (isReadOnly(command)) return { also: false };
	const subjects = commandSubjects(command);
	const otherTasks = subjects.tasks.filter((one) => one !== context.task);
	const otherEscalations = subjects.escalations.filter(
		(one) => one !== context.escalation,
	);
	const otherGates = subjects.gates.filter(
		(one) => one !== context.gate && !(context.gates ?? []).includes(one),
	);
	const also =
		otherTasks.length > 0 ||
		otherEscalations.length > 0 ||
		otherGates.length > 0;
	const who = contextWords(context);
	switch (context.role) {
		case "router":
			return { also: false };
		case "handler":
			return { also };
		case "gate-check": {
			// Met or not, of any gate the check names; nothing else. Whether a
			// gate is still right (project-items#49) is the plan review's.
			if (
				command.verb === "task-gate-pass" ||
				command.verb === "task-gate-wait"
			)
				return { also };
			return {
				also,
				refusal: `the gate checker (${who}) only says whether a gate is met (task gate pass / wait); ${command.verb} is not that. ${ROLE_RULES["gate-check"]}.`,
			};
		}
		case "worker": {
			if (UPKEEP.has(command.verb))
				return {
					also,
					refusal: `a worker (${who}) does not do the orchestrator's upkeep: ${command.verb} is the orchestrator's. Ask it (escalation new, or say so in your reply).`,
				};
			if (otherTasks.length > 0)
				return {
					also,
					refusal: `a worker (${who}) acts on its own task only: %${String(otherTasks[0])} is another task's. Leave --task out to mean your own.`,
				};
			return { also: false };
		}
	}
}

// --- defaults --------------------------------------------------------------

/** Words (`devhub --tell …`) that take `--task`, by their first two words. */
const TAKES_TASK = new Set(["agent new", "escalation new"]);

/** Whether `words[at]` is a positional (not a flag), i.e. given. */
function given(words: readonly string[], at: number): boolean {
	const word = words[at];
	return word !== undefined && !word.startsWith("--");
}

/**
 * `argv` with what the context names put where it was left out: `--task`
 * (its task), the escalation id of `escalation withdraw|edit`, the gate id
 * of `task gate pass|wait|edit`, and a
 * worker's own id as `escalation new --agent`. An argument given is kept:
 * a different `--task` acts on that task as well, judged by `judge`.
 */
export function withContextDefaults(
	argv: readonly string[],
	context: SessionContext | undefined,
	self: string | undefined,
): readonly string[] {
	if (context === undefined) return argv;
	const out = [...argv];
	const head = `${out[0] ?? ""} ${out[1] ?? ""}`;
	// The leader's DevHub bug with no --task is a task of its own (DevHub
	// makes it): neither the caller's task nor the caller as its contact is
	// put in. A member's is about its own task.
	const kind = out[out.indexOf("--kind") + 1];
	const ownRequest =
		head === "escalation new" &&
		context.role !== "worker" &&
		out.includes("--kind") &&
		kind === "devhub_bug" &&
		!out.includes("--task");
	if (
		TAKES_TASK.has(head) &&
		context.task !== undefined &&
		!out.includes("--task") &&
		!ownRequest
	)
		out.push("--task", String(context.task));
	if (
		head === "escalation new" &&
		context.role === "worker" &&
		self !== undefined &&
		!out.includes("--agent") &&
		!ownRequest
	)
		out.push("--agent", self);
	if (
		(head === "escalation withdraw" || head === "escalation edit") &&
		context.escalation !== undefined &&
		!given(out, 2)
	)
		out.splice(2, 0, String(context.escalation));
	if (
		out[0] === "task" &&
		out[1] === "gate" &&
		["pass", "wait", "edit"].includes(out[2] ?? "") &&
		context.gate !== undefined &&
		!given(out, 3)
	)
		out.splice(3, 0, String(context.gate));
	return out;
}

// --- a delivery's context ----------------------------------------------------

export function screeningContext(
	events: readonly OrchestratorEvent[],
): readonly number[] | undefined {
	if (events.length === 0) return undefined;
	const ids = events.map(screeningIdOf);
	return ids.every((id) => id !== undefined) ? ids : undefined;
}

/**
 * A handler's context, from its delivery's events: `gate-check` when every
 * event is a gate.check, else `handler`; each subject (task, escalation,
 * gate, item) only when the delivery names exactly one — a delivery about
 * several tasks, or none, has no task.
 */
export function deliveryContext(
	delivery: string,
	events: readonly OrchestratorEvent[],
): SessionContext {
	const tasks = new Set<number>();
	const escalations = new Set<number>();
	const gates = new Set<number>();
	const items = new Set<string>();
	for (const event of events) {
		if (event.type === "human.answered") {
			tasks.add(event.task.id);
			escalations.add(event.escalationId);
		} else if (event.type === "human.new_request") tasks.add(event.task.id);
		else if (isScreening(event) || isQuestion(event)) tasks.add(event.task.id);
		else if (event.type === "gate.check" || event.type === "agent.untasked") {
			const subject = event.subject;
			if (subject.kind === "plan") {
				const gate = /^g(\d+)$/u.exec(subject.node)?.[1];
				if (gate !== undefined) gates.add(Number(gate));
			} else if (subject.kind === "issue" || subject.kind === "pr")
				items.add(
					subject.item.url ??
						`https://github.com/${subject.item.repo}/${subject.kind === "pr" ? "pull" : "issues"}/${String(subject.item.number)}`,
				);
		}
	}
	const only = <T>(set: ReadonlySet<T>): T | undefined =>
		set.size === 1 ? [...set][0] : undefined;
	const task = only(tasks);
	const screened = screeningContext(events);
	const escalation = screened?.length === 1 ? screened[0] : only(escalations);
	const gate = only(gates);
	const item = only(items);
	const checking =
		events.length > 0 && events.every((one) => one.type === "gate.check");
	const screening = screened;
	return {
		role:
			events.length > 0 && events.every((one) => one.type === "gate.check")
				? "gate-check"
				: "handler",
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
