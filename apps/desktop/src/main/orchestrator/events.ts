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
 * 2. sends **the person's words** (`escalation_answered`,
 *    `task.human_direct`, `request`: `isHumanInput`) at once, each as a message of
 *    its own whose text is what they typed, after the ids naming where it
 *    comes from (`humanMessage`: `esc=12 「…」`) — never inside an event line or the
 *    `event_prompt` template, so the orchestrator reads it as the person's
 *    own input. They are what the person did (`by_person`, `mode.ts`), and
 *    nothing holds them in any mode, off included. With no orchestrator
 *    running the answers wait for one, and so does an agent the person
 *    took back (`agent_unmanaged`); a request is kept by the task store
 *    (`#releaseRequests`); an agent handed over (`agent_managed`) is
 *    dropped — the next start's board says it (`no_task`);
 * 3. keeps the rest **pending** as action items, not a history: **one line
 *    per subject** (`subjectOf`: a task, an item, an agent, a timer,
 *    a usage window, a custom type and text). A newer statement about a
 *    pending subject replaces the older one (`merge`):
 *    a line says how the subject stands now, not what happened to it;
 * 3a. sends **the orchestrator's own wake-ups** (`onTime`: a `timer set`
 *    timer) at once, each its one line as a message of its
 *    own — not batched, not held by the interval or saving. Off turns them
 *    off: one that comes due while off is dropped (`offDrops`), not sent
 *    later;
 * 4. just before delivery, drops what no longer needs attention (`relevant`:
 *    a task no longer 待機, a usage window reset) as `dropped-stale`;
 * 5. delivers everything pending, and **the invariant's change edges**
 *    (below) as **one** delivery — one line per subject
 *    (`eventLine`) as `{EVENT}`, at most `MAX_DELIVERY_LINES` and a last
 *    line counting the rest, and as JSON for `{EVENT_JSON}` only when the
 *    template has it — at most once per `[orchestrator] delivery_interval`,
 *    once the orchestrator can take it: not paused, not in a foreground
 *    turn, nothing of ours still queued for it (`busy`). Background work of
 *    its own (shells, tasks, subagents) does not hold it. A delivery with
 *    nothing to carry is not sent.
 *
 * **Action required: said when it starts, and again while it stands**
 * (`STATE_TYPES`: `task.idle`, `gate.check`, …). None is
 * ever pending: what stands is read off the invariant at each delivery
 * (`standing`), and a subject's line goes when it **enters** the state (it
 * was not so at the last look), when its **reason changes** (`edgeKey`:
 * since when, and the clause — settling and coming back is a new edge),
 * and **again every `[orchestrator] state_resend`** (30m; a gate's check
 * every `GATE_CHECK_EVERY_MS`, on the clock's slots) for as long as it stands — each time the
 * same whole line: the situation, the commands that act on it, and what
 * settles it, assuming the orchestrator remembers nothing. It stops once
 * the subject no longer stands. Every subject that enters is said at least
 * once: one held by a turn, the interval, off or the line cap stays due
 * until it goes, and a subject held across several due re-sends goes once.
 *
 * **One event, one fork.** In full each line goes to a fork of its own
 * (`#send`, `forks.ts`): nothing it reads refers to another line, and none
 * assumes the router remembers an earlier one. Saving sends a delivery's
 * lines to one fork, to pay the fork's read of the router's context once.
 *
 * **The mode** (`mode.ts`): `full` is all of the above; `saving` makes the
 * interval `SAVING_INTERVAL_FACTOR` times as long — it coalesces bursts, and
 * holds nothing else. `off` is the pause below.
 *
 * **Paused** (`off`) holds everything but what the person did (above: as
 * in full) and a task that may no longer be needed (`task.obsolete`: at
 * once, alone, as an `onTime` line goes — `goesWhileOff`), and the sources
 * that cost something (GitHub) are suspended (`paused`) but for a read of
 * the items the open tasks link now and then (`OFF_LINKED_INTERVAL_MS`).
 * The timers are off too: a
 * `timer.elapsed` that comes while off is dropped
 * (`dropped`, reason `off`), never sent later. `resume` sends at once
 * everything held — pending and standing — as one
 * message, whatever the interval, the orchestrator's turn or the pickup
 * wait; the interval counts from there. The sources start again alongside:
 * what their catch-up finds goes with the next delivery.
 *
 * A template that invokes a skill (`/make-progress {EVENT}`) has the CLI
 * expand that skill's whole text into the conversation each time it is
 * sent: Claude Code writes a SKILL.md in full on every `/name`, Codex reads
 * the file again. In full, every delivery invokes it: a model given only a
 * pointer forgets the skill's instructions. In saving (and whatever goes
 * while off) the invocation goes once per context — the first delivery
 * after the orchestrator starts, after each compaction, and in another
 * session (`contextKey`, read through `context`) — and every other one
 * carries a one-line pointer in its place (`skillPointer`), with the lines
 * as before. Every delivery is tracked whatever the mode, so a switch to
 * saving mid-context points to the skill full already invoked. A delivery
 * carrying `init` always invokes it. Where the context cannot be read (a
 * terminal orchestrator), every delivery does. A fork's first message is
 * the same text (`forkMessage` puts DevHub's note after it), so it follows
 * the same rule; its context is the router's, which the fork resumes — a
 * fork's own invocation is not the router's, and is not recorded.
 *
 * What the next delivery would send is `preview()`: the same composition
 * (`composeDelivery`) a delivery makes, read off the same state, with
 * nothing marked, logged or changed — for the board's hover card.
 *
 * With no orchestrator assigned there is nobody to tell, and an
 * event is dropped (and kept in the log as dropped): the next start's `init`
 * sends it to the board anyway. The person's answers are not: they wait
 * until one runs (and a request is kept by `requests.ts` for the same).
 *
 * Every event, whatever came of it, is kept in a short log (`log`) for
 * `devhub --tell orchestrator events`.
 *
 * Adding an event is a variant here, its line in `linePartsOf`, and a
 * `dispatch` where it happens. See `docs/orchestrator.md`, "Events".
 */

import type { ReleasedGate } from "../../model/escalations.js";
import {
	SAVING_INTERVAL_FACTOR,
	goesWhileOff,
	onTime,
	type OrchestratorMode,
} from "./mode.js";
import {
	EVENT_JSON_PLACEHOLDER,
	EVENT_PLACEHOLDER,
	eventAllowed,
	parseInterval,
	renderEventPrompt,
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
export interface HumanWords {
	readonly text: string;
	/** The quick reply it is, when the person picked one of the question's options. */
	readonly option?: string;
}

/** A task, as an event names it: its id (to address it by) and its title. */
export interface EventTask {
	readonly id: number;
	readonly title?: string;
}

export type OrchestratorEvent =
	/** The orchestrator has just been started (or restarted). */
	| { readonly type: "init" }
	/**
	 * The person answered an escalation: it is closed, and its task is
	 * 処理中 — the answer is work to carry out. Their words, at once.
	 */
	| {
			readonly type: "escalation_answered";
			readonly task: EventTask;
			readonly escalationId: number;
			readonly title: string;
			readonly agents: readonly EventAgent[];
			/** The contact agent's id (`escalation new --agent`): the answer is for it. */
			readonly contact?: string;
			/** What they wrote. */
			readonly answers?: readonly HumanWords[];
			/**
			 * "Yes": the recommendation taken, its premise found unchanged —
			 * `recommendation` is what to carry out, `executed` what DevHub
			 * carried out of it itself.
			 */
			readonly accepted?: {
				readonly recommendation: string;
				readonly executed?: string;
			};
			/**
			 * The answer came in the race: its premise had moved before DevHub
			 * withdrew it (how). Nothing was carried out; it is withdrawn.
			 */
			readonly premiseMoved?: readonly string[];
			/** The gates the question took off its task when shown (`releaseGates`). */
			readonly gatesReleased?: readonly ReleasedGate[];
	  }
	/**
	 * The person talked directly, from its own composer, to an agent the
	 * orchestrator is responsible for — a managed one, or one bound to an
	 * open task — and it took that up (went working). A burst to the same
	 * agent is one event (`DIRECT_QUIET_MS`), its messages in order. The
	 * person's decision. DevHub has closed the task's open questions with it
	 * (`closed`: taken as stale, answered with the person's words), and the
	 * orchestrator tidies the rest of its bookkeeping (`directTidyLines`).
	 */
	| HumanDirectEvent
	/**
	 * The person handed an agent over to the orchestrator from DevHub's
	 * window (the row menu's Manage with Orchestrator, `Cmd+Q Shift+M`):
	 * the orchestrator adopts it — binds it to a task, or makes one — and
	 * decides its next step. Its own message, at once (`humanMessages`).
	 */
	| AgentHandover<"agent_managed">
	/**
	 * The person took an agent back from the orchestrator (Stop Managing):
	 * it is theirs again — not to be sent to or resumed, its task binding
	 * undone. Its own message, at once; while off, or with no orchestrator,
	 * it waits for one.
	 */
	| AgentHandover<"agent_unmanaged">
	/**
	 * A state (`STATE_TYPES`): a condition that holds about a subject, said
	 * when it starts holding (or its reason changes) and again every
	 * `[orchestrator] state_resend` while it holds, each time whole.
	 */
	| StateEvent
	/**
	 * DevHub withdrew a question before the person answered it: its premise
	 * moved (`withdrawMoved`). Said once; the task, open with nobody moving
	 * it, is `task.idle` from then on.
	 */
	| {
			readonly type: "escalation.withdrawn";
			readonly task: EventTask;
			readonly escalationId: number;
			readonly title: string;
			readonly reasons: readonly string[];
			/** The gates the question took off its task when shown: not put back. */
			readonly gatesReleased?: readonly ReleasedGate[];
	  }
	/**
	 * The plan review (`planReview.ts`), every `[orchestrator]
	 * state_resend` (30m) while a task is open: re-check the order and the
	 * deadlines — every deadline at risk is in it — restructure, re-sort
	 * the run queue, and say what changed (or "no change" and why).
	 */
	| {
			readonly type: "plan.review";
			/** How many tasks are open. */
			readonly open: number;
			/**
			 * Why it is due now: what moved since the last review, a few words
			 * each. The plan itself is not carried — the fork reads it
			 * (`task plan`), so nothing goes stale while the line waits.
			 */
			readonly changed: readonly string[];
	  }
	| {
			readonly type: "timer.elapsed";
			readonly name: string;
			readonly interval: string;
			/**
			 * `session`: the orchestrator set it (`orchestrator timer set`).
			 * `settings` (or absent): one of the person's
			 * `[[orchestrator.timers]]`. Either is sent on time (`onTime`).
			 */
			readonly source?: "settings" | "session";
	  }
	/**
	 * The person's request, from the Orchestrator screen's +: a task made
	 * with their words, not placed in the plan yet — the orchestrator places
	 * it — which go at once as their own message (`isHumanInput`).
	 */
	| {
			readonly type: "request";
			readonly task: EventTask;
			readonly text: string;
	  }
	| { readonly type: `custom.${string}`; readonly text: string };

export type OrchestratorEventType = OrchestratorEvent["type"];

/**
 * An agent the person handed to the orchestrator or took back
 * (`agent_managed`, `agent_unmanaged`): who it is and where, and what it was
 * doing — enough to adopt it, or let go of it, without a call first.
 */
export interface AgentHandover<T extends "agent_managed" | "agent_unmanaged"> {
	readonly type: T;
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

/** `agent_managed` or `agent_unmanaged`. */
export type AgentHandoverEvent =
	| AgentHandover<"agent_managed">
	| AgentHandover<"agent_unmanaged">;

/** The person handed an agent over, or took it back. */
export function isHandover(
	event: OrchestratorEvent,
): event is AgentHandoverEvent {
	return event.type === "agent_managed" || event.type === "agent_unmanaged";
}

/** Why a task may no longer be needed (`staleness.ts`'s reasons). */
export interface ObsoleteReason {
	readonly kind: "pr_merged" | "pr_closed" | "issue_closed";
	/** `acme/app#9`. */
	readonly ref: string;
}

/** An escalation, as an event names it. */
export interface EventEscalation {
	readonly id: number;
	readonly title: string;
}

/** `task.human_direct`: see `OrchestratorEvent`. */
export interface HumanDirectEvent {
	readonly type: "task.human_direct";
	/** The open task the agent is bound to; absent: it is on none (managed). */
	readonly task?: EventTask;
	readonly agent: EventAgent;
	/** `agent read --since`: the first of the person's messages. */
	readonly since?: string;
	/** What they said, in order; absent when it could not be read. */
	readonly messages?: readonly HumanWords[];
	/**
	 * The task's questions DevHub closed with it: the person talked past
	 * them, so they are taken as stale (`resolveEscalation`, answered with
	 * the person's words, never withdrawn).
	 */
	readonly closed?: readonly EventEscalation[];
	/** The task's other bound agents, which the instruction may conflict with. */
	readonly others?: readonly EventAgent[];
}

/**
 * What DevHub tells the orchestrator comes in three classes
 * (`docs/orchestrator.md`, "Events and states"):
 *
 * - **events (通知)** — said once: a discrete fact (the person's acts,
 *   `init`, a timer, `custom.*`, a question DevHub withdrew), or a
 *   condition whose standing is hard to read as a line of its own: the
 *   plan as a whole, in `plan.review`, the half-hourly re-plan, which
 *   carries every deadline at risk and the run queue to sort;
 * - **states (状態)** — a checkable condition with nothing more to say about
 *   how it began: said when it starts holding, and again every
 *   `[orchestrator] state_resend` (30m) while it holds, each time whole;
 * - **both (両方)** — a condition whose onset has a cause worth telling
 *   once (what freed the task, which pull request merged): said when it
 *   starts holding with that cause (`Breach.onset`), then re-sent as a
 *   plain state while it holds.
 *
 * A fork remembers nothing, so every line stands alone: what it is, why it
 * matters, the subject's facts, what to do (the CLI) and what settles it.
 * The states and the both, one concept each:
 *
 * - `task.idle` (both) — a task entered 放置 (`model/taskState.ts`):
 *   nothing works on it, nothing is queued or handled for it, it waits
 *   for nothing; its onset says whether it has no agent or its agents
 *   stopped, the slots, and what freed it;
 * - `gate.stalled` — an open gate work waits on, past its expected time;
 * - `gate.check` — the gates DevHub cannot check (`external:`) whose check
 *   is due, all in one line (one look answers many), each answered with
 *   `task gate pass` / `task gate wait --note`;
 * - `agent.untasked` — a managed agent bound to no open task;
 * - `item.unowned` — an Issue or pull request of the population that no
 *   open task links;
 * - `task.maybe_done` (both) — an open task whose linked Issues and pull
 *   requests are all closed or merged; its onset says which closed.
 *
 * "An open task nobody is moving" is `task.idle`, one kind: a
 * task with an open question is the person's to move (回答待ち); one
 * whose question DevHub withdrew is 放置 again, after
 * `escalation.withdrawn` said why. No state is silenced: one that holds is
 * settled by what its line says (a task kept on after its pull request
 * merged gets an Issue for what remains; an item gets a task, and the run
 * queue's order decides when it runs).
 */
export const STATE_TYPES = [
	"task.idle",
	"gate.stalled",
	"gate.check",
	"agent.untasked",
	"item.unowned",
	"task.maybe_done",
] as const;

export type StateType = (typeof STATE_TYPES)[number];

/** The states whose onset is told as an event too (both). */
export const BOTH_TYPES: readonly StateType[] = [
	"task.idle",
	"task.maybe_done",
];

/** A state, as its line says it. */
export interface StateEvent {
	readonly type: StateType;
	readonly subject:
		| { readonly kind: "task"; readonly task: EventTask }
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
	 * How long it holds before it is said again; absent: `[orchestrator]
	 * state_resend` (`gate.check`: `GATE_CHECK_EVERY_MS`, one cadence).
	 */
	readonly resendMs?: number;
}

export function isState(event: OrchestratorEvent): event is StateEvent {
	return (STATE_TYPES as readonly string[]).includes(event.type);
}

/** Why a subject holds a state. */
export type NeedsActionClause =
	| "idle"
	| "unowned"
	| "stalled"
	| "untasked"
	| "check_due"
	| "maybe_done";

/** The state a subject's clause is. */
export function stateTypeOf(
	subject: StateEvent["subject"],
	breach: Breach,
): StateType {
	switch (breach.clause) {
		case "idle":
			return "task.idle";
		case "unowned":
			return "item.unowned";
		case "untasked":
			return "agent.untasked";
		case "stalled":
			return "gate.stalled";
		case "check_due":
			return "gate.check";
		case "maybe_done":
			return "task.maybe_done";
	}
}

export interface Breach {
	readonly clause: NeedsActionClause;
	/**
	 * What it is about and what to do, as its line says it — whole, on its
	 * own; not part of its edge (a detail moving is not said again).
	 */
	readonly detail?: string;
	/**
	 * A both-class state's onset (`BOTH_TYPES`): what made it hold, told on
	 * the line that says it started, left out of its re-sends.
	 */
	readonly onset?: string;
}

/** `unowned`, `stalled`, `behind`: a breach's clause. */
export function breachWords(breach: Breach): string {
	return breach.clause;
}

/** What a clause means, when its subject says no more. */
const CLAUSE_WORDS: Record<NeedsActionClause, string> = {
	idle: "誰も進めていない",
	unowned: "誰も扱っていない",
	stalled: "誰も進めていない",
	untasked: "どのタスクにも紐づいていない",
	check_due: "満たされていますか？",
	maybe_done: "もう終わっているかもしれない",
};

/**
 * A breach as its line says it: its onset first when it has one (what
 * made it hold), then its detail, else what its clause means.
 */
export function breachLine(breach: Breach): string {
	const words = breach.detail ?? CLAUSE_WORDS[breach.clause];
	return breach.onset === undefined ? words : `${breach.onset}。${words}`;
}

/** `task=12「…」` or `gate=3`: a plan node as a line names it. */
function planNodeToken(subject: PlanSubject): string {
	const id = subject.node.slice(1);
	return subject.node.startsWith("t")
		? `task=${id}${title(subject.title)}`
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
	"init",
	"escalation_answered",
	"task.human_direct",
	"request",
	"agent_managed",
	"agent_unmanaged",
	"timer.elapsed",
	"custom.*",
	"escalation.withdrawn",
	"plan.review",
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
export type HumanInputEvent =
	| Extract<
			OrchestratorEvent,
			{
				type: "escalation_answered" | "task.human_direct" | "request";
			}
	  >
	| AgentHandoverEvent;

/**
 * The person's own words (sent as they typed them), or their own act — an
 * agent handed over or taken back: sent at once, as a message of its own.
 */
export function isHumanInput(
	event: OrchestratorEvent,
): event is HumanInputEvent {
	return (
		event.type === "escalation_answered" ||
		event.type === "task.human_direct" ||
		event.type === "request" ||
		isHandover(event)
	);
}

/**
 * The person's answer to an escalation, or their words to an agent: what
 * waits for an orchestrator to start when there is none
 * (`waitsForOrchestrator`).
 */
export function isAnswer(event: OrchestratorEvent): boolean {
	return (
		event.type === "escalation_answered" || event.type === "task.human_direct"
	);
}

/**
 * What waits for an orchestrator to start when there is none: the person's
 * answers, and an agent taken back from it — which must reach it before it
 * resumes that agent. An agent handed over does not wait: the next start's
 * board says it (`no_task`).
 */
export function waitsForOrchestrator(event: OrchestratorEvent): boolean {
	return isAnswer(event) || event.type === "agent_unmanaged";
}

/**
 * Off turns the timers off: what is left of `event` while off, or undefined
 * when off drops it whole. A `timer.elapsed` (the settings' and `timer set`'s
 * alike) is dropped: the next firing is on its schedule. Everything else is
 * a state change, and waits as everything does while off (a time gate is
 * met when its time comes, whatever the mode: its task's `task.runnable`
 * waits).
 */
export function offDrops(
	event: OrchestratorEvent,
): OrchestratorEvent | undefined {
	return event.type === "timer.elapsed" ? undefined : event;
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

/** `task=12「…」`: a task as a line names it. */
export function taskToken(task: EventTask): string {
	return `task=${String(task.id)}${title(task.title)}`;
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
	// Several gates: each is named on its own line below.
	if (event.type === "gate.check")
		return { head: [], summary: breachLine(event.breach) };
	return {
		head: [
			subject.kind === "task"
				? taskToken(subject.task)
				: subject.kind === "agent"
					? agentToken(subject.agent)
					: subject.kind === "plan"
						? planNodeToken(subject)
						: `${subject.kind}=${issueRef(subject.item)}`,
			...(event.ws === undefined ? [] : [`ws=${event.ws}`]),
		],
		summary: breachLine(event.breach),
	};
}

/**
 * A state's line without its `[type]`: the subject, its Workspace and what
 * it is — `task=12「…」 ws=web — …`, `issue=acme/web#123 — …`.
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
function urlsWords(urls: readonly string[] | undefined): string {
	return urls === undefined || urls.length === 0 ? "" : ` ${urls.join(" ")}`;
}

export function releasedWords(
	taskId: number,
	gates: readonly ReleasedGate[] | undefined,
	why: "answered" | "withdrawn",
): string {
	if (gates === undefined || gates.length === 0) return "";
	const id = String(taskId);
	const each = gates
		.map((one) =>
			one.whole
				? `gate=${String(one.id)} ${one.words}${urlsWords(one.urls)} (計画から外した。戻すなら task gate new --before ${id} --until ${one.until} --by ${one.by})`
				: `gate=${String(one.id)} ${one.words}${urlsWords(one.urls)} (task=${id} の前から外した。戻すなら task after ${id} g${String(one.id)})`,
		)
		.join("、");
	return `この質問を出したときに task=${id} の前から外したゲート: ${each}。${why === "answered" ? "答えを踏まえてまだ要るゲートだけ付け直す" : "DevHub は戻していない: 今の状態でまだ要るゲートだけ付け直す"}。`;
}

function linePartsOf(event: OrchestratorEvent, _now: number): LineParts {
	switch (event.type) {
		case "init":
			return {
				head: [],
				summary:
					"オーケストレーターが起動しました。devhub --tell board で現状を確認",
			};
		case "escalation_answered":
			return {
				head: [
					taskToken(event.task),
					`esc=${String(event.escalationId)}${title(event.title)}`,
					...event.agents.map(agentToken),
				],
				summary: `人がこの質問に答えた (答えは下)。${event.contact === undefined ? "答えに沿って、タスクのエージェントに続きをさせる (agent send)。エージェントがいなければ始める (agent new --task)" : event.agents.some((one) => one.id === event.contact) ? `答えは連絡先のエージェント (${event.contact}) のためのもの: agent send ${event.contact} で伝え、続きをさせる` : `連絡先のエージェント (${event.contact}) は止まっている: agent resume ${String(event.task.id)} で戻し、答えを伝える`}。解決: 答えがエージェントに届き、タスクが進む`,
			};
		case "task.human_direct":
			return {
				head: [
					...(event.task === undefined ? [] : [taskToken(event.task)]),
					agentToken(event.agent),
					...(event.since === undefined ? [] : [`since=${event.since}`]),
				],
				summary: "人がエージェントと直接やりとりしました",
			};
		case "task.idle":
		case "gate.stalled":
		case "gate.check":
		case "agent.untasked":
		case "item.unowned":
		case "task.maybe_done":
			return needsActionParts(event);
		case "escalation.withdrawn": {
			const id = String(event.task.id);
			return {
				head: [
					taskToken(event.task),
					`esc=${String(event.escalationId)}${title(event.title)}`,
				],
				summary: `人に聞いていたこの質問を、人が答える前に DevHub が取り下げた: 前提が変わった (${event.reasons.join("; ")})。人はもうこの質問を見ないので、要る判断なら誰も決めないまま残る。今の状態 (task show ${id}) で、まだ人に決めてもらう必要があれば推奨付きで聞き直す (escalation new --task ${id} …)。要らなければタスクを進める (担当がいなければ task.idle としてまた届く)。${releasedWords(event.task.id, event.gatesReleased, "withdrawn")}`,
			};
		}
		case "plan.review":
			return {
				head: [],
				summary: `計画の見直しの時期 (開いているタスク ${String(event.open)} 件)。前回から: ${event.changed.join("、")}。エージェントは自分からは計画を組み直さないので、ここで確かめる。devhub --tell --json task plan で計画全体を読む (各タスクの rev、期限と危うさ、待ち行列と実行中 n/m、ゲートと確認、回答待ちの質問)。期限の危ないもの (behind / late / overdue) を手当てし (止まっている前段を進める・並行にする・分ける。無理なら推奨付きの質問で期限を相談)、待ち行列を先にやるべき順に並べ替え (task order T1 T2 …)、要れば組み替える (task after / task before / task deadline / task new / task done、ゲート)。書き換えには読んだときの rev を --rev で渡す (その間に動いていれば CLI が断るので、読み直してやり直す)。解決: 最後に「計画: <変えたこと>」か「計画: 変更なし — <短い理由>」と、待ち行列の順を書く`,
			};
		case "timer.elapsed":
			return {
				head: [event.name],
				summary: `タイマー「${event.name}」(${event.interval} ごと) の時刻になった。${event.source === "session" ? "あなたが orchestrator timer set で仕掛けたもの: 仕掛けたときに決めたことをする" : "人が settings に置いたもの: 人の make-progress スキルにあるその時刻の仕事をする"}。ほかに何も要らなければ何もしない`,
			};
		case "request":
			return {
				head: [taskToken(event.task)],
				summary: excerpt(event.text, 200),
			};
		case "agent_managed":
		case "agent_unmanaged":
			return {
				head: [
					agentToken(event.agent),
					`ws=${event.ws}`,
					...(event.task === undefined ? [] : [taskToken(event.task)]),
				],
				summary:
					event.type === "agent_managed"
						? "人が管理下に移しました"
						: "人が管理から外しました",
			};
		default:
			return {
				head: [],
				summary: `スクリプトか別のツールが送った知らせ (${event.type}): ${excerpt(event.text, 200)}`,
			};
	}
}

/**
 * The message the person's words go as. An answer is only the escalation
 * and their text, exactly as typed and uncut, in 「」: `esc=12 「承認する」`
 * — no task, no titles, no prose around it (the orchestrator reads the rest
 * with `escalation show`). A quick reply picked is its own text; only an
 * answer whose text is not the option picked names it first
 * (`esc=12 選択肢「承認する」 「…」`). A direct message is `directMessage`.
 */
export function humanMessage(
	event: Extract<
		OrchestratorEvent,
		{ type: "escalation_answered" | "task.human_direct" }
	>,
	piece: HumanWords | undefined,
): string {
	if (event.type === "escalation_answered") {
		const id = String(event.escalationId);
		if (piece === undefined)
			return `esc=${id} に人が回答しました (devhub --tell escalation show ${id} で読む)${event.gatesReleased === undefined || event.gatesReleased.length === 0 ? "" : `\n${releasedWords(event.task.id, event.gatesReleased, "answered")}`}`;
		const option =
			piece.option === undefined || piece.option === piece.text.trim()
				? ""
				: ` 選択肢「${piece.option}」`;
		const accepted =
			event.accepted === undefined
				? ""
				: `\n推奨どおりに進める (前提は変わっていない): ${event.accepted.recommendation}${event.accepted.executed === undefined ? "" : `\nDevHub が実行済み: ${event.accepted.executed}`}`;
		const moved =
			event.premiseMoved === undefined || event.premiseMoved.length === 0
				? ""
				: `\n前提が変わっていた (${event.premiseMoved.join("; ")}): 何も実行していない。人の答えは聞いたときの状態に対するもの。今の状態 (devhub --tell task show ${String(event.task.id)}) と照らして扱い、まだ要るなら推奨付きで聞き直す`;
		const released = releasedWords(
			event.task.id,
			event.gatesReleased,
			"answered",
		);
		return `esc=${id}${option} 「${piece.text}」${accepted}${moved}${released === "" ? "" : `\n${released}`}`;
	}
	return directMessage(event);
}

/**
 * The message a `task.human_direct` goes as: one line naming the task (if
 * any) and the agent by id, no titles, the person's words exactly as typed — several, in
 * the order sent, each under its number — and, after a blank line, what the
 * orchestrator tidies up (`directTidyLines`).
 */
export function directMessage(event: HumanDirectEvent): string {
	const agent = shortId(event.agent.id);
	// The ids only: the tidy-up below names the task's commands by id.
	const where =
		event.task === undefined
			? `agent=${agent}`
			: `task=${String(event.task.id)} agent=${agent}`;
	const messages = event.messages ?? [];
	const words =
		messages.length === 0
			? [
					`${where} に人が直接話しかけました (devhub --tell agent read ${agent}${event.since === undefined ? "" : ` --since ${event.since}`} で読む)`,
				]
			: messages.length === 1
				? [`${where} に人が直接送ったメッセージ:`, messages[0]!.text]
				: [
						`${where} に人が直接送ったメッセージ (${String(messages.length)} 通、送った順):`,
						...messages.flatMap((one, index) => [
							`[${String(index + 1)}]`,
							one.text,
						]),
					];
	return [...words, "", ...directTidyLines(event)].join("\n");
}

/**
 * What the orchestrator does with an instruction the person gave an agent
 * directly: it is the person's decision, the agent has it already, and the
 * bookkeeping around it — the open question, the task, the other agents —
 * is brought in line with it.
 */
export function directTidyLines(event: HumanDirectEvent): string[] {
	const agent = shortId(event.agent.id);
	const head = `整理してください (人の判断です。agent=${agent} には届いているので、同じ指示を送り直さない):`;
	if (event.task === undefined)
		return [
			head,
			`- このエージェントはどのタスクにも紐づいていません: devhub --tell agent read ${agent} で中身を確かめ、合う開いたタスクがあれば task bind <タスク> ${agent}、なければ task new --title … で作って (計画に置いて) task bind する`,
			"- 人の判断として記録する: そのタスクのメモの「決めたこと」(task edit --memo) に、ほかの仕事にも効くなら decisions.md にも",
			"- その指示がほかのタスクやエージェントの作業と食い違うなら、そちらを止めるか指示し直す",
		];
	const id = String(event.task.id);
	const closed = event.closed ?? [];
	const others = event.others ?? [];
	return [
		head,
		...(closed.length === 0
			? []
			: [
					`- ${closed.map((one) => `esc=${String(one.id)}`).join(", ")} は人の直接の会話で閉じた (古くなった前提。人の言葉が回答として残る)。まだ人に決めてもらうことがあれば、それだけで読める新しい escalation new --task ${id} で聞き直す`,
				]),
		`- 人の判断として記録する: task edit ${id} --memo の「決めたこと」に (エスカレーションへの回答と同じ扱い)、ほかの仕事にも効くなら decisions.md にも`,
		`- タスクを指示に合わせる: メモの次にすること、計画 (task after / task gate new / task deadline ${id})、方針が変わったなら題名 (task edit ${id} --title) とリンク`,
		others.length === 0
			? "- 同じタスクのほかのエージェントはいません"
			: `- 同じタスクのほかのエージェント (${others.map(agentToken).join(", ")}) の作業がこの指示と食い違うなら、止めるか指示し直す`,
	];
}

/**
 * The message an agent handed over (`agent_managed`) or taken back
 * (`agent_unmanaged`) goes as: who and where it is, its link, what it was
 * doing, and what the orchestrator does now.
 */
export function handoverMessage(event: AgentHandoverEvent): string {
	const agent = shortId(event.agent.id);
	const where = [
		...(event.agent.name === undefined ? [] : [excerpt(event.agent.name, 40)]),
		`ws=${event.ws}`,
		...(event.branch === undefined ? [] : [`branch=${event.branch}`]),
	].join(", ");
	const who = `エージェント agent=${agent} (${where})`;
	const link = `devhub:agent/${event.agent.id}`;
	const request =
		event.request === undefined || event.request.length === 0
			? "人からの依頼は読めません"
			: `人からの最後の依頼:「${excerpt(event.request, 200)}」`;
	const task =
		event.task === undefined
			? undefined
			: `${taskToken(event.task)} に紐づいています`;
	if (event.type === "agent_managed") {
		const adopt =
			event.task === undefined
				? `引き取ってください: 中身を devhub --tell agent read ${agent} で確かめ、合う開いたタスクがあれば devhub --tell task bind <タスク> ${agent}、なければ devhub --tell task new --title … で作って task bind ${agent} し、次の一手を決める。`
				: `引き取ってください: 中身を devhub --tell agent read ${agent} で確かめ、そのタスクのまま進めるか (合わなければ別のタスクに task bind し直す)、次の一手を決める。`;
		return [
			`人が${who} をあなたの管理下に移しました。${link}`,
			`状態: ${event.status}。${request}。${task ?? "どのタスクにも紐づいていません"}。`,
			adopt,
		].join("\n");
	}
	const release =
		event.task === undefined
			? "このエージェントにはもう送らず、再開もしないでください。追うのをやめるだけです。"
			: `このエージェントにはもう送らず、再開もしないでください。devhub --tell task unbind ${String(event.task.id)} ${agent} で外し、そのタスクは続けるか (別のエージェントで)、計画を変えるか、終わっていれば task done かを決める。`;
	return [
		`人が${who} をあなたの管理から外しました。人が自分で進めます。${link}`,
		`状態: ${event.status}。${task ?? "どのタスクにも紐づいていません"}。`,
		release,
	].join("\n");
}

/** The messages one human event goes as: one per piece of their words. */
export function humanMessages(event: HumanInputEvent): string[] {
	if (isHandover(event)) return [handoverMessage(event)];
	if (event.type === "request")
		return [
			`task=${String(event.task.id)} 人からの依頼 (この依頼からタスクを作りました。devhub --tell task edit ${String(event.task.id)} で題名を整え、task link / エージェントの割り当てで進めてください):\n${event.text}`,
		];
	// A burst of direct messages is one message: the words, then the tidy-up.
	if (event.type === "task.human_direct") return [directMessage(event)];
	const pieces = event.answers ?? [];
	return pieces.length === 0
		? [humanMessage(event, undefined)]
		: pieces.map((piece) => humanMessage(event, piece));
}

// --- subjects: one line per thing that may need attention ------------------------

function prKey(pr: EventItem): string {
	return `${pr.repo}#${String(pr.number)}`;
}

/**
 * What an event is about. While pending, a subject is **one line**: the
 * latest statement about it.
 */
export function subjectOf(event: OrchestratorEvent): string {
	switch (event.type) {
		case "init":
			return "init";
		case "task.human_direct":
			return event.task === undefined
				? `agent ${event.agent.id}`
				: `task ${String(event.task.id)}`;
		case "escalation_answered":
		case "request":
			return `task ${String(event.task.id)}`;
		case "agent_managed":
		case "agent_unmanaged":
			return `agent ${event.agent.id}`;
		case "escalation.withdrawn":
			return `withdrawn ${String(event.escalationId)}`;
		case "plan.review":
			return "plan review";
		case "task.idle":
		case "gate.stalled":
		case "gate.check":
		case "agent.untasked":
		case "item.unowned":
		case "task.maybe_done":
			return event.subject.kind === "task"
				? `task ${String(event.subject.task.id)}`
				: event.subject.kind === "agent"
					? `agent ${event.subject.agent.id}`
					: event.subject.kind === "plan"
						? `plan ${event.subject.key}`
						: `item ${prKey(event.subject.item)}`;
		case "timer.elapsed":
			return `timer ${event.name}`;
		default:
			return `${event.type} ${event.text}`;
	}
}

/**
 * `older` and `newer` (one subject) as the one statement they become. A
 * timer pending once stands; a 待機 task's two reasons add up; anything else
 * says how the subject stands now, and the latest does.
 */
export function merge(
	older: OrchestratorEvent,
	newer: OrchestratorEvent,
): OrchestratorEvent {
	if (older.type === "timer.elapsed" && newer.type === "timer.elapsed")
		return older;
	return newer;
}

// --- the dispatcher ------------------------------------------------------------

/** What came of an event, as `orchestrator events` lists it. */
export type EventFate =
	| "pending"
	| "delivered"
	| "filtered"
	/** Replaced by a later event about the same subject (`into`). */
	| "coalesced"
	/** No longer needed attention when it would have gone (`reason`). */
	| "dropped-stale"
	/** Beyond a delivery's cap: counted in its last line, not sent. */
	| "overflow"
	| "dropped";

export interface EventLogEntry {
	readonly seq: number;
	readonly at: number;
	readonly event: OrchestratorEvent;
	fate: EventFate;
	/** When it went out (delivered), or was folded into `into` (coalesced). */
	settledAt?: number;
	into?: number;
	/** Why it was dropped-stale, or dropped (`off`: the timers are off). */
	reason?: string;
}

/** How many events the log keeps. */
export const EVENT_LOG_SIZE = 200;
/** How long a batch waits for more before it goes out. */
export const BATCH_WINDOW_MS = 300;
/**
 * After a delivery, how long the next one waits for the orchestrator to be
 * seen taking the last one (busy, or the message out of the queue) before it
 * goes anyway.
 */
export const PICKUP_TIMEOUT_MS = 60_000;
/** How often a batch held by that wait looks again. */
const PICKUP_RETRY_MS = 2_000;
/** The most lines one delivery carries; the rest are counted on a last line. */
export const MAX_DELIVERY_LINES = 50;

export interface EventDelivery {
	/** The agent to tell, while one is assigned. */
	readonly orchestrator: () => string | undefined;
	/** `[orchestrator]` as DevHub runs on it now. */
	readonly settings: () => {
		readonly event_prompt: string;
		readonly init_prompt: string | undefined;
		readonly events: readonly string[];
		readonly delivery_interval: string;
		/**
		 * `30m`, or `off` (absent: `off`): how long an action-required
		 * subject stands before its line is said again.
		 */
	};
	/** Queue `text` for `agentId` as the person's message (held mid-turn). */
	readonly deliver: (agentId: string, text: string) => void;
	/**
	 * Offer one delivery — the message(s) `deliver` would queue for the
	 * orchestrator `agentId`, and the events they carry — to a fork of its
	 * session (`forks.ts`): true, a fork has it and nothing is queued for the
	 * orchestrator; false, or absent, it is delivered as before.
	 */
	/** Events the router itself was sent (not forked), as they went. */
	readonly routed?: (events: readonly OrchestratorEvent[]) => void;
	readonly forward?: (
		agentId: string,
		texts: readonly string[],
		events: readonly OrchestratorEvent[],
	) => boolean;
	/**
	 * Which context a message sent to `agentId` now lands in (`contextKey`):
	 * a skill the template invokes goes once per key. Undefined, or absent:
	 * unknown, and every batch invokes it.
	 */
	readonly context?: (agentId: string) => string | undefined;
	/**
	 * Whether `agentId` cannot take a batch now: in a foreground turn, or
	 * something of ours is still queued for it. Absent: it always can.
	 */
	readonly busy?: (agentId: string) => boolean;
	/**
	 * Whether a pending event still needs attention, read off live state just
	 * before it goes. False: it is dropped as `dropped-stale`. Absent:
	 * everything does.
	 */
	readonly relevant?: (event: OrchestratorEvent) => boolean;
	/**
	 * The pause moved: the sources that cost something follow it. A resume
	 * does not wait for them.
	 */
	readonly paused?: (paused: boolean) => void;
	/**
	 * A standing change line's edge as DevHub reads it — since when
	 * its subject has needed action, and its clause (`InvariantWatch.edge`):
	 * a line goes when this differs from what it was when the line last went.
	 * Undefined, or absent: the clause alone.
	 */
	readonly edgeKey?: (event: OrchestratorEvent) => string | undefined;
	/** The mode it starts in. Absent: `full` (tests); main starts `off`. */
	readonly mode?: OrchestratorMode;
	/**
	 * What stands now besides what is pending, read just before a delivery:
	 * the invariant's change lines (`InvariantWatch.due`). Only their
	 * edges go (see "edges" above).
	 */
	readonly standing?: () => readonly OrchestratorEvent[];
	/** These events have just gone out (queued for the orchestrator). */
	readonly delivered?: (events: readonly OrchestratorEvent[]) => void;
	/** The pause, or what is pending, changed. */
	readonly changed?: () => void;
	readonly log?: (line: string) => void;
	readonly now?: () => number;
	/** Absent: batches go out at once (tests). */
	readonly setTimer?: (ms: number, run: () => void) => { cancel(): void };
}

interface PendingLine {
	readonly subject: string;
	entry: EventLogEntry;
}

export class EventDispatcher {
	#mode: OrchestratorMode;
	/** Pending, one line per subject, in the order the subjects came up. */
	readonly #lines: PendingLine[] = [];
	/**
	 * The person's words that wait: a request while off, an answer until an
	 * orchestrator runs.
	 */
	readonly #human: EventLogEntry[] = [];
	readonly #log: EventLogEntry[] = [];
	#seq = 0;
	#timer: { cancel(): void } | undefined;
	/** The last delivery, until the orchestrator is seen to have taken it. */
	#awaiting: { readonly at: number; sawBusy: boolean } | undefined;
	/** When the last batch went: the next waits `delivery_interval`. */
	#lastBatchAt: number | undefined;
	/** Each standing subject as its line last went: its edge, and when. */
	readonly #said = new Map<
		string,
		{ readonly key: string; readonly at: number }
	>();
	/** The skills a batch invoked in the context `key` (agent and `context`). */
	#expanded: { readonly key: string; readonly skills: Set<string> } | undefined;

	constructor(private readonly delivery: EventDelivery) {
		this.#mode = delivery.mode ?? "full";
	}

	#now(): number {
		return (this.delivery.now ?? Date.now)();
	}

	/** Off: everything is held but the person's answers; timers are dropped. */
	get paused(): boolean {
		return this.#mode === "off";
	}

	get mode(): OrchestratorMode {
		return this.#mode;
	}

	/** What is pending: the person's held words, then one event per subject. */
	held(): readonly OrchestratorEvent[] {
		return [
			...this.#human.map((entry) => entry.event),
			...this.#lines.map((line) => line.entry.event),
		];
	}

	/**
	 * The event queue's part here, in the order it goes: the held events
	 * (`held`), then each standing line that is due and not yet said — a
	 * task that entered 放置 is 確認待ち from that instant.
	 */
	queued(): readonly OrchestratorEvent[] {
		const held = this.held();
		const subjects = new Set(held.map(subjectOf));
		return [
			...held,
			...this.#due(this.#standing(), this.#now()).filter(
				(event) => !subjects.has(subjectOf(event)),
			),
		];
	}

	/** The last `last` events, oldest first, whatever came of them. */
	recent(last: number): readonly EventLogEntry[] {
		return this.#log.slice(Math.max(0, this.#log.length - last));
	}

	/** What `{EVENT}` would hold for `event` now. */
	line(event: OrchestratorEvent): string {
		return eventLine(event, this.#now());
	}

	dispatch(event: OrchestratorEvent): EventLogEntry {
		const entry: EventLogEntry = {
			seq: ++this.#seq,
			at: this.#now(),
			event,
			fate: "pending",
		};
		this.#log.push(entry);
		if (this.#log.length > EVENT_LOG_SIZE)
			this.#log.splice(0, this.#log.length - EVENT_LOG_SIZE);
		const orchestrator = this.delivery.orchestrator();
		// An answer (or an agent taken back) waits for an orchestrator to
		// start; the rest has nobody.
		if (orchestrator === undefined && !waitsForOrchestrator(event)) {
			entry.fate = "dropped";
			this.delivery.log?.(
				`[devhub] orchestrator event ${event.type} dropped: no orchestrator is assigned`,
			);
			return entry;
		}
		if (!eventAllowed(event.type, this.delivery.settings().events)) {
			entry.fate = "filtered";
			return entry;
		}
		// What the person did: at once, in every mode (`by_person`).
		if (isHumanInput(event)) {
			if (orchestrator === undefined) this.#human.push(entry);
			else this.#sendHuman(orchestrator, entry);
			this.delivery.changed?.();
			return entry;
		}
		// Only an answer came this far with nobody to tell.
		if (orchestrator === undefined) return entry;
		// Off: the timers are off too. What comes due now is not sent later.
		if (this.paused) {
			const left = offDrops(event);
			if (left === undefined) {
				entry.fate = "dropped";
				entry.reason = "off";
				entry.settledAt = entry.at;
				this.delivery.changed?.();
				return entry;
			}
			(entry as { event: OrchestratorEvent }).event = left;
		}
		const subject = subjectOf(entry.event);
		const line = this.#lines.find((one) => one.subject === subject);
		if (line === undefined) this.#lines.push({ subject, entry });
		else {
			const earlier = line.entry;
			earlier.fate = "coalesced";
			earlier.into = entry.seq;
			earlier.settledAt = entry.at;
			(entry as { event: OrchestratorEvent }).event = merge(
				earlier.event,
				entry.event,
			);
			line.entry = entry;
		}
		// The orchestrator's own wake-up: at its time, alone, in any mode on.
		// While off, a task that may no longer be needed goes alone too.
		if (
			this.paused
				? goesWhileOff(entry.event) === "at_once"
				: onTime(entry.event)
		) {
			this.#sendOnTime(orchestrator, subject);
			this.delivery.changed?.();
			return entry;
		}
		this.delivery.changed?.();
		// Full: at once, no batch window. Saving: gathered into one batch.
		if (this.#mode === "full") this.#flush(false);
		else this.#schedule(BATCH_WINDOW_MS);
		return entry;
	}

	/**
	 * A wake-up the orchestrator set (`onTime`): sent now as its own message
	 * (`event_prompt` around its one line), not batched, not held by the
	 * interval, the pickup wait or saving — like the person's words, queued
	 * for the orchestrator and taken when its turn ends. Re-read first: a
	 * task that is no longer 待機 is dropped-stale. The batch's interval
	 * is not moved by it.
	 */
	#sendOnTime(agentId: string, subject: string): void {
		const line = this.#lines.find((one) => one.subject === subject);
		if (line === undefined) return;
		this.#lines.splice(this.#lines.indexOf(line), 1);
		const now = this.#now();
		const entry = line.entry;
		if (this.delivery.relevant?.(entry.event) === false) {
			entry.fate = "dropped-stale";
			entry.reason = "no longer needs attention";
			entry.settledAt = now;
			return;
		}
		const settings = this.delivery.settings();
		const text = eventsMessage([entry.event], settings, now, {
			expanded: this.#expandedIn(agentId),
		});
		// A fork's context is not the orchestrator's: the skill is not
		// invoked in the orchestrator's by it.
		if (this.delivery.forward?.(agentId, [text], [entry.event]) !== true) {
			this.delivery.deliver(agentId, text);
			this.delivery.routed?.([entry.event]);
			this.#invoked(agentId, [entry.event], settings);
		}
		entry.fate = "delivered";
		entry.settledAt = now;
		this.delivery.delivered?.([entry.event]);
	}

	/** The person's words, now, as messages of their own. */
	#sendHuman(agentId: string, entry: EventLogEntry): void {
		const event = entry.event;
		if (!isHumanInput(event)) return;
		const texts = humanMessages(event);
		if (this.delivery.forward?.(agentId, texts, [event]) !== true) {
			for (const text of texts) this.delivery.deliver(agentId, text);
			this.delivery.routed?.([event]);
		}
		entry.fate = "delivered";
		entry.settledAt = this.#now();
		this.delivery.delivered?.([event]);
	}

	/** Off: see `setMode`. */
	pause(): void {
		this.setMode("off");
	}

	/** On, as full: see `setMode`. How many lines went out. */
	resume(): number {
		return this.setMode("full");
	}

	/**
	 * Go to `mode`. Into off: hold everything but the person's answers, and
	 * drop the timers as they fire. Out of off: stop holding, and
	 * deliver at once — the person's held words, then what is pending and
	 * the change edges not yet told as one message, with no batch window, interval,
	 * pickup wait or turn to wait for: the person asked for them. The
	 * interval counts from this delivery. Between full and saving: the
	 * interval and the gate change, and what waits is looked at again now.
	 * How many lines went out.
	 */
	setMode(mode: OrchestratorMode): number {
		const from = this.#mode;
		if (from === mode) return 0;
		this.#mode = mode;
		if (mode === "off") {
			this.#timer?.cancel();
			this.#timer = undefined;
			this.delivery.paused?.(true);
			this.delivery.changed?.();
			return 0;
		}
		if (from !== "off") {
			this.#flush(false);
			this.delivery.changed?.();
			return 0;
		}
		this.delivery.paused?.(false);
		const count = this.#lines.length + this.#human.length;
		this.#releaseHuman();
		this.#awaiting = undefined;
		this.#lastBatchAt = undefined;
		const standing = this.#flush(true);
		this.delivery.changed?.();
		return count - this.#lines.length - this.#human.length + standing;
	}

	/**
	 * The person's words that may go now: to the orchestrator, once one
	 * runs; a request not while off.
	 */
	#releaseHuman(): number {
		const agentId = this.delivery.orchestrator();
		if (agentId === undefined) return 0;
		let sent = 0;
		for (const entry of [...this.#human]) {
			this.#human.splice(this.#human.indexOf(entry), 1);
			// An agent taken back, then handed over again while it waited.
			if (
				isHandover(entry.event) &&
				this.delivery.relevant?.(entry.event) === false
			) {
				entry.fate = "dropped-stale";
				entry.reason = "no longer needs attention";
				entry.settledAt = this.#now();
				continue;
			}
			this.#sendHuman(agentId, entry);
			sent += 1;
		}
		return sent;
	}

	/** The pending lines that no longer need attention: nothing is changed. */
	#stale(): readonly PendingLine[] {
		const relevant = this.delivery.relevant;
		if (relevant === undefined) return [];
		return this.#lines.filter((line) => !relevant(line.entry.event));
	}

	/** Drop what no longer needs attention. */
	#dropStale(now: number): void {
		for (const line of this.#stale()) {
			line.entry.fate = "dropped-stale";
			line.entry.reason = "no longer needs attention";
			line.entry.settledAt = now;
			this.#lines.splice(this.#lines.indexOf(line), 1);
		}
	}

	/** `delivery_interval`, made longer in saving (full has none: `#hold`). */
	#intervalMs(): number {
		const base = parseInterval(this.delivery.settings().delivery_interval) ?? 0;
		return this.#mode === "saving" ? base * SAVING_INTERVAL_FACTOR : base;
	}

	/** A standing line's edge: since when, and its clause. */
	#edgeOf(event: OrchestratorEvent): string {
		const key = this.delivery.edgeKey?.(event);
		if (key !== undefined) return key;
		return isState(event) ? breachWords(event.breach) : "";
	}

	/** How long `event` stands before it is said again; undefined: never. */
	#resendMs(event: StateEvent): number | undefined {
		// No re-sends (they cost tokens): a state is said once, on its
		// onset. Only a line that carries its own cadence (`gate.check`: the
		// checks due on the clock's slots) is said again.
		return event.resendMs;
	}

	/**
	 * The standing lines that are due now (`standing`: all of them): each
	 * edge — new, or its reason changed — and each that has stood its
	 * `state_resend` since it was last said. One per subject, however many
	 * re-sends fell due while it was held. Reads, changes nothing.
	 */
	#due(
		standing: readonly OrchestratorEvent[],
		now: number,
	): readonly OrchestratorEvent[] {
		return standing.flatMap((event): OrchestratorEvent[] => {
			if (!isState(event)) return [];
			const said = this.#said.get(subjectOf(event));
			if (said === undefined || said.key !== this.#edgeOf(event))
				return [event];
			const again = this.#resendMs(event);
			if (again === undefined || now - said.at < again) return [];
			// A re-send is the plain state: its onset was told when it began.
			const { onset: _onset, ...breach } = event.breach;
			return [{ ...event, breach }];
		});
	}

	/** The standing lines that went: each edge is told, and when. */
	#markSaid(events: readonly OrchestratorEvent[], now: number): void {
		for (const event of events)
			if (isState(event))
				this.#said.set(subjectOf(event), { key: this.#edgeOf(event), at: now });
	}

	/**
	 * Wake when the next re-send is due, if one is and nothing else will
	 * look sooner (a projection, the batch timer).
	 */
	#armResend(standing: readonly OrchestratorEvent[], now: number): void {
		let next: number | undefined;
		for (const event of standing) {
			if (!isState(event)) continue;
			const said = this.#said.get(subjectOf(event));
			const again = this.#resendMs(event);
			if (said === undefined || again === undefined) continue;
			if (said.key !== this.#edgeOf(event)) continue;
			const at = said.at + again;
			if (next === undefined || at < next) next = at;
		}
		if (next !== undefined) this.#retry(Math.max(1_000, next - now));
	}

	/** Forget what was said of a subject that no longer stands. */
	#forgetSettled(standing: readonly OrchestratorEvent[]): void {
		const now = new Set(standing.map(subjectOf));
		for (const subject of [...this.#said.keys()])
			if (!now.has(subject)) this.#said.delete(subject);
	}

	/** The change lines a delivery now would carry. */
	#standing(): readonly OrchestratorEvent[] {
		const events = this.delivery.settings().events;
		return (this.delivery.standing?.() ?? []).filter((event) =>
			eventAllowed(event.type, events),
		);
	}

	/** Each standing line as a log entry: it went out with this delivery. */
	#logged(event: OrchestratorEvent, now: number): PendingLine {
		const entry: EventLogEntry = {
			seq: ++this.#seq,
			at: now,
			event,
			fate: "pending",
		};
		this.#log.push(entry);
		if (this.#log.length > EVENT_LOG_SIZE)
			this.#log.splice(0, this.#log.length - EVENT_LOG_SIZE);
		return { subject: subjectOf(event), entry };
	}

	/**
	 * Deliver what is pending, and the invariant's standing lines, if the
	 * orchestrator can take them now. Called on every projection (its
	 * status moved) and by the batch timer. How many standing lines went.
	 */
	flush(): number {
		return this.#flush(false);
	}

	/** `force`: a resume — the interval, the turn and the pickup do not hold it. */
	#flush(force: boolean): number {
		this.#timer?.cancel();
		this.#timer = undefined;
		const released = this.#human.length > 0 ? this.#releaseHuman() : 0;
		if (this.paused) {
			if (released > 0) this.delivery.changed?.();
			return 0;
		}
		const agentId = this.delivery.orchestrator();
		if (agentId === undefined) {
			if (this.#lines.length === 0) return 0;
			for (const line of this.#lines.splice(0)) line.entry.fate = "dropped";
			this.delivery.changed?.();
			return 0;
		}
		const standingNow = this.#standing();
		this.#forgetSettled(standingNow);
		const now = this.#now();
		if (this.#lines.length === 0 && this.#due(standingNow, now).length === 0) {
			this.#armResend(standingNow, now);
			return 0;
		}
		const hold = force ? undefined : this.#hold(agentId, now);
		if (hold !== undefined) {
			if (hold.kind === "busy") {
				if (this.#awaiting !== undefined) this.#awaiting.sawBusy = true;
			} else this.#retry(hold.ms);
			return 0;
		}
		this.#dropStale(now);
		const all = this.#standing();
		const standing = this.#due(all, now);
		const going = [...this.#lines];
		if (going.length === 0 && standing.length === 0) {
			this.delivery.changed?.();
			this.#armResend(all, now);
			return 0;
		}
		this.#lines.splice(0);
		const lines = [
			...going,
			...standing.map((event) => this.#logged(event, now)),
		];
		const settings = this.delivery.settings();
		const plan = composeDelivery(
			[],
			lines.map((line) => line.entry.event),
			settings,
			now,
			this.#expandedIn(agentId),
		);
		const sent = lines.slice(0, plan.events.length);
		const over = lines.slice(plan.events.length);
		const forked = this.#send(agentId, plan, settings, now);
		for (const line of sent) {
			line.entry.fate = "delivered";
			line.entry.settledAt = now;
		}
		for (const line of over) {
			line.entry.fate = "overflow";
			line.entry.settledAt = now;
		}
		this.#lastBatchAt = now;
		// A batch a fork took is never seen taken by the orchestrator.
		this.#awaiting =
			this.delivery.busy === undefined || forked
				? undefined
				: { at: now, sawBusy: false };
		this.#markSaid(
			sent.map((line) => line.entry.event),
			now,
		);
		this.delivery.delivered?.(sent.map((line) => line.entry.event));
		this.delivery.changed?.();
		// Edges past the line cap are still due: they go with the next batch.
		if (this.#due(all, now).length > 0)
			this.#retry(
				this.#mode === "full" ? 0 : Math.max(1_000, this.#intervalMs()),
			);
		else this.#armResend(all, now);
		return standing.length;
	}

	/**
	 * Send a delivery's lines. In full, **each line goes to a fork of its
	 * own** (`forward`, one event a delivery): the fork knows nothing of the
	 * others, so each line stands alone, and the pool runs them at most
	 * `FORK_CAP` at once, one at a time per subject. In saving the lines go
	 * as one delivery — one fork for them all: a fork's first request reads
	 * the router's whole context (a cache read, but every fork pays it), so
	 * saving trades that isolation for fewer forks. A line no fork takes
	 * (forks off, `init`, a Codex router) goes to the router itself, the
	 * rest of such lines with it, as one message. Whether any fork took one.
	 */
	#send(
		agentId: string,
		plan: DeliveryPlan,
		settings: EventPrompts,
		now: number,
	): boolean {
		if (plan.batch === undefined) return false;
		const forward = this.delivery.forward;
		const routed: OrchestratorEvent[] = [];
		let forked = false;
		if (forward === undefined) routed.push(...plan.events);
		else if (this.#mode === "saving" || plan.events.length === 1) {
			if (forward(agentId, [plan.batch], plan.events)) forked = true;
			else routed.push(...plan.events);
		} else
			for (const event of plan.events) {
				const one = eventsMessage([event], settings, now, {
					more: 0,
					expanded: this.#expandedIn(agentId),
				});
				if (forward(agentId, [one], [event])) forked = true;
				else routed.push(event);
			}
		if (routed.length === 0) return forked;
		const text =
			routed.length === plan.events.length
				? plan.batch
				: eventsMessage(routed, settings, now, {
						more: 0,
						expanded: this.#expandedIn(agentId),
					});
		this.delivery.deliver(agentId, text);
		this.delivery.routed?.(routed);
		this.#invoked(agentId, routed, settings);
		return forked;
	}

	/**
	 * The router has no session to fork from (a launch, or its session
	 * went): `init` goes to it itself, at once — not batched, not forked,
	 * its skill invoked (`init` always is) — so its turn makes one. Off:
	 * held, and it goes on turning on, before anything else.
	 */
	initRouter(): void {
		const agentId = this.delivery.orchestrator();
		if (agentId === undefined) return;
		if (this.paused) {
			if (!this.#lines.some((line) => line.entry.event.type === "init"))
				this.dispatch({ type: "init" });
			return;
		}
		const now = this.#now();
		const entry: EventLogEntry = {
			seq: ++this.#seq,
			at: now,
			event: { type: "init" },
			fate: "delivered",
			settledAt: now,
		};
		this.#log.push(entry);
		if (this.#log.length > EVENT_LOG_SIZE)
			this.#log.splice(0, this.#log.length - EVENT_LOG_SIZE);
		const settings = this.delivery.settings();
		this.delivery.deliver(
			agentId,
			eventsMessage([entry.event], settings, now, {
				more: 0,
				expanded: this.#expandedIn(agentId),
			}),
		);
		this.#invoked(agentId, [entry.event], settings);
		this.delivery.changed?.();
	}

	/**
	 * Lines dropped by the person (取り消し, `orchestrator forks drop`):
	 * logged as `dropped`, reason `person`.
	 */
	droppedByPerson(events: readonly OrchestratorEvent[]): void {
		const now = this.#now();
		for (const entry of this.#log)
			if (events.includes(entry.event)) {
				entry.fate = "dropped";
				entry.reason = "person";
				entry.settledAt = now;
			}
		this.delivery.changed?.();
	}

	/**
	 * Lines a fork was to take, dropped before it started: their subject is
	 * no longer so (`ForkPool`'s `stale`). Each is logged as `dropped-stale`.
	 */
	droppedStale(events: readonly OrchestratorEvent[]): void {
		const now = this.#now();
		for (const entry of this.#log)
			if (events.includes(entry.event)) {
				entry.fate = "dropped-stale";
				entry.settledAt = now;
			}
		this.delivery.changed?.();
	}

	/** The context a message to `agentId` lands in now; undefined: unknown. */
	#contextOf(agentId: string): string | undefined {
		const context = this.delivery.context?.(agentId);
		return context === undefined ? undefined : `${agentId}\u0000${context}`;
	}

	/**
	 * The skills a message to `agentId` may point to rather than invoke: in
	 * saving or off, those already invoked in the context it lands in now;
	 * in full, none (every delivery invokes its skill).
	 */
	#expandedIn(agentId: string): ReadonlySet<string> {
		if (this.#mode === "full") return NONE_EXPANDED;
		const key = this.#contextOf(agentId);
		return key !== undefined && this.#expanded?.key === key
			? this.#expanded.skills
			: NONE_EXPANDED;
	}

	/** A batch of `events` went: the skill its template invokes is in that context now. */
	#invoked(
		agentId: string,
		events: readonly OrchestratorEvent[],
		prompts: EventPrompts,
	): void {
		const key = this.#contextOf(agentId);
		const skill = invokedSkill(templateFor(events, prompts));
		if (key === undefined || skill === undefined) return;
		if (this.#expanded?.key !== key)
			this.#expanded = { key, skills: new Set() };
		this.#expanded.skills.add(skill);
	}

	/**
	 * What holds a batch now, if anything: the interval (`wait` until `at`),
	 * the orchestrator's turn (`busy`), or the last message not yet seen
	 * taken (`pickup`, looked at again in `ms`). Reads, changes nothing.
	 */
	#hold(
		agentId: string,
		now: number,
	):
		| { readonly kind: "wait" | "pickup"; readonly ms: number }
		| { readonly kind: "busy" }
		| undefined {
		// Full: every delivery goes the moment it is queued — no interval,
		// no wait for the router to be seen taking the last one, no wait
		// for its turn. The handlers' cap, one at a time per subject and the
		// hold while a task is 処理中 are the only limits (`ForkPool.pump`).
		if (this.#mode === "full") return undefined;
		// Saving: at most one batch per `delivery_interval` (× the factor).
		if (this.#lastBatchAt !== undefined) {
			const wait = this.#lastBatchAt + this.#intervalMs() - now;
			if (wait > 0) return { kind: "wait", ms: wait };
		}
		if (this.delivery.busy?.(agentId) === true) return { kind: "busy" };
		// The last message may still be on its way into the queue the
		// projection reads: wait to see it taken, for a while.
		if (
			this.#awaiting !== undefined &&
			!this.#awaiting.sawBusy &&
			now - this.#awaiting.at < PICKUP_TIMEOUT_MS
		)
			return { kind: "pickup", ms: PICKUP_RETRY_MS };
		return undefined;
	}

	/**
	 * What the next delivery would send if it went now, and when it will go:
	 * the person's held words, each its own message, then the batch — what is
	 * pending (the stale left out) and the standing lines — composed as a
	 * delivery composes it (`composeDelivery`). Nothing is marked, logged,
	 * scheduled or changed.
	 */
	preview(): DeliveryPreview {
		const now = this.#now();
		const stale = new Set(this.#stale());
		const going = [
			...this.#lines
				.filter((line) => !stale.has(line))
				.map((line) => line.entry.event),
			...this.#due(this.#standing(), now),
		];
		const plan = composeDelivery(
			this.#human.flatMap((entry) =>
				isHumanInput(entry.event) ? [entry.event] : [],
			),
			going,
			this.delivery.settings(),
			now,
			(() => {
				const id = this.delivery.orchestrator();
				return id === undefined ? NONE_EXPANDED : this.#expandedIn(id);
			})(),
		);
		const agentId = this.delivery.orchestrator();
		if (agentId === undefined) return { ...plan, when: { kind: "nobody" } };
		if (this.paused) return { ...plan, when: { kind: "paused" } };
		if (plan.batch === undefined) return plan;
		const hold = this.#hold(agentId, now);
		return {
			...plan,
			when:
				hold === undefined
					? { kind: "now" }
					: hold.kind === "wait"
						? { kind: "at", at: now + hold.ms }
						: { kind: "after_turn" },
		};
	}

	#schedule(ms: number): void {
		const setTimer = this.delivery.setTimer;
		if (setTimer === undefined) {
			this.flush();
			return;
		}
		if (this.#timer !== undefined) return;
		this.#timer = setTimer(ms, () => {
			this.#timer = undefined;
			this.flush();
		});
	}

	/** Look again in `ms`; without a clock (tests) the next `flush` does. */
	#retry(ms: number): void {
		if (this.delivery.setTimer === undefined) return;
		this.#schedule(ms);
	}

	dispose(): void {
		this.#timer?.cancel();
		this.#timer = undefined;
	}
}

/** An event as `{EVENT_JSON}` and `orchestrator events --json` carry it. */
export function eventJson(event: OrchestratorEvent): Record<string, unknown> {
	return { ...event };
}

/** The last line of a delivery that was cut at `MAX_DELIVERY_LINES`. */
export function overflowLine(more: number): string {
	return `…ほか ${String(more)} 件 (devhub --tell orchestrator events で確認)`;
}

/** What a delivery sends: see `composeDelivery`. */
export interface DeliveryPlan {
	/** The person's words, each a message of its own, sent first. */
	readonly human: readonly string[];
	/** The batch's events that go, in order: at most `MAX_DELIVERY_LINES`. */
	readonly events: readonly OrchestratorEvent[];
	/** How many more there were: counted on the batch's last line. */
	readonly more: number;
	/** The batch, as one message (`eventsMessage`); absent with no lines. */
	readonly batch?: string;
}

/**
 * When the next delivery goes: now (or within the batch window), at the
 * interval's end, when the orchestrator has taken the last message or ended
 * its turn, not while paused, never with no orchestrator.
 */
export type DeliveryWhen =
	| { readonly kind: "now" }
	| { readonly kind: "at"; readonly at: number }
	| { readonly kind: "after_turn" }
	| { readonly kind: "paused" }
	| { readonly kind: "nobody" };

/** `preview()`: the plan, and when it goes (absent: nothing to send). */
export interface DeliveryPreview extends DeliveryPlan {
	readonly when?: DeliveryWhen;
}

/**
 * What one delivery sends, composed: `human` (the person's words) as their
 * messages, then `lines` — pending and standing, in that order — as one
 * message, cut at `MAX_DELIVERY_LINES`. Pure: a delivery and the preview
 * both compose with it.
 */
export function composeDelivery(
	human: readonly HumanInputEvent[],
	lines: readonly OrchestratorEvent[],
	prompts: EventPrompts,
	now: number,
	expanded: ReadonlySet<string> = NONE_EXPANDED,
): DeliveryPlan {
	const events = lines.slice(0, MAX_DELIVERY_LINES);
	const more = lines.length - events.length;
	return {
		human: human.flatMap((event) => humanMessages(event)),
		events,
		more,
		...(events.length === 0
			? {}
			: { batch: eventsMessage(events, prompts, now, { more, expanded }) }),
	};
}

/** The two templates a batch is sent through. */
export interface EventPrompts {
	readonly event_prompt: string;
	readonly init_prompt: string | undefined;
}

const NONE_EXPANDED: ReadonlySet<string> = new Set();

/**
 * A template's leading skill invocation — `/make-progress …`, or Codex's
 * `$make-progress …` — as its name; undefined when it starts with text.
 */
const SKILL_INVOCATION = /^\s*[/$]([A-Za-z0-9][\w.:-]*)(?=\s|$)/u;

export function invokedSkill(template: string): string | undefined {
	return SKILL_INVOCATION.exec(template)?.[1];
}

/** What a batch says in place of `/name` when the skill is in the context already. */
export function skillPointer(skill: string): string {
	return `(DevHub: /${skill} スキルはこの文脈に展開済みなので、今回は呼び出していません。その手順どおりに次の行を処理してください。手順が文脈に見当たらなければ /${skill} の SKILL.md を読み直してください。)`;
}

/** The template a batch of `events` goes through: `init_prompt` when it carries `init` (and one is set). */
export function templateFor(
	events: readonly OrchestratorEvent[],
	prompts: EventPrompts,
): string {
	return prompts.init_prompt !== undefined &&
		events.some((event) => event.type === "init")
		? prompts.init_prompt
		: prompts.event_prompt;
}

/**
 * The message a batch is sent as: `init_prompt` when it carries `init` (and
 * one is set), else `event_prompt`; `{EVENT}` the lines, one per subject,
 * `{EVENT_JSON}` — only when the template names it — the array. A template
 * that invokes a skill already `expanded` in the context has the invocation
 * replaced by `skillPointer` — never in a batch carrying `init`.
 */
export function eventsMessage(
	events: readonly OrchestratorEvent[],
	prompts: EventPrompts,
	now: number,
	options: {
		readonly more?: number;
		readonly expanded?: ReadonlySet<string>;
	} = {},
): string {
	const template = shortened(
		templateFor(events, prompts),
		events.some((event) => event.type === "init")
			? NONE_EXPANDED
			: (options.expanded ?? NONE_EXPANDED),
	);
	const more = options.more ?? 0;
	const text = [
		...events.map((event) => eventLine(event, now)),
		...(more > 0 ? [overflowLine(more)] : []),
	].join("\n");
	const json = template.includes(EVENT_JSON_PLACEHOLDER)
		? JSON.stringify(events.map(eventJson))
		: undefined;
	return renderEventPrompt(template, text, json);
}

/** `template` with its skill invocation replaced by the pointer, when that skill is `expanded`. */
function shortened(template: string, expanded: ReadonlySet<string>): string {
	const match = SKILL_INVOCATION.exec(template);
	if (match === null || !expanded.has(match[1]!)) return template;
	const rest = template.slice(match[0].length).replace(/^[ \t]+/u, "");
	return rest === ""
		? skillPointer(match[1]!)
		: `${skillPointer(match[1]!)}\n${rest}`;
}

export { EVENT_JSON_PLACEHOLDER, EVENT_PLACEHOLDER };
