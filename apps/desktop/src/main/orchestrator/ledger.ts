import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { sameJson } from "../../model/jsonValue.js";
import type { AgentId } from "../../model/ids.js";
import {
	limitRows,
	movedQuietly,
	waitsForMember,
	type LimitRow,
	type OneOffKind,
	lastRungFailed,
	mutedStands,
	rowsOfKind,
} from "../../model/row.js";
import type { Reason } from "../../model/refusal.js";
import { raisedRef } from "../../model/raised.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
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

/** What a task's leader is told once, the time it happened its marks. */
type TaskOneOff = "direct_talk" | "report_withdrawn" | "card_held";

export interface LedgerPorts extends Pick<OrchestratorLoop, "now" | "observe"> {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log">;
	readonly store: Pick<
		TaskStore,
		"escalations" | "rows" | "setRows" | "tasks" | "troubles" | "unmute"
	>;
	readonly invariant: InvariantWatch;
	readonly telling: Pick<TaskTelling, "leaderDue">;
	/** Whether an open Agent holds the open task (`holderOpen`). */
	readonly held: (id: TaskId) => boolean;
}

/**
 * The rows of what was noticed about each subject (docs/orchestrator.md, "The
 * ledger"): what stands, what of it is due to the leader, and what was told.
 */
export class Ledger {
	constructor(private readonly ports: LedgerPorts) {}

	/**
	 * A one-off notice on task `id` (`direct_talk`): given to
	 * the leader once, at the loop's next pass.
	 */
	noticeOnce(id: TaskId, kind: TaskOneOff, text: string): void {
		this.recordOnce(id, kind, text);
		this.ports.observe();
	}

