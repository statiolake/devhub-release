/**
 * The plan review (`docs/orchestrator.md`, "The plan review"): every
 * `PLAN_REVIEW_EVERY_MS` while a task is open,
 * DevHub tells the orchestrator to re-check its plan — the order and the
 * deadlines, restructured where something will not make it or the
 * person's later words put other work first — and to say what changed or
 * why nothing did. It goes as a `timer.review_plan` event
 * (`PlanReview.announceReview`), a fork of its own that
 * holds nothing else back: what it writes is guarded by the tasks'
 * current plan. An agent does not re-plan by itself; this is the
 * one clock of DevHub's own. Counted from the last review — kept in the
 * tasks file across launches — or from the orchestrator's start (its
 * `init` has it read the board). `off`: never. Never while the mode is
 * off; one that came due while off goes when it turns on.
 */

import {
	taskMark,
	gateMark,
	type TaskId,
	type GateId,
} from "../../model/orchestrationIds.js";
import { timeLength } from "../../model/amounts.js";
import { gitHubItemKey, linkName, type KnownItem } from "../../model/github.js";
import type { Agent } from "../../model/agent.js";
import { TASK_STATE_WORDS, type TaskStateKind } from "../../model/taskState.js";
import {
	gateRef,
	isTaskRef,
	refId,
	refWords,
	deadlineRisk,
	type DeadlineRisk,
	type Gate,
} from "../../model/plan.js";
import { subjectKey } from "../../model/subject.js";
import type { StateEvent } from "./events.js";
import type { TaskStore } from "./taskStore.js";
import { clockAt } from "./eventWords.js";
import { staleReasons, type StaleReason } from "./staleness.js";
import {
	termShort,
	satisfierWords,
	GATE_CHECK_EVERY_MS,
} from "../../model/gateTerms.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { InvariantReading } from "./invariant.js";
import {
	PLAN_REVIEW_EVERY_MS,
	type OrchestratorMode,
} from "../../model/orchestratorModes.js";
import type { OrchestratorModeControl } from "./mode.js";
import type { TaskPlan } from "./taskPlan.js";
import type { TaskCards } from "./taskCards.js";
import type { TaskStates } from "./taskStates.js";
import type { EventDispatcher } from "./eventDispatcher.js";

/**
 * When the next review is due: `anchor` (the last review, or the
 * orchestrator's start, whichever is later) plus the interval; `anchor`
 * unknown, now. Never while off, or with the review off.
 */
export function nextReviewAt(
	mode: OrchestratorMode,
	anchor: number | undefined,
	intervalMs: number | undefined,
	now: number,
): number | undefined {
	if (mode === "off" || intervalMs === undefined) return undefined;
	return anchor === undefined ? now : anchor + intervalMs;
}

/** The plan as a review saw it: what the next says changed since. */
interface ReviewedState {
	readonly tasks: ReadonlyMap<
		TaskId,
		{ readonly rev: number; readonly open: boolean; readonly agents: number }
	>;
	readonly edges: string;
	readonly met: ReadonlySet<GateId>;
	readonly gates: number;
	/** Each deadline's risk then: its kind, not its shares (they move with the clock). */
	readonly risks: ReadonlyMap<TaskId, DeadlineRisk>;
	/** The plan order then. */
	readonly order: readonly TaskId[];
	readonly person: number;
	/** Each open task's state then (`TaskState["kind"]`). */
	readonly states?: ReadonlyMap<TaskId, TaskStateKind>;
	/** The gates past their expected time then. */
	readonly overdue?: ReadonlySet<GateId>;
}

/** The task states that cannot move now: held, waiting for the person. */
const STUCK_STATES: ReadonlySet<TaskStateKind | undefined> = new Set([
	"unread",
	"waiting",
	"answer",
]);

/** A mechanical gate past its expected time, as the plan was read. */
export interface OverdueGate {
	readonly id: GateId;
	/** When it was expected by (`Plan.expectAt`): its row's marks. */
	readonly expectAt: number;
	/** The open tasks it holds, but those in a quiet workflow. */
	readonly blocks: readonly TaskId[];
	/** The gate: what it waits on, who satisfies it. */
	readonly detail: string;
}

