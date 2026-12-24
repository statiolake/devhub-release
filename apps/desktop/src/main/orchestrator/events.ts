/**
 * Events for the orchestrator: the seam everything that wants the
 * orchestrator to act goes through.
 *
 * A source — the board, the invariant (`invariant.ts`, read off GitHub's
 * items, `githubItems.ts`), the timers (`timers.ts`), the usage readout,
 * `orchestrator emit` — calls `dispatch` with an `OrchestratorEvent`. The
 * dispatcher
 *
 * 1. drops what the `[orchestrator] events` patterns filter out;
 * 2. sends **the person's words** (`person.answered`,
 *    `person.new_request`, `person.instructed`: `isPersonInput`) at once, each as a message of
 *    its own whose text is what they typed, after the ids naming where it
 *    comes from (`personMessage`: `!12 「…」`) — never inside an event line or the
 *    `event_prompt` template, so the orchestrator reads it as the person's
 *    own input. They are what the person did, and nothing holds them in any
 *    mode, off included. With no orchestrator running nothing is sent: an
 *    answer is the task's `escalationAnswers`, given by the loop to a
 *    leader turn once one runs (`turn`); a request is kept by the task
 *    store (`#releaseRequests`); an agent handed over (`person.manage_agent`)
 *    is dropped — the next start's board says it (`no_task`);
 * 3. sends **the rest at once, or not at all** — there is no queue. A
 *    line goes as a delivery of its own (its line, `eventLine`, as
 *    `{EVENT}`, and as JSON for `{EVENT_JSON}` only when the template has
 *    it) the moment it is dispatched, to a fork if one takes it
 *    (`forward`), else to the router. A line that cannot go now — off for
 *    it (`#modeOf`), no orchestrator, or filtered — is not kept: a rule of
 *    DevHub's asks first (`takes`) and does not dispatch it, its row of the
 *    ledger staying due, so the pass that can say it says it (level); a
 *    line that comes anyway (a person's timer) is dropped and logged with
 *    why (`dropped`, reason `off`, or `filtered`). A script's `custom.*`
 *    (`orchestrator emit`) is a one-off row of the ledger too (`emitted`).
 *    Nothing gathers several lines into one.
 *
 * **States** (`STATE_KINDS`: `gate.check`, `agent.untasked`) are rows of
 * the ledger (`model/row.ts`): the loop dispatches one as any event
 * when its row is due — a subject entering the state, or a gate's check
 * on its next slot (`GATE_CHECK_EVERY_MS`, on the clock's slots) — and the
 * line carries the rows it says (`StateEvent.conditions`), so it goes
 * stale when they no longer stand. Nothing here keeps what was said.
 *
 * **One event, one fork.** Each line goes to a fork of its own (`#send`,
 * `forks.ts`): nothing it reads refers to another line, and none assumes
 * the router remembers an earlier one.
 *
 * **The mode** (`mode.ts`): `full` and `saving` deliver alike, as above;
 * saving differs only in running fewer at once (`SAVING_FORK_CAP`,
 * `SAVING_MAX_RUNNING`). `off` is the pause below.
 *
 * **Paused** (`off`) sends nothing but what the person did (above: as
 * in full) and a pinned task's lines. What DevHub reads (GitHub) is read as
 * in full: off pauses the telling, not the reading. What comes while off is dropped (`dropped`, reason `off`), never sent
 * later: a row of the ledger stays due and is said by the first pass once
 * the mode turns on.
 *
 * A template that invokes a skill (`/make-progress {EVENT}`) invokes it
 * with every delivery: a model given only a pointer forgets the skill's
 * instructions.
 *
 * With no orchestrator assigned there is nobody to tell, and an event is
 * dropped (and kept in the log as dropped): the next start's `devhub.init`
 * sends it to the board anyway. Nothing waits here: what the person said
 * is kept by the task store until one runs (above).
 *
 * Every event, whatever came of it, is kept in a short log (`log`) for
 * `devhub --tell orchestrator events`.
 *
 * This file is what the events are; the dispatcher is `eventDispatcher.ts`,
 * their words `eventWords.ts`. Adding an event is a variant here, its line in
 * `linePartsOf`, and a `dispatch` where it happens. See `docs/orchestrator.md`, "What goes to the leader, and how".
 */

