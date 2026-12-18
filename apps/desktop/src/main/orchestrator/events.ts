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
 * **States** (`STATE_TYPES`: `gate.check`, `agent.untasked`) are rows of
 * the ledger (`model/standing.ts`): the loop dispatches one as any event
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
 * Adding an event is a variant here, its line in `linePartsOf`, and a
 * `dispatch` where it happens. See `docs/orchestrator.md`, "What goes to the leader, and how".
 */

import { injected } from "../../model/injectedTexts.js";
import type { Condition } from "../../model/standing.js";
import type { EscalationAnswer } from "../../model/tasks.js";
import { withGrant } from "../../model/orchestratorPermissions.js";
import { subjectKey, taskSubject } from "../../model/subject.js";
import type { OrchestratorMode } from "./mode.js";
import {
	EVENT_JSON_PLACEHOLDER,
	EVENT_PLACEHOLDER,
	eventAllowed,
	renderEventPrompt,
	SCREENING_KIND,
} from "../../model/orchestratorSettings.js";

/** An agent, as an event names it: its id (to address it by) and its name. */
export interface EventAgent {
	readonly id: string;
	readonly name?: string;
}

/** An Issue or a pull request, as an event names it. */
export interface EventItem {
	/** `owner/name`. */
	readonly repo: string;
	readonly number: number;
	readonly title?: string;
	readonly url?: string;
}

/** What the person wrote, carried in the event itself. */
export interface PersonWords {
	readonly text: string;
	/** The quick reply it is, when the person picked one of the question's options. */
	readonly option?: string;
	/**
	 * The person's pictures with it: their copies' paths in the escalation's
	 * folder (`personPictures.ts`), sent as the message's image blocks.
	 */
	readonly pictures?: readonly string[];
}

/**
 * The person's answer in one line: the option they pressed and, when they
 * had written in the answer box too, what they wrote as its supplement —
 * neither dropped (「すすめてよい」 補足「…」). Words alone, or an option
 * pressed with nothing written, are as given.
 */
export function answerWords(piece: PersonWords): string {
	const text = piece.text.trim();
	if (piece.option === undefined || piece.option === text) return piece.text;
	return `「${piece.option}」 補足「${piece.text}」`;
}

/** An open escalation, as an answer's message lists it. */
export interface OtherEscalation {
	readonly id: number;
	/** Its task (`Escalation.taskId`). */
	readonly taskId: number;
	readonly title: string;
}

/**
 * The leader turn's event for an answer the task keeps (`answer`, its
 * facts): made here alone, when it is sent and when it is logged. The
 * task's title is its title now; its agents are those that run now
 * (`names`: id → name), the contact agent alone when it runs.
 */
export function answeredEvent(
	task: {
		readonly id: number;
		readonly title?: string;
		readonly agents: readonly { readonly agentId: string }[];
	},
	answer: EscalationAnswer,
	names: ReadonlyMap<string, string>,
): Extract<OrchestratorEvent, { type: "person.answered" }> {
	const contact = answer.contact;
	return {
		type: "person.answered",
		task: {
			id: task.id,
			...(task.title === undefined ? {} : { title: task.title }),
		},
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
		...(answer.premiseMoved === undefined || answer.premiseMoved.length === 0
			? {}
			: { premiseMoved: answer.premiseMoved }),
		...(answer.accepted === undefined ? {} : { accepted: answer.accepted }),
		...(answer.others === undefined ? {} : { others: answer.others }),
		...(answer.othersFollow === true ? { othersFollow: true as const } : {}),
	};
}