export interface PlanReviewPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log" | "workspacePull">;
	readonly store: Pick<
		TaskStore,
		| "edges"
		| "emptiedGates"
		| "gates"
		| "planOrder"
		| "reviewedAt"
		| "setReviewedAt"
		| "tasks"
	>;
	readonly now: () => number;
	readonly mode: OrchestratorModeControl;
	readonly tasks: TaskPlan;
	readonly cards: TaskCards;
	readonly states: TaskStates;
	/** The orchestrator, while it is there. */
	readonly leader: () => string | undefined;
	/** The agents the invariant was last read with. */
	readonly agents: () => readonly Agent[];
	readonly events: EventDispatcher;
	/** What the invariant last read. */
	readonly reading: () => InvariantReading;
}

/**
 * When the plan is reviewed (`planReview.ts`), what changed in it since the
 * last review, and what stands late in it: the gates past their expected
 * time, the deadlines at risk, the tasks that may be stale.
 */
export class PlanReview {
	constructor(private readonly ports: PlanReviewPorts) {}

	/**
	 * When the orchestrator was started this run (its `init` reads the
	 * board): the next review counts from it, or from the last review.
	 */
	#startedAt: number | undefined;

	/** The open tasks that may be stale, since when, and why. */
	#stale = new Map<
		number,
		{
			readonly since: number;
			readonly reasons: readonly StaleReason[];
		}
	>();

	/** Each deadline's risk as last read: the graph's flags. */
	#behind = new Map<TaskId, DeadlineRisk>();

	/** When the plan review was last asked for (dispatched): asked once. */
	#reviewAskedAt: number | undefined;

	/**
	 * The plan as the last review that ran saw it (`reviewChanges`):
	 * unchanged, the next is skipped. Kept when its turn is over
	 * (`LeaderTurns.#turnOver`), not when it is sent: a review whose turn failed did
	 * not run, and the next is not skipped for it.
	 */
	#reviewed: ReviewedState | undefined;

	/** The plan as the review on its way saw it: `#reviewed` once it ran. */
	#reviewSent: ReviewedState | undefined;

	/** The person's acts so far: one since the last review is a change. */
	#personActs = 0;

	/** When the last review went to the orchestrator (kept across launches). */
	get lastReviewAt(): number | undefined {
		return this.ports.store.reviewedAt;
	}

	/**
	 * When the next review is due (`planReview.ts`): `PLAN_REVIEW_EVERY_MS` after the
	 * last review, the orchestrator's start or the last ask, whichever is
	 * latest. Undefined while off, with the review off, or with no
	 * orchestrator.
	 */
	get nextReviewAt(): number | undefined {
		if (this.ports.leader() === undefined) return undefined;
		const anchors = [
			this.ports.store.reviewedAt,
			this.#startedAt,
			this.#reviewAskedAt,
		].filter((at): at is number => at !== undefined);
		return nextReviewAt(
			this.ports.mode.mode,
			anchors.length === 0 ? undefined : Math.max(...anchors),
			PLAN_REVIEW_EVERY_MS,
			this.ports.now(),
		);
	}

	/** When the plan or its review is next due (`DuePart`). */
	moments(now: number): readonly (number | undefined)[] {
		return [this.planNextAt(now), this.nextReviewAt];
	}

