import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { sameJson } from "../../model/jsonValue.js";
import type { AgentId, TaskId } from "../../model/ids.js";
import {
	limitRows,
	movedQuietly,
	waitsForMember,
	type LimitRow,
	type OneOffKind,
	lastRungFailed,
	mutedStands,
	rowsOfKind,
	ROW_RULES,
	told,
	type Addressee,
	type RungTaker,
	withOneOffs,
	withRung,
	withRungs,
	withoutFailedRungs,
	rowsNow,
	type NotRead,
	rowsOf,
	type Finding,
	type Row,
	type KindRule,
	startFailedText,
	lastLimit,
} from "../../model/row.js";
import type { Reason } from "../../model/refusal.js";
import { taskMark } from "../../model/orchestrationNumbers.js";
import {
	type Condition,
	agentCondition,
	taskCondition,
	type RowKind,
	sameCondition,
	isAmong,
	type MarksOf,
} from "../../model/condition.js";
import type { Task } from "../../model/tasks.js";
import {
	taskSubject,
	sameSubject,
	type Subject,
	isTask,
} from "../../model/subject.js";
import { raisedFor } from "../../model/forMaster.js";
import type { TaskStore } from "./taskStore.js";
import { InvariantWatch } from "./invariantWatch.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskTelling } from "./taskTelling.js";

/** Its marks are the time it happened. */
type TaskOneOff = "direct_talk" | "report_withdrawn" | "card_held";

export interface LedgerPorts extends Pick<OrchestratorLoop, "now" | "observe"> {
	readonly host: Pick<OrchestratorServicePorts, "log">;
	readonly store: Pick<
		TaskStore,
		| "taskMark"
		| "raisedMark"
		| "escalations"
		| "rows"
		| "setRows"
		| "tasks"
		| "troubles"
		| "unmute"
	>;
	readonly invariant: InvariantWatch;
	readonly telling: Pick<TaskTelling, "leaderDue">;
	readonly held: (id: TaskId) => boolean;
}

/**
 * The rows of what was noticed about each subject (docs/orchestrator.md, "The
 * ledger"): what stands, what of it is due to the leader, and what was told.
 */
export class Ledger {
	constructor(private readonly ports: LedgerPorts) {}

	/** Given to the leader once, at the loop's next pass. */
	noticeOnce(id: TaskId, kind: TaskOneOff, text: string): void {
		this.recordOnce(id, kind, text);
		this.ports.observe();
	}

