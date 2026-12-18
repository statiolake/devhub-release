/**
 * What a session DevHub started is for: its role and its subject. One
 * module, because two things read it the same way — the environment a
 * session is started with (`DEVHUB_CONTEXT`) and the rule table of what
 * each role's acts lead to (`ROLE_RULES`, `judge`) — and the records of
 * what a call did carry it (`contextWords`, the one reader). It never
 * fills an argument a call left out: the CLI is strict, every argument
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
 * It is the start-time hint. The service reads the live state first — the
 * router's id, a running leader turn's delivery, the open task an agent is
 * bound to now — and the variable only where the live state says nothing
 * (`effectiveContext`): an agent bound to another task since its start is
 * that task's, whatever its environment still says.
 */

import type { TellCommand } from "../cli/tell/command.js";
import {
	VERB_CARDS,
	verbsOfClass,
	type CardedVerb,
} from "../../model/ruleCards.js";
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
 * task's Issue. The one place a member's context is made — the start that
 * creates it says it (`TellService.starting`), and a relaunch reads it off
 * the task it is bound to.
 */
export function memberContext(task: {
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
 * as well (a leader turn's subject is a focus, not a limit).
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
 * What each role's acts lead to, in one place (summarised in
 * docs/orchestrator.md and in each role's charter section). **No state of
 * the plan refuses an act** (the owner: an agent is never left stuck by a
 * rule): what is outside a role's lane runs, and the leader is told; only
 * what is the master's alone is refused.
 *
 * - worker: its own task's work. Plan upkeep, another task, a leader's
 *   verb (`task workflow enter`, `agent forward`, …): run, recorded as
 *   also acted on, and the leader told (`route: "tell"`). Dropping or
 *   cleaning up a task (`task drop`, `task cleanup`), which discards its
 *   agents and worktrees: not run — a request to the leader
 *   (`route: "request"`). Screening an escalation (its own past the
 *   screener) and the master's own verbs (`orchestrator …`, `workspace
 *   manage`, `agent manage`): refused.
 * - gate-check: says whether each gate is met (task gate pass / wait);
 *   anything else runs, recorded as also acted on.
 * - leader turn: anything. Its subject is a focus (what it must see
 *   handled), not a limit; an act on another subject is recorded as "also
 *   acted on". While it screens an escalation (`screening`), never an
 *   agent's conversation (`TRANSCRIPT_VERBS`): it judges the report from
 *   what it says.
 * - router: anything; recorded.
 */
export const ROLE_RULES: Readonly<Record<SessionRole, string>> = {
	worker:
		"its own task's work; plan upkeep, another task's acts and a leader's verbs run and the leader is told; task drop / task cleanup become a request to the leader; escalation screen and the master's own verbs (orchestrator, workspace manage, agent manage) are refused",
	"gate-check":
		"whether each gate is met (task gate pass / wait); anything else runs, recorded as also acted on",
	handler:
		"anything; its subject is a focus, not a limit, and acts on other subjects are welcome (recorded as also acted on); while it screens an escalation, never an agent's conversation",
	router:
		"anything; every act recorded. Like every leader session (a fork too), it drops a task without the master's OK (task drop), for housekeeping that changes no work",
};

// Who may do what is each verb's card's (`VerbCard.class`, `model/ruleCards.ts`).

/** Verbs that change nothing. */
const READ_ONLY: ReadonlySet<string> = verbsOfClass("read", "transcript");

/**
 * Verbs that read an agent's conversation (its transcript, its waiting
 * questions, or wait on it): never a screening leader turn's, which judges
 * a report only from what it says.
 */
export const TRANSCRIPT_VERBS: ReadonlySet<string> = verbsOfClass("transcript");

/** Verbs that are the orchestrator's upkeep: a member's runs, and the leader is told. */
const UPKEEP: ReadonlySet<string> = verbsOfClass("upkeep", "gate");

/** The gate verbs a gate-check handler is started for. */
const GATE_VERBS: ReadonlySet<string> = verbsOfClass("gate");

/** A leader's own verbs, of class `act`: a member's runs, and the leader is told. */
const LEADER_ACTS: ReadonlySet<string> = new Set([
	"agent-forward",
	"task-workflow-enter",
]);

/** What a member asks of the leader instead of running it: it discards work. */
const MEMBER_REQUESTS: ReadonlySet<string> = new Set([
	"task-drop",
	"task-cleanup",
]);

/** Whether `verb` is the master's alone (its card for the person only) and changes something. */
export function mastersOwn(verb: string): boolean {
	if (!Object.hasOwn(VERB_CARDS, verb)) return false;
	const card = VERB_CARDS[verb as CardedVerb];
	return (
		card.for.length === 1 &&
		card.for[0] === "person" &&
		card.class !== "read" &&
		card.class !== "transcript"
	);
}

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
	/** Set: refused; the words say why and what to do instead. */
	readonly refusal?: string;
	/** Allowed, and about another subject as well as the caller's own. */
	readonly also: boolean;
	/**
	 * A member's act outside its own lane: `tell` — it runs, and the leader
	 * is told; `request` — it is not run, and the leader is asked to
	 * (`MEMBER_REQUESTS`).
	 */
	readonly route?: "tell" | "request";
}

/** The line every refusal of the rule table ends with: the way to say it is wrong. */
export function troubleLine(task: number | undefined): string {
	return `断られたのがおかしいと思うなら devhub --tell trouble new --title "<題>" --body - --task ${task === undefined ? "<タスク>" : String(task)} で困りごととして知らせてください。`;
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
			refusal: `代理判断中のリーダーの番 (!${own.join(", !")}) は会話を読みません (${command.verb})。報告の本文・添付・リンク、タスクの Issue と PR、会話にある「■ リーダーの記憶」だけで代理回答してください (escalation screen ${own.join(",")} answer --text "<メンバーへの言葉>" --reason "<理由>")。確かめてほしいことは、その言葉でメンバーに頼めます。${troubleLine(context.task)}`,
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
	switch (context.role) {
		case "router":
			return { also: false };
		case "handler":
		case "gate-check":
			return { also };
		case "worker": {
			// The master's own controls and DevHub's records of them.
			if (mastersOwn(command.verb))
				return {
					also,
					refusal: `${VERB_CARDS[command.verb as CardedVerb].spelled} はマスターの操作なので、メンバーからは実行しません。必要なら escalation new --task ${String(context.task ?? "<タスク>")} でマスターに頼んでください。${troubleLine(context.task)}`,
				};
			// Its own escalation past the screener: the double check stays.
			if (command.verb === "escalation-screen")
				return {
					also,
					refusal: `escalation screen はリーダーの代理判断の番が使います。メンバーは escalation new で上げ、答えを待たずに進められる作業を続けてください。${troubleLine(context.task)}`,
				};
			if (MEMBER_REQUESTS.has(command.verb)) return { also, route: "request" };
			if (
				UPKEEP.has(command.verb) ||
				LEADER_ACTS.has(command.verb) ||
				otherTasks.length > 0
			)
				return { also, route: "tell" };
			return { also: false };
		}
	}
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
 * A leader turn's context, from its delivery's events: `gate-check` when every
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
		if (event.type === "person.answered") {
			tasks.add(event.task.id);
			escalations.add(event.escalationId);
		} else if (
			event.type === "person.new_request" ||
			event.type === "person.instructed"
		)
			tasks.add(event.task.id);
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
