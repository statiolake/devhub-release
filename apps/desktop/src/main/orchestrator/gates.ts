import type { Ledger } from "./ledger.js";
import type { GateId, TaskId } from "../../model/orchestrationIds.js";
import { isItemOpen, type KnownItem } from "../../model/github.js";
import { failureText } from "../../model/failure.js";
import type { Task } from "../../model/tasks.js";
import type { TaskAgent } from "../../model/taskAgents.js";
import {
	gateRef,
	isTaskRef,
	refId,
	taskRef,
	type Gate,
} from "../../model/plan.js";
import type { NewGate } from "../../model/gateRules.js";
import type { TaskStore } from "./taskStore.js";
import { itemsByKey } from "./invariant.js";
import {
	CMD_TIMEOUT_MS,
	type CommandRun,
	commandRunWords,
	type UnmetRun,
	termWords,
	changeWords,
	type ItemChange,
	type GateTerm,
	type Satisfier,
} from "../../model/gateTerms.js";
import { laneItem } from "./taskCards.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskPlan } from "./taskPlan.js";
import type { TaskCards } from "./taskCards.js";

export interface GatesPorts {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "runWaitCommand" | "setTimer"
	>;
	readonly store: Pick<
		TaskStore,
		| "createGate"
		| "editGate"
		| "emptiedGates"
		| "gate"
		| "gateChecked"
		| "gateMet"
		| "gates"
		| "pickAgent"
		| "removeEdges"
		| "removeGate"
		| "setChangedSince"
		| "task"
		| "tasks"
	>;
	readonly ledger: Pick<Ledger, "addOneOff">;
	readonly now: () => number;
	readonly tasks: TaskPlan;
	readonly cards: TaskCards;
	/** Read everything again. */
	readonly observe: () => void;
	/** The board, sent when it changed. */
	readonly publish: () => void;
	/** The orchestrator, while it is there. */
	readonly leader: () => string | undefined;
}

/**
 * The plan's gates (`docs/orchestrator.md`): what one waits on read, its
 * `cmd:` conditions run, the gate met or taken off where the gate rule does
 * not let it stand.
 */
export class Gates {
	constructor(private readonly ports: GatesPorts) {}

	/**
	 * The gates' `cmd:` conditions running, by `gateId␀command␀every`: the
	 * timer to its next run, the run under way, and why the last run did
	 * not meet the gate (`commandRunWords`: shown on the gate, said in
	 * `task plan`). Brought in line with the open gates on every projection
	 * (`syncCommands`), stopped with `dispose`.
	 */
	readonly #commands = new Map<
		string,
		{
			timer: { cancel(): void } | undefined;
			run: { cancel(): void } | undefined;
			unmet?: UnmetRun;
		}
	>();

	all(): readonly Gate[] {
		return this.ports.store.gates();
	}

	newGate(request: NewGate): Gate {
		const gate = this.ports.store.createGate(request, this.ports.now());
		// A condition already true is met at once.
		this.ports.observe();
		return this.ports.store.gate(gate.id) ?? gate;
	}

	/** `task gate pass`: the orchestrator says the gate's condition came. */
	passGate(id: GateId, note: string | undefined): Gate {
		const how = `リーダーが通した${note === undefined || note.trim() === "" ? "" : `: ${note.trim().slice(0, 300)}`}`;
		const met = this.ports.store.gateMet(id, how, this.ports.now());
		this.#stopCommands(id);
		return met;
	}

	/**
	 * `task gate edit`: given new conditions (`--until`), the old ones'
	 * commands are stopped and the plan read again — a condition already
	 * true is met at once, as a new gate's is (`newGate`).
	 */
	editGate(id: GateId, edit: Parameters<TaskStore["editGate"]>[1]): Gate {
		const gate = this.ports.store.editGate(id, edit, this.ports.now());
		if (edit.until === undefined) return gate;
		this.#stopCommands(id);
		this.ports.observe();
		return this.ports.store.gate(id) ?? gate;
	}

	/**
	 * `task gate wait`: a gate DevHub cannot check, checked by the
	 * orchestrator and not met yet — the check recorded with what was
	 * checked; the next is its interval from now (`Plan.checkDueAt`).
	 */
	waitGate(id: GateId, note: string): Gate {
		return this.ports.store.gateChecked(id, note, this.ports.now());
	}

