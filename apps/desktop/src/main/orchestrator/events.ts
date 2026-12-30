/**
 * Events for the orchestrator: the seam everything that wants the orchestrator
 * to act goes through. A source calls `dispatch` with an `OrchestratorEvent`;
 * what happens to it is `docs/orchestrator.md`, "What goes to the leader, and
 * how".
 *
 * This file is what the events are; the dispatcher is `eventDispatcher.ts`,
 * their words `eventWords.ts`. Adding an event is a variant here, its line in
 * `linePartsOf`, and a `dispatch` where it happens.
 */

import type { Gate } from "../../model/plan.js";
import type { StatusTold } from "../../model/memberState.js";
import type { TimerView } from "./timers.js";
import type { AgentId, EscalationId, GateId } from "../../model/ids.js";
import type { EmittedLine, NeedsActionKind } from "../../model/condition.js";
import type {
	GateNumber,
	TaskNumber,
} from "../../model/orchestrationNumbers.js";
import type { Finding } from "../../model/row.js";
import type { Task, AnswerDelivery, TaskWords } from "../../model/tasks.js";
import { subjectKey, taskSubject, type Subject } from "../../model/subject.js";
import {
	SCREENING_KIND,
	EVENT_NAME_LENGTH,
} from "../../model/orchestratorEvents.js";

export interface EventAgent {
	readonly id: AgentId;
	readonly name: string;
}

/**
 * The leader turn's event for an answer the task keeps (`answer`, its
 * facts): made here alone, when it is sent and when it is logged. The
 * task's title is its title now; its agents are those that run now
 * (`names`: id → name), the contact agent alone when it runs.
 */
export function answeredEvent(
	task: Task,
	answer: AnswerDelivery,
	names: ReadonlyMap<AgentId, string>,
): Extract<OrchestratorEvent, { type: "person.answered" }> {
	const { contactId } = answer;
	return {
		type: "person.answered",
		task: { id: task.id, number: task.number, title: task.title },
		escalationId: answer.escalationId,
		number: answer.number,
		title: answer.title,
		agents: task.agents
			.filter((one) => names.has(one.agentId))
			.filter(
				(one) =>
					contactId === undefined ||
					!names.has(contactId) ||
					one.agentId === contactId,
			)
			.map((one) => ({ id: one.agentId, name: names.get(one.agentId)! })),
		...(contactId === undefined ? {} : { contactId }),
		answers: answer.answers,
		...(answer.accepted === undefined ? {} : { accepted: answer.accepted }),
		...(answer.passed === undefined ? {} : { passed: answer.passed }),
		...(answer.others === undefined ? {} : { others: answer.others }),
		...(answer.othersFollow === true ? { othersFollow: true as const } : {}),
	};
}

/** `from`: absent with no record of a start before. */
export interface DevHubVersionChange {
	readonly from?: string;
	readonly to: string;
}

/** The task an event is about, as it was when the event was made. */
export type EventTask = Pick<Task, "id" | "number" | "title">;

/** An open gate as the plan review asks about it: since how long, and what it waits on. */
export interface GateToReview {
	readonly number: GateNumber;
	readonly age: string;
	readonly words: string;
}

