import { failureText } from "../../model/failure.js";
import { escalationRef } from "../../model/raised.js";
import {
	type Condition,
	sameCondition,
	taskCondition,
} from "../../model/condition.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import { linkKey } from "../../model/github.js";
import type { Troubles } from "./troubles.js";
import { isDraft } from "../../model/escalations.js";
import type { Task } from "../../model/tasks.js";
import { cardTreeOf } from "../../model/cardTree.js";
import { rowsOf } from "../../model/row.js";
import type { Stood, TaskMoment } from "../../model/taskMoment.js";
import { dueOf } from "../../model/taskState.js";
import {
	causeReport,
	holdsEscalation,
	onCause,
	ownReport,
	type OnCause,
} from "../../model/waitReports.js";
import {
	causeCondition,
	causeOf,
	causeReported,
	failedActIn,
	isCause,
	isStep,
	waitMarks,
	type Cause,
	type Due,
	type NextStep,
	type Wait,
} from "../../model/wait.js";
import { unshownOf } from "../../model/forMaster.js";
import { NetworkWatch } from "./networkWatch.js";
import {
	failedAct,
	needsPerson,
	triedNow,
	type FailedAct,
	type TaskAct,
} from "../../model/failedAct.js";
import {
	TROUBLE_BUTTONS,
	troubleOpen,
	troubleOn,
	onTasks,
	type Trouble,
} from "../../model/troubles.js";
import type { TaskStore } from "./taskStore.js";
import { readingIn } from "../../model/troubleReading.js";
import { taskCardUrls } from "./taskCards.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { PASS_GAP_MAX_MS } from "../../model/passTimes.js";
import { type TroubleRequest } from "./troubles.js";
import type { KindReadings } from "./conditions.js";
import type { TaskCards } from "./taskCards.js";
import type { CardReads } from "./cardReads.js";
import type { CardRereads } from "./cardRereads.js";
import type { TaskActs } from "./taskActs.js";
import type { CardHeads } from "./cardHeads.js";
import type { OwnFailures } from "./ownFailures.js";
import type { LeaderTurns } from "./leaderTurns.js";
import type { TaskTelling } from "./taskTelling.js";

/** The note on an escalation DevHub put on the board because nobody judged it (`#showStalled`). */
export const SCREENING_STALLED_NOTE =
	"代理判断が進まなかったので、DevHub がそのままマスターに出した";

/** The tasks a pass found on one cause they share, and how its report has each (`onCause`). */
interface OnOneCause {
	readonly cause: Cause;
	readonly tasks: Map<TaskId, OnCause>;
}

export interface StalledTasksPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "cardReadAt" | "log">;
	readonly store: Pick<
		TaskStore,
		| "openTaskOf"
		| "promote"
		| "release"
		| "rows"
		| "setFailures"
		| "setTrouble"
		| "task"
		| "troubles"
	>;
	readonly network: NetworkWatch;
	readonly leaderTurns: Pick<LeaderTurns, "forks">;
	readonly telling: Pick<TaskTelling, "forgetWords">;
	readonly cards: TaskCards;
	readonly cardReads: CardReads;
	readonly rereads: Pick<CardRereads, "freshDone">;
	readonly heads: Pick<CardHeads, "shownHeads">;
	readonly acts: TaskActs;
	readonly ownFailures: OwnFailures;
	readonly orchestratorAgentId: () => string | undefined;
	readonly troubles: () => Troubles;
	readonly now: () => number;
	readonly publish: () => void;
	readonly observe: () => void;
}

/**
 * The open tasks nothing moves (放置): since when, for which cause, and the
 * report that says it to the person (docs/orchestrator.md, "放置 is said with
 * what acts next").
 */
export class StalledTasks {
	constructor(private readonly ports: StalledTasksPorts) {}