	/** From within a pass, which says it. */
	recordOnce(id: TaskId, kind: TaskOneOff, text: string): void {
		const at = this.ports.now();
		this.#setTaskRows(id, undefined, (rows) => [
			...rows.filter((one) => !(one.kind === kind && !told(one))),
			{ ...taskCondition(kind, id, at), text, at },
		]);
		this.ports.host.log(
			`[notice] ${this.ports.store.taskMark(id)}: ${kind} recorded`,
		);
	}

	/** Task `task`'s notices after this pass, written when they changed. */
	recordNotices(
		task: Task,
		holding: readonly Finding[],
		notRead: ReadonlySet<RowKind>,
	): readonly Row[] {
		const before = this.taskRows(task.id);
		// A row is cleared only when its rule read the condition false: one it cannot
		// read now (a question at a launch, before the sessions are read) keeps its
		// number and count, and what it found of that kind is not taken: a reading it
		// cannot trust is neither a new condition nor the old one gone.
		const next = rowsNow(
			before,
			holding.filter((one) => !notRead.has(one.kind)),
			(one) => notRead.has(one.kind),
			this.ports.now(),
		);
		if (!sameJson(next, before))
			this.#setTaskRows(task.id, undefined, () => next);
		return next;
	}

	/** Not told yet. */
	forMember(id: TaskId): readonly Row[] {
		return rowsOf(this.ports.store.rows(), id).filter(waitsForMember);
	}

	/**
	 * Those `writer` writes (`KindRule.writer`); absent: the service's own reading
	 * of the task.
	 */
	taskRows(id: TaskId, writer?: KindRule["writer"]): readonly Row[] {
		return rowsOf(this.ports.store.rows(), id).filter(
			(one) => ROW_RULES[one.kind].writer === writer,
		);
	}

	/**
	 * Counts how many in a row, its rungs kept. An agent bound takes it off
	 * (`TaskStore.bind`), and, where nobody held the task as it failed, an Agent
	 * that holds it since (`startAnswered`): beside a member, it was another's
	 * start.
	 */
	startFailed(id: TaskId, verb: string, reason: Reason): void {
		this.#setRow(taskSubject(id), "start_failed", (was) => ({
			at: this.ports.now(),
			...was,
			...taskCondition(
				"start_failed",
				id,
				this.ports.held(id) ? "beside a member" : "failing",
			),
			...startFailedText(verb, (was?.count ?? 0) + 1, reason),
		}));
	}

	/** A start that failed with nobody there is over. */
	startAnswered(id: TaskId): void {
		this.#setRow(taskSubject(id), "start_failed", (was) =>
			was?.marks === "beside a member" ? was : undefined,
		);
	}

	/**
	 * An ended task's pass writes no notices, so it is taken off here: work left
	 * there again before the cleanup has run is told from the first rung.
	 */
	leftoversGone(id: TaskId): void {
		this.#setRow(taskSubject(id), "cleanup_leftovers", () => undefined);
	}

	limits(id: TaskId): readonly LimitRow[] {
		return limitRows(rowsOf(this.ports.store.rows(), id));
	}

	limitOf(id: TaskId): LimitRow | undefined {
		return lastLimit(this.limits(id));
	}

	setLimits(
		id: TaskId,
		change: (rows: readonly LimitRow[]) => readonly Row[],
	): void {
		this.ports.store.setRows(
			(one) => isTask(one.subject, id) && one.kind === "usage_limit",
			(rows) => change(limitRows(rows)),
		);
	}

	/** Undefined: gone. */
	#setRow(
		subject: Subject,
		kind: RowKind,
		change: (was: Row | undefined) => Row | undefined,
	): void {
		this.ports.store.setRows(
			(one) => sameSubject(one.subject, subject) && one.kind === kind,
			([was]) => {
				const now = change(was);
				return now === undefined ? [] : [now];
			},
		);
	}

	#setTaskRows(
		id: TaskId,
		writer: KindRule["writer"],
		change: (rows: readonly Row[]) => readonly Row[],
	): void {
		this.ports.store.setRows(
			(one) => isTask(one.subject, id) && ROW_RULES[one.kind].writer === writer,
			change,
		);
	}

	/** About whatever subject. */
	rows<K extends RowKind>(kind: K): readonly Row<K>[] {
		return rowsOfKind(this.ports.store.rows(), kind);
	}

	/**
	 * Rule `kind`'s rows once it found `holding` and could not read `notRead`.
	 * Those due now of what it read are returned, for the caller to say: nothing
	 * waits to go anywhere else.
	 */
	reconcile<K extends RowKind>(
		kind: K,
		holding: readonly Finding[],
		notRead: NotRead,
	): readonly Row<K>[] {
		const rows = rowsNow(
			this.ports.store.rows().filter((one) => one.kind === kind),
			holding,
			notRead,
			this.ports.now(),
		);
		this.setRows(kind, () => rows);
		return rowsOfKind(
			this.ports.telling.leaderDue(
				rows.filter((one) => !notRead(one)),
				ROW_RULES[kind].via,
			),
			kind,
		);
	}

	setRows(
		kind: RowKind,
		change: (rows: readonly Row[]) => readonly Row[],
	): void {
		this.ports.store.setRows((one) => one.kind === kind, change);
	}

	/**
	 * Task `task`'s mutes whose condition is read false are over
	 * (docs/orchestrator.md, "Muting an event"). A `suppress_event` still waiting
	 * whose event stands no more is withdrawn: there is nothing left to mute. A
	 * row kept while its source was not read still stands, so an unread source
	 * ends nothing.
	 */
	endMutes(task: Task): void {
		const store = this.ports.store;
		const ended = (task.suppressed ?? []).filter(
			(one) => !mutedStands(store.rows(), task.id, one),
		);
		if (ended.length === 0) return;
		store.unmute(task.id, (one) => ended.includes(one));
		for (const one of ended)
			this.ports.host.log(
				`[suppress] ${taskMark(task.number)}: the mute of ${one.event}${one.cardId === undefined ? "" : ` on ${one.cardId}`} is over: its condition was read false (muted by ${store.raisedMark(one.by)})`,
			);
	}

	/**
	 * Told on rung `to` now, saying its text, to `by`; by a turn that `failed`,
	 * told to nobody.
	 */
	markTold(
		given: readonly Finding[],
		to: Addressee,
		by: RungTaker | undefined,
		failed = false,
	): void {
		const of = (row: Row) => given.find((each) => sameCondition(each, row));
		this.ports.store.setRows(
			(one) => of(one) !== undefined,
			(rows) =>
				rows.map((row) =>
					withRung(row, to, this.ports.now(), of(row)!.text, failed, by),
				),
		);
	}

	/**
	 * What task `id`'s member was told since `since` never reached it (its start
	 * was let go): told again later.
	 */
	notReached(id: TaskId, since: number): void {
		this.ports.store.setRows(
			(one) => {
				const last = one.rungs?.at(-1);
				return (
					isTask(one.subject, id) && last?.to === "member" && last.at >= since
				);
			},
			(rows) => rows.map((one) => withRungs(one, one.rungs!.slice(0, -1))),
		);
	}

	/**
	 * Read again at quiescence and, still holding, told from its first responder,
	 * as a new event.
	 */
	ladderAgain(condition: Condition): void {
		this.ports.store.setRows(
			(one) => sameCondition(one, condition),
			(rows) => rows.map((one) => withRungs(one, [])),
		);
	}

	/** Until it is over. */
	waitTold(agentId: AgentId): Row<"illegal_wait"> | undefined {
		return this.rows("illegal_wait").find(
			({ subject }) => subject.kind === "agent" && subject.id === agentId,
		);
	}

	/**
	 * Told so once (`tell`), and each time it is found so again DevHub's 困りごと
	 * says how (`report`; one open at a time). Its work is never stopped for it.
	 * How a wait is seen, and when it is looked at again, is `WaitChecks`'s; that
	 * it was told is the row here, so a restart tells nobody twice. The row's
	 * `count` is how often it was found.
	 */
	waitFound(
		agentId: AgentId,
		found: {
			/** The digest of the agent's last words and calls. */
			readonly marks: string;
			readonly text: string;
			readonly since: number;
		},
		act: { readonly tell: () => void; readonly report: () => void },
	): void {
		const { marks, text, since } = found;
		const was = this.waitTold(agentId);
		const row = {
			...agentCondition("illegal_wait", agentId, marks),
			at: was?.at ?? since,
			count: (was?.count ?? (was === undefined ? 0 : 1)) + 1,
		};
		this.#setRow(row.subject, "illegal_wait", () =>
			was === undefined
				? withRung({ ...row, text }, "member", this.ports.now(), text)
				: withRungs({ ...row, text: `${text} again` }, was.rungs ?? []),
		);
		if (was === undefined) act.tell();
		else act.report();
	}

	/** Found so again, it is told afresh. */
	waitOver(agentId: AgentId): void {
		this.#setRow(
			{ kind: "agent", id: agentId },
			"illegal_wait",
			() => undefined,
		);
	}

	/** Kept until it is said. */
	addOneOff<K extends OneOffKind>(kind: K, each: readonly MarksOf[K][]): void {
		this.setRows(kind, (rows) =>
			withOneOffs(rows, kind, each, this.ports.now()),
		);
	}

	/**
	 * Raised already, and not raised twice. Not a hold: what else is told about
	 * its subject is the judgment's (`judge`).
	 */
	raisedAlready(condition: Condition): boolean {
		const { store } = this.ports;
		return raisedFor(condition, store.escalations(), store.troubles());
	}

	/** Told by nobody since. */
	failedRungs(id: TaskId): readonly Row[] {
		return rowsOf(this.ports.store.rows(), id).filter(lastRungFailed);
	}

	/** Told on that rung again. */
	tellAgain(conditions: readonly Condition[]): void {
		this.ports.store.setRows(
			(one) => isAmong(conditions, one),
			(rows) => rows.map(withoutFailedRungs),
		);
	}

	/**
	 * DevHub's observations about each open task, recorded as its rows to its
	 * member: one whose condition is gone is dropped, delivered or not; a quiet
	 * one is recorded as said (`movedQuietly`); one it could not read now stands
	 * as it is. In every mode (`docs/orchestrator.md`, "The ledger").
	 */
	recordEvents(): void {
		const observations = this.ports.invariant.reading.observations;
		const now = this.ports.now();
		for (const task of this.ports.store.tasks()) {
			// Not in the reading (made since it was read): nothing read of it.
			const { seen, notRead } = observations.get(task.id) ?? {
				seen: [],
				notRead: () => true,
			};
			const before = this.taskRows(task.id, "cards");
			const next = rowsNow(
				before,
				seen.map(({ quiet: _quiet, ...one }) => one),
				notRead,
				now,
			).map((row) => {
				const was = before.find((old) => sameCondition(old, row));
				const quiet = seen.some(
					(one) => one.quiet === true && sameCondition(one, row),
				);
				return movedQuietly(row, was, quiet)
					? { ...row, quiet: true as const }
					: row;
			});
			if (sameJson(next, before)) continue;
			this.#setTaskRows(task.id, "cards", () => next);
		}
	}
}
