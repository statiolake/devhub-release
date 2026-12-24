import {
	taskMark,
	taskTag,
	type TaskId,
} from "../../model/orchestrationIds.js";
import { failureText } from "../../model/failure.js";
import { isItemOpen } from "../../model/github.js";
import { sameProject } from "../../model/projectRef.js";
import {
	placementWords,
	primaryEntryPoint,
	readWorkflow,
	workflowBreach,
	moveHeldBy,
	workflowCandidates,
	workflowEntries,
	type WorkflowReading,
	type WorkflowBreach,
	type WorkflowPlacement,
} from "../../model/projectWorkflow.js";
import { stateSteps } from "../../model/configTables/workflows.js";
import { APPROVE_YES } from "../../model/escalationKinds.js";
import { approvalsAfterReading, type Task } from "../../model/tasks.js";
import { PlanError } from "../../model/plan.js";
import type { Finding } from "../../model/row.js";
import { taskCondition } from "../../model/condition.js";
import type { TaskStore } from "./taskStore.js";
import { injected } from "../../model/injectedTexts.js";
import { type TaskWorkflow, controllingIssue } from "./taskCards.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskCards } from "./taskCards.js";
import type { CardReads } from "./cardReads.js";
import type { Ledger } from "./ledger.js";

export interface WorkflowMovesPorts {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"settings" | "changeWorkflowPlacement" | "log"
	>;
	readonly store: Pick<
		TaskStore,
		"place" | "requireTask" | "setApprovals" | "tasks"
	>;
	readonly cards: TaskCards;
	readonly cardReads: Pick<CardReads, "readCards">;
	readonly ledger: Pick<Ledger, "recordOnce" | "addOneOff">;
	readonly now: () => number;
	readonly observe: () => void;
}

/**
 * A task's Issue moved through its Project's workflow (docs/orchestrator.md,
 * "Workflows"): entered into a state on request or at the start, a move a
 * guard forbids, and what a state read does to the task's approvals.
 */
export class WorkflowMoves {
	constructor(private readonly ports: WorkflowMovesPorts) {}

	readonly #workflowEntering = new Set<TaskId>();

	/** Each task's card as last read: in a paused state or not (`applyReading`). */
	readonly #paused = new Map<TaskId, boolean>();

