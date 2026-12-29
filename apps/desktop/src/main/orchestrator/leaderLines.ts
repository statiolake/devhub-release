import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { controllingIssue } from "../../model/cardTree.js";
import type { Task } from "../../model/tasks.js";
import { stateIn } from "../../model/projectWorkflow.js";
import {
	type RowKind,
	isAmong,
	conditionOn,
	sameCondition,
} from "../../model/condition.js";
import {
	gitHubItemUrl,
	type GitHubItemId,
	inPopulation,
} from "../../model/github.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
import { closedLine, closedReading } from "../../model/archive.js";
import type { ModeSwitch } from "./modeSwitch.js";
import type { Ledger } from "./ledger.js";
import type { CardRereads } from "./cardRereads.js";
import type { TaskPlan } from "./taskPlan.js";
import type { PlanReview } from "./planReview.js";
import type { TaskCards } from "./taskCards.js";
import {
	told,
	conditionOf,
	READ_IN_FULL,
	conditionKey,
	type Finding,
	type Row,
} from "../../model/row.js";
import { DEVHUB_SUBJECT } from "../../model/subject.js";
import { ONE_TASK_PER_ISSUE, type TaskStore } from "./taskStore.js";
import {
	CUSTOM_TYPE,
	customTypeProblem,
	type OrchestratorEvent,
	type StateEvent,
} from "./events.js";
import { EventDispatcher, type EventLogEntry } from "./eventDispatcher.js";
import { eventJson } from "./eventWords.js";
import type { ItemInTasks } from "./invariant.js";
import { eventAllowed } from "../../model/orchestratorEvents.js";
import { OrchestratorModeControl } from "./mode.js";
import { injected } from "../../model/injectedTexts.js";
import { Refusal } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { EventLogView } from "./modeSwitch.js";
import type { ForkPool } from "./forks.js";

export interface LeaderLinesPorts
	extends Pick<OrchestratorLoop, "now" | "observe" | "leader"> {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "settings" | "log">;
	readonly store: Pick<TaskStore, "lastClosedOn" | "task" | "tasks">;
	readonly events: EventDispatcher;
	readonly forks: ForkPool;
	readonly mode: OrchestratorModeControl;
	readonly modes: ModeSwitch;
	readonly ledger: Ledger;
	readonly rereads: CardRereads;
	readonly tasks: TaskPlan;
	readonly reviews: PlanReview;
	readonly cards: TaskCards;
}

/**
 * What is said to the leader about no task, each a line that carries its
 * rows of the ledger: the states of the board (an untasked Agent, the
 * gates due and overdue), Issues nobody tracks, DevHub's one-offs, a
 * script's own; and the log of all that was said.
 */
export class LeaderLines {
	constructor(private readonly ports: LeaderLinesPorts) {}

	/** The last `last` events, oldest first, with what came of each. */
	eventLog(last: number): readonly EventLogView[] {
		const all = [
			...this.ports.events.recent(last).map((entry) => this.#view(entry)),
			...this.ports.modes.notes,
		].sort((a, b) => a.at - b.at);
		return all.slice(Math.max(0, all.length - last));
	}

	/**
	 * `orchestrator emit`: a script's `custom.*` line. It is a one-off row
	 * of the ledger (`emitted`), as DevHub's own are: said at once when it
	 * can go, else kept — off, or no orchestrator running — and said once
	 * by the first pass that can (the same type and text fold into one).
	 * Never a success for nothing: a type `[orchestrator] events` filters
	 * out would never reach the leader, so it is refused, never kept.
	 */
	emit(
		type: string,
		text: string,
	): {
		readonly type: string;
		readonly line: string;
		readonly fate: "delivered" | "kept";
		readonly reason?: "off" | "no orchestrator";
	} {
		if (customTypeProblem(type))
			throw new Refusal(
				`--type には ${CUSTOM_TYPE} を渡してください (${JSON.stringify(type)} ではなく)。`,
			);
		if (!eventAllowed(type, this.ports.host.settings().events))
			throw new Refusal(
				`${type} は [orchestrator] events で外されていて、リーダーに届かないので、何も送らず取っておいてもいません。設定で通すか、別の種類で出してください。`,
			);
		const emitted = { type: type as `custom.${string}`, text };
		const said = conditionOn(DEVHUB_SUBJECT, "emitted", emitted);
		// One said already and not yet dropped is not this one: a new line,
		// never folded into it.
		this.ports.ledger.setRows("emitted", (rows) =>
			rows.filter((one) => !sameCondition(one, said) || !told(one)),
		);
		this.ports.ledger.addOneOff("emitted", [emitted]);
		this.ports.observe();
		const line = this.ports.events.line(emitted);
		// Handed over, a turn carries it (counted, and its row dropped, when
		// that turn is over); not carried and never said, it was kept.
		const kept = this.ports.ledger
			.rows("emitted")
			.some(
				(one) =>
					sameCondition(one, said) &&
					!told(one) &&
					!this.ports.forks.carries(one),
			);
		if (!kept) return { type, line, fate: "delivered" };
		return {
			type,
			line,
			fate: "kept",
			reason: this.ports.leader() === undefined ? "no orchestrator" : "off",
		};
	}

	#view(entry: EventLogEntry): EventLogView {
		return {
			seq: entry.seq,
			at: entry.at,
			type: entry.event.type,
			fate: entry.fate,
			...(entry.reason === undefined ? {} : { reason: entry.reason }),
			line: this.ports.events.line(entry.event),
			event: eventJson(entry.event),
		};
	}