	/**
	 * What stands still, as DevHub reads it (`Conditions`): as the last pass
	 * left the tasks; before the first one it is not read, so it stands.
	 * Raised by the pass itself (`step`, `sayCauses`).
	 */
	readonly kinds: KindReadings<"task_stalled" | "shared_cause"> = {
		task_stalled: {
			reads: (condition) => {
				const task = this.ports.store.openTaskOf(condition);
				if (task === undefined) return false;
				const act = failedActIn(condition.marks);
				if (act === undefined)
					return (
						this.#overdue === undefined ||
						this.#overdue.get(task.id) === condition.marks
					);
				// An act that keeps failing: off the task's own record, which a
				// restart keeps; on a cause others share, that one's report says it.
				const failed = failedAct(task.failedActs, act);
				return (
					failed !== undefined &&
					needsPerson(failed) &&
					causeOf(
						{ kind: "retry", failed },
						this.ports.orchestratorAgentId() !== undefined,
					) === undefined
				);
			},
		},
		shared_cause: {
			reads: (condition) => {
				const cause = causeReported(condition);
				return (
					cause !== undefined &&
					(this.#causes === undefined || this.#causes.has(waitMarks(cause)))
				);
			},
		},
	};

	/**
	 * How long the passes have found each 放置 task's one step due and not
	 * done (`step`). In memory: a launch starts off, and what stands is
	 * found again by its passes.
	 */
	readonly #stood = new Map<TaskId, Stood & { readonly seen: number }>();

	/** What of its own the last pass found each task overdue on (`waitMarks`); undefined before the first pass. */
	#overdue: Map<TaskId, string> | undefined;

	/**
	 * The tasks the last pass left on each cause they share, by its marks
	 * (`causeOf`); undefined before the first pass. `#found`: as the pass
	 * going on finds them.
	 */
	#causes: ReadonlyMap<string, OnOneCause> | undefined;
	#found = new Map<string, OnOneCause>();

	/** A pass begins: what its tasks stand still on together is found afresh. */
	passBegins(): void {
		this.#found = new Map();
	}

	/**
	 * What the pass has to bring on for a task (`dueOf`), before it acts
	 * (docs/orchestrator.md, "放置 is said with what acts next") — the one
	 * place that keeps 放置 from being a resting state. A step still due is
	 * counted as standing; what is overdue — whatever the task's state — is
	 * put before the person now: its own escalation when that is what stands
	 * still (`#showStalled`); else, on a cause others share (`causeOf`), the
	 * task is among those reported together once the pass has read them all
	 * (`sayCauses`); else its own report (`#raiseOwn`). No report on it
	 * holds the task (`holdsNothing`): the passes go on trying, and it goes
	 * once one finds the task moving. While the network is away nothing is
	 * read here: what stood stands as it did. Whether it was put before the
	 * person by this call (the pass moves on).
	 */
	step(moment: TaskMoment): boolean {
		if (moment.now.away) return false;
		const { task } = moment;
		const overdue = (this.#overdue ??= new Map<TaskId, string>());
		const due = this.#counted(moment);
		if (due?.overdue !== true) {
			overdue.delete(task.id);
			this.#keepOnCauses(moment, due);
			return false;
		}
		const { on } = due;
		const cause = causeOf(on, moment.now.leader !== undefined);
		if (cause === undefined) overdue.set(task.id, waitMarks(on));
		else overdue.delete(task.id);
		if (holdsEscalation(on) && this.#showStalled(moment, !isStep(on))) {
			this.#keepOnCauses(moment, undefined);
			// Its escalation says it: what failed is counted afresh from here.
			if (on.kind === "retry")
				this.ports.acts.endFailures(
					task.id,
					(one) => one.act === on.failed.act,
					"its escalation is before the person",
				);
			return true;
		}
		this.#keepOnCauses(moment, due);
		if (cause !== undefined) {
			this.#putOn(cause, task.id, "stands");
			return false;
		}
		return (on.kind === "retry" || isStep(on)) && this.#raiseOwn(task, on);
	}

	/**
	 * What `moment`'s task is due (`dueOf`), its step counted as standing for as
	 * long as the passes have found the same one.
	 */
	#counted(moment: TaskMoment): Due | undefined {
		const { id } = moment.task;
		const found = dueOf(moment);
		if (found === undefined || !isStep(found.on)) {
			this.#stood.delete(id);
			return found;
		}
		const at = this.ports.now();
		const on = waitMarks(found.on);
		const was = this.#stood.get(id);
		const gap = was === undefined ? 0 : at - was.seen;
		const stood =
			was?.on === on
				? {
						on,
						ms: was.ms + (gap > PASS_GAP_MAX_MS ? 0 : gap),
						seen: at,
					}
				: { on, ms: 0, seen: at };
		this.#stood.set(id, stood);
		return dueOf(moment, stood);
	}

	/**
	 * `moment`'s task kept on the open reports of the causes that have it, for as
	 * long as nothing has shown the cause gone for it (`onCause`). `due`: what
	 * the pass has to bring on for it.
	 */
	#keepOnCauses(moment: TaskMoment, due: Due | undefined): void {
		const { task } = moment;
		for (const one of this.ports.store.troubles()) {
			const cause = troubleOpen(one) ? causeReported(one.condition) : undefined;
			const was = troubleOn(one, task.id)
				? "stands"
				: one.resting?.includes(task.id) === true
					? "rests"
					: undefined;
			if (cause === undefined || was === undefined) continue;
			const how = onCause(
				cause,
				was,
				moment,
				due,
				this.#causeGone(task, cause, one.at),
			);
			if (how !== undefined) this.#putOn(cause, task.id, how);
		}
	}