export type OrchestratorEvent =
	/** The orchestrator has just been started (or restarted). */
	| {
			readonly type: "devhub.init";
			readonly upgraded?: DevHubVersionChange;
			/**
			 * The start's own first message (`orchestrator start --prompt`),
			 * said in place of the init template (`eventsMessage`).
			 */
			readonly prompt?: string;
	  }
	/**
	 * The person answered an escalation: it is closed, and its task is 処理中 —
	 * the answer is work to carry out.
	 */
	| ({
			readonly type: "person.answered";
			readonly task: EventTask;
			readonly agents: readonly EventAgent[];
	  } & Pick<
			AnswerDelivery,
			| "escalationId"
			| "number"
			| "title"
			| "contactId"
			| "answers"
			| "accepted"
			| "passed"
			| "others"
			| "othersFollow"
	  >)
	/**
	 * The person reordered tasks in the graph (dragged a node, or Alt+Up/Down):
	 * the net pairs that changed order, debounced (`TaskPlan.moveTaskFromGraph`).
	 */
	| PriorityChange
	/**
	 * The person handed an agent over to the orchestrator from DevHub's window
	 * (the row menu's Manage with Orchestrator, `toggle_workspace_managed`): the
	 * orchestrator adopts it — binds it to a task, or makes one — and decides its
	 * next step.
	 */
	| AgentHandover
	/**
	 * A state (`STATE_KINDS`): a condition that holds about a subject, said
	 * while its rows of the ledger are due (`StateEvent.conditions`).
	 */
	| StateEvent
	/** The plan review (`planReview.ts`). */
	| {
			readonly type: "timer.review_plan";
			/** How many tasks are open. */
			readonly open: number;
			/**
			 * Why it is due now: what moved since the last review, a few words
			 * each. The plan itself is not carried — the fork reads it
			 * (`task plan`), so nothing goes stale while the line waits.
			 */
			readonly changed: readonly string[];
			/** Every open one. */
			readonly gates?: readonly GateToReview[];
			/**
			 * `docs/orchestrator.md`, "Keeping the order by priority", in words (`%9
			 * (待機: gate=3) が %12 (放置) より上`).
			 */
			readonly inversions?: readonly string[];
	  }
	| (Pick<TimerView, "name" | "interval"> & {
			readonly type: "timer.elapsed";
			/** One of the person's `[[orchestrator.timers]]`. */
			readonly source?: "settings";
	  })
	/**
	 * The person's request, from the Orchestrator screen's +: a task made with
	 * their words, not placed in the plan yet — the orchestrator places it.
	 */
	| {
			readonly type: "person.new_request";
			readonly task: EventTask;
			readonly text: string;
	  }
	/**
	 * The master's instruction about a task with no member. `at`: which of the
	 * task's words it is (`saysWords`).
	 */
	| ({
			readonly type: "person.instructed";
			readonly task: EventTask;
	  } & Omit<TaskWords, "from">)
	/**
	 * The loop's notices to the leader about a task (`docs/orchestrator.md`,
	 * "Notices to the leader"). Its text says each.
	 */
	| (TaskConditions & {
			readonly type: "task.notice";
			/** It says the task has left the plan: true of a task no longer there. */
			readonly left?: true;
	  })
	| ScreeningEvent
	| QuestionEvent
	| GateOverdueEvent
	| DevhubLine
	| ScriptLine;

/** A line of the open family (`orchestrator emit`, `customTypeProblem`). */
export interface ScriptLine extends EmittedLine {
	/** The rows of the ledger it says, if a rule of DevHub's says it. */
	readonly conditions?: readonly Finding[];
}

/** Every type but the open family's. */
export type EventType = Exclude<OrchestratorEvent["type"], ScriptLine["type"]>;

interface KindSaid {
	readonly act?: true;
	readonly words?: true;
	readonly own?: true;
}

/**
 * The types, each with what it is of the person's: `act`, what they did,
 * sent at once as a message of its own; `words`, that message is their own
 * words. The one list: whatever asks of a type derives from it.
 */
const EVENT_KINDS = {
	"devhub.init": { own: true },
	"person.answered": { act: true, words: true },
	"person.new_request": { act: true, words: true },
	"person.instructed": { act: true, words: true },
	"person.changed_priority": { act: true },
	"person.manage_agent": { act: true },
	"timer.elapsed": {},
	"timer.review_plan": {},
	"task.notice": {},
	"gate.check": {},
	"agent.untasked": {},
	"devhub.screening": { own: true },
	"devhub.member_question": { own: true },
	"devhub.gate_overdue": { own: true },
	"devhub.untracked_issues": { own: true },
	"devhub.shared_issue": { own: true },
	"devhub.dependency_sync": { own: true },
	"devhub.gate_removed": { own: true },
	"devhub.workflow_reset": { own: true },
	"devhub.links_changed": { own: true },
} as const satisfies Record<EventType, KindSaid>;

export const EVENT_TYPES = Object.keys(EVENT_KINDS) as EventType[];

/** What the table says of `event`; a script's line is nothing of the person's. */
function kindOf(event: OrchestratorEvent): KindSaid {
	return isScriptLine(event) ? {} : EVENT_KINDS[event.type];
}

/** Whether it is DevHub's own line (its start, the loop's turns), which nothing filters. */
export function isDevhubs(event: OrchestratorEvent): boolean {
	return kindOf(event).own === true;
}

export function isScriptLine(event: OrchestratorEvent): event is ScriptLine {
	return !Object.hasOwn(EVENT_KINDS, event.type);
}

/**
 * DevHub's own lines to the leader, besides screening and a member's question:
 * each a rule's turn (`OrchestratorService`), read whole, never cut to an
 * excerpt — they carry instructions and lists (`devhub.untracked_issues` names
 * every Issue; cut, it named 1 of 6, and the rest were never said again) — and
 * never filtered by `[orchestrator] events` (`eventAllowed`).
 */
export interface DevhubLine extends Omit<ScriptLine, "type"> {
	readonly type:
		| "devhub.untracked_issues"
		| "devhub.shared_issue"
		| "devhub.dependency_sync"
		| "devhub.gate_removed"
		| "devhub.workflow_reset"
		| "devhub.links_changed";
}

/**
 * A gate past its expected time (`gate_overdue`): a turn of its own, one per
 * gate (`docs/orchestrator.md`).
 */