	/** `noticeOnce`'s row, written: from within a pass, which says it. */
	recordOnce(id: TaskId, kind: TaskOneOff, text: string): void {
		const at = this.ports.now();
		this.#setTaskRows(id, undefined, (rows) => [
			...rows.filter((one) => !(one.kind === kind && !told(one))),
			{ ...taskCondition(kind, id, at), text, at },
		]);
		this.ports.host.log(`[notice] ${taskMark(id)}: ${kind} recorded`);
	}

	/**
	 * Task `task`'s notices after this pass (`noticesNow`), written when they
	 * changed: each condition holding now, with its count when its marks are
	 * the same.
	 */
	recordNotices(
		task: Task,
		holding: readonly Finding[],
		/** The kinds whose rule cannot read now (`notReadKinds`): their rows kept. */
		notRead: ReadonlySet<RowKind>,
	): readonly Row[] {
		const before = this.taskRows(task.id);
		// A row is cleared only when its rule read the condition false: one
		// it cannot read now (a question at a launch, before the sessions are
		// read) keeps its number and count (as a prompt keeps standing: `CliAsks.kinds`), and what it found of that kind is not taken: a reading it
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

	/** Task `id`'s events for its member not told yet: they wait for a member. */
	forMember(id: TaskId): readonly Row[] {
		return rowsOf(this.ports.store.rows(), id).filter(waitsForMember);
	}

	/**
	 * Task `id`'s rows of the ledger that `writer` writes (`KindRule.writer`);
	 * absent: the service's own reading of the task (`recordNotices`, and the
	 * one-offs and duties its rules record).
	 */
	taskRows(id: TaskId, writer?: KindRule["writer"]): readonly Row[] {
		return rowsOf(this.ports.store.rows(), id).filter(
			(one) => ROW_RULES[one.kind].writer === writer,
		);
	}

	/**
	 * A start of task `id` failed (`verb`): its `start_failed` row, counting how
	 * many in a row, its rungs kept. An agent bound takes it off
	 * (`TaskStore.bind`), and, where nobody held the task as it failed, an
	 * Agent that holds it since (`startAnswered`): beside a member, it was
	 * another's start.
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

	/** An open Agent holds task `id`: a start that failed with nobody there is over. */
	startAnswered(id: TaskId): void {
		this.#setRow(taskSubject(id), "start_failed", (was) =>
			was?.marks === "beside a member" ? was : undefined,
		);
	}

	/**
	 * The work that held task `id`'s cleanup was read gone: its
	 * `cleanup_leftovers` is over. The task is ended by that, and an ended
	 * task's pass writes no notices, so it is taken off here: work left there
	 * again before the cleanup has run is told from the first rung.
	 */
	leftoversGone(id: TaskId): void {
		this.#setRow(taskSubject(id), "cleanup_leftovers", () => undefined);
	}

	/** The stops of task `id`'s members at a usage limit (`usage_limit`), one row each: since `at`, until `until`. */
	limits(id: TaskId): readonly LimitRow[] {
		return limitRows(rowsOf(this.ports.store.rows(), id));
	}

	/** Of task `id`'s `limits`, the one that ends last: what the task waits on. One with no reset known ends after any that has one. */
	limitOf(id: TaskId): LimitRow | undefined {
		return lastLimit(this.limits(id));
	}

	/** Task `id`'s `limits`, as `change` makes them. */
	setLimits(
		id: TaskId,
		change: (rows: readonly LimitRow[]) => readonly Row[],
	): void {
		this.ports.store.setRows(
			(one) => isTask(one.subject, id) && one.kind === "usage_limit",
			(rows) => change(limitRows(rows)),
		);
	}

	/** The one row of `kind` about `subject`, as `change` makes it; undefined: gone. */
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

	/** Task `id`'s rows that `writer` writes, replaced by what `change` makes of them. */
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

	/** The ledger's rows of `kind`, about whatever subject. */
	rows<K extends RowKind>(kind: K): readonly Row<K>[] {
		return rowsOfKind(this.ports.store.rows(), kind);
	}

	/**
	 * Rule `kind`'s rows once it found `holding` and could not read
	 * `notRead` (`rowsNow`: those stand as they are); those due now of
	 * what it read are returned, for the caller to say (`LeaderLines.say`): under
	 * their limit. Nothing waits to go anywhere else.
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

	/** The ledger's rows of `kind`, replaced by what `change` makes of them. */
	setRows(
		kind: RowKind,
		change: (rows: readonly Row[]) => readonly Row[],
	): void {
		this.ports.store.setRows((one) => one.kind === kind, change);
	}

	/**
	 * Task `task`'s mutes (`Task.suppressed`) whose condition is read false:
	 * no row of the ledger stands under it any more — over, so the event,
	 * holding again, is told again (docs/orchestrator.md, "Muting an
	 * event"). A `suppress_event` still waiting whose event stands no more
	 * is withdrawn: there is nothing left to mute. A row kept while its
	 * source was not read still stands, so an unread source ends nothing.
	 * Logged.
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
				`[suppress] ${taskMark(task.id)}: the mute of ${one.event}${one.subject === "" ? "" : ` on ${one.subject}`} is over: its condition was read false (muted by ${raisedRef(one.by)})`,
			);
	}

	/** The row of each of `given` told on rung `to` now, saying its text, to `by`; by a turn that `failed`, told to nobody. */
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
	 * What task `id`'s member was told since `since` never reached it (its
	 * start was let go): that rung taken off, told again later.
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
	 * The ladder of event `condition` started again: read again at
	 * quiescence and, still holding, told from its first responder, as a new
	 * event; gone, nothing.
	 */
	ladderAgain(condition: Condition): void {
		this.ports.store.setRows(
			(one) => sameCondition(one, condition),
			(rows) => rows.map((one) => withRungs(one, [])),
		);
	}

	/** The wait it must not make that agent `agentId` was told of (`waitFound`), until it is over. */
	waitTold(agentId: AgentId): Row<"illegal_wait"> | undefined {
		return this.rows("illegal_wait").find(
			({ subject }) => subject.kind === "agent" && subject.id === agentId,
		);
	}

	/**
	 * Member `agentId` found waiting as it must not:
	 * told so once (`tell`), and each time it is found so again DevHub's
	 * 困りごと says how (`report`; one open at a time). Its work is never
	 * stopped for it. How a wait is seen, and when it is looked at again, is
	 * the watch's (`WaitChecks`); that it was told is
	 * the `illegal_wait` row here, so a restart tells nobody twice. The row's
	 * `count` is how often it was found.
	 */
	waitFound(
		agentId: AgentId,
		found: {
			/** The digest of the agent's last words and calls. */
			readonly marks: string;
			readonly text: string;
			/** Since when it waits. */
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

	/** Agent `agentId` no longer waits as it must not: found so again, it is told afresh. */
	waitOver(agentId: AgentId): void {
		this.#setRow(
			{ kind: "agent", id: agentId },
			"illegal_wait",
			() => undefined,
		);
	}

	/** A one-off for the main leader about no task (`withOneOffs`): a row, until it is said. */
	addOneOff<K extends OneOffKind>(kind: K, each: readonly MarksOf[K][]): void {
		this.setRows(kind, (rows) =>
			withOneOffs(rows, kind, each, this.ports.now()),
		);
	}

	/**
	 * Whether an escalation stands for `condition` now: raised already, and
	 * not raised twice (`TaskStore.raiseByDevhub` refuses a second). Not a
	 * hold: what else is told about its subject is the judgment's (`judge`).
	 */
	raisedAlready(condition: Condition): boolean {
		const { store } = this.ports;
		return raisedFor(condition, store.escalations(), store.troubles());
	}

	/** Task `id`'s rows whose last rung is a leader turn that failed: told by nobody since. */
	failedRungs(id: TaskId): readonly Row[] {
		return rowsOf(this.ports.store.rows(), id).filter(lastRungFailed);
	}

	/** The rungs a failed leader turn left on the rows of `conditions` taken off: told on that rung again. */
	tellAgain(conditions: readonly Condition[]): void {
		this.ports.store.setRows(
			(one) => isAmong(conditions, one),
			(rows) => rows.map(withoutFailedRungs),
		);
	}

	/**
	 * DevHub's observations about each open task
	 * (`InvariantReading.observations`), recorded as its rows to its member
	 * (`rowsNow`): one not there yet, or a count past the highest
	 * recorded (more unresolved threads), waits for the member; one whose
	 * condition is gone is dropped, delivered or not. One that is quiet
	 * (DevHub's side or the person — the viewer — wrote it), or a card's comments first read (a
	 * baseline, not news), is recorded as said. One it could not read now
	 * (`TaskObservations.notRead`: a card not read — none before GitHub's
	 * first complete reading —, a pull request's details or REST's signals
	 * not read yet) stands as it is. Recorded in every mode: off, and a
	 * terminal bound, stop only the telling (`judge`), never the observing,
	 * so the turn-on finds them standing.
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