	/** Task `id` put among those this pass finds on `cause`, as `how` says. */
	#putOn(cause: Cause, id: TaskId, how: OnCause): void {
		const marks = waitMarks(cause);
		const on = this.#found.get(marks);
		if (on === undefined)
			this.#found.set(marks, { cause, tasks: new Map([[id, how]]) });
		else on.tasks.set(id, how);
	}

	/**
	 * Whether something showed `cause`, reported at `since`, gone for task
	 * `task`: a leader is there; a profile ran a turn as the one that waits;
	 * GitHub answered for its cards since (gave them, or, of `github`, said
	 * that one is not there), or it links none that is on it. A read not made
	 * shows nothing, whatever let its failure go.
	 */
	#causeGone(task: Task, cause: Cause, since: number): boolean {
		if (cause.kind === "no_leader")
			return this.ports.orchestratorAgentId() !== undefined;
		if (cause.kind === "no_profile")
			return this.ports.leaderTurns.forks.profileFound(task.id);
		if (this.#failuresOn(task, cause).length > 0) return false;
		const { tree, classes } = this.ports.cards.cardsOf(task);
		const cards = [...tree.cards].filter(
			(key) => cause.kind === "github" || isCause({ kind: "card", key }, cause),
		);
		const answered = (key: string): boolean =>
			(this.ports.host.cardReadAt(key) ?? -Infinity) >= since ||
			(cause.kind === "github" &&
				this.#failuresOn(task, { kind: "card", key }).some(
					(one) => one.at >= since,
				));
		const unread = (key: string) =>
			classes.has(key) && classes.get(key) === undefined;
		return (
			cards.length === 0 ||
			(cards.some(answered) &&
				cards.every((key) => answered(key) || !unread(key)))
		);
	}

	/**
	 * The one report of each cause several tasks stand still on, as this pass
	 * found them (`step`, docs/orchestrator.md, "One cause, one report"):
	 * raised with the first of them, its tasks and its words kept as they are
	 * now — its words as they were while all of them rest —, closed by its
	 * reading once it has none (`ShownEscalations.closeGone`). A leader turn about no task that
	 * no profile can run is on the アプリ内通知.
	 */
	sayCauses(): void {
		// Not read by this pass: they stand as they did.
		if (this.ports.network.away) return;
		const store = this.ports.store;
		const now = this.ports.now();
		this.#causes = this.#found;
		const reported = (cause: Cause) =>
			store
				.troubles()
				.find(
					(one) =>
						troubleOpen(one) && isCause(causeReported(one.condition), cause),
				);
		for (const { cause, tasks: on } of this.#found.values()) {
			const ids = (how: OnCause) =>
				[...on].flatMap(([id, each]) => (each === how ? [id] : []));
			const tasks = ids("stands")
				.sort((a, b) => a - b)
				.flatMap((id) => store.task(id) ?? []);
			const resting = ids("rests");
			const open = reported(cause);
			const first = tasks[0];
			if (first === undefined) {
				if (open !== undefined)
					this.#setLevel(open, onTasks(open, [], resting) ?? open);
				continue;
			}
			const held = this.ports.leaderTurns.forks.held();
			this.#raiseLevel({
				taskId: first.id,
				tasks: tasks.map((one) => one.id),
				...(resting.length === 0 ? {} : { resting }),
				blocking: true,
				origin: "devhub",
				condition: causeCondition(cause),
				...causeReport(cause, {
					seen: open?.seen !== undefined,
					tasks,
					failed: tasks.flatMap((one) => this.#failuresOn(one, cause)),
					url: this.#cardUrl(tasks, cause),
					profiles: cause.kind === "no_profile" ? held : undefined,
					now,
				}),
			});
		}
		const noProfile = reported({ kind: "no_profile" });
		this.ports.ownFailures.observeNoProfile(
			noProfile !== undefined &&
				(noProfile.seen !== undefined || (noProfile.tasks ?? []).length > 0),
		);
	}

	/** Task `task`'s failures that stand on `cause`: its acts', and its unread cards'. */
	#failuresOn(task: Task, cause: Cause): readonly FailedAct[] {
		const leader = this.ports.orchestratorAgentId() !== undefined;
		const unread = this.ports.cardReads.unreadFailure(task);
		return [
			...(task.failedActs ?? []),
			...(unread === undefined ? [] : [unread]),
		].filter((failed) =>
			isCause(causeOf({ kind: "retry", failed }, leader), cause),
		);
	}

	/** The URL of the card `cause` is about, as one of `tasks` links it. */
	#cardUrl(tasks: readonly Task[], cause: Cause): string | undefined {
		return tasks
			.flatMap(taskCardUrls)
			.find((url) => isCause({ kind: "card", key: linkKey(url) }, cause));
	}

	/**
	 * Task `task`, which cannot go on without the person for a cause of its own
	 * (`on`), put before them: DevHub's trouble on it, saying what was tried
	 * and what the person can do (`ownReport`). Level: one stands per wait,
	 * for as long as the passes find it, and one on an act that fails on says
	 * its last try and its next.
	 */
	#raiseOwn(
		task: Task,
		on: NextStep | Extract<Wait, { readonly kind: "retry" }>,
	): boolean {
		const store = this.ports.store;
		const stood = this.#stood.get(task.id);
		const said = ownReport(
			task,
			on,
			{
				rungs: rowsOf(store.rows(), task.id)
					.flatMap((row) =>
						(row.rungs ?? []).map((rung) => ({
							to: rung.to,
							at: rung.at,
							...(rung.failed === true ? { failed: true as const } : {}),
							event: row.kind,
						})),
					)
					.sort((a, b) => a.at - b.at),
				...(on.kind !== "retry" && stood !== undefined
					? { stood: stood.ms }
					: {}),
			},
			{ now: this.ports.now() },
		);
		const report = {
			taskId: task.id,
			blocking: true,
			origin: "devhub" as const,
			...said,
			condition: taskCondition("task_stalled", task.id, waitMarks(on)),
		};
		return on.kind === "retry"
			? this.#raiseLevel(report)
			: this.ports.troubles().raiseByDevhub(report) !== undefined;
	}

	/**
	 * Report `request`, for a condition, raised — or the one that stands for
	 * it brought to what it says now: its tasks, and its words, unless someone
	 * revised them (what the reading added stays). Whether it was raised.
	 */
	#raiseLevel(
		request: TroubleRequest & { readonly condition: Condition },
	): boolean {
		if (this.ports.troubles().raiseByDevhub(request) !== undefined) return true;
		const stands = this.ports.store
			.troubles()
			.find(
				(one) =>
					troubleOpen(one) && sameCondition(one.condition, request.condition),
			);
		if (stands === undefined) return false;
		const revised = (stands.revisions?.length ?? 0) > 0;
		const on =
			request.tasks === undefined
				? stands
				: (onTasks(stands, request.tasks, request.resting) ?? stands);
		const { reason: _was, ...rest } = on;
		void _was;
		const now: Trouble = {
			...(request.reason === undefined
				? rest
				: { ...on, reason: request.reason }),
			...(revised
				? {}
				: {
						title: request.title,
						markdown: `${request.markdown}${readingIn(stands.markdown)}`,
					}),
		};
		this.#setLevel(stands, now);
		return false;
	}

	/** Report `was` as `now` says it, written only when that says something else. */
	#setLevel(was: Trouble, now: Trouble): void {
		if (JSON.stringify(now) !== JSON.stringify(was))
			this.ports.store.setTrouble(was.id, () => now);
	}

	/**
	 * `now`'s task's escalation that nobody brings on (`unshownOf`)
	 * brought on by DevHub: a draft shown though its raiser has not stopped
	 * (a member's goes to its screening, as any), one nobody judges put on the
	 * board as it is. It is the report: no trouble says beside it that it
	 * stood. `judging`: only one being judged, whose judge cannot be reached —
	 * a draft waits on its raiser, not on them. Whether there was one.
	 */
	#showStalled({ task, escalations }: TaskMoment, judging: boolean): boolean {
		const store = this.ports.store;
		const one = unshownOf(escalations);
		if (one === undefined || (judging && isDraft(one))) return false;
		const now = this.ports.now();
		if (isDraft(one))
			store.promote(one.id, now, this.ports.heads.shownHeads(task));
		else store.release(one.id, "devhub", SCREENING_STALLED_NOTE, now);
		this.#stood.delete(task.id);
		this.ports.host.log(
			`[escalation] ${escalationRef(one.id)} (%${String(task.id)}, ${one.kind}) stood still: ${isDraft(one) ? "its draft shown by DevHub, its raiser not stopped" : "not judged, put on the board by DevHub"}`,
		);
		this.ports.publish();
		return true;
	}

	/**
	 * A button on a report that tasks stand still, each of `on` with the acts
	 * of it that keep failing (none: a step that stood). Both set off what
	 * stands still again: the step counted afresh, its re-read and its last
	 * words read anew. Of an act that keeps failing, 「再試行」 tries it now —
	 * a delivery held for the leader is given to it —, and says so again at
	 * once if that fails; 「閉じる」 takes its failures off, as if it had never
	 * failed. 「再試行」 reads the tasks' cards now too.
	 */
	again(
		on: ReadonlyMap<TaskId, ReadonlySet<TaskAct>>,
		how: "retry" | "close",
	): void {
		const store = this.ports.store;
		const now = this.ports.now();
		const open = [...on].filter(([id]) => {
			const task = store.task(id);
			return task !== undefined && task.done === undefined;
		});
		for (const [id, acts] of open) {
			this.#stood.delete(id);
			this.#overdue?.delete(id);
			// A re-read that fails is what its own try makes again.
			if (!acts.has("read")) this.ports.rereads.freshDone(id);
			for (const row of rowsOf(store.rows(), id))
				this.ports.telling.forgetWords(row);
			if (acts.size === 0) continue;
			if (how === "close") {
				this.ports.acts.endFailures(
					id,
					(one) => acts.has(one.act),
					"its report closed",
				);
				continue;
			}
			store.setFailures(id, (failed) =>
				failed?.map((one) => (acts.has(one.act) ? triedNow(one, now) : one)),
			);
			if (acts.has("leader_turn")) this.ports.leaderTurns.forks.routeHeld(id);
		}
		this.ports.observe();
		if (how === "close" || open.length === 0) return;
		const names = open.map(([id]) => `%${String(id)}`).join(", ");
		void this.ports.cardReads
			.readCards({
				operation: `「${TROUBLE_BUTTONS.retry}」 on ${names} standing still`,
				tasks: open.map(([id]) => id),
				fresh: true,
				tolerate: true,
			})
			.then(
				() => {
					this.ports.observe();
				},
				(error: unknown) => {
					this.ports.host.log(
						`[loop] ${names}: cards could not be read again: ${failureText(error)}`,
					);
				},
			);
	}

	/**
	 * 「再試行」 on `report`, of `cause`, for every task it stands on
	 * (`again`): the cards that could not be read are read again; the
	 * leader turns no profile could run are started again. The report stays:
	 * it ends by what the tries show.
	 */
	causeAgain(report: Trouble, cause: Cause): void {
		const now = this.ports.now();
		const tasks = (report.tasks ?? [report.taskId]).flatMap(
			(id) => this.ports.store.task(id) ?? [],
		);
		const cards = new Set(
			tasks.flatMap((one) => [...cardTreeOf(one.issue, one.pulls).cards]),
		);
		const urls = this.ports.cardReads.tryNow(cards, cause, now);
		if (cause.kind === "no_profile") this.ports.leaderTurns.forks.retryHeld();
		this.again(
			new Map(
				tasks.map((one) => [
					one.id,
					new Set(this.#failuresOn(one, cause).map((failed) => failed.act)),
				]),
			),
			"retry",
		);
		if (urls.length > 0)
			this.ports.cardReads.readDue({ read: urls, unread: urls });
	}

	/** How long the passes have found task `id`'s next step due and not done. */
	stood(id: TaskId): Stood | undefined {
		return this.#stood.get(id);
	}

	/** Task `id` moved: its step is counted afresh. */
	moved(id: TaskId): void {
		this.#stood.delete(id);
	}

	/** Only what is held of a task that is open is kept. */
	keep(open: (id: TaskId) => boolean): void {
		for (const map of [this.#stood, this.#overdue ?? new Map<TaskId, string>()])
			for (const id of [...map.keys()]) if (!open(id)) map.delete(id);
	}

	/** What it holds by task (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return { stood: this.#stood.size, overdue: this.#overdue?.size ?? 0 };
	}
}