	/**
	 * Say `rows` of the ledger, about no task, by the event `line` makes of
	 * them, which carries them (`conditions`): counted as said when the turn
	 * carrying it is over (`LeaderTurns.#turnOver`), never before. A line nobody would
	 * take now (off, no leader, filtered out) is not dispatched (`takes`):
	 * nothing counted, the rows stay due, and a pass once it can be says
	 * them. Never while a turn carries one of them: a line that lists every
	 * row of its kind (`gate.check`) waits for that turn. The rows stand: each
	 * caller has them from the ledger as it is, and no reading runs between
	 * (none runs inside a reading or a pass, `OrchestratorService.#watchInvariant`).
	 *
	 * The one way out of such lines, so the one place their cards are read
	 * again first (`CardRereads.freshRow`), as a task's are before it is told
	 * (`CardRereads.freshBefore`): nothing is said while one is being read, and the row
	 * of one that could not be read is left out of the line, due still.
	 */
	say(
		rows: readonly Row[],
		line: (rows: readonly Row[]) => OrchestratorEvent,
	): void {
		const goes = (some: readonly Row[]) =>
			some.length > 0 &&
			!some.some((row) => this.ports.forks.carries(row)) &&
			this.ports.events.takes(line(some));
		if (!goes(rows)) {
			// Said later: read again then.
			for (const row of rows) this.ports.rereads.freshDone(conditionKey(row));
			return;
		}
		const states = rows.map((row) => this.ports.rereads.freshRow(row));
		if (states.includes("reading")) return;
		const fresh = rows.filter((_, at) => states[at] === "read");
		if (!goes(fresh)) return;
		for (const row of fresh) this.ports.rereads.freshDone(conditionKey(row));
		this.ports.events.dispatch(line(fresh));
	}

	/**
	 * The states read off the invariant (`agent.untasked`, `gate.check`),
	 * each a row of the ledger: an agent's said once while it stands; the
	 * gates' checks one line, said when any of them is due — a gate newly
	 * due, or one unanswered on its next slot (its marks) — listing every
	 * gate due, each counted.
	 */
	sayStates(states: readonly StateEvent[]): void {
		const holding = states.flatMap((one) => one.conditions);
		const of = (kind: RowKind) => holding.filter((one) => one.kind === kind);
		const untasked = this.ports.ledger.reconcile(
			"agent_untasked",
			of("agent_untasked"),
			READ_IN_FULL,
		);
		// A gate not asked about now is not read: its row is kept as it
		// stands, not cleared.
		const { mode } = this.ports.mode;
		const plan = this.ports.tasks.plan();
		const checks = this.ports.ledger.reconcile(
			"gate_check",
			of("gate_check"),
			(one) => {
				const gate = one.subject;
				return (
					gate.kind === "gate" &&
					!this.ports.tasks.gateAsked(plan, gate.id, mode)
				);
			},
		);
		for (const event of states) {
			const said = (one: Row) => isAmong(event.conditions, one);
			const due =
				event.type === "gate.check"
					? checks.length === 0
						? []
						: this.ports.ledger.rows("gate_check").filter(said)
					: untasked.filter(said);
			this.say(due, (rows) => ({
				...event,
				conditions: rows.map(conditionOf),
			}));
		}
	}