/** A task, as an event names it: its id (to address it by) and its title. */
export interface EventTask {
	readonly id: number;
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
			readonly escalationId: number;
			readonly title: string;
			readonly agents: readonly EventAgent[];
			/** The contact agent's id (`escalation new --agent`): the answer is for it. */
			readonly contact?: string;
			/** What they wrote. */
			readonly answers?: readonly PersonWords[];
			/**
			 * "Yes": the recommendation taken (an approval's premise unchanged) —
			 * `recommendation` is what to carry out.
			 */
			readonly accepted?: { readonly recommendation: string };
			/**
			 * Its premise had moved when the answer came (how): nothing was
			 * recorded; it is withdrawn.
			 */
			readonly premiseMoved?: readonly string[];
			/**
			 * The other open escalations the answer may settle, for the leader turn
			 * to answer or withdraw only where the person's words clearly
			 * settle them: those a `quick_text` pass picked as related, or
			 * every open one without it (`OrchestratorService.answer`).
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
	 * (`OrchestratorService.moveTaskFromGraph`). At once.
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
	 * A state (`STATE_TYPES`): a condition that holds about a subject, said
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
			 * The open gates (at most `REVIEW_GATES_MAX`): each one's id, how
			 * long it has stood, and what it waits on, by whom, before what —
			 * each to be asked whether it is still the right wait.
			 */
			readonly gates?: readonly {
				readonly id: number;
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
	 * (`OrchestratorService.#wordsRecipient`) — at once as their own message
	 * (`isPersonInput`), with their pictures' kept paths.
	 */
	| {
			readonly type: "person.instructed";
			readonly task: EventTask;
			readonly text: string;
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
			 * only while every one of them still stands (`relevant`).
			 */
			readonly conditions: readonly Condition[];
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
	| {
			readonly type: `custom.${string}`;
			readonly text: string;
			/** The rows of the ledger it says, if a rule of DevHub's says it. */
			readonly conditions?: readonly Condition[];
	  };

/**
 * DevHub's own lines to the leader, besides screening and a member's
 * question: each a rule's turn (`OrchestratorService`), read whole, never
 * cut to an excerpt — they carry instructions and lists
 * (`devhub.untracked_issues` names every Issue; cut, it named 1 of 6, and
 * the rest were never said again) — and never filtered by
 * `[orchestrator] events` (`eventAllowed`). A script's line is
 * `custom.*`; `orchestrator emit` cannot send one of these.
 */
export const DEVHUB_LINE_TYPES = [
	"devhub.untracked_issues",
	"devhub.dependency_sync",
	"devhub.gate_removed",
	"devhub.workflow_reset",
	"devhub.links_changed",
] as const;

export interface DevhubLine {
	readonly type: (typeof DEVHUB_LINE_TYPES)[number];
	readonly text: string;
	/** The rows of the ledger it says. */
	readonly conditions?: readonly Condition[];
}

/**
 * A gate past its expected time (`gate_overdue`): a turn of its own, one
 * per gate, whatever tasks it holds — about the gate (`gate N`), its row's
 * marks the time it was expected by, so a new `--expect` says it again.
 */
export interface GateOverdueEvent {
	readonly type: "devhub.gate_overdue";
	readonly gate: number;
	readonly text: string;
	/** Its row of the ledger (`gate_overdue`). */
	readonly conditions: readonly Condition[];
}

/** The line a member's question goes to its leader by (`QUESTION_EVENT`). */
export interface QuestionEvent {
	readonly type: typeof QUESTION_EVENT;
	readonly task: EventTask;
	readonly text: string;
	/** Its row of the ledger (`question`). */
	readonly conditions: readonly Condition[];
}

/** The line a member's escalation is screened through (`SCREENING_EVENT`). */
export interface ScreeningEvent {
	readonly type: typeof SCREENING_KIND;
	readonly task: EventTask;
	readonly escalationId: number;
	readonly text: string;
	/** Its row of the ledger (`screening`). */
	readonly conditions: readonly Condition[];
}

/**
 * The rows of the ledger a line says (`docs/orchestrator.md`, "The
 * ledger"): counted as said when the leader turn carrying it is over
 * (`ForkPorts.over`), never when it is handed over; none for a line no
 * rule of DevHub's says.
 */
export function conditionsOf(event: OrchestratorEvent): readonly Condition[] {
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
type PriorityChange = {
	readonly type: "person.changed_priority";
	readonly pairs: readonly (readonly [higher: number, lower: number])[];
};

function priorityChangeWords(event: PriorityChange): string {
	const changes = event.pairs
		.map(([higher, lower]) => `%${String(higher)} > %${String(lower)}`)
		.join("、");
	return `マスターがグラフでタスクの優先度を変更しました。変更後の前後関係: ${changes}（左が優先）。現在の全体順は devhub --tell task plan で確認できます。`;
}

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
export const STATE_TYPES = ["gate.check", "agent.untasked"] as const;

export type StateType = (typeof STATE_TYPES)[number];

/** A state, as its line says it. */
export interface StateEvent {
	readonly type: StateType;
	readonly subject:
		| { readonly kind: "issue" | "pr"; readonly item: EventItem }
		| { readonly kind: "agent"; readonly agent: EventAgent }
		| PlanSubject;
	readonly ws?: string;
	readonly breach: Breach;
	/**
	 * Lines under it, each whole: `gate.check`'s, one per gate — the one
	 * state about several subjects, since one look answers many.
	 */
	readonly lines?: readonly string[];
	/**
	 * The rows of the ledger it says (`agent_untasked`, a `gate_check` per
	 * gate): it needs attention while every one of them stands.
	 */
	readonly conditions: readonly Condition[];
}

export function isState(event: OrchestratorEvent): event is StateEvent {
	return (STATE_TYPES as readonly string[]).includes(event.type);
}

/** Why a subject holds a state. */
export type NeedsActionClause = "untasked" | "check_due";

/** The state a subject's clause is. */
export function stateTypeOf(
	_subject: StateEvent["subject"],
	breach: Breach,
): StateType {
	switch (breach.clause) {
		case "untasked":
			return "agent.untasked";
		case "check_due":
			return "gate.check";
	}
}

export interface Breach {
	readonly clause: NeedsActionClause;
	readonly workflow?: {
		readonly name: string;
		readonly instruction?: string | undefined;
	};
	/**
	 * What it is about and what to do, as its line says it — whole, on its
	 * own; not part of its marks (a detail moving is not said again).
	 */
	readonly detail?: string;
	/** What made it hold, told on the line that says it started. */
	readonly onset?: string;
}

/** A breach in a word, as the board and `status` show it: its clause (`untasked`). */
export function breachWords(breach: Breach): string {
	return breach.clause;
}

/** What a clause means, when its subject says no more. */
const CLAUSE_WORDS: Record<NeedsActionClause, string> = {
	untasked: "どのタスクにも紐づいていない",
	check_due: "満たされていますか？",
};

/**
 * A breach as its line says it: its onset first when it has one (what
 * made it hold), then its detail, else what its clause means.
 */
export function breachLine(breach: Breach): string {
	const words = breach.detail ?? CLAUSE_WORDS[breach.clause];
	return breach.onset === undefined ? words : `${breach.onset}。${words}`;
}

/** `%12「…」` or `gate=3`: a plan node as a line names it. */
function planNodeToken(subject: PlanSubject): string {
	const id = subject.node.slice(1);
	return subject.node.startsWith("t")
		? `%${id}${title(subject.title)}`
		: `gate=${id}${title(subject.title)}`;
}

/**
 * A node of the plan a state is about (`model/plan.ts`): a deadline at
 * risk, a stalled gate, the gates due, a withdrawn question's task, the
 * plan itself (`plan.review_due`). `key` keeps each its own line.
 */
export interface PlanSubject {
	readonly kind: "plan";
	/** `t12`, `g3`. */
	readonly node: string;
	readonly title?: string;
	readonly key: string;
}

/** Every type DevHub itself emits (`custom.*` is the open family). */
export const EVENT_TYPES = [
	"devhub.init",
	"person.answered",
	"person.new_request",
	"person.instructed",
	"person.changed_priority",
	"person.manage_agent",
	"timer.elapsed",
	"custom.*",
	"devhub.*",
	"timer.review_plan",
	"task.notice",
	...STATE_TYPES,
] as const;

/** `custom.NAME`: what `orchestrator emit --type` takes. */
export function customTypeProblem(type: string): boolean {
	return !/^custom\.[a-z0-9][a-z0-9_-]{0,39}$/u.test(type);
}

/**
 * An event that carries the person's own words, or their own act: a
 * message of its own, at once.
 */
export type PersonInputEvent =
	| Extract<
			OrchestratorEvent,
			{
				type: "person.answered" | "person.new_request" | "person.instructed";
			}
	  >
	| PriorityChange
	| AgentHandover;

/**
 * The person's own words (sent as they typed them), or their own act — an
 * agent handed over: sent at once, as a message of its own.
 */
export function isPersonInput(
	event: OrchestratorEvent,
): event is PersonInputEvent {
	return (
		event.type === "person.answered" ||
		event.type === "person.new_request" ||
		event.type === "person.instructed" ||
		event.type === "person.changed_priority" ||
		isHandover(event)
	);
}

// --- the line ----------------------------------------------------------------

/** The part of an id `--tell` takes as a unique prefix: a UUID's first block. */
export function shortId(id: string): string {
	const match = /^([0-9a-f]{8})-[0-9a-f-]+$/iu.exec(id);
	return match === null ? id : match[1]!;
}

/**
 * A Workspace as `ws=` names it: its name, which `--tell` takes, unless the
 * name has a space in it (then its id, which it takes too).
 */
export function workspaceToken(label: string, id: string): string {
	return /^\S+$/u.test(label) ? label : id;
}

/** One line, whitespace folded, at most `max` characters. */
export function excerpt(text: string | undefined, max = 120): string {
	const line = (text ?? "").replace(/\s+/gu, " ").trim();
	if (line.length <= max) return line;
	return `${line.slice(0, max - 1)}…`;
}

function agentToken(agent: EventAgent): string {
	const name = agent.name === undefined ? "" : ` (${excerpt(agent.name, 40)})`;
	return `agent=${shortId(agent.id)}${name}`;
}

/** `%12「…」`: a task as a line names it. */
export function taskToken(task: EventTask): string {
	return `%${String(task.id)}${title(task.title)}`;
}

function title(text: string | undefined): string {
	return text === undefined || text.length === 0
		? ""
		: `「${excerpt(text, 40)}」`;
}

/**
 * A time as a line says it, in this Mac's time zone: `19:20` within the next
 * day, `11-08 10:00` beyond (`joiner` between the two: `T` where a space would
 * split a `key=value`).
 */
export function clockAt(ms: number, now: number, joiner = " "): string {
	const at = new Date(ms);
	const two = (n: number) => String(n).padStart(2, "0");
	const clock = `${two(at.getHours())}:${two(at.getMinutes())}`;
	if (Math.abs(ms - now) < 20 * 3_600_000) return clock;
	return `${two(at.getMonth() + 1)}-${two(at.getDate())}${joiner}${clock}`;
}

/** `5-hour` → `5時間枠`, `7-day` → `7日枠`; another name as it is, `枠` after. */
export function windowWords(window: string): string {
	const match = /^(\d+)-(minute|hour|day)$/u.exec(window);
	if (match === null) return `${window} 枠`;
	const unit = { minute: "分", hour: "時間", day: "日" }[
		match[2] as "minute" | "hour" | "day"
	];
	return `${match[1]!}${unit}枠`;
}

/** `owner/repo#123`, as `issue=` says it. */
function issueRef(item: EventItem): string {
	return `${item.repo}#${String(item.number)}`;
}

/**
 * What `{EVENT}` holds for one event: one line — `[type]`, the ids the next
 * command takes and the facts as `key=value`, then `—` and a short summary
 * where there is one to say.
 */
export function eventLine(event: OrchestratorEvent, now: number): string {
	const parts = linePartsOf(event, now);
	return [
		`[${event.type}]`,
		...parts.head,
		...(parts.summary === undefined ? [] : [`— ${parts.summary}`]),
		...(parts.url === undefined ? [] : [parts.url]),
	]
		.filter((part) => part.length > 0)
		.join(" ")
		.concat(
			isState(event)
				? (event.lines ?? []).map((line) => `\n  ${line}`).join("")
				: "",
		);
}

function needsActionParts(event: StateEvent): LineParts {
	const subject = event.subject;
	const words = breachLine(event.breach);
	// Several gates: each is named on its own line below.
	if (event.type === "gate.check") return { head: [], summary: words };
	return {
		head: [
			subject.kind === "agent"
				? agentToken(subject.agent)
				: subject.kind === "plan"
					? planNodeToken(subject)
					: `${subject.kind}=${issueRef(subject.item)}`,
			...(event.ws === undefined ? [] : [`ws=${event.ws}`]),
		],
		summary: words,
	};
}

/**
 * A state's line without its `[type]`: the subject, its Workspace and what
 * it is — `%12「…」 ws=web — …`, `issue=acme/web#123 — …`.
 */
export function needsActionWords(event: StateEvent): string {
	const parts = needsActionParts(event);
	return [...parts.head, `— ${parts.summary ?? ""}`].join(" ");
}

interface LineParts {
	readonly head: readonly string[];
	readonly summary?: string;
	readonly url?: string;
}

/**
 * The gates a question took off its task, as its answer's or withdrawal's
 * line says them, with how to put each back if it is still wanted: they
 * are never put back by DevHub. Empty when it took none.
 */
/** A gate's targets' URLs, after its words: ` https://…`. */
/**
 * To the main leader: the fact that DevHub's version changed (or was not
 * recorded). What it does about it is the charter's ("DevHub の更新").
 */
function upgradedWords({ from, to }: DevHubVersionChange): string {
	return from === undefined
		? injected("version_unrecorded", { TO: to })
		: injected("upgraded", { FROM: from, TO: to });
}

function linePartsOf(event: OrchestratorEvent, _now: number): LineParts {
	switch (event.type) {
		case "devhub.init":
			return {
				head: [],
				summary: `devhub --tell board で現状を確認してください。${event.upgraded === undefined ? "" : `\n${upgradedWords(event.upgraded)}`}`,
			};
		case "person.answered":
			return {
				head: [
					taskToken(event.task),
					`!${String(event.escalationId)}${title(event.title)}`,
					...event.agents.map(agentToken),
				],
				summary: `マスターが答えました (答えは下)。${event.contact === undefined ? "タスクのエージェントに続きをさせてください (いなければ始める)" : event.agents.some((one) => one.id === event.contact) ? `agent send ${event.contact} --text "…" で伝えてください` : `連絡先のエージェント (${event.contact}) は止まっています: agent resume ${String(event.task.id)} で戻して伝えてください`}`,
			};
		case "gate.check":
		case "agent.untasked":
			return needsActionParts(event);
		case "timer.review_plan":
			return {
				head: [],
				summary: `計画を見直してください (開いているタスク ${String(event.open)} 件)。最後に「計画: …」と優先度順を書く。\n前回から: ${event.changed.join("、")}${reviewOrderWords(event.inversions ?? [])}${reviewGatesWords(event.gates ?? [])}`,
			};
		case "timer.elapsed":
			return {
				head: [event.name],
				summary: `タイマー「${event.name}」の時刻です。このタイマーで決めておいた仕事をしてください。`,
			};
		case "person.new_request":
		case "person.instructed":
			return {
				head: [taskToken(event.task)],
				summary: excerpt(event.text, 200),
			};
		// DevHub's notices to the leader end with the one line on 困りごと.
		case "task.notice":
			return {
				head: [taskToken(event.task)],
				summary: `${event.text}\n${injected("trouble_line", { WHAT: "通知" })}`,
			};
		case "devhub.gate_overdue":
			return {
				head: [`gate=${String(event.gate)}`],
				summary: `${event.text}\n${injected("trouble_line", { WHAT: "通知" })}`,
			};
		case "person.changed_priority":
			return { head: [], summary: priorityChangeWords(event) };
		case "person.manage_agent":
			return {
				head: [
					agentToken(event.agent),
					`ws=${event.ws}`,
					...(event.task === undefined ? [] : [taskToken(event.task)]),
				],
				summary: "マスターが管理下に移しました",
			};
		default:
			// DevHub's own lines are read whole (their instructions and
			// instructions are the point); a script's are cut.
			if (event.type.startsWith("devhub."))
				return { head: [], summary: event.text };
			return {
				head: [],
				summary: `スクリプトか別のツールが送った知らせ (${event.type}): ${excerpt(event.text, 200)}`,
			};
	}
}

/**
 * The other open escalations an answer's message lists, with the rule: act
 * on one it can decide (`escalation screen ID answer`), never an irreversible one, a review or a request for a secret. Absent
 * (not computed): the general instruction alone.
 */
/** In place of the list while the related ones are being picked. */
export const OTHERS_FOLLOW =
	"(関係しそうな開いているエスカレーションは、あればこのあと届く)";

/** The message the related ones follow an answer in. */
export function relatedMessage(
	escalationId: number,
	related: readonly OtherEscalation[],
): string {
	return `!${String(escalationId)} への回答の続き: ${othersWords(related)}`;
}

export function othersWords(
	others: readonly OtherEscalation[] | undefined,
): string {
	if (others === undefined || others.length === 0) return "";
	return `関係しそうな開いているエスカレーション: ${others.map((one) => `!${String(one.id)} %${String(one.taskId)}「${one.title}」`).join("、")}`;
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
export function screeningIdOf(event: OrchestratorEvent): number | undefined {
	return isScreening(event) ? event.escalationId : undefined;
}

/**
 * The message the person's words go as. An answer is only the escalation
 * and their text, exactly as typed and uncut, in 「」: `!12 「すすめてよい」`
 * — no task, no titles, no prose around it (the orchestrator reads the rest
 * with `escalation show`). A quick reply picked is its own text; only an
 * answer whose text is not the option picked names it first
 * (`!12 選択肢「すすめてよい」 補足「…」`). A direct message is `directMessage`.
 */
/**
 * What an answer is to, said with it: its question and that question's
 * task. A leader turn reading the answer has nothing else (an answered
 * escalation is closed: escalation show has it no more).
 */
export function answerAbout(
	task: EventTask,
	id: number,
	question: string | undefined,
): string {
	return `(%${String(task.id)} の質問 !${String(id)}${title(question)}への答え)`;
}

/**
 * One piece of the person's answer to escalation `id`, as they wrote it:
 * `!12 「…」`, the text exactly as typed and uncut; a quick reply picked
 * with other words names the option first (`!12 選択肢「すすめてよい」
 * 補足「…」`). The one form their answer is quoted in, to a leader turn
 * and to the main leader alike.
 */
export function answerQuote(id: number, piece: PersonWords): string {
	const words =
		piece.option === undefined || piece.option === piece.text.trim()
			? `「${piece.text}」`
			: `選択肢「${piece.option}」 補足「${piece.text}」`;
	return `!${String(id)} ${words}`;
}

/**
 * The one message the main leader is told the master's answer to
 * escalation `id` in (`OrchestratorService.#tellAnswered`,
 * statiolake/project-items#293): `about` — who acts on it and the
 * screener's summary of the escalation (`Escalation.summary`), or its
 * own title and body when there is none
 * (`answered_summary`, `answered_unsummarized`) — then, under its own
 * heading (`answered_words`), the master's words as they wrote them
 * (`answerQuote`), and last what the main leader does with them
 * (`answeredNext`). Joined here, not in a template, so no text set in
 * `[orchestrator.texts]` can leave the answer out.
 */
export function leaderCopyText(
	id: number,
	about: string,
	words: readonly PersonWords[],
): string {
	const quoted =
		words.length === 0
			? "(この記録に答えの言葉は残っていません)"
			: words.map((piece) => answerQuote(id, piece)).join("\n");
	return `${about}\n\n${injected("answered_words")}\n${quoted}\n\n${answeredNext(id)}`;
}

/**
 * What the main leader does once it has the master's answer to escalation
 * `id` (`answered_next`, statiolake/project-items#321): apply it to the
 * other open escalations it settles. What the leader is to learn from it is
 * the light step's to draw (`model/leaderMemory.ts`), not the leader's. The
 * end of the one message it gets the answer in, whichever it is: the copy
 * (`leaderCopyText`) or the delivery it carries itself.
 */
export function answeredNext(id: number): string {
	return injected("answered_next", { ID: String(id) });
}

export function personMessage(
	event: Extract<OrchestratorEvent, { type: "person.answered" }>,
	piece: PersonWords | undefined,
): string {
	{
		const id = String(event.escalationId);
		if (piece === undefined)
			return `!${id} にマスターが回答しました (escalation show ${id})`;
		const words = answerQuote(event.escalationId, piece);
		const pictures = picturesWords(piece.pictures);
		const accepted =
			event.accepted === undefined
				? ""
				: `\n推奨どおり: ${event.accepted.recommendation}`;
		const moved =
			event.premiseMoved === undefined || event.premiseMoved.length === 0
				? ""
				: `\n前提が変わっていた (${event.premiseMoved.join("; ")}): 何も実行していない。今の状態と照らして扱い、まだ要るなら推奨付きで聞き直す`;
		const others =
			event.othersFollow === true ? OTHERS_FOLLOW : othersWords(event.others);
		return `${words}${pictures}\n${answerAbout(event.task, event.escalationId, event.title)}${accepted}${moved}${others === "" ? "" : `\n${others}`}`;
	}
}

/**
 * The message an agent handed over (`person.manage_agent`) goes as: who and
 * where it is, its link, what it was doing, and what the orchestrator does
 * now.
 */
export function handoverMessage(event: AgentHandover): string {
	const agent = shortId(event.agent.id);
	const where = [
		...(event.agent.name === undefined ? [] : [excerpt(event.agent.name, 40)]),
		`ws=${event.ws}`,
		...(event.branch === undefined ? [] : [`branch=${event.branch}`]),
	].join(", ");
	const request =
		event.request === undefined || event.request.length === 0
			? ""
			: `最後の依頼:「${excerpt(event.request, 200)}」。`;
	const task =
		event.task === undefined ? "" : `${taskToken(event.task)} に紐づき済み。`;
	return [
		`マスターが agent=${agent} (${where}) をあなたの管理下に移しました。agent read ${agent} で確かめ、${event.task === undefined ? "" : "合わなければ別の"}タスクに task bind してください。devhub:agent/${event.agent.id}`,
		`状態: ${event.status}。${request}${task}`,
	].join("\n");
}

/** The messages one person event goes as: one per piece of their words. */
export function personMessages(event: PersonInputEvent): string[] {
	return personDeliveries(event).map((one) => one.text);
}

/** One message to an agent: its words, and the person's pictures with them. */
export interface WordsMessage {
	readonly text: string;
	/** The pictures' kept copies (`personPictures.ts`), sent as image blocks. */
	readonly pictures: readonly string[];
}

/**
 * Whether `event`'s messages (`personDeliveries`) are the person's own words
 * — an answer, an instruction, a request — rather than DevHub's account of
 * an act of theirs (a priority moved, an agent handed over): written to the
 * main leader as `person-words`, which its pane labels as the master's.
 */
export function carriesPersonWords(event: OrchestratorEvent): boolean {
	return (
		event.type === "person.answered" ||
		event.type === "person.instructed" ||
		event.type === "person.new_request"
	);
}

/** `personMessages`, each with the pictures the person gave with it. */
export function personDeliveries(event: PersonInputEvent): WordsMessage[] {
	if (event.type === "person.changed_priority")
		return [{ text: priorityChangeWords(event), pictures: [] }];
	if (isHandover(event))
		return [{ text: handoverMessage(event), pictures: [] }];
	if (event.type === "person.new_request")
		return [
			{
				text: `%${String(event.task.id)} マスターからの依頼 (タスクを作成済み):\n${event.text}`,
				pictures: [],
			},
		];
	if (event.type === "person.instructed")
		return [
			{
				text: `${injected("instruction_leader", { TASK: String(event.task.id), TITLE: event.task.title ?? "" })}${picturesWords(event.pictures)}\n${event.text}`,
				pictures: event.pictures ?? [],
			},
		];
	const pieces = event.answers ?? [];
	return pieces.length === 0
		? [{ text: personMessage(event, undefined), pictures: [] }]
		: pieces.map((piece) => ({
				text: personMessage(event, piece),
				pictures: piece.pictures ?? [],
			}));
}

/** Every picture the person gave with these events, in order: one delivery's. */
export function picturesOf(events: readonly OrchestratorEvent[]): string[] {
	return events.flatMap((event) =>
		event.type === "person.answered"
			? (event.answers ?? []).flatMap((piece) => piece.pictures ?? [])
			: event.type === "person.instructed"
				? (event.pictures ?? [])
				: [],
	);
}

/** What a message says of the pictures that go with it as image blocks. */
export function picturesWords(pictures: readonly string[] | undefined): string {
	const count = pictures?.length ?? 0;
	return count === 0
		? ""
		: ` (マスターの添付画像 ${String(count)} 枚: このメッセージに画像として添付)`;
}

// --- subjects: one line per thing that may need attention ------------------------

function prKey(pr: EventItem): string {
	return `${pr.repo}#${String(pr.number)}`;
}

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
		case "gate.check":
		case "agent.untasked":
			return event.subject.kind === "agent"
				? subjectKey({ kind: "agent", id: event.subject.agent.id })
				: event.subject.kind === "plan"
					? `plan ${event.subject.key}`
					: subjectKey({ kind: "item", key: prKey(event.subject.item) });
		case "timer.elapsed":
			return `timer ${event.name}`;
		// A screening, a member's question: its task's, one leader turn at a time.
		case SCREENING_EVENT:
		case QUESTION_EVENT:
			return taskSubject(event.task.id);
		case "devhub.gate_overdue":
			return subjectKey({ kind: "gate", id: event.gate });
		default:
			// DevHub's other lines and a script's: each line its own.
			return `${event.type} ${event.text}`;
	}
}

// --- the dispatcher ------------------------------------------------------------

/** What came of an event, as `orchestrator events` lists it. */
export type EventFate =
	| "delivered"
	| "filtered"
	/** No longer needed attention when its turn would have run (`reason`). */
	| "dropped-stale"
	| "dropped";

export interface EventLogEntry {
	readonly seq: number;
	readonly at: number;
	readonly event: OrchestratorEvent;
	fate: EventFate;
	/** When it went out (delivered), or was dropped. */
	settledAt?: number;
	/** Why it was dropped-stale, or dropped (`off`: the timers are off). */
	reason?: string;
}

/** How many events the log keeps. */
export const EVENT_LOG_SIZE = 200;

/**
 * Words taken into an agent (`deliver`): written into its conversation at
 * `written` (the receipt, `WriteReceipt`: its facts fold the words once
 * their `written` reaches it), or typed where nothing reads them back (a
 * terminal: no `written`).
 */
export interface Taken {
	readonly written?: number;
}

/**
 * A send to the router (`EventDelivery.deliver`): settled when its CLI took
 * the words (`Taken`) or never will (false); void when taken at once.
 */
export type RouterSend = Taken | Promise<Taken | false>;

export interface EventDelivery {
	/** The agent to tell, while one is assigned. */
	readonly orchestrator: () => string | undefined;
	/** `[orchestrator]` as DevHub runs on it now. */
	readonly settings: () => {
		readonly event_prompt: string;
		readonly init_prompt: string | undefined;
		readonly events: readonly string[];
		/** `[orchestrator] permissions`: the grant said in `devhub.init`. */
		readonly permissions?: readonly string[];
		/**
		 * `30m`, or `off` (absent: `off`): how long an action-required
		 * subject stands before its line is said again.
		 */
	};
	/**
	 * Hand one delivery — the message(s) for the orchestrator `agentId`, and
	 * the events they carry — to its turns (`forks.ts`): a fork of its
	 * session carries it, or the router itself.
	 */
	readonly forward: (
		agentId: string,
		texts: readonly string[],
		events: readonly OrchestratorEvent[],
	) => void;
	/**
	 * Whether an event is about a pinned task (`Task.pinned`): it goes as in
	 * full whatever the mode (`modeOf`). Absent: none is.
	 */
	readonly pinned?: (event: OrchestratorEvent) => boolean;
	/**
	 * The mode, read where it is kept (`OrchestratorModeControl`): the
	 * dispatcher keeps no copy. Absent: full (tests).
	 */
	readonly mode?: () => OrchestratorMode;
	/** The mode, or what the log holds, changed. */
	readonly changed?: () => void;
	readonly log?: (line: string) => void;
	readonly now?: () => number;
}

export class EventDispatcher {
	readonly #log: EventLogEntry[] = [];
	#seq = 0;

	constructor(private readonly delivery: EventDelivery) {}

	/** The mode as `OrchestratorModeControl` has it now. */
	get #mode(): OrchestratorMode {
		return this.delivery.mode?.() ?? "full";
	}

	#now(): number {
		return (this.delivery.now ?? Date.now)();
	}

	/** Off: nothing goes but the person's acts and a pinned task's lines. */
	get paused(): boolean {
		return this.#mode === "off";
	}

	get mode(): OrchestratorMode {
		return this.#mode;
	}

	/**
	 * The mode `event` goes in: a pinned task's goes as in full whatever the
	 * mode is (`docs/orchestrator.md`, "Pinned tasks"); the rest in the mode.
	 */
	#modeOf(event: OrchestratorEvent): OrchestratorMode {
		return this.delivery.pinned?.(event) === true ? "full" : this.#mode;
	}