import { type AgentId } from "../../model/ids.js";
import type { Task } from "../../model/tasks.js";
import type { NeedsActionKind } from "../../model/condition.js";
import type {
	GateId,
	TaskId,
	EscalationId,
} from "../../model/orchestrationIds.js";
import type { OtherEscalation, PersonWords } from "../../model/escalations.js";
import type { Finding } from "../../model/row.js";
import type { AnswerDelivery } from "../../model/tasks.js";
import { parseSubject, subjectKey, taskSubject } from "../../model/subject.js";
import {
	EVENT_JSON_PLACEHOLDER,
	EVENT_PLACEHOLDER,
	SCREENING_KIND,
} from "../../model/orchestratorEvents.js";

/** An agent, as an event names it: its id (to address it by) and its name. */
export interface EventAgent {
	readonly id: AgentId;
	readonly name?: string;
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
	names: ReadonlyMap<string, string>,
): Extract<OrchestratorEvent, { type: "person.answered" }> {
	const contact = answer.contact;
	return {
		type: "person.answered",
		task: { id: task.id, title: task.title },
		escalationId: answer.escalation,
		title: answer.title,
		agents: task.agents
			.filter((one) => names.has(one.agentId))
			.filter(
				(one) =>
					contact === undefined ||
					!names.has(contact) ||
					one.agentId === contact,
			)
			.map((one) => ({ id: one.agentId, name: names.get(one.agentId)! })),
		...(contact === undefined ? {} : { contact }),
		answers: answer.answers,
		...(answer.accepted === undefined ? {} : { accepted: answer.accepted }),
		...(answer.passed === undefined ? {} : { passed: answer.passed }),
		...(answer.others === undefined ? {} : { others: answer.others }),
		...(answer.othersFollow === true ? { othersFollow: true as const } : {}),
	};
}

/** A task, as an event names it: its id (to address it by) and its title. */
export interface EventTask {
	readonly id: TaskId;
	readonly title?: string;
}