	/**
	 * Each gate past its expected time (`PlanReview.#overdue`), a row of its own about
	 * the gate (`gate N`), its marks the time it was expected by: said once
	 * by a turn of its own (`devhub.gate_overdue`), whatever tasks it holds,
	 * and again only when that time moves. Read once GitHub's first pass is
	 * in (a task's quiet workflow is read off its cards): before, the rows
	 * stay as they are.
	 */
	sayGatesOverdue(): void {
		if (!this.ports.cards.ready()) return;
		const holding = this.ports.reviews.overdue.map(
			(gate): Finding => ({
				...conditionOn(
					{ kind: "gate", id: gate.id },
					"gate_overdue",
					gate.expectAt,
				),
				text: `予定 ${new Date(gate.expectAt).toISOString()} を過ぎました (${gate.detail})。止めているタスク: ${gate.blocks.map(taskMark).join(", ")}。満たす者を動かすか、task gate pass / wait、--expect の修正、計画の変更をしてください。`,
			}),
		);
		for (const row of this.ports.ledger.reconcile(
			"gate_overdue",
			holding,
			READ_IN_FULL,
		)) {
			const gate = row.subject;
			if (gate.kind !== "gate") continue;
			this.say([row], () => ({
				type: "devhub.gate_overdue",
				gate: gate.id,
				text: row.text,
				conditions: [conditionOf(row)],
			}));
		}
	}

	/**
	 * Words for the leader about task `taskId`, in a leader turn of their
	 * own (`task.notice`, standing for no row of the ledger): what a member
	 * did or asked outside its own lane (`sessionContext.ts`, `judge`), an
	 * escalation about a task already done. Logged; no task: only logged.
	 */
	tellLeader(taskId: TaskId, text: string): void {
		const task = this.ports.store.task(taskId);
		const went =
			task !== undefined &&
			this.ports.events.turn({
				type: "task.notice",
				task: { id: task.id, title: task.title },
				text,
				conditions: [],
			});
		this.ports.host.log(
			`[devhub] ${taskMark(taskId)}: ${went ? "told the leader" : "no leader turn to tell"}: ${text.replaceAll("\n", " ")}`,
		);
	}