export interface GateOverdueEvent extends ConditionsTold {
	readonly type: "devhub.gate_overdue";
	readonly gate: Pick<Gate, "id" | "number">;
}

/** What is told of conditions: the words, whole on their own, and the rows of the ledger they say. */
interface ConditionsTold {
	readonly text: string;
	readonly conditions: readonly Finding[];
}

interface TaskConditions extends ConditionsTold {
	readonly task: EventTask;
}

export interface QuestionEvent extends TaskConditions {
	readonly type: typeof QUESTION_EVENT;
}

export interface ScreeningEvent extends TaskConditions {
	readonly type: typeof SCREENING_KIND;
	readonly escalationId: EscalationId;
}

/**
 * The rows of the ledger a line says (`docs/orchestrator.md`, "The
 * ledger"): counted as said when the leader turn carrying it is over
 * (`ForkPorts.over`), never when it is handed over; none for a line no
 * rule of DevHub's says.
 */
export function conditionsOf(event: OrchestratorEvent): readonly Finding[] {
	return "conditions" in event ? (event.conditions ?? []) : [];
}

/**
 * An agent the person handed to the orchestrator (`person.manage_agent`):
 * who it is and where, and what it was doing — enough to adopt it without
 * a call first.
 */
export interface AgentHandover {
	readonly type: "person.manage_agent";
	readonly agent: EventAgent;
	readonly ws: string;
	/** Its Workspace's branch, when it is a repository. */
	readonly branch?: string;
	readonly status: StatusTold;
	/** The open task it is bound to, when it is. */
	readonly task?: EventTask;
	/** The person's last message to it (`excerpt`), when it has one. */
	readonly request?: string;
}

/** Each pair changed order in the graph, with the higher priority first. */
export type PriorityChange = {
	readonly type: "person.changed_priority";
	readonly pairs: readonly (readonly [higher: TaskNumber, lower: TaskNumber])[];
};

export function isHandover(event: OrchestratorEvent): event is AgentHandover {
	return event.type === "person.manage_agent";
}

/**
 * What DevHub tells the orchestrator comes in two classes
 * (`docs/orchestrator.md`, "What goes to the leader, and how"):
 *
 * - **events (イベント)** — said once: a discrete fact (the person's acts,
 *   `devhub.init`, a settings timer, `custom.*`), or the plan as a whole in
 *   `timer.review_plan`, the half-hourly re-plan;
 * - **states (状態)** — a checkable condition, a row of the ledger: said
 *   once while it holds, and again only when it settles and comes back.
 *   Never re-sent on a clock — `gate.check` keeps its own slots;
 *
 * A task nobody moves is not a state line: the loop (`OrchestratorService.#pass`)
 * nags its member or asks the leader for one, and delivers what its member
 * must hear as the task's `events`; what only the leader settles about a
 * task is a notice (`wait_unrecorded`, `workflow_unmatched`, read off the
 * invariant: `InvariantReading.leader`), and a gate past its expected time
 * is the gate's own line (`devhub.gate_overdue`).
 *
 * - `gate.check` — the gates DevHub cannot check (`external:`) whose check
 *   is due, all in one line (one look answers many);
 * - `agent.untasked` — a managed agent bound to no open task.
 *
 * Untracked Issues assigned to the viewer are reported as
 * `devhub.untracked_issues` for the leader to link explicitly.
 */
export const STATE_KINDS = {
	"gate.check": "gate_check",
	"agent.untasked": "agent_untasked",
} as const satisfies Record<string, NeedsActionKind>;

/**
 * What needs the leader's action now: a subject, and the state it is in
 * (`type`). The one record of it: read off the invariant (`readInvariant`),
 * said to the leader as this event, and on the board (`NeedsActionWire`).
 * Its conditions are the one `agent_untasked`, or a `gate_check` per gate due,
 * each a line under it (one look answers many): it needs attention while
 * every one of them stands.
 */
export type StateEvent = ConditionsTold & {
	readonly ws?: string;
	/** Since when, when the reading knows (the gates'); else its rows of the ledger say. */
	readonly since?: number;
} & (
		| { readonly type: "agent.untasked"; readonly agent: EventAgent }
		| { readonly type: "gate.check" }
	);

/** The gates a `gate.check` asks about: what its rows are about. */
export function gatesAsked(event: StateEvent): readonly GateId[] {
	return event.conditions.flatMap((one) => {
		const { subject } = one;
		return subject.kind === "gate" ? [subject.id] : [];
	});
}

export function isStateEvent(event: OrchestratorEvent): event is StateEvent {
	return event.type in STATE_KINDS;
}

/** What `orchestrator emit --type` takes, as its refusal says it. */
export const CUSTOM_TYPE = `custom.NAME (NAME は英小文字か数字で始まる、英小文字・数字・- と _ の ${String(EVENT_NAME_LENGTH)} 文字まで)`;