	/** The last `last` events, oldest first, whatever came of them. */
	recent(last: number): readonly EventLogEntry[] {
		return this.#log.slice(Math.max(0, this.#log.length - last));
	}

	/** What `{EVENT}` would hold for `event` now. */
	line(event: OrchestratorEvent): string {
		return eventLine(event, this.#now());
	}

	/**
	 * Whether a dispatch of `event` now would go: someone to tell it to,
	 * the person's `[orchestrator] events` patterns let it through, and the
	 * mode is not off for it (the person's acts go in every mode). Read
	 * only. A rule of DevHub's that says a row of the ledger asks first, so
	 * a line it cannot say is not dispatched (and logged as dropped) again
	 * on every pass; the row stays due, and is said once it can be.
	 */
	takes(event: OrchestratorEvent): boolean {
		return (
			this.delivery.orchestrator() !== undefined &&
			eventAllowed(event.type, this.delivery.settings().events) &&
			(isPersonInput(event) || this.#modeOf(event) !== "off")
		);
	}

	/** `event` logged as `fate`: what came of it, decided before it is. */
	#entry(event: OrchestratorEvent, fate: EventFate): EventLogEntry {
		const entry: EventLogEntry = {
			seq: ++this.#seq,
			at: this.#now(),
			event,
			fate,
		};
		this.#log.push(entry);
		if (this.#log.length > EVENT_LOG_SIZE)
			this.#log.splice(0, this.#log.length - EVENT_LOG_SIZE);
		return entry;
	}

	/** `event` sent now, or not at all: nothing here waits. */
	dispatch(event: OrchestratorEvent): EventLogEntry {
		const orchestrator = this.delivery.orchestrator();
		if (orchestrator === undefined) {
			this.delivery.log?.(
				`[devhub] orchestrator event ${event.type} dropped: no orchestrator is assigned`,
			);
			return this.#entry(event, "dropped");
		}
		if (!eventAllowed(event.type, this.delivery.settings().events))
			return this.#entry(event, "filtered");
		const entry = this.#entry(event, "delivered");
		// What the person did: at once, in every mode.
		if (isPersonInput(event)) {
			this.#sendPerson(orchestrator, entry);
			this.delivery.changed?.();
			return entry;
		}
		// Off: nothing goes later. A row of the ledger stays due and is said
		// by the pass once the mode turns on; a timer is off with the mode.
		if (this.#modeOf(event) === "off") {
			entry.fate = "dropped";
			entry.reason = "off";
			entry.settledAt = entry.at;
			this.delivery.changed?.();
			return entry;
		}
		this.#send(orchestrator, entry);
		this.delivery.changed?.();
		return entry;
	}

	/**
	 * One line, now, as a delivery of its own, to the orchestrator's turns
	 * (`forward`: a fork knows nothing of the other lines, and the pool
	 * runs them at most `FORK_CAP` at once, one at a time per subject; the
	 * router carrying it, still as its own message).
	 */
	#send(agentId: string, entry: EventLogEntry): void {
		const event = entry.event;
		const text = eventsMessage([event], this.delivery.settings(), entry.at);
		entry.fate = "delivered";
		entry.settledAt = entry.at;
		this.delivery.forward(agentId, [text], [event]);
	}

	/** The person's words, now, as messages of their own. */
	#sendPerson(agentId: string, entry: EventLogEntry): void {
		const event = entry.event;
		if (!isPersonInput(event)) return;
		const texts = personDeliveries(event).map((one) => one.text);
		entry.fate = "delivered";
		entry.settledAt = this.#now();
		this.delivery.forward(agentId, texts, [event]);
	}