	/** Admit an exact current state or reconcile an explicitly configured entry point. */
	async enterWorkflow(
		id: TaskId,
		name?: string,
		project?: string,
	): Promise<string> {
		if (this.#workflowEntering.has(id))
			throw new PlanError(
				`${taskMark(id)} はもうワークフローに入るところです。`,
			);
		this.#workflowEntering.add(id);
		try {
			await this.ports.cardReads.readCards({
				operation: "task workflow enter",
				tasks: [id],
				fresh: true,
			});
			const read = () => {
				const task = this.ports.store.requireTask(id);
				const key = controllingIssue(task);
				const issue =
					key === undefined
						? undefined
						: this.ports.cards.reading().byKey?.get(key);
				if (
					task.done !== undefined ||
					issue === undefined ||
					!isItemOpen(issue.state)
				)
					throw new PlanError(
						"ワークフローに入れるのは、開いている Issue のある開いたタスクだけです。",
					);
				const existing = this.ports.cards.readWorkflow(task, issue);
				if (
					project !== undefined &&
					existing !== undefined &&
					!sameProject(project, existing.project)
				)
					throw new PlanError(
						`タスクの Issue はもう ${existing.project} に従っています。`,
					);
				const workflow =
					existing ?? this.ports.cards.readWorkflow(task, issue, project);
				if (workflow === undefined)
					throw new PlanError(
						this.ports.host.settings().github.workflows === undefined
							? "ワークフローが設定されていません。ワークフローは登録した Project のもの ([orchestrator.github.workflows]) で、ないタスクは自由に進めます。"
							: "Project のワークフローがありません。設定した Project を --project で指定してください。",
					);
				return { task, workflow };
			};
			const { task, workflow } = read();
			const reading = workflow.reading;
			const held =
				name === undefined
					? undefined
					: moveHeldBy(workflow.states, reading, workflow.approved, name);
			if (held !== undefined) {
				const [blocked, key, passes] =
					held.gates === "enter"
						? ["に入れません", "approval", "入れます"]
						: ["を出られません", "exit_approval", "出られます"];
				throw new PlanError(
					`${taskMark(id)} はまだ "${held.state}" ${blocked}。工程 "${held.step}" のマスターの許しが要ります (${key} = "${held.step}")。メンバーに根拠を付けて求めさせてください (escalation new … --step ${held.step})。マスターの「${APPROVE_YES}」でタスクが${passes}。`,
				);
			}
			if (
				workflow.onProject &&
				reading.kind === "matched" &&
				(name === undefined || reading.state.name === name)
			)
				return reading.state.name;
			// Read again, for a state chosen before does not settle it here; off
			// the Project it stands in none.
			const reads: WorkflowReading = workflow.onProject
				? readWorkflow(workflow.states, workflow.facts, workflow.approved)
				: { kind: "unmatched" };
			const candidates = workflowCandidates(workflow, reads);
			const chosen =
				name ??
				(candidates.length === 1
					? candidates[0]?.name
					: candidates.length > 1
						? await this.ports.cards.chooseWorkflow(task, workflow, candidates)
						: undefined);
			if (chosen === undefined)
				throw new PlanError(
					`ワークフローの状態が選ばれませんでした。候補: ${candidates.map((one) => one.name).join(", ") || "なし"}。状態を指定してください。`,
				);
			if (name === undefined && candidates.length > 1) {
				await this.ports.cardReads.readCards({
					operation: "task workflow enter",
					tasks: [id],
					fresh: true,
				});
				if (read().workflow.signature !== workflow.signature)
					throw new PlanError(
						"状態を選んでいる間に Issue が変わりました。読み直してからやり直してください。",
					);
			}
			if (
				reads.kind === "ambiguous" &&
				reads.candidates.some((one) => one.name === chosen)
			) {
				this.ports.cards.rememberWorkflow(workflow, chosen);
				this.ports.observe();
				return chosen;
			}
			const planned = workflowEntries(
				workflow.states,
				workflow.facts,
				workflow.approved,
			).find((one) => one.name === chosen);
			if (planned === undefined)
				throw new PlanError(
					`"${chosen}" は当てはまる状態でも、入れる入口でもありません。`,
				);
			await this.ports.host.changeWorkflowPlacement(
				workflow.url,
				workflow.project,
				{
					entry: planned.entry,
					expected: workflow.placement,
					onProject: workflow.onProject,
				},
			);
			await this.ports.cardReads.readCards({
				operation: "task workflow enter",
				tasks: [id],
				fresh: true,
			});
			this.ports.observe();
			const observed = this.ports.cards.cardsOf(
				this.ports.store.requireTask(id),
			).workflow?.reading;
			if (observed?.kind === "matched" && observed.state.name === chosen)
				return chosen;
			throw new PlanError(
				"GitHub は変更を受け付けましたが、期待した状態がまだ読めません。少ししてから確かめてください。",
			);
		} finally {
			this.#workflowEntering.delete(id);
		}
	}

	/**
	 * The move task `task`'s workflow reads now that a guard forbids
	 * (`workflowBreach`), against the state it was last read in
	 * legitimately (`Task.placed`); undefined: none, or nothing to judge it
	 * by (GitHub not read in full yet, no workflow, no state recorded).
	 */
	breachOf(task: Task):
		| {
				readonly breach: WorkflowBreach;
				readonly workflow: TaskWorkflow;
				readonly placed: NonNullable<Task["placed"]>;
		  }
		| undefined {
		if (!this.ports.cards.ready() || task.tracking === true) return undefined;
		const workflow = this.ports.cards.cardsOf(task).workflow;
		const placed = task.placed;
		if (
			workflow === undefined ||
			placed === undefined ||
			!sameProject(placed.project, workflow.project)
		)
			return undefined;
		const breach = workflowBreach(
			workflow.states,
			workflow.facts,
			workflow.approved,
			placed.state,
			workflow.reading,
		);
		return breach === undefined ? undefined : { breach, workflow, placed };
	}

	/**
	 * Guarded moves (docs/orchestrator.md, "Guarded moves"), level: on every
	 * pass, task `task`'s workflow as GitHub was last read is judged against
	 * the state it was last read in legitimately (`Task.placed`). A move a
	 * guard forbids — into a state with `approval`, or out of one with
	 * `exit_approval`, its step not proceeded — is never written back: it is
	 * the task's `workflow_unmatched`, one event for the leader like any
	 * other (`breachCondition`), and nothing else. A legitimate reading is
	 * recorded as the new `placed`. Whether a breach stands.
	 */
	guardWorkflow(task: Task): boolean {
		if (this.breachOf(task) !== undefined) return true;
		if (!this.ports.cards.ready()) return false;
		const workflow = this.ports.cards.cardsOf(task).workflow;
		const reading = workflow?.reading;
		if (workflow === undefined || reading?.kind !== "matched") return false;
		const placed = task.placed;
		if (
			placed !== undefined &&
			sameProject(placed.project, workflow.project) &&
			placed.state === reading.state.name &&
			sameWorkflowPlacement(placed, workflow.placement)
		)
			return false;
		this.ports.store.place(task.id, {
			project: workflow.project,
			state: reading.state.name,
			lane: workflow.placement.lane,
			assignees: workflow.placement.assignees,
			at: this.ports.now(),
		});
		return false;
	}

	/**
	 * Task `task`'s move a guard forbids (`breachOf`), as its
	 * `workflow_unmatched` condition: where the Issue is, where it was read
	 * legitimately last, and the step whose approval it lacks — the fact,
	 * its marks the move (another move is another event).
	 */
	breachCondition(task: Task): Finding | undefined {
		const found = this.breachOf(task);
		if (found === undefined) return undefined;
		const { breach, workflow, placed } = found;
		const reading = workflow.reading;
		const what =
			breach.kind === "enter"
				? `Issue が承認なしで工程「${breach.state.name}」に移されています`
				: `Issue が承認なしで工程「${breach.state.name}」から${
						reading.kind === "matched"
							? `工程「${reading.state.name}」に`
							: "どの工程でもない状態に"
					}移されています`;
		return {
			...taskCondition(
				"workflow_unmatched",
				task.id,
				JSON.stringify([
					"guard",
					placed.state,
					breach.kind,
					breach.state.name,
					workflow.placement,
					workflow.facts["issue.state"] ?? null,
				]),
			),
			text: `${what} (${placementWords(workflow.placement)}、承認の工程 "${breach.step}")。前に正しく読んだ工程: 「${placed.state}」(${placementWords(placed)})${workflow.facts["issue.state"] !== "open" ? "。Issue は閉じています" : ""}。誰が動かしたかを確かめ、意図でなければ GitHub で前の工程に戻し、意図なら escalation new … --step "${breach.step}" で承認を聞いてください。`,
		};
	}

	/**
	 * Task `task`'s workflow reading applied (docs/orchestrator.md,
	 * "Workflows", "One escalation per task"): a proceeded step whose state
	 * it is in is in use, one whose states it left is consumed
	 * (`approvalsAfterReading`). It withdraws no escalation: only the
	 * person's re-check and a running member do.
	 */
	applyReading(task: Task): void {
		const workflow = this.ports.cards.taskWorkflow(task);
		const reading = workflow?.reading;
		if (workflow === undefined || reading === undefined) return;
		// A card moved into a paused state (by anyone: a member edits GitHub
		// itself) gates the task; the move is a one-off to the leader, who
		// audits it (docs/orchestrator.md, "A card moved into a holding
		// state"). A move into a drop state drops the task in the pass, the
		// main leader told (`TaskEndings.dropByWorkflow`). The first reading since
		// DevHub started is no move.
		const paused =
			reading.kind === "matched" && reading.state.work === "paused";
		const was = this.#paused.get(task.id);
		this.#paused.set(task.id, paused);
		if (was === false && paused && reading.kind === "matched")
			this.ports.ledger.recordOnce(
				task.id,
				"card_held",
				injected("card_held", {
					TASK: String(task.id),
					STATE: reading.state.name,
					CARD:
						this.ports.cards.cardsOf(task).workflow?.url ?? task.issue ?? "",
					AT: new Date(this.ports.now()).toISOString(),
					// The workflow's rules come first:
					// a state the master's leave guards is not the leader's to undo.
					RULE:
						reading.state.exit_approval === undefined
							? injected("card_held_free", { TASK: String(task.id) })
							: injected("card_held_locked", {
									TASK: String(task.id),
									STEP: reading.state.exit_approval,
								}),
				}),
			);
		const steps =
			reading.kind !== "matched" ? undefined : stateSteps(reading.state);
		const approvals = approvalsAfterReading(task.approvals, steps);
		if (
			JSON.stringify(approvals ?? {}) !== JSON.stringify(task.approvals ?? {})
		) {
			this.ports.store.setApprovals(task.id, approvals);
			this.ports.host.log(
				`[proceed] ${taskMark(task.id)}: ${Object.keys(task.approvals ?? {})
					.filter((step) => approvals?.[step] === undefined)
					.map((step) => `"${step}" consumed (left its states)`)
					.concat(
						Object.keys(approvals ?? {})
							.filter((step) => task.approvals?.[step]?.entered !== true)
							.map((step) => `"${step}" in use`),
					)
					.join(", ")}`,
			);
		}
	}

	/** Whether this launch has put its unmatched tasks at the primary entry point. */
	#primaryResetDone = false;

	/**
	 * Once per launch, at GitHub's first complete pass, in every mode:
	 * every open task whose Issue matches none of its workflow's states is
	 * entered into the workflow's primary entry point (`enterWorkflow`), so
	 * its members pick it up there (docs/orchestrator.md, "Reading and
	 * entering"). Never silent: each outcome is logged, and the main leader is
	 * told the list (`devhub.workflow_reset`), the ones that could not be
	 * entered with why.
	 */
	resetToPrimaryEntry(): void {
		if (this.#primaryResetDone) return;
		this.#primaryResetDone = true;
		if (this.ports.host.settings().github.workflows === undefined) return;
		const resets = this.ports.store.tasks().flatMap((task) => {
			if (task.done !== undefined) return [];
			const workflow = this.ports.cards.cardsOf(task).workflow;
			if (workflow?.reading.kind !== "unmatched") return [];
			const primary = primaryEntryPoint(workflow.states);
			// Validated on load: a workflow has one. Settings made in code
			// (tests) may not, and then there is nowhere to put it.
			if (primary === undefined) return [];
			return [{ task, primary: primary.name }];
		});
		if (resets.length === 0) return;
		void Promise.all(
			resets.map(async ({ task, primary }) => {
				const who = taskTag(task);
				try {
					await this.enterWorkflow(task.id, primary);
					return `${who}: 入口の工程「${primary}」に入れました`;
				} catch (error: unknown) {
					return `${who}: 入口の工程「${primary}」に入れられませんでした。工程を直すか task workflow enter で入れてください (${failureText(error)})`;
				}
			}),
		).then((lines) => {
			for (const line of lines)
				this.ports.host.log(`[devhub] workflow reset at start: ${line}`);
			this.ports.ledger.addOneOff("workflow_reset", lines);
			this.ports.observe();
		});
	}

	/** Whether task `id` is being put into a state now. */
	entering(id: TaskId): boolean {
		return this.#workflowEntering.has(id);
	}

	/** What it holds by task (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return { workflowEntering: this.#workflowEntering.size };
	}
}

function sameWorkflowPlacement(
	a: WorkflowPlacement,
	b: WorkflowPlacement,
): boolean {
	return (
		a.lane === b.lane &&
		a.assignees.length === b.assignees.length &&
		a.assignees.every(
			(name, index) => name.toLowerCase() === b.assignees[index]?.toLowerCase(),
		)
	);
}