/** Whether `type` is no `CUSTOM_TYPE`. */
export function customTypeProblem(type: string): boolean {
	const name = /^custom\.([a-z0-9][a-z0-9_-]*)$/u.exec(type)?.[1];
	return name === undefined || name.length > EVENT_NAME_LENGTH;
}

export type PersonInputEvent = Extract<
	OrchestratorEvent,
	{
		type: {
			[T in EventType]: (typeof EVENT_KINDS)[T] extends { act: true }
				? T
				: never;
		}[EventType];
	}
>;

export function isPersonInput(
	event: OrchestratorEvent,
): event is PersonInputEvent {
	return kindOf(event).act === true;
}

/**
 * The line a member's escalation (or a CLI's question) is screened
 * through (`OrchestratorService`): a leader turn, a fork, whose context
 * names it (`screen=N`: no transcript verbs while it runs).
 */
export const SCREENING_EVENT = SCREENING_KIND;

export function isScreening(event: OrchestratorEvent): event is ScreeningEvent {
	return event.type === SCREENING_EVENT && "escalationId" in event;
}

/** The line a member's question goes to its leader by (`QuestionEvent`). */
export const QUESTION_EVENT = "devhub.member_question";

export function isQuestion(event: OrchestratorEvent): event is QuestionEvent {
	return event.type === QUESTION_EVENT && "task" in event;
}

export function isInit(events: readonly OrchestratorEvent[]): boolean {
	return events.some((event) => event.type === "devhub.init");
}

export function answersEscalation(
	event: OrchestratorEvent,
	id: EscalationId,
): boolean {
	return event.type === "person.answered" && event.escalationId === id;
}

export function screeningIdOf(
	event: OrchestratorEvent,
): EscalationId | undefined {
	return isScreening(event) ? event.escalationId : undefined;
}

/** Whether `event`'s messages (`personMessages`) go as `person-words` (`RouterOrigin`). */
export function carriesPersonWords(event: OrchestratorEvent): boolean {
	return kindOf(event).words === true;
}

/** The pictures the person gave with an answer's pieces, in order. */
export function answerPictures(
	answers: Extract<OrchestratorEvent, { type: "person.answered" }>["answers"],
): string[] {
	return answers.flatMap((piece) => piece.pictures ?? []);
}

/** Every picture the person gave with these events, in order: one delivery's. */
export function eventPictures(events: readonly OrchestratorEvent[]): string[] {
	return events.flatMap((event) =>
		event.type === "person.answered"
			? answerPictures(event.answers)
			: event.type === "person.instructed"
				? (event.pictures ?? [])
				: [],
	);
}

const lineSubject = ({ type, text }: DevhubLine | ScriptLine): TurnSubject =>
	alone(`${type} ${text}`);

// --- subjects: one line per thing that may need attention ------------------------

/** What a leader turn is about: a subject, or what is about none and is one by its words alone. */
export type TurnSubject =
	| Subject
	| { readonly kind: "alone"; readonly words: string };

const alone = (words: string): TurnSubject => ({ kind: "alone", words });

/** The one text two are compared by, and that is said of one. */
export function turnSubjectKey(subject: TurnSubject): string {
	return subject.kind === "alone" ? subject.words : subjectKey(subject);
}

/**
 * What an event is about: the leader turns take one turn per subject at a time
 * (`forks.ts`).
 */
export function subjectOf(event: OrchestratorEvent): TurnSubject {
	switch (event.type) {
		case "devhub.init":
			return alone("devhub.init");
		case "person.answered":
		case "person.new_request":
		case "person.instructed":
		case "task.notice":
			return taskSubject(event.task.id);
		case "person.manage_agent":
			return { kind: "agent", id: event.agent.id };
		case "person.changed_priority":
			return alone(event.type);
		case "timer.review_plan":
			return alone("plan review");
		case "agent.untasked":
			return { kind: "agent", id: event.agent.id };
		// Every gate due is one line: a newer one replaces it whole.
		case "gate.check":
			return alone("plan gate checks");
		case "timer.elapsed":
			return alone(`timer ${event.name}`);
		// A screening, a member's question: its task's, one leader turn at a time.
		case SCREENING_EVENT:
		case QUESTION_EVENT:
			return taskSubject(event.task.id);
		case "devhub.gate_overdue":
			return { kind: "gate", id: event.gate.id };
		case "devhub.untracked_issues":
		case "devhub.shared_issue":
		case "devhub.dependency_sync":
		case "devhub.gate_removed":
		case "devhub.workflow_reset":
		case "devhub.links_changed":
			return lineSubject(event);
		default:
			return lineSubject(event satisfies ScriptLine);
	}
}