/** The current DevHub version differs from the previous record, if any. */
export interface DevHubVersionChange {
	readonly from?: string;
	readonly to: string;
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
	 * The person answered an escalation: it is closed, and its task is
	 * 処理中 — the answer is work to carry out. Their words, at once.
	 */
	| {
			readonly type: "person.answered";
			readonly task: EventTask;
			readonly escalationId: EscalationId;
			readonly title: string;
			readonly agents: readonly EventAgent[];
			/** The contact agent's id (`escalation new --agent`): the answer is for it. */
			readonly contact?: string;
			/** What they wrote. */
			readonly answers: readonly PersonWords[];
			/**
			 * "Yes": the recommendation taken — `recommendation` is what to
			 * carry out.
			 */
			readonly accepted?: { readonly recommendation: string };
			/** The choice DevHub gave the CLI's permission prompt (`AnswerDelivery.passed`). */
			readonly passed?: string;
			/**
			 * The other open escalations the answer may settle, for the leader turn
			 * to answer or withdraw only where the person's words clearly
			 * settle them: those a `quick_text` pass picked as related, or
			 * every open one without it (`Answers.give`).
			 */
			readonly others?: readonly OtherEscalation[];
			/**
			 * There are too many to list: the related ones are being picked
			 * and follow in a message of their own (`relatedMessage`).
			 */
			readonly othersFollow?: true;
	  }
	/**
	 * The person reordered tasks in the graph (dragged a node, or
	 * Alt+Up/Down): the net pairs that changed order, debounced
	 * (`TaskPlan.moveTaskFromGraph`). At once.
	 */
	| PriorityChange
	/**
	 * The person handed an agent over to the orchestrator from DevHub's
	 * window (the row menu's Manage with Orchestrator, `Cmd+Q Shift+M`):
	 * the orchestrator adopts it — binds it to a task, or makes one — and
	 * decides its next step. Its own message, at once (`personMessages`).
	 */
	| AgentHandover
	/**
	 * A state (`STATE_KINDS`): a condition that holds about a subject, said
	 * while its rows of the ledger are due (`StateEvent.conditions`).
	 */
	| StateEvent
	/**
	 * The plan review (`planReview.ts`), every 30m
	 * (`PLAN_REVIEW_EVERY_MS`) while a task is open: re-check the order and the
	 * deadlines — every deadline at risk is in it — restructure, re-check
	 * the priorities (`task priority`), and say what changed (or "no change" and why).
	 */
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
			/**
			 * Every open gate: its id, how long it has stood, and what it waits
			 * on, by whom, before what — each to be asked whether it is still
			 * the right wait, so none is left out.
			 */
			readonly gates?: readonly {
				readonly id: GateId;
				readonly age: string;
				readonly words: string;
			}[];
			/**
			 * The inversions of the plan order (at most six): a task that
			 * cannot move now (待機, 回答待ち, behind an overdue gate) ranked
			 * above one that can, in words (`%9 (待機: gate=3) が %12 (放置) より上`).
			 */
			readonly inversions?: readonly string[];
	  }
	| {
			readonly type: "timer.elapsed";
			readonly name: string;
			readonly interval: string;
			/**
			 * One of the person's `[[orchestrator.timers]]`, always: the
			 * orchestrator sets none (`orchestrator timer set` is gone). Sent
			 * on time (`onTime`).
			 */
			readonly source?: "settings";
	  }
	/**
	 * The person's request, from the Orchestrator screen's +: a task made
	 * with their words, not placed in the plan yet — the orchestrator places
	 * it — which go at once as their own message (`isPersonInput`).
	 */
	| {
			readonly type: "person.new_request";
			readonly task: EventTask;
			readonly text: string;
	  }
	/**
	 * The master's instruction about a task with no member, from the task's
	 * popover: the leader, who owns the task, receives it
	 * (`MemberWords.wordsRecipient`) — at once as their own message
	 * (`isPersonInput`), with their pictures' kept paths.
	 */
	| {
			readonly type: "person.instructed";
			readonly task: EventTask;
			readonly text: string;
			/** When they gave it: which of the task's words it is (`saysWords`). */
			readonly at: number;
			readonly pictures?: readonly string[];
	  }
	/**
	 * The loop's notices to the leader about a task (`docs/orchestrator.md`,
	 * "Notices to the leader"): `start_member` (no member: start one or end
	 * the need), `no_progress`, `card_held`, … Given while their condition
	 * holds, once and once more as the retry, never while a leader turn
	 * about the task is outstanding. Its text says each.
	 */
	| {
			readonly type: "task.notice";
			readonly task: EventTask;
			readonly text: string;
			/**
			 * The notices its text gives, by kind and marks: it needs attention
			 * only while every one of them still stands (`eventStands`).
			 */
			readonly conditions: readonly Finding[];
			/** It says the task has left the plan: true of a task no longer there. */
			readonly left?: true;
	  }
	/**
	 * A member's escalation for the leader's screening turn
	 * (`devhub.screening`): about its task, so the turn is that
	 * task's leader work like any other, and naming the escalation it judges.
	 */
	| ScreeningEvent
	/**
	 * A member's question for a leader turn of its own
	 * (`devhub.member_question`): about its task, so the turn is that
	 * task's leader work like any other.
	 */
	| QuestionEvent
	| GateOverdueEvent
	| DevhubLine
	| ScriptLine;

/** A line of the open family (`orchestrator emit`, `customTypeProblem`). */
export interface ScriptLine {
	readonly type: `custom.${string}`;
	readonly text: string;
	/** The rows of the ledger it says, if a rule of DevHub's says it. */
	readonly conditions?: readonly Finding[];
}

/** Every type but the open family's. */
export type EventType = Exclude<OrchestratorEvent["type"], ScriptLine["type"]>;

/**
 * The types, each with what it is of the person's: `act`, what they did,
 * sent at once as a message of its own; `words`, that message is their own
 * words. The one list: whatever asks of a type derives from it.
 */