	/** Whether there is a leader to bring what DevHub found to: one is there, and the mode is not off. */
	#mayBring(): boolean {
		return this.ports.leader() !== undefined && this.ports.mode.mode !== "off";
	}

	/**
	 * Issues assigned to the viewer that no task tracks, brought to the
	 * leader once each while so: the ledger's `untracked_issue` rows, one
	 * per Issue (`item`), gone once it is tracked or no longer assigned.
	 */
	noticeUntrackedIssues(items: ReadonlyMap<GitHubItemId, ItemInTasks>): void {
		if (!this.#mayBring()) return;
		const holding: Finding[] = [];
		for (const [key, item] of items) {
			if (
				item.item.kind !== "issue" ||
				!inPopulation(item.item) ||
				item.tasks.length > 0
			)
				continue;
			// A paused state, or one whose tasks are dropped by rule, is not
			// the leader's to track.
			const state = stateIn(
				this.ports.cards.readWorkflow(undefined, item.item)?.reading,
			);
			if (state?.work === "paused" || state?.drop === true) continue;
			holding.push({
				...conditionOn({ kind: "item", key }, "untracked_issue", null),
				text: `${gitHubItemUrl(item.item)} ${item.item.title}`.trim(),
			});
		}
		const due = this.ports.ledger.reconcile(
			"untracked_issue",
			holding,
			READ_IN_FULL,
		);
		this.say(due, (rows) => ({
			type: "devhub.untracked_issues",
			text: [
				'あなたに割り当てられた未追跡の Issue です。追跡するなら task new --title "<題>" --issue <URL> で作ってください:',
				...rows.flatMap((one) => [one.text, ...this.#trackedBefore(one)]),
			].join("\n"),
			conditions: rows.map(conditionOf),
		}));
	}

	/**
	 * The Issues more than one open task has as its own: two kept from before
	 * under two names of one item, which a rename or an older file left. Both
	 * are kept, neither is made the other's; which goes on is the leader's to
	 * say. The ledger's `shared_issue` rows, one per Issue while so.
	 */
	noticeSharedIssues(): void {
		if (!this.#mayBring()) return;
		const byIssue = new Map<GitHubItemId, Task[]>();
		for (const task of this.ports.store.tasks()) {
			const issue = controllingIssue(task);
			if (issue !== undefined)
				byIssue.set(issue, [...(byIssue.get(issue) ?? []), task]);
		}
		const holding = [...byIssue].flatMap(([key, tasks]): Finding[] =>
			tasks.length < 2
				? []
				: [
						{
							// Read off the tasks alone: no card is read for it.
							...conditionOn(DEVHUB_SUBJECT, "shared_issue", {
								issue: key,
								tasks: tasks.map((one) => one.id),
							}),
							text: `${gitHubItemUrl(tasks[0]!.issue!)}: ${tasks.map((one) => `${taskMark(one.id)} 「${one.title}」`).join("、")}`,
						},
					],
		);
		const due = this.ports.ledger.reconcile(
			"shared_issue",
			holding,
			READ_IN_FULL,
		);
		this.say(due, (rows) => ({
			type: "devhub.shared_issue",
			text: [
				`同じ Issue のタスクが 2 つ以上開いています (GitHub で名前が変わったか、前の版の記録です)。${ONE_TASK_PER_ISSUE}どれも残してあります。続ける 1 つを決め、ほかの作業をそこへ移してから、ほかを task drop してください:`,
				...rows.map((one) => one.text),
			].join("\n"),
			conditions: rows.map(conditionOf),
		}));
	}

	/**
	 * Under an untracked Issue's line: the task closed last that tracked it.
	 * Work the master took as done, or deleted, leaves its Issue open often
	 * enough, and is not begun again for that.
	 */
	#trackedBefore(row: Row): readonly string[] {
		const { subject } = row;
		const closed =
			subject.kind === "item"
				? this.ports.store.lastClosedOn(subject.key)
				: undefined;
		return closed === undefined
			? []
			: [
					`  前に追跡していたタスク: ${closedLine(closed)}。そのあとに新しい頼みや変化がない限り、追跡し直さないでください (${closedReading(closed)})`,
				];
	}

	/**
	 * DevHub's one-offs for the main leader about no task, kept as rows of
	 * the ledger until said (`withOneOffs`): each gate it took off a line of
	 * its own (`devhub.gate_removed`); the links it changed, all in one
	 * (`devhub.links_changed`); the tasks put at their workflow's entry at
	 * start, all in one (`devhub.workflow_reset`). Said when a leader takes
	 * them (`say`), counted when that turn is over, gone once counted.
	 */
	sayOneOffs(): void {
		// A script's line kept while it could not go (`emit`): each its own.
		for (const row of this.ports.ledger.reconcile(
			"emitted",
			[],
			READ_IN_FULL,
		)) {
			this.say([row], () => ({
				...row.marks,
				conditions: [conditionOf(row)],
			}));
		}
		for (const row of this.ports.ledger.reconcile(
			"gate_removed",
			[],
			READ_IN_FULL,
		))
			this.say([row], () => ({
				type: "devhub.gate_removed",
				text: `${row.text}。後ろのタスクを進めてください`,
				conditions: [conditionOf(row)],
			}));
		const links = this.ports.ledger.reconcile(
			"links_changed",
			[],
			READ_IN_FULL,
		);
		if (links.length > 0)
			this.say(links, (rows) => ({
				type: "devhub.links_changed",
				text: injected("links_migrated", {
					LIST: rows.map((one) => one.text).join("\n"),
				}),
				conditions: rows.map(conditionOf),
			}));
		const resets = this.ports.ledger.reconcile(
			"workflow_reset",
			[],
			READ_IN_FULL,
		);
		if (resets.length > 0)
			this.say(resets, (rows) => ({
				type: "devhub.workflow_reset",
				text: `次のタスクを入口の工程に入れました。担当に進めさせてください:\n${rows.map((one) => one.text).join("\n")}`,
				conditions: rows.map(conditionOf),
			}));
	}
}