	/**
	 * Its time came, or the person asked for it (`asked`, `recheck`): while
	 * any task is open, the plan review (`timer.review_plan`), an event —
	 * re-check the order and the deadlines, restructure, say what changed.
	 * No open task: nothing goes. Whether it went.
	 */
	announceReview(now: number, asked = false): boolean {
		const due = this.nextReviewAt;
		if (!asked && (due === undefined || due > now)) return false;
		this.#reviewAskedAt = now;
		const open = this.ports.store
			.tasks()
			.filter((one) => one.done === undefined).length;
		if (open === 0) return false;
		this.watchBehind(now);
		// Nothing moved since the last review: no task, edge, gate, risk or
		// order changed, nobody finished, the person did nothing — a review
		// would find what the last did (a night waiting on the person).
		const state: ReviewedState = {
			tasks: new Map(
				this.ports.store.tasks().map((one) => [
					one.id,
					{
						rev: one.rev,
						open: one.done === undefined,
						agents: one.agents.length,
					},
				]),
			),
			edges: JSON.stringify(this.ports.store.edges()),
			// Met gates are deleted: their records on the file.
			met: new Set(
				this.ports.store
					.emptiedGates()
					.filter((one) => one.how !== undefined)
					.map((one) => one.gate),
			),
			gates: this.ports.store.gates().length,
			risks: new Map(this.#behind),
			order: this.ports.store.planOrder,
			person: this.#personActs,
			states: new Map(
				// A task that is done has its own word (完了), and no place in the order.
				[...this.ports.states.all()].flatMap(([id, one]) =>
					one.kind === "done" ? [] : [[id, one.kind] as const],
				),
			),
			overdue: new Set(this.#overdue.map((one) => one.id)),
		};
		const changed = reviewChanges(this.#reviewed, state);
		if (!asked && changed !== undefined && changed.length === 0) {
			this.ports.host.log(
				"[devhub] orchestrator plan review skipped: nothing changed since the last one",
			);
			return false;
		}
		this.#reviewSent = state;
		// What changed, in a line; the plan itself is read when the fork runs
		// (`task plan`), so nothing in the line goes stale while it waits.
		const plan = this.ports.tasks.plan();
		const gates = this.ports.store
			.gates()
			.filter((one) => one.satisfied === undefined)
			.map((gate) => {
				const held = plan
					.succs(gateRef(gate.id))
					.filter(isTaskRef)
					.map((ref) => taskMark(refId(ref)));
				const others = this.#tasksWaitedOn(gate);
				return {
					id: gate.id,
					age: timeLength(now - gate.createdAt),
					words: `${gate.conditions.map(termShort).join(" / ")}, by ${satisfierWords(gate.by)}${held.length === 0 ? "" : `, ${held.join(", ")} の前`}${others.length === 0 ? "" : ` → ${others.map(taskMark).join(", ")} の作業`}`,
				};
			});
		const inversions = orderInversions(
			this.ports.store.planOrder,
			state.states ?? new Map(),
			this.#overdue,
		);
		this.ports.events.dispatch({
			type: "timer.review_plan",
			open,
			changed: [
				...(changed === undefined
					? ["前回の見直しがない (起動後の最初)"]
					: changed.length === 0
						? ["マスターが作業を再開した (一括再確認)"]
						: changed),
			],
			...(gates.length === 0 ? {} : { gates }),
			...(inversions.length === 0 ? {} : { inversions }),
		});
		return true;
	}

	/**
	 * The open tasks whose work gate `gate` waits on: its satisfier, or one an
	 * item of its is of. Such a wait is an edge's to say (`task after`).
	 */
	#tasksWaitedOn({ by, conditions }: Gate): readonly TaskId[] {
		const items = new Set(
			conditions.flatMap((one) =>
				one.kind === "changed" ? [linkName(one.item)] : [],
			),
		);
		return this.ports.store
			.tasks()
			.filter(
				(task) =>
					task.done === undefined &&
					((by.kind === "task" && by.task === task.id) ||
						(by.kind === "agent" && task.primary === by.agentId) ||
						[task.issue ?? [], task.pulls]
							.flat()
							.some((url) => items.has(linkName(url)))),
			)
			.map((task) => task.id);
	}

	/**
	 * The mechanical gates past their expected time, as the plan was last
	 * read (`readPlan`), each with the open tasks it holds that are not
	 * quiet: its own row (`gate_overdue`, `LeaderLines.sayGatesOverdue`), and what the
	 * plan review reads of it.
	 */
	#overdue: readonly OverdueGate[] = [];

	/**
	 * The states the plan holds now (`model/plan.ts`): the external gates
	 * due (`gate.check`). A gate past its time is the gate's own row
	 * (`#overdue`); a task whose cards all closed is the completion
	 * evaluator's (`evaluateCompletion`).
	 * Each line whole: what it is, why it matters, the facts, what to do,
	 * what settles it.
	 */
	readPlan(now: number): StateEvent[] {
		const plan = this.ports.tasks.plan();
		const needs: StateEvent[] = [];
		const stalledRoots = plan.stalledRoots(now);
		const overdue: OverdueGate[] = [];
		for (const root of stalledRoots) {
			const gate = plan.gate(refId(root.ref))!;
			// A gate DevHub cannot check is asked by gate.check, past its
			// time too: only a mechanical one is overdue.
			if (plan.checkEvery(gate.id) !== undefined) continue;
			const detail = `${gate.conditions.map(termShort).join(" / ")}; 満たすのは ${satisfierWords(gate.by)}`;
			const blocks = root.blocks.filter(
				(task) => !this.ports.cards.quietWorkflow(task),
			);
			if (blocks.length > 0)
				overdue.push({
					id: gate.id,
					expectAt: plan.expectAt(gate.id)!,
					blocks,
					detail,
				});
		}
		this.#overdue = overdue;
		// The gates DevHub cannot check whose check is due, as one state: one
		// look (a Slack search, a mailbox) often answers several — past their
		// expected time too.
		// Off: only the gates before pinned tasks are asked about (none
		// with no pin — nothing is driven, the check would be wasted).
		const off = this.ports.mode.mode === "off";
		const due = this.ports.store.gates().filter((gate) => {
			const at = plan.checkDueAt(gate.id, GATE_CHECK_EVERY_MS);
			if (at === undefined || at > now) return false;
			return !off || this.ports.tasks.beforePinned(plan, gate.id);
		});
		if (due.length > 0) {
			const clock = (at: number) => clockAt(at, now);
			const lines = due.map((gate) => {
				const waiting = plan
					.succs(gateRef(gate.id))
					.filter((one) => !plan.satisfied(one))
					.map(refWords)
					.join(", ");
				return `${gateMark(gate.id)} ${gate.conditions.map(termShort).join(" / ")} by ${satisfierWords(gate.by)} — 待っているもの: ${waiting === "" ? "なし" : waiting}${gate.checked === undefined ? "" : `。前回: ${clock(gate.checked.at)}「${gate.checked.note}」`}`;
			});
			// Each gate due is a row; its marks are the slot it is on since it
			// fell due, so one still unanswered on its next slot is said again.
			const dueAt = (gate: Gate) =>
				plan.checkDueAt(gate.id, GATE_CHECK_EVERY_MS)!;
			needs.push({
				type: "gate.check",
				conditions: due.map((gate, at) => ({
					subject: subjectKey({ kind: "gate", id: gate.id }),
					kind: "gate_check",
					marks: `slot ${String(
						Math.floor(
							(now - dueAt(gate)) /
								plan.checkEvery(gate.id, GATE_CHECK_EVERY_MS)!,
						),
					)}`,
					text: lines[at]!,
				})),
				since: Math.min(...due.map(dueAt)),
				text: `各ゲートが満たされたか確かめ、task gate pass G --note "…" か task gate wait G --note "…" で答えてください。`,
			});
		}
		return needs;
	}

	/**
	 * Each deadline at risk now — behind, late (a time gate makes it
	 * impossible) or overdue — the graph's red
	 * flags; a kind that changed is a change the plan review goes for. Not an
	 * event of its own: a fraction moving a little each hour is the plan's
	 * standing, read as a whole.
	 */
	watchBehind(now: number): void {
		const plan = this.ports.tasks.plan();
		const seen = new Map<TaskId, DeadlineRisk>();
		for (const root of plan.deadlineRoots()) {
			if (this.ports.cards.quietWorkflow(root.id)) continue;
			const urgency = plan.urgency(root.id, now);
			if (urgency === undefined) continue;
			const clause = deadlineRisk(urgency);
			if (clause === undefined) continue;
			seen.set(root.id, clause);
		}
		this.#behind = seen;
	}

	/**
	 * Mark the open tasks whose linked pull request merged or closed, or
	 * whose linked Issue closed (`staleness.ts`), from what DevHub already
	 * reads: the items of the last GitHub reading and the agents' Workspace
	 * pull requests. Keeps since when each has been marked.
	 */
	observeStale(): void {
		this.#observeStaleWith(this.#linkItems());
	}

	/**
	 * Every linked item's state DevHub has read, by URL key: the items of the
	 * last GitHub reading and the agents' Workspace pull requests.
	 */
	#linkItems(): Map<string, KnownItem> {
		const items = new Map<string, KnownItem>();
		for (const { workspaceId } of this.ports.agents()) {
			const pull = this.ports.host.workspacePull(workspaceId);
			if (pull !== undefined) items.set(gitHubItemKey(pull), pull);
		}
		for (const [key, one] of this.ports.reading().items)
			items.set(key, one.item);
		return items;
	}

	#observeStaleWith(items: ReadonlyMap<string, KnownItem>): void {
		const now = this.ports.now();
		const next = new Map<
			number,
			{
				readonly since: number;
				readonly reasons: readonly StaleReason[];
			}
		>();
		for (const task of this.ports.store.tasks()) {
			if (task.done !== undefined) continue;
			// Its lane set: its links and what the relations reach.
			const laneSet = this.ports.cards.cardsOf(task).tree.cards;
			const reasons = staleReasons(laneSet, (key) => items.get(key));
			if (reasons.length === 0) continue;
			next.set(task.id, {
				since: this.#stale.get(task.id)?.since ?? now,
				reasons,
			});
		}
		this.#stale = next;
	}