const EVENT_KINDS = {
	"devhub.init": {},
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
	"devhub.screening": {},
	"devhub.member_question": {},
	"devhub.gate_overdue": {},
	"devhub.untracked_issues": {},
	"devhub.dependency_sync": {},
	"devhub.gate_removed": {},
	"devhub.workflow_reset": {},
	"devhub.links_changed": {},
} as const satisfies Record<
	EventType,
	{ readonly act?: true; readonly words?: true }
>;

export const EVENT_TYPES = Object.keys(EVENT_KINDS) as EventType[];

/** What the table says of `event`; a script's line is nothing of the person's. */
function kindOf(event: OrchestratorEvent): {
	readonly act?: true;
	readonly words?: true;
} {
	return isScriptLine(event) ? {} : EVENT_KINDS[event.type];
}

function isScriptLine(event: OrchestratorEvent): event is ScriptLine {
	return event.type.startsWith("custom.");
}

/**
 * DevHub's own lines to the leader, besides screening and a member's
 * question: each a rule's turn (`OrchestratorService`), read whole, never
 * cut to an excerpt — they carry instructions and lists
 * (`devhub.untracked_issues` names every Issue; cut, it named 1 of 6, and
 * the rest were never said again) — and never filtered by
 * `[orchestrator] events` (`eventAllowed`). A script's line is
 * `custom.*`; `orchestrator emit` cannot send one of these.
 */
export interface DevhubLine {
	readonly type:
		| "devhub.untracked_issues"
		| "devhub.dependency_sync"
		| "devhub.gate_removed"
		| "devhub.workflow_reset"
		| "devhub.links_changed";
	readonly text: string;
	/** The rows of the ledger it says. */
	readonly conditions?: readonly Finding[];
}

/**
 * A gate past its expected time (`gate_overdue`): a turn of its own, one
 * per gate, whatever tasks it holds — about the gate (`gate N`), its row's
 * marks the time it was expected by, so a new `--expect` says it again.
 */
export interface GateOverdueEvent {
	readonly type: "devhub.gate_overdue";
	readonly gate: GateId;
	readonly text: string;
	/** Its row of the ledger (`gate_overdue`). */
	readonly conditions: readonly Finding[];
}

/** The line a member's question goes to its leader by (`QUESTION_EVENT`). */
export interface QuestionEvent {
	readonly type: typeof QUESTION_EVENT;
	readonly task: EventTask;
	readonly text: string;
	/** Its row of the ledger (`question`). */
	readonly conditions: readonly Finding[];
}

/** The line a member's escalation is screened through (`SCREENING_EVENT`). */
export interface ScreeningEvent {
	readonly type: typeof SCREENING_KIND;
	readonly task: EventTask;
	readonly escalationId: EscalationId;
	readonly text: string;
	/** Its row of the ledger (`screening`). */
	readonly conditions: readonly Finding[];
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
	/** Its Workspace as `ws=` names it (`workspaceToken`). */
	readonly ws: string;
	/** Its Workspace's branch, when it is a repository. */
	readonly branch?: string;
	/** working, background, waiting, idle, error, unknown, stopping. */
	readonly status: string;
	/** The open task it is bound to, when it is. */
	readonly task?: EventTask;
	/** The person's last message to it (`excerpt`), when it has one. */
	readonly request?: string;
}

/** Each pair changed order in the graph, with the higher priority first. */
export type PriorityChange = {
	readonly type: "person.changed_priority";
	readonly pairs: readonly (readonly [higher: TaskId, lower: TaskId])[];
};

/** The person handed an agent over. */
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

export type StateType = keyof typeof STATE_KINDS;

/**
 * What needs the leader's action now: a subject, and the state it is in
 * (`type`). The one record of it: read off the invariant (`readInvariant`),
 * said to the leader as this event, and on the board (`NeedsActionWire`).
 */
export type StateEvent = {
	readonly ws?: string;
	/** What it is about and what to do, as its line says it: whole, on its own. */
	readonly text: string;
	/**
	 * The rows of the ledger it says (the one `agent_untasked`, or a
	 * `gate_check` per gate due, each a line under it: one look answers
	 * many): it needs attention while every one of them stands.
	 */
	readonly conditions: readonly Finding[];
	/** Since when, when the reading knows (the gates'); else its rows of the ledger say. */
	readonly since?: number;
} & (
	| { readonly type: "agent.untasked"; readonly agent: EventAgent }
	| { readonly type: "gate.check" }
);