	removeGate(id: GateId): void {
		this.#stopCommands(id);
		this.ports.store.removeGate(id, this.ports.now());
	}

	/** What met gate `id`, when it was met and deleted; else undefined. */
	gateMetHow(id: GateId): string | undefined {
		return this.ports.store.emptiedGates().findLast((one) => one.gate === id)
			?.how;
	}

	/**
	 * No gate stands that the gate rule would not let stand (on startup, on
	 * every plan change and every reading). Removed, each with its reason:
	 * a gate with a `--by` that waits on itself; before one task, any gate once its cards are read and no
	 * longer blocked. A task with no card
	 * keeps its gates (they are allowed there), and a card not read yet says
	 * nothing. `cards` is false before GitHub's first complete pass, when only
	 * what needs no card is judged. DevHub never moves a lane: a task blocked
	 * with every gate met is `wait_unrecorded`.
	 */
	keepGatesConsistent(cards: boolean): void {
		// A removal is a plan change, which reads again: one pass at a time.
		if (this.#removingGates) return;
		this.#removingGates = true;
		try {
			for (const { id } of this.ports.store.gates()) {
				const gate = this.ports.store.gate(id);
				if (gate === undefined || gate.satisfied !== undefined) continue;
				const plan = this.ports.tasks.plan();
				const held = plan
					.succs(gateRef(id))
					.filter(isTaskRef)
					.map((ref) => refId(ref));
				const loop = plan.satisfierLoop(id);
				if (loop !== undefined) {
					this.#takeGateOff(gate, held, loop, true);
					continue;
				}
				for (const taskId of held) {
					const task = this.ports.store.task(taskId);
					if (task === undefined || task.done !== undefined) continue;
					if (this.ports.store.gate(id) === undefined) break;
					const why = this.#gateViolation(task, cards);
					if (why !== undefined) this.#takeGateOff(gate, [taskId], why, false);
				}
			}
		} finally {
			this.#removingGates = false;
		}
	}

	#removingGates = false;

	/** Why a gate may not stand before `task`, as far as its cards tell. */
	#gateViolation(task: Task, read: boolean): string | undefined {
		const cards = this.ports.cards.cardsOf(task);
		if (cards.tree.cards.length === 0) return undefined;
		if (!read) return undefined;
		if ([...cards.classes.values()].some((one) => one === undefined))
			return undefined;
		// A step not read yet says nothing: it is being read.
		if (cards.state.kind === "unknown") return undefined;
		if (cards.state.kind === "blocked") return undefined;
		return `カードがもうブロックされていない (${
			cards.state.kind === "workable"
				? "作業できるカードがある"
				: cards.state.kind === "held"
					? `工程「${cards.state.state}」が paused`
					: cards.state.kind === "closed"
						? "ワークフローが完了"
						: cards.state.kind === "undecided"
							? "工程が未確定 (ステップ未確定)"
							: "カードがない"
		})`;
	}