	/**
	 * The next moment the plan can change by time alone — a deadline's
	 * crossing into behind (`Urgency.at`) or its passing, a node becoming
	 * stalled, a time gate opening — computed, never polled for.
	 */
	planNextAt(now: number): number | undefined {
		const plan = this.ports.tasks.plan();
		const times: number[] = [];
		for (const root of plan.deadlineRoots()) {
			if (this.ports.cards.quietWorkflow(root.id)) continue;
			const urgency = plan.urgency(root.id, now);
			if (urgency?.at !== undefined) times.push(urgency.at);
			if (root.deadline!.at > now) times.push(root.deadline!.at);
		}
		const stall = plan.nextStallAt(now);
		if (stall !== undefined) times.push(stall);
		const check = plan.nextCheckAt(now, GATE_CHECK_EVERY_MS);
		if (check !== undefined) times.push(check);
		const gate = plan.nextGateTime(now);
		if (gate !== undefined) times.push(gate);
		const later = times.filter((at) => at > now);
		return later.length === 0 ? undefined : Math.min(...later);
	}

	/** The gates past their expected time, as the plan was last read. */
	get overdue(): readonly OverdueGate[] {
		return this.#overdue;
	}

	/** The orchestrator started at `at`: its `init` reads the board, so the next review counts from it. */
	started(at: number): void {
		this.#startedAt = at;
	}

