import { quoted } from "../../model/markdownQuote.js";
import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { gitHubItemUrl } from "../../model/github.js";
import type { EscalationAsked, Escalations } from "./escalations.js";
import { agentTurnDone } from "../../model/agentStatus.js";
import { agentOfTask } from "../../model/taskAgents.js";
import { sha256Hex } from "../../model/sha256.js";
import type { AgentId, TaskId } from "../../model/ids.js";
import { taskTag, taskMark } from "../../model/orchestrationNumbers.js";
import type { ClosedTask } from "../../model/archive.js";
import { cutTo } from "../../model/cutText.js";
import { shortId } from "../../model/idNames.js";
import { escalationRef } from "../../model/raised.js";
import type { Agent } from "../../model/agent.js";
import { turnReadable } from "../../model/turns.js";
import { failureText, reasonOf } from "../../model/failure.js";
import type { DoneMode } from "../../model/configTables/workflows.js";
import { doneUnasked, stateIn } from "../../model/projectWorkflow.js";
import {
	EscalationError,
	TITLE_LIMIT,
	type LabelledLinks,
} from "../../model/escalationChecks.js";
import {
	kindOptions,
	DONE_YES,
	DONE_CLOSES,
} from "../../model/escalationKinds.js";
import { escalatedOn, type Escalation } from "../../model/escalations.js";
import {
	type TaskEnd,
	type Task,
	type CleanupHold,
	cleanupHoldOf,
	type Leftover,
	type TaskWorktree,
	cleanupHeld,
	leftoverLine,
	withWorktrees,
	leftoversText,
} from "../../model/tasks.js";
import { agentsTaken } from "../../model/taskPresence.js";
import { judge, loopCondition } from "../../model/loop.js";
import { type TaskMoment, isEnding } from "../../model/taskMoment.js";
import { PlanError } from "../../model/plan.js";
import { STEP_UNDECIDED } from "../../model/wait.js";
import {
	type TroubleFiling,
	troubleOpen,
	holdsNothing,
} from "../../model/troubles.js";
import type { TaskStore } from "./taskStore.js";
import type { Ledger } from "./ledger.js";
import { reasonIn, Refusal } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { sweptSince } from "../../model/passTimes.js";
import type { MemberRuns } from "./runBackground.js";
import type { TaskCards } from "./taskCards.js";
import type { CardReads } from "./cardReads.js";
import type { TaskActs } from "./taskActs.js";
import type { WorkflowMoves } from "./workflowMoves.js";
import type { ModeSwitch } from "./modeSwitch.js";
import type { KindReadings } from "./conditions.js";
import type { Members } from "./members.js";
import type { MemberStops } from "./memberStops.js";
import type { EventDispatcher } from "./eventDispatcher.js";
import { stoppedOn } from "../../model/memberState.js";
import type { ForkPool } from "./forks.js";
import { CLEANUP_SHOWS } from "../../model/verbCards.js";

const STILL_RUNNING = "動いているものがある (メンバーの作業か起動)";

const CLEANING_UP = "は後片付けの途中: 終わるのを待つ";
const cleaningUp = (name: string) => new PlanError(`${name} ${CLEANING_UP}`);

/**
 * A cleanup refused at work left in the task's worktrees: nothing was stopped
 * or removed. `leftovers`: what is left, one per thing, as
 * `CleanupHold.leftovers` says.
 */
export class LeftoverWork extends Refusal {
	constructor(readonly leftovers: readonly Leftover[]) {
		super(
			`タスクの worktree に残っている作業がある: ${leftoversText(leftovers)}`,
		);
	}
}

/** `state`: `Project の「name」`. */
interface Unconfirmed {
	readonly state: string;
	readonly done: Exclude<DoneMode, "confirm">;
}

/** Raised on the task already. */
class CleanupFailed extends EscalationError {}

/**
 * Held at its worktrees' leftovers (`Task.cleanupHold`): the leader's to
 * settle, given as a notice.
 */
class CleanupHeld extends PlanError {}

/**
 * Whether `error` stopped a cleanup and is kept on its task already: nothing is
 * lost of it.
 */
function isKept(error: unknown): boolean {
	return error instanceof CleanupHeld || error instanceof CleanupFailed;
}