/** The gates a `gate.check` asks about: what its rows are about. */
export function gatesAsked(event: StateEvent): readonly GateId[] {
	return event.conditions.flatMap((one) => {
		const subject = parseSubject(one.subject);
		return subject?.kind === "gate" ? [subject.id] : [];
	});
}

export function isStateEvent(event: OrchestratorEvent): event is StateEvent {
	return event.type in STATE_KINDS;
}

/** `custom.NAME`: what `orchestrator emit --type` takes. */
export function customTypeProblem(type: string): boolean {
	return !/^custom\.[a-z0-9][a-z0-9_-]{0,39}$/u.test(type);
}

/**
 * An event that carries the person's own words, or their own act: a
 * message of its own, at once.
 */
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

/**
 * The person's own words (sent as they typed them), or their own act — an
 * agent handed over: sent at once, as a message of its own.
 */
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

/** Whether `event` is a screening line (`ScreeningEvent`). */
export function isScreening(event: OrchestratorEvent): event is ScreeningEvent {
	return event.type === SCREENING_EVENT && "escalationId" in event;
}

/** The line a member's question goes to its leader by (`QuestionEvent`). */
export const QUESTION_EVENT = "devhub.member_question";

/** Whether `event` is a member's question to its leader (`QuestionEvent`). */
export function isQuestion(event: OrchestratorEvent): event is QuestionEvent {
	return event.type === QUESTION_EVENT && "task" in event;
}

/** The escalation a screening line is about. */
export function screeningIdOf(
	event: OrchestratorEvent,
): EscalationId | undefined {
	return isScreening(event) ? event.escalationId : undefined;
}

/**
 * Whether `event`'s messages (`personDeliveries`) are the person's own words
 * — an answer, an instruction, a request — rather than DevHub's account of
 * an act of theirs (a priority moved, an agent handed over): written to the
 * main leader as `person-words`, which its pane labels as the master's.
 */
export function carriesPersonWords(event: OrchestratorEvent): boolean {
	return kindOf(event).words === true;
}

/** Every picture the person gave with these events, in order: one delivery's. */
export function eventPictures(events: readonly OrchestratorEvent[]): string[] {
	return events.flatMap((event) =>
		event.type === "person.answered"
			? event.answers.flatMap((piece) => piece.pictures ?? [])
			: event.type === "person.instructed"
				? (event.pictures ?? [])
				: [],
	);
}

const lineSubject = ({ type, text }: DevhubLine | ScriptLine) =>
	`${type} ${text}`;

// --- subjects: one line per thing that may need attention ------------------------

/**
 * What an event is about: the leader turns take one turn per subject at a time
 * (`forks.ts`).
 */
export function subjectOf(event: OrchestratorEvent): string {
	switch (event.type) {
		case "devhub.init":
			return "devhub.init";
		case "person.answered":
		case "person.new_request":
		case "person.instructed":
		case "task.notice":
			return taskSubject(event.task.id);
		case "person.manage_agent":
			return subjectKey({ kind: "agent", id: event.agent.id });
		case "person.changed_priority":
			return event.type;
		case "timer.review_plan":
			return "plan review";
		case "agent.untasked":
			return subjectKey({ kind: "agent", id: event.agent.id });
		// Every gate due is one line: a newer one replaces it whole.
		case "gate.check":
			return "plan gate checks";
		case "timer.elapsed":
			return `timer ${event.name}`;
		// A screening, a member's question: its task's, one leader turn at a time.
		case SCREENING_EVENT:
		case QUESTION_EVENT:
			return taskSubject(event.task.id);
		case "devhub.gate_overdue":
			return subjectKey({ kind: "gate", id: event.gate });
		case "devhub.untracked_issues":
		case "devhub.dependency_sync":
		case "devhub.gate_removed":
		case "devhub.workflow_reset":
		case "devhub.links_changed":
			// Each line its own.
			return lineSubject(event);
		default:
			return lineSubject(event satisfies ScriptLine);
	}
}

export { EVENT_JSON_PLACEHOLDER, EVENT_PLACEHOLDER };