	/** Take `gate` off `tasks` (or out of the plan, `whole`), and say so. */
	#takeGateOff(
		gate: Gate,
		tasks: readonly TaskId[],
		why: string,
		whole: boolean,
	): void {
		const id = String(gate.id);
		const words = `gate=${id} (${gate.conditions.map(termWords).join("; ")}) を ${tasks.map((one) => `%${String(one)}`).join(", ") || "計画"} から外しました (${why})`;
		this.ports.host.log(`[devhub] orchestrator: ${words}`);
		// The notice is kept before the gate goes: a crash cannot lose it.
		this.ports.ledger.addOneOff("gate_removed", [words]);
		if (whole) this.ports.store.removeGate(gate.id, this.ports.now());
		else
			this.ports.store.removeEdges(
				tasks.map((one) => ({ from: gateRef(gate.id), to: taskRef(one) })),
				this.ports.now(),
			);
		if (this.ports.store.gate(gate.id) === undefined)
			this.#stopCommands(gate.id);
	}

	/**
	 * The open gates' conditions, read: an item changed since the gate was
	 * armed, a time come. The first met satisfies the gate, once (latched);
	 * a command is `syncCommands`', a party's word `task gate pass`.
	 */
	watchGates(now: number): void {
		const plan = this.ports.tasks.plan();
		const byKey =
			this.ports.cards.items === undefined
				? undefined
				: itemsByKey(this.ports.cards.items);
		for (const gate of this.ports.store.gates()) {
			// Met already in this pass (a write of a reading reads again).
			if (this.ports.store.gate(gate.id) === undefined) continue;
			if (plan.gateState(gate.id) !== "open") {
				this.#closedItemMet(gate, byKey);
				continue;
			}
			// An item changed since the gate was armed: the first reading
			// once it is armed is what a change is from.
			const changed = gate.conditions.flatMap((condition) => {
				if (condition.kind !== "changed" || byKey === undefined) return [];
				const item = laneItem(byKey, condition.item);
				if (item === undefined) return [];
				const read = itemChange(item);
				if (condition.since === undefined) {
					this.ports.store.setChangedSince(gate.id, condition.item, read);
					return [];
				}
				const words = changeWords(condition.item, condition.since, read);
				return words === undefined
					? []
					: [`${this.ports.cards.conditionRef(condition)}: ${words}`];
			})[0];
			if (changed !== undefined) {
				this.#gateMet(gate.id, changed);
				continue;
			}
			const met = gate.conditions.find(
				(condition) => condition.kind === "time" && condition.at <= now,
			);
			if (met === undefined) {
				this.#closedItemMet(gate, byKey);
				continue;
			}
			this.#gateMet(gate.id, this.ports.cards.conditionRef(met));
		}
	}

	/**
	 * A gate never watches a closed item (the person: 「もうクローズされて
	 * るのに changed ゲートとかがつけられた場合、即座に resolve して。closed
	 * なものを監視することはないです、ほかのも」): one of its items read as
	 * closed or merged meets it at once — made on one, kept from before, or
	 * waiting behind something else. One not read yet waits for the read. Whether it was met.
	 */
	#closedItemMet(
		gate: Gate,
		byKey: ReadonlyMap<string, KnownItem> | undefined,
	): boolean {
		if (byKey === undefined || this.ports.store.gate(gate.id) === undefined)
			return false;
		for (const condition of gate.conditions) {
			if (!("item" in condition)) continue;
			const item = laneItem(byKey, condition.item);
			if (item === undefined || isItemOpen(item.state)) continue;
			this.#gateMet(
				gate.id,
				`${this.ports.cards.conditionRef(condition)}: #${String(item.number)} は既にクローズ済み (${item.state}) のためゲートを即座に解除 — 閉じたものは監視しない`,
			);
			return true;
		}
		return false;
	}

	/** Gate `id` met by `words`: latched, its commands stopped. */
	#gateMet(id: GateId, words: string): void {
		this.#stopCommands(id);
		this.ports.store.gateMet(id, words, this.ports.now());
	}

	/**
	 * The `cmd:` conditions of the open gates, each run every `every` while
	 * an orchestrator is assigned — on the machine and in the folder of the
	 * gate's satisfier (an agent, or a task's last agent), else here — met
	 * on exit 0. One that no longer stands (the gate met, removed, no longer
	 * open) is stopped: its timer cancelled, a run under way killed.
	 */
	syncCommands(): void {
		const wanted = new Map<
			string,
			{ gate: Gate; condition: GateTerm & { kind: "cmd" } }
		>();
		if (this.ports.leader() !== undefined) {
			const plan = this.ports.tasks.plan();
			for (const gate of this.ports.store.gates()) {
				if (plan.gateState(gate.id) !== "open") continue;
				for (const condition of gate.conditions)
					if (condition.kind === "cmd")
						wanted.set(commandKey(gate.id, condition), { gate, condition });
			}
		}
		for (const [key, entry] of [...this.#commands])
			if (!wanted.has(key)) {
				entry.timer?.cancel();
				entry.run?.cancel();
				this.#commands.delete(key);
			}
		for (const [key, { gate, condition }] of wanted) {
			if (this.#commands.has(key)) continue;
			const entry: {
				timer: { cancel(): void } | undefined;
				run: { cancel(): void } | undefined;
				unmet?: UnmetRun;
			} = { timer: undefined, run: undefined };
			this.#commands.set(key, entry);
			const arm = () => {
				entry.timer = this.ports.host.setTimer(condition.everyMs, () => {
					entry.timer = undefined;
					if (this.#commands.get(key) !== entry) return;
					const agent = this.#satisfierAgent(gate.by);
					const started = this.ports.host.runWaitCommand({
						command: condition.command,
						...(agent?.machine === undefined ? {} : { machine: agent.machine }),
						...(agent?.folder === undefined ? {} : { folder: agent.folder }),
						timeoutMs: CMD_TIMEOUT_MS,
					});
					entry.run = started;
					void started.exit
						.catch(
							(failure: unknown): CommandRun => ({
								kind: "not_run",
								reason: failureText(failure),
							}),
						)
						.then((ran) => {
							entry.run = undefined;
							if (this.#commands.get(key) !== entry) return;
							const unmet = commandRunWords(ran);
							const now = this.ports.store.gate(gate.id);
							if (
								unmet === undefined &&
								now !== undefined &&
								now.satisfied === undefined
							) {
								this.#gateMet(
									gate.id,
									this.ports.cards.conditionRef(condition),
								);
								this.ports.publish();
								return;
							}
							// Why not, kept for the gate and logged when it changes:
							// a command not found is not "not yet".
							if (unmet !== undefined) {
								if (entry.unmet?.words !== unmet)
									this.ports.host.log(
										`[gate] g${String(gate.id)} cmd:${condition.command}: not met: ${unmet}`,
									);
								entry.unmet = { at: this.ports.now(), words: unmet };
								this.ports.publish();
							}
							arm();
						});
				});
			};
			arm();
		}
	}

	/** Where a gate's satisfier works: its agent, or its task's last agent. */
	#satisfierAgent(by: Satisfier): TaskAgent | undefined {
		if (by.kind === "task")
			return this.ports.store.task(by.task) === undefined
				? undefined
				: this.ports.store.pickAgent(by.task)?.agent;
		if (by.kind !== "agent") return undefined;
		for (const task of [...this.ports.store.tasks()].reverse()) {
			const agent = task.agents.find((one) => one.agentId === by.agentId);
			if (agent !== undefined) return agent;
		}
		return undefined;
	}

	/** Stop the `cmd:` conditions of gate `id`. */
	#stopCommands(id: GateId): void {
		for (const [key, entry] of [...this.#commands])
			if (key.startsWith(`${String(id)}\0`)) {
				entry.timer?.cancel();
				entry.run?.cancel();
				this.#commands.delete(key);
			}
	}

	/** How many `cmd:` conditions are running (timers or runs): for tests. */
	get commandsRunning(): number {
		return this.#commands.size;
	}

	/**
	 * Why `condition` of gate `id` is not met, as its command's last run said it.
	 * Undefined: not run yet, or a condition no command is run for.
	 */
	unmet(id: GateId, condition: GateTerm): UnmetRun | undefined {
		return condition.kind === "cmd"
			? this.#commands.get(commandKey(id, condition))?.unmet
			: undefined;
	}

	/** What each keyed structure holds (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return { commands: this.#commands.size };
	}

	dispose(): void {
		for (const entry of this.#commands.values()) {
			entry.timer?.cancel();
			entry.run?.cancel();
		}
		this.#commands.clear();
	}
}

function commandKey(
	gateId: GateId,
	condition: GateTerm & { kind: "cmd" },
): string {
	return `${String(gateId)}\0${condition.command}\0${String(condition.everyMs)}`;
}

/**
 * An item as a `changed:` condition compares it (`ItemChange`): its state,
 * GitHub's `updatedAt`, its pull request's review, unresolved threads and
 * checks, its assignees and its lanes.
 */
function itemChange(item: KnownItem): ItemChange {
	const { pull } = item;
	return {
		// Kept on disk: a draft is said as open, and none as `none`.
		state: isItemOpen(item.state) ? "open" : item.state,
		...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
		// A pull request's details, once read (absent: not read, not none).
		...(pull === undefined
			? {}
			: {
					review: pull.review ?? "none",
					unresolved: pull.conversations.unresolved,
					checks: pull.checks?.state ?? "none",
				}),
		assignees: [...(item.assignees ?? [])].sort(),
		lanes: item.boards.map(
			(one) => `${one.ref}: ${one.lane ?? "Status 未設定"}`,
		),
	};
}