export interface TaskEndingsPorts
	extends Pick<OrchestratorLoop, "now" | "observe"> {
	readonly host: Pick<
		OrchestratorServicePorts,
		"finishTaskWork" | "log" | "taskWorktrees" | "readLeftovers" | "settings"
	>;
	readonly store: Pick<
		TaskStore,
		| "taskMark"
		| "close"
		| "escalationsOf"
		| "openTaskOf"
		| "pickAgent"
		| "requireTask"
		| "setEnding"
		| "task"
		| "tasks"
		| "troublesOf"
	>;
	readonly ledger: Pick<Ledger, "leftoversGone">;
	readonly cards: TaskCards;
	readonly cardReads: CardReads;
	readonly acts: TaskActs;
	readonly moves: WorkflowMoves;
	readonly modes: ModeSwitch;
	readonly members: Members;
	readonly stops: MemberStops;
	readonly escalations: Escalations;
	readonly events: EventDispatcher;
	readonly runs: MemberRuns;
	readonly taskLeft: ForkPool["taskLeft"];
}

type Decided = Pick<CleanupHold, "why" | "note">;

/** What came of a `task done`. */
export type TaskDone =
	| {
			readonly kind: "closed";
			readonly closed: ClosedTask;
			/** Closed unconfirmed in this state. */
			readonly unconfirmed?: Unconfirmed;
	  }
	| {
			readonly kind: "declared";
			readonly escalation: Escalation;
			readonly note?: string;
	  }
	| {
			/** Nothing to do: closed meanwhile, or its cleanup under way. */
			readonly kind: "already";
			readonly already: "done" | "ending";
	  };

/** A task's end (`docs/orchestrator.md`, "Completion"). */
export class TaskEndings {
	constructor(private readonly ports: TaskEndingsPorts) {}

	/** Completed or dropped. */
	readonly #cleaning = new Set<TaskId>();