	/** The person acted on the plan or its tasks: a change since the last review. */
	personActed(): void {
		this.#personActs += 1;
	}

	/** The review asked for last ran, its turn over at `now`: its time, and the plan it saw, kept. */
	reviewRan(now: number): void {
		this.ports.store.setReviewedAt(this.#reviewAskedAt ?? now);
		this.#reviewed = this.#reviewSent ?? this.#reviewed;
	}

	/** Before GitHub's first complete pass no task reads as stale. */
	noneStale(): void {
		this.#stale = new Map();
	}

	/** Since when task `id` may be stale, and why; undefined: it does not. */
	staleOf(
		id: TaskId,
	):
		| { readonly since: number; readonly reasons: readonly StaleReason[] }
		| undefined {
		return this.#stale.get(id);
	}

	/** The risk task `id`'s deadline is at, as last read. */
	behindOf(id: TaskId): DeadlineRisk | undefined {
		return this.#behind.get(id);
	}

	/** What each keyed structure holds (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return {
			stale: this.#stale.size,
			behind: this.#behind.size,
		};
	}
}

/**
 * The inversions of the plan order (docs/orchestrator.md, "The plan
 * review"): a task that cannot move now — 待機, 回答待ち, or behind a gate
 * past its expected time — ranked above one that can, a few words each
 * (at most six, then a count): what the review asks to reorder or explain.
 */
export function orderInversions(
	order: readonly TaskId[],
	states: ReadonlyMap<TaskId, TaskStateKind>,
	overdue: readonly {
		readonly id: GateId;
		readonly blocks: readonly TaskId[];
	}[],
): readonly string[] {
	const gatesOf = (id: TaskId) =>
		overdue.filter((gate) => gate.blocks.includes(id));
	const stuck = (id: TaskId) =>
		STUCK_STATES.has(states.get(id)) || gatesOf(id).length > 0;
	const word = (id: TaskId) => {
		const kind = states.get(id);
		return kind === undefined ? "" : TASK_STATE_WORDS[kind];
	};
	const why = (id: TaskId) => {
		const gates = gatesOf(id);
		return gates.length > 0
			? `${word(id)}: ${gates.map((one) => gateMark(one.id)).join("、")} 予定超過`
			: word(id);
	};
	const out: string[] = [];
	const open = order.filter((id) => states.has(id));
	open.forEach((id, at) => {
		if (!stuck(id)) return;
		const below = open.slice(at + 1).find((other) => !stuck(other));
		if (below !== undefined)
			out.push(
				`${taskMark(id)} (${why(id)}) が ${taskMark(below)} (${word(below)}) より上`,
			);
	});
	return out.length <= 6
		? out
		: [...out.slice(0, 6), `ほか ${String(out.length - 6)} 件`];
}

/**
 * What moved between two reviews, a few words each (at most 6, then a
 * count): `%7 完了`, `%9 追加`, `gate=3 満たされた`, `期限の危うさ
 * %21`, `マスターの行い 2 件`. Undefined: no review before this one.
 */
export function reviewChanges(
	before: ReviewedState | undefined,
	now: ReviewedState,
): readonly string[] | undefined {
	if (before === undefined) return undefined;
	const out: string[] = [];
	// Gone from the store (done, or dropped): finished since.
	for (const [id, was] of before.tasks)
		if (was.open && !now.tasks.has(id)) out.push(`${taskMark(id)} 完了`);
	for (const [id, task] of now.tasks) {
		const was = before.tasks.get(id);
		if (was === undefined) out.push(`${taskMark(id)} 追加`);
		else if (was.open && !task.open) out.push(`${taskMark(id)} 完了`);
		else if (task.open && was.rev !== task.rev)
			out.push(`${taskMark(id)} 変更`);
		else if (task.open && was.agents !== task.agents)
			out.push(`${taskMark(id)} の担当`);
	}
	for (const id of now.met)
		if (!before.met.has(id)) out.push(`${gateMark(id)} 満たされた`);
	if (now.gates > before.gates) out.push("ゲート追加");
	if (now.edges !== before.edges) out.push("依存の変更");
	const risky = [...now.risks.keys()].filter(
		(id) => before.risks.get(id) !== now.risks.get(id),
	);
	if (risky.length > 0)
		out.push(`期限の危うさ ${risky.map(taskMark).join(" ")}`);
	// The order among the tasks in both: a task added or done is not a move.
	const common = (order: readonly TaskId[], other: readonly number[]) =>
		order.filter((id) => other.includes(id)).join(",");
	if (common(now.order, before.order) !== common(before.order, now.order))
		out.push("順番の変更");
	if (now.person > before.person)
		out.push(`マスターの行い ${String(now.person - before.person)} 件`);
	// A task's state moved (処理中 → 待機 / 回答待ち and back): the order may
	// want it elsewhere. A gate newly past its time, too.
	for (const [id, kind] of now.states ?? [])
		if (before.states?.has(id) === true && before.states.get(id) !== kind)
			out.push(`${taskMark(id)} ${TASK_STATE_WORDS[kind]}に`);
	for (const id of now.overdue ?? [])
		if (before.overdue?.has(id) !== true) out.push(`${gateMark(id)} 予定超過`);
	return out.length <= 6
		? out
		: [...out.slice(0, 6), `ほか ${String(out.length - 6)} 件`];
}