	/**
	 * The mode moved (`OrchestratorModeControl`). Nothing was held, so
	 * nothing is released: the pass the change runs says what is due.
	 */
	modeChanged(from: OrchestratorMode): void {
		if (from === this.#mode) return;
		this.delivery.changed?.();
	}

	/**
	 * A leader turn the loop asks for (`OrchestratorService.#pass`: the
	 * person's answer, screening, the start ask): sent now as a delivery of
	 * its own, whatever the mode and the `[orchestrator] events` patterns —
	 * the loop decided it, mode included. Logged as any event. Whether it
	 * went: with no orchestrator running it did not, and the loop asks
	 * again on its next pass.
	 */
	turn(event: OrchestratorEvent): boolean {
		const orchestrator = this.delivery.orchestrator();
		if (orchestrator === undefined) return false;
		const entry = this.#entry(event, "delivered");
		if (isPersonInput(event)) this.#sendPerson(orchestrator, entry);
		else this.#send(orchestrator, entry);
		this.delivery.changed?.();
		return true;
	}

	/**
	 * Lines a leader turn was to take, dropped (`ForkPool`): by the person
	 * (取り消し, `orchestrator forks drop`: `dropped`, reason `person`),
	 * stale before it started (`dropped-stale`), or let go with their
	 * orchestrator (`dropped`, said again to the next). Logged so.
	 */
	dropped(
		events: readonly OrchestratorEvent[],
		why: "person" | "stale" | "released",
	): void {
		const now = this.#now();
		for (const entry of this.#log)
			if (events.includes(entry.event)) {
				entry.fate = why === "stale" ? "dropped-stale" : "dropped";
				entry.reason =
					why === "person"
						? "person"
						: why === "stale"
							? "no longer needs attention"
							: "its orchestrator went: said again to the next";
				entry.settledAt = now;
			}
		this.delivery.changed?.();
	}
}

/** An event as `{EVENT_JSON}` and `orchestrator events --json` carry it. */
export function eventJson(event: OrchestratorEvent): Record<string, unknown> {
	return { ...event };
}

/** The two templates a line is sent through. */
export interface EventPrompts {
	readonly event_prompt: string;
	readonly init_prompt: string | undefined;
	/**
	 * `[orchestrator] permissions`: a message carrying `devhub.init` — the
	 * router's first message — says the person's grant after it
	 * (`orchestratorPermissions.ts`).
	 */
	readonly permissions?: readonly string[];
}

/** The template a batch of `events` goes through: `init_prompt` when it carries `devhub.init` (and one is set). */
export function templateFor(
	events: readonly OrchestratorEvent[],
	prompts: EventPrompts,
): string {
	return prompts.init_prompt !== undefined &&
		events.some((event) => event.type === "devhub.init")
		? prompts.init_prompt
		: prompts.event_prompt;
}

/**
 * The message a batch is sent as: `init_prompt` when it carries `devhub.init` (and
 * one is set), else `event_prompt`; `{EVENT}` the lines, one per subject,
 * `{EVENT_JSON}` — only when the template names it — the array. A template
 * that invokes a skill invokes it every time.
 */
export function eventsMessage(
	events: readonly OrchestratorEvent[],
	prompts: EventPrompts,
	now: number,
): string {
	const init = events.find((event) => event.type === "devhub.init");
	const upgrade = init?.upgraded;
	if (init?.prompt !== undefined)
		return withGrant(
			upgrade === undefined
				? init.prompt
				: `${init.prompt}\n\n${upgradedWords(upgrade)}`,
			prompts.permissions ?? [],
		);
	const template = templateFor(events, prompts);
	const text = events.map((event) => eventLine(event, now)).join("\n");
	const hasJson = template.includes(EVENT_JSON_PLACEHOLDER);
	const json = hasJson ? JSON.stringify(events.map(eventJson)) : undefined;
	let message = renderEventPrompt(template, text, json);
	// A JSON-only template omits the event line's instructions.
	if (upgrade !== undefined && hasJson && !template.includes(EVENT_PLACEHOLDER))
		message += `\n\n${upgradedWords(upgrade)}`;
	return init !== undefined
		? withGrant(message, prompts.permissions ?? [])
		: message;
}

export { EVENT_JSON_PLACEHOLDER, EVENT_PLACEHOLDER };

/** The plan review's order line: the inversions to reorder or explain. */
export function reviewOrderWords(inversions: readonly string[]): string {
	if (inversions.length === 0) return "";
	return ` / 順番: ${inversions.join(" / ")}`;
}

/**
 * The plan review's open gates, and the question it asks of each: not
 * whether it is met, but whether it is still the right wait.
 */
export function reviewGatesWords(
	gates: readonly {
		readonly id: number;
		readonly age: string;
		readonly words: string;
	}[],
): string {
	if (gates.length === 0) return "";
	return ` / ゲート: ${gates.map((one) => `gate=${String(one.id)} (${one.age}前から; ${one.words})`).join(" / ")}`;
}