	/**
	 * What keeps task `task` from being closed by its workflow now, in words;
	 * empty: closed. A task with no workflow is never closed by it: its `task
	 * done` raises `done`.
	 */
	#completionMissing(task: Task): readonly string[] {
		const read = this.ports.cards.taskWorkflow(task);
		if (read === undefined)
			return [
				`ワークフローがない (作業は自由): 終わったら task done で完了を報告する (${DONE_CLOSES})`,
			];
		if (read.reading.kind !== "matched")
			return [
				`${read.project} の工程が未確定 (${STEP_UNDECIDED}: ${this.ports.cardReads.undecidedWords(task, read.reading)})`,
			];
		if (read.reading.state.done !== "auto")
			return [
				`工程は ${read.project} の「${read.reading.state.name}」で、DevHub が閉じる (done = "auto") 工程ではない`,
			];
		return [];
	}

	/**
	 * What the master should know of task `task`'s workflow state when its work is
	 * declared done; undefined when nothing. Never a refusal: no state leaves an
	 * agent stuck.
	 */
	#doneNote(task: Task): string | undefined {
		const read = this.ports.cards.taskWorkflow(task);
		if (read === undefined)
			return this.ports.cards.issueUnread(task)
				? "工程はまだ決まっていません (Issue をまだ読めていません)。"
				: undefined;
		const reading = read.reading;
		if (reading.kind !== "matched")
			return `工程はまだ決まっていません (${read.project}: ${this.ports.cardReads.undecidedWords(task, reading)})。`;
		if (reading.state.done !== undefined) return undefined;
		const allowed = read.states
			.filter((one) => one.done !== undefined)
			.map((one) => `「${one.name}」`);
		return `工程は ${read.project} の「${reading.state.name}」のままです (完了を報告する工程: ${allowed.length === 0 ? "なし" : allowed.join("、")})。`;
	}

	cleaning(id: TaskId): boolean {
		return this.#cleaning.has(id);
	}

	/** Ended and not held: every pass closes it (`completeDue`). */
	ending(task: Task): boolean {
		return isEnding({ task, cleaning: this.cleaning(task.id) });
	}

	/** Whether its end is decided already, held at leftovers or not: nothing decides one again. */
	#endDecided(task: Task): boolean {
		return this.#cleaning.has(task.id) || task.cleanupHold !== undefined;
	}

	/**
	 * Task `id`, where an agent may still come to it: refused once it is closed or
	 * ended, when its agents are stopped and one more would be left running for
	 * nobody.
	 */
	taking(id: TaskId): Task {
		const task = this.ports.store.requireTask(id);
		if (this.ending(task)) throw cleaningUp(this.ports.store.taskMark(id));
		return task;
	}

	/**
	 * Off the task's own record (`Task.cleanupHold`), read again from its
	 * worktrees (`#readHeld`): not off the ledger, whose row an ended task's pass
	 * no longer writes.
	 */
	readonly kinds: KindReadings<"cleanup_leftovers"> = {
		cleanup_leftovers: {
			reads: (condition) => {
				const task = this.ports.store.openTaskOf(condition);
				const hold = task === undefined ? undefined : cleanupHeld(task);
				return hold !== undefined && cleanupDigest(hold) === condition.marks;
			},
		},
	};

	/**
	 * Written on it before anything runs: from now on the passes close it
	 * (`completeDue`) until it is closed. The first decision stands.
	 */
	decideEnd(task: Task, what: TaskEnd, decided: Decided): void {
		const at = this.ports.now();
		this.ports.store.setEnding(
			task.id,
			(was) =>
				was ??
				cleanupHoldOf({ what, why: decided.why, note: decided.note, at }),
		);
	}

	/**
	 * The cleanup that always follows completion and a drop (docs/orchestrator.md,
	 * "Completion").
	 * - Refused, before anything is stopped, while a worktree holds work
	 *   (`LeftoverWork`): held on the task, and throws `CleanupHeld`.
	 * - `discard` (`task cleanup --discard`): what is left is discarded with the
	 *   worktrees, except commits no branch has: those hold it as above, unless
	 *   the person was told of them when they deleted the task
	 *   (`TaskWorktree.looseTold`).
	 * - A step that fails is kept on the task (`TaskActs.actFailed`) and throws
	 *   `CleanupFailed`: the passes run it again at its time, doing what is left.
	 */
	async #cleanup(
		task: Task,
		what: TaskEnd,
		decided: Decided,
		discard: boolean,
	): Promise<readonly string[]> {
		const tag = taskTag(task);
		this.ports.host.log(
			`[task.cleanup] ${tag}: ${what}の後片付けを始める${discard ? " (残っている作業は捨てる)" : ""}`,
		);
		// Read from the task, so a cleanup run again for it (a retry, the next pass)
		// keeps them too.
		const keep =
			this.ports.store.task(task.id)?.cleanupHold?.keepWorktrees === true;
		let steps: readonly string[];
		try {
			steps = await this.ports.host.finishTaskWork({
				id: task.id,
				agentIds: task.agents.map((one) => one.agentId),
				worktrees: keep ? [] : await this.#cleanupWorktrees(task.id),
				...(discard ? { discard: true as const } : {}),
				...(keep ? { keepWorktrees: true as const } : {}),
			});
		} catch (error: unknown) {
			if (error instanceof LeftoverWork) {
				this.#holdCleanup(task, what, decided, error.leftovers);
				throw new CleanupHeld(
					`${tag} は${what}に決まったが、worktree に作業が残っているので後片付けを止めた (何も捨てていない。タスクは後片付け待ち): ${leftoversText(error.leftovers)}`,
				);
			}
			const why = reasonOf(error);
			this.ports.host.log(`[task.cleanup] ${tag}: 止まった: ${why.message}`);
			this.ports.modes.note({
				type: "task.finish_failed",
				line: `[task.finish_failed] ${tag}: ${what}にできなかった: ${why.message}`,
				event: { type: "task.finish_failed", task: task.id, why: why.message },
			});
			this.ports.acts.actFailed(task.id, "cleanup", why);
			const { message, shown } = reasonIn(
				why,
				(said) => `${tag} はまだ${what}にしていない: ${said}`,
			);
			throw new CleanupFailed(message, shown);
		}
		for (const step of steps)
			this.ports.host.log(`[task.cleanup] ${tag}: ${step}`);
		return steps;
	}

	/**
	 * Those its decision holds and those found now, written on the decision before
	 * anything of it is stopped.
	 */
	async #cleanupWorktrees(id: TaskId): Promise<readonly TaskWorktree[]> {
		const found = await this.ports.host.taskWorktrees(id);
		const hold = this.ports.store.task(id)?.cleanupHold;
		const held = hold?.worktrees ?? [];
		const worktrees = withWorktrees(held, found);
		if (hold !== undefined && worktrees.length > held.length)
			this.ports.store.setEnding(id, () => ({ ...hold, worktrees }));
		return worktrees;
	}

	/** Nothing is discarded and nothing raised to the person. */
	#holdCleanup(
		task: Task,
		what: TaskEnd,
		decided: Decided,
		leftovers: readonly Leftover[],
	): void {
		const tag = taskTag(task);
		const why = `worktree に残っている作業: ${leftoversText(leftovers)}`;
		this.ports.host.log(
			`[task.cleanup] ${tag}: ${what}の後片付けを止めた (後片付け待ち、リーダーに通知): ${why}`,
		);
		this.ports.modes.note({
			type: "task.finish_failed",
			line: `[task.finish_failed] ${tag}: ${what}にできなかった (後片付け待ち): ${why}`,
			event: { type: "task.finish_failed", task: task.id, why },
		});
		const at = this.ports.now();
		this.ports.store.setEnding(task.id, (was) =>
			cleanupHoldOf(
				{ what, why: decided.why, note: decided.note, leftovers, at },
				was,
			),
		);
	}

	/**
	 * `task cleanup T [--discard]`: the close or drop decided is run again.
	 * Refused on a task whose cleanup holds nothing, and while anything runs for
	 * it (its member committing what is kept: wait for it).
	 */
	async cleanupTask(id: TaskId, discard: boolean): Promise<TaskEnd> {
		const task = this.ports.store.requireTask(id);
		const name = this.ports.store.taskMark(id);
		const hold = cleanupHeld(task);
		if (hold === undefined)
			throw new PlanError(
				`${name} の後片付けは止まっていない: task cleanup は、完了か外すと決まったのに worktree に残った作業で後片付けが止まったタスク (${CLEANUP_SHOWS}) のもの`,
			);
		if (this.#cleaning.has(id)) throw cleaningUp(name);
		if (this.#runsFor(id))
			throw new PlanError(
				`${name} はまだ片付けられない: ${STILL_RUNNING}。コミットや push を頼んだなら、それが終わってから task cleanup ${String(task.number)}`,
			);
		const by = `task cleanup${discard ? " --discard" : ""}`;
		this.ports.host.log(
			`[task.cleanup] ${name}「${task.title}」: ${by} (${hold.what}: ${hold.why})`,
		);
		// The decision's own words stay the hold's: held again, it says what
		// was decided, not how often it was tried.
		await this.#end(task, hold.what, hold, discard);
		return hold.what;
	}

	/**
	 * Whether anything runs for task `id` now — its member at work (a commit asked
	 * for), words on their way to it, a start: a held cleanup is neither run nor
	 * read again meanwhile.
	 */
	#runsFor(id: TaskId): boolean {
		return (
			this.ports.members.busyTasks().has(id) ||
			this.ports.runs.working(id) ||
			this.ports.members.starting(id)
		);
	}

	/**
	 * The person's 「再試行」 on the report a held cleanup stands under: tried again
	 * now. While anything runs for the task, the hold is read again once it stops
	 * instead: nothing is stopped under it.
	 */
	retryHeld(id: TaskId): void {
		const task = this.ports.store.task(id);
		const hold = task === undefined ? undefined : cleanupHeld(task);
		if (task === undefined || hold === undefined || this.#cleaning.has(id))
			return;
		this.#heldReads.delete(id);
		if (this.#runsFor(id)) {
			this.ports.host.log(
				`[task.cleanup] ${taskTag(task)}: 再試行: 動いているものがあるので、止まってから worktree を読み直す`,
			);
			return;
		}
		this.ports.host.log(
			`[task.cleanup] ${taskTag(task)}: 再試行: ${hold.what}の後片付けをもう一度 (何も捨てない)`,
		);
		this.#unattended(id, "再試行の後片付け", this.#end(task, hold.what, hold));
	}

	/**
	 * docs/orchestrator.md, "Completion": the hold is level. A read that fails is
	 * logged and leaves the hold as it was.
	 */
	#readHeld(task: Task, hold: CleanupHold): void {
		const last = this.#heldReads.get(task.id);
		if (last?.kind === "reading") return;
		if (!sweptSince(Math.max(hold.at, last?.at ?? 0), this.ports.now())) return;
		if (this.#runsFor(task.id)) return;
		const id = task.id;
		const tag = taskTag(task);
		this.#heldReads.set(id, { kind: "reading" });
		const settle = (left: readonly Leftover[] | undefined): void => {
			this.#heldReads.set(id, { kind: "read", at: this.ports.now() });
			const was = this.ports.store.task(id);
			const still = was === undefined ? undefined : cleanupHeld(was);
			// Settled meanwhile (task cleanup, a retry, closed): not this read's.
			if (
				left === undefined ||
				still === undefined ||
				this.#cleaning.has(id) ||
				cleanupDigest(still) !== cleanupDigest(hold)
			)
				return;
			const read: CleanupHold = { ...still, leftovers: left };
			if (cleanupDigest(read) === cleanupDigest(hold)) return;
			this.ports.host.log(
				left.length === 0
					? `[task.cleanup] ${tag}: worktree に残っていた作業がなくなった: 決まっていた${hold.what}にする`
					: `[task.cleanup] ${tag}: worktree に残っている作業が変わった: ${leftoversText(left)}`,
			);
			this.ports.store.setEnding(id, () => ({
				...read,
				at: this.ports.now(),
			}));
			if (left.length === 0) this.ports.ledger.leftoversGone(id);
			this.ports.observe();
		};
		const leftIn = (worktrees: readonly TaskWorktree[]) =>
			this.ports.host.readLeftovers({
				id,
				agentIds: task.agents.map((one) => one.agentId),
				worktrees,
			});
		void this.#cleanupWorktrees(id)
			.then(leftIn)
			.then(
				(left) => {
					settle(left);
				},
				(error: unknown) => {
					this.ports.host.log(
						`[task.cleanup] ${tag}: worktree を読み直せなかった (後片付け待ちのまま): ${failureText(error)}`,
					);
					settle(undefined);
				},
			);
	}

	/** Memory: a restart reads again. */
	readonly #heldReads = new Map<
		TaskId,
		| { readonly kind: "reading" }
		| { readonly kind: "read"; readonly at: number }
	>();

	/** What is missing, in words; empty: closed. */
	async evaluateCompletion(
		id: TaskId,
		why: string,
	): Promise<{
		readonly missing: readonly string[];
		readonly closed?: ClosedTask;
	}> {
		const task = this.ports.store.task(id);
		if (task === undefined) return { missing: [] };
		if (this.#cleaning.has(id))
			return {
				missing: [`${this.ports.store.taskMark(id)} ${CLEANING_UP}`],
			};
		const missing = this.#completionMissing(task);
		if (missing.length > 0) return { missing };
		const reading = this.ports.cards.taskWorkflow(task)?.reading;
		const { closed } = await this.#end(task, "完了", {
			why,
			note: stateIn(reading)?.name,
		});
		return closed === undefined ? { missing: [] } : { missing: [], closed };
	}

	/**
	 * Task `task` ended now, whatever its workflow says: the end decided on it,
	 * the cleanup (its `steps`), then it leaves the store, what was open on it
	 * settled. `closed`: it, as it closed; none when it was gone already.
	 */
	async #end(
		task: Task,
		what: TaskEnd,
		decided: Decided,
		discard = false,
	): Promise<{
		readonly steps?: readonly string[] | undefined;
		readonly closed?: ClosedTask;
	}> {
		const { id } = task;
		const said = `[task.${what === "完了" ? "done" : "drop"}] ${taskTag(task)}`;
		this.ports.host.log(`${said}: ${what}にする (${decided.why})`);
		this.#cleaning.add(id);
		this.decideEnd(task, what, decided);
		let steps: readonly string[] | undefined;
		try {
			steps = await this.#cleanup(task, what, decided, discard);
		} catch (error: unknown) {
			this.#cleaning.delete(id);
			// Held: the leader's notice and the board's 後片付け待ち read now.
			// Failed: when it is run again, and the report on it (`StalledTasks.step`).
			if (isKept(error)) this.ports.observe();
			throw error;
		}
		// With its leaving, in one go: no pass finds it open and not cleaning.
		this.#cleaning.delete(id);
		const store = this.ports.store;
		if (store.task(id) === undefined) return { steps };
		const closed = store.close(
			id,
			{ what, note: decided.note },
			this.ports.now(),
		);
		// What waits for the leader about one dropped goes with it, before
		// anything is said of its leaving.
		if (what === "外す") this.ports.taskLeft(id);
		this.ports.host.log(`${said}: ${what}にした`);
		// What waits on it may be runnable now.
		this.ports.observe();
		return { steps, closed };
	}

	/**
	 * Task `taskId`'s close or drop that DevHub runs by itself (`what`: an
	 * evaluation, a rule), not awaited. A cleanup held or failed is kept on the
	 * task already; anything else that stopped it is kept the same way — never
	 * dropped, and run again by the passes.
	 */
	#unattended(taskId: TaskId, what: string, work: Promise<unknown>): void {
		void work.catch((error: unknown) => {
			if (isKept(error)) return;
			this.ports.acts.actFailed(
				taskId,
				"cleanup",
				reasonIn(reasonOf(error), (why) => `${what}が止まった: ${why}`),
			);
			this.ports.observe();
		});
	}

	/**
	 * docs/orchestrator.md, "Completion". A held cleanup is never run again on
	 * every pass.
	 */
	completeDue(): void {
		const store = this.ports.store;
		for (const [id, read] of [...this.#heldReads]) {
			const task = store.task(id);
			if (
				read.kind !== "reading" &&
				(task === undefined || cleanupHeld(task) === undefined)
			)
				this.#heldReads.delete(id);
		}
		for (const task of store.tasks()) {
			if (this.#cleaning.has(task.id)) continue;
			if (!this.ports.acts.actDue(task, "cleanup")) continue;
			const held = cleanupHeld(task);
			if (held !== undefined) {
				this.#readHeld(task, held);
				continue;
			}
			const decided = task.cleanupHold;
			if (decided !== undefined) {
				this.#unattended(
					task.id,
					`決まっていた${decided.what}`,
					this.#end(task, decided.what, decided),
				);
				continue;
			}
			// Out of a state it may not leave yet: not closed by the reading.
			if (this.ports.moves.breachOf(task) !== undefined) continue;
			if (this.#completionMissing(task).length > 0) continue;
			this.#unattended(
				task.id,
				"完了の評価",
				this.evaluateCompletion(task.id, "ワークフローが完了"),
			);
		}
	}

	/** A trouble that says the task stands still holds nothing (`holdsNothing`). */
	#holdsOpen(id: TaskId): boolean {
		const store = this.ports.store;
		return (
			escalatedOn(store.escalationsOf(id)) ||
			store
				.troublesOf(id)
				.some((one) => troubleOpen(one) && !holdsNothing(one, id))
		);
	}

	/**
	 * A tracking task (docs/orchestrator.md, "Tracking tasks") is closed once
	 * nothing is open on it. Level: read each pass.
	 */
	closeTracking(): void {
		const store = this.ports.store;
		for (const task of store.tasks()) {
			if (task.tracking !== true) continue;
			if (this.#endDecided(task)) continue;
			// A separate trouble's task stays until the report is handled.
			if (this.#holdsOpen(task.id)) continue;
			this.#unattended(
				task.id,
				"追跡用タスクを閉じる",
				this.#end(task, "完了", { why: "その報告が閉じた" }),
			);
		}
	}

	/**
	 * `task done T --body -` (docs/orchestrator.md, "Completion"). A task done
	 * already, or being cleaned up, changes nothing and says so (`already`): never
	 * an error.
	 */
	async finishTask(
		id: TaskId,
		report: Pick<EscalationAsked, "markdown" | "raisedBy" | "visual"> &
			Partial<Pick<EscalationAsked, "title"> & LabelledLinks> & {
				/** The agent that ran `task done`: the contact, when it is one of the task's. */
				readonly agentId?: AgentId;
				readonly contact?: AgentId;
			},
	): Promise<TaskDone> {
		const task = this.ports.store.requireTask(id);
		if (this.ending(task)) return { kind: "already", already: "ending" };
		if (task.ephemeral === true || task.tracking === true) {
			const { closed } = await this.#end(task, "完了", {
				why: "task done",
				note: report.markdown,
			});
			if (closed === undefined) return { kind: "already", already: "done" };
			return { kind: "closed", closed };
		}
		const note = this.#doneNote(task);
		const unconfirmed =
			note === undefined ? this.#doneUnconfirmed(task) : undefined;
		if (unconfirmed !== undefined) {
			const closed = await this.#closeUnconfirmed(task, unconfirmed, report);
			if (closed === undefined) return { kind: "already", already: "done" };
			return { kind: "closed", closed, unconfirmed };
		}
		const member = agentOfTask(task, report.agentId) !== undefined;
		// Never asked for: the leader declaring its member's work done answers for
		// that member.
		const contactId =
			report.contact ??
			(member ? report.agentId : this.ports.store.pickAgent(id)?.agent.agentId);
		const raised = this.ports.escalations.raise({
			taskId: id,
			title: report.title ?? cutTo(`完了の報告: ${taskTag(task)}`, TITLE_LIMIT),
			// The state, where it does not say done, at the head: the master
			// reads it before 「完了」.
			markdown:
				note === undefined
					? report.markdown
					: `${quoted(note)}\n\n${report.markdown}`,
			links: report.links ?? [],
			...(report.linkLabels === undefined
				? {}
				: { linkLabels: report.linkLabels }),
			kind: "done",
			origin: member ? "member" : "leader",
			options: kindOptions("done") ?? [],
			...(contactId === undefined ? {} : { agentId: contactId }),
			...(report.raisedBy === undefined ? {} : { raisedBy: report.raisedBy }),
			...(report.visual === undefined ? {} : { visual: report.visual }),
		});
		this.ports.host.log(
			`[task.done] ${this.ports.store.taskMark(id)}: done declared: draft ${escalationRef(raised.number)}, shown once its raiser stops${note === undefined ? "" : ` (${note})`}`,
		);
		return {
			kind: "declared",
			escalation: raised,
			...(note === undefined ? {} : { note }),
		};
	}

	/**
	 * The workflow state where task `task`'s `task done` closes it at once,
	 * unconfirmed by the master; undefined: it asks the master, or no workflow.
	 */
	#doneUnconfirmed(task: Task): Unconfirmed | undefined {
		const read = this.ports.cards.taskWorkflow(task);
		const state = stateIn(read?.reading);
		if (read === undefined || state === undefined) return undefined;
		const done = doneUnasked(state);
		return done === undefined
			? undefined
			: { state: `${read.project} の「${state.name}」`, done };
	}

	/**
	 * The master's 「完了」 given in advance by the settings, so what it does is
	 * done now, then said in the log (who declared it, where, the setting) — with
	 * no `done` escalation, and nothing to the main leader.
	 */
	async #closeUnconfirmed(
		task: Task,
		where: Unconfirmed,
		report: Pick<TroubleFiling, "markdown" | "raisedBy">,
	): Promise<ClosedTask | undefined> {
		const tag = taskTag(task);
		const by = report.raisedBy;
		const name =
			by === undefined
				? undefined
				: (this.ports.members.agentNames().get(by) ??
					agentOfTask(task, by)?.name);
		const who =
			by === undefined
				? "呼び出し元の分からない task done"
				: `${name === undefined ? "" : `${name} `}(${shortId(by)}) の task done`;
		const state = where.state;
		const rule = `工程 ${state} は done = "${where.done}" (task done をマスターに確認しない)`;
		// Closed first: a cleanup that fails (work not pushed) leaves the
		// task open, its failure raised, and nothing said as closed.
		const { closed } = await this.#end(task, "完了", {
			why: `task done (${rule})`,
			note: report.markdown,
		});
		if (closed === undefined) return undefined;
		this.ports.host.log(
			`[task.done] ${tag}: done declared in ${state} (done = "${where.done}") by ${who}: closed without the master's 「${DONE_YES}」`,
		);
		return closed;
	}

	/**
	 * A timer's scratch task ends with its work (docs/orchestrator.md, "Ephemeral
	 * tasks"). A member whose last turn failed, was interrupted, stopped at a
	 * limit, or that went, has not ended its work: the task goes on as any, never
	 * closed as done. Whether it did (the pass moves on).
	 */
	ephemeralDone(moment: TaskMoment, agents: readonly Agent[]): boolean {
		const { task } = moment;
		if (
			task.ephemeral !== true ||
			judge(moment) !== "quiescent" ||
			loopCondition(moment) !== "no_progress"
		)
			return false;
		const taken = agentsTaken(task, this.ports.store.tasks(), agents);
		if (taken.length === 0 || !taken.every((one) => this.#endedNormally(one)))
			return false;
		// Its member worked on it since it was bound: one bound and never
		// given work has done nothing yet.
		if (
			!task.agents.some(
				(one) => one.workedAt !== undefined && one.workedAt >= one.boundAt,
			)
		)
			return false;
		if (this.#holdsOpen(task.id)) return false;
		this.ports.host.log(
			`[task.done] ${taskMark(task.number)}: an ephemeral task's member stopped with nothing open: closed`,
		);
		this.#unattended(
			task.id,
			"使い捨てのタスクを閉じる処理",
			this.#end(task, "完了", { why: "メンバーの番が終わった" }),
		);
		return true;
	}

	/**
	 * A conversation DevHub reads, at its prompt with nothing outstanding (`idle`:
	 * what works in the background, or ended there and is still to be told it, is
	 * `background`), its last turn completed, and nothing stopping it or being
	 * retried.
	 */
	#endedNormally(agent: Agent): boolean {
		return (
			turnReadable(agent) &&
			agentTurnDone(agent.workStatus) &&
			agent.reading.lastTurn?.outcome === "completed" &&
			!stoppedOn(agent) &&
			!this.ports.stops.retrying(agent.id)
		);
	}

	/** `drop = true` (docs/orchestrator.md, "Workflows"). */
	dropByWorkflow(): void {
		if (
			this.ports.host.settings().github.workflows === undefined ||
			!this.ports.cards.ready()
		)
			return;
		const store = this.ports.store;
		for (const task of store.tasks()) {
			if (this.#endDecided(task)) continue;
			const state = this.ports.cards.stateOf(task);
			if (state?.drop !== true) continue;
			// Out of a state it may not leave yet: not dropped by the reading.
			if (this.ports.moves.breachOf(task) !== undefined) continue;
			const why = `工程「${state.name}」は drop: DevHub が外した (GitHub はそのまま)`;
			this.#unattended(
				task.id,
				"工程の drop",
				this.#end(task, "外す", { why }),
			);
		}
	}

	/**
	 * The person's deletion (docs/orchestrator.md, "Deleting a task";
	 * `taskDeletion.ts` asks first): dropped as `task drop` drops it, but on the
	 * person's word, so whatever runs for it is stopped rather than waited for.
	 * The decision replaces any taken before (a close held at leftovers among
	 * them): the person's word is the last. `worktrees`: those they were asked
	 * about, open or closed, each with the commits no branch has they were told go
	 * with it, so the task leaves once all of them are gone.
	 */
	async deleteTaskByPerson(
		id: TaskId,
		how: Pick<CleanupHold, "worktrees"> & {
			readonly keepWorktrees: boolean;
			readonly discard: boolean;
		},
	): Promise<readonly string[]> {
		const task = this.ports.store.requireTask(id);
		const name = taskTag(task);
		if (this.#cleaning.has(id)) throw cleaningUp(name);
		if (this.ports.members.starting(id))
			throw new PlanError(
				`${name} のエージェントを起動しているところです。起動が終わってからもう一度試してください。`,
			);
		const why = how.keepWorktrees
			? "マスターがタスクを削除した (worktree は残す)"
			: "マスターがタスクとワークツリーを削除した";
		const at = this.ports.now();
		// No pass takes the decision up before `#end` runs it (it marks the
		// task cleaning itself, at once).
		this.#cleaning.add(id);
		this.ports.store.setEnding(id, () =>
			cleanupHoldOf({
				what: "外す",
				why,
				at,
				keepWorktrees: how.keepWorktrees,
				worktrees: how.worktrees,
			}),
		);
		this.ports.host.log(`[task.delete] ${name}: ${why}`);
		this.#cleaning.delete(id);
		const { steps = [] } = await this.#end(task, "外す", { why }, how.discard);
		this.ports.modes.note({
			type: "task.deleted",
			line: `[task.deleted] ${name}: ${why}${steps.length === 0 ? "" : ` (${steps.join("、")})`}`,
			event: { type: "task.deleted", task: id, why },
		});
		this.ports.events.turn({
			type: "task.notice",
			task: { id, number: task.number, title: task.title },
			text: `マスターが ${name} を削除しました (${how.keepWorktrees ? "worktree は残した" : "worktree も削除"})。${steps.length === 0 ? "" : `後片付け: ${steps.join("、")}。`}このタスクの作業はもう進めないでください。${task.issue === undefined ? "" : `Issue ${gitHubItemUrl(task.issue)} がまだ自分に割り当てられていれば、追跡されていない Issue として報告されますが、マスターが削除したタスクなので、頼まれない限り追跡し直さないでください。`}`,
			conditions: [],
			left: true,
		});
		return steps;
	}

	/**
	 * `task drop T` (docs/orchestrator.md, "Completion"): giving work up, not
	 * completing it. Only with nothing running: no agent of it at work, no
	 * member's run or start on it.
	 *
	 * Answered with the cleanup's steps (what was stopped, removed and left; none
	 * when nothing puts work away), so the reply never claims a stop or a removal
	 * that did not happen.
	 */
	async dropTask(
		id: TaskId,
	): Promise<{ readonly steps?: readonly string[] | undefined }> {
		const task = this.ports.store.requireTask(id);
		const name = this.ports.store.taskMark(id);
		if (this.#runsFor(id))
			throw new PlanError(
				`${name} は外せない: ${STILL_RUNNING}。終わってから外す (外すときに DevHub がエージェントを止め worktree を消す)`,
			);
		if (this.ending(task)) throw cleaningUp(name);
		this.ports.host.log(
			`[devhub] orchestrator: ${taskTag(task)}dropped by the leader`,
		);
		return this.#end(task, "外す", {
			why: "タスクを外した (リーダーの片付け)",
		});
	}

	retained(): Readonly<Record<string, number>> {
		return { cleaning: this.#cleaning.size };
	}
}

/** Marks that say whether it changed, without it. */
export function digestOf(text: string): string {
	return sha256Hex(text, 16);
}

/** What was decided and what is left: other leftovers are another hold. */
export function cleanupDigest(hold: CleanupHold): string {
	return digestOf(
		`${hold.what}\n${hold.leftovers.map(leftoverLine).join("\n")}`,
	);
}
