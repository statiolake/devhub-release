import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { hasWords } from "../../model/hasWords.js";
import type { Ledger } from "./ledger.js";
import type { GateId, TaskId } from "../../model/ids.js";
import { gateMark } from "../../model/orchestrationNumbers.js";
import {
	type GitHubItemId,
	type KnownItem,
	isItemOpen,
	itemId,
	itemsById,
	laneWords,
	pullStands,
	stateSansDraft,
} from "../../model/github.js";
import { gateRef, taskRef, type Gate } from "../../model/plan.js";
import { type NewGate, gateNote } from "../../model/gateRules.js";
import type { TaskStore } from "./taskStore.js";
import {
	termsWords,
	changeWords,
	type ItemChange,
} from "../../model/gateTerms.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskPlan } from "./taskPlan.js";
import type { TaskCards } from "./taskCards.js";

export interface GatesPorts extends Pick<OrchestratorLoop, "now" | "observe"> {
	readonly host: Pick<OrchestratorServicePorts, "log">;
	readonly store: Pick<
		TaskStore,
		| "taskMark"
		| "createGate"
		| "editGate"
		| "emptiedGate"
		| "gate"
		| "gateChecked"
		| "gateMet"
		| "gates"
		| "removeEdges"
		| "removeGate"
		| "setChangedSince"
		| "task"
		| "tasks"
	>;
	readonly ledger: Pick<Ledger, "addOneOff">;
	readonly tasks: TaskPlan;
	readonly cards: TaskCards;
}

/**
 * What a gate waits on is read, the gate met or taken off where the gate rule
 * does not let it stand.
 */
export class Gates {
	constructor(private readonly ports: GatesPorts) {}

	all(): readonly Gate[] {
		return this.ports.store.gates();
	}

	newGate(request: NewGate): Gate {
		const gate = this.ports.store.createGate(request, this.ports.now());
		this.ports.observe();
		return this.ports.store.gate(gate.id) ?? gate;
	}

	passGate(id: GateId, note: string | undefined): Gate {
		const how = `リーダーが通した${hasWords(note) ? `: ${gateNote(note)}` : ""}`;
		return this.ports.store.gateMet(id, how, this.ports.now());
	}

	/**
	 * Given new conditions (`--until`), the plan is read again: a condition
	 * already true is met at once, as a new gate's is.
	 */
	editGate(id: GateId, edit: Parameters<TaskStore["editGate"]>[1]): Gate {
		const gate = this.ports.store.editGate(id, edit, this.ports.now());
		if (edit.until === undefined) return gate;
		this.ports.observe();
		return this.ports.store.gate(id) ?? gate;
	}

	waitGate(id: GateId, note: string): Gate {
		return this.ports.store.gateChecked(id, note, this.ports.now());
	}

	removeGate(id: GateId): void {
		this.ports.store.removeGate(id, this.ports.now());
	}

	/** Kept once it was met and deleted; else undefined. */
	gateMetHow(id: GateId): string | undefined {
		return this.ports.store.emptiedGate(id)?.how;
	}

	/**
	 * No gate stands that the gate rule would not let stand (on startup, on every
	 * plan change and every reading). Removed, each with its reason: a gate with a
	 * `--by` that waits on itself; before one task, any gate once its cards are
	 * read and no longer blocked. A task with no card keeps its gates, and a card
	 * not read yet says nothing. `cards` is false before GitHub's first complete
	 * pass, when only what needs no card is judged. DevHub never moves a
	 * lane.
	 */
	keepGatesConsistent(cards: boolean): void {
		// A removal is a plan change, which reads again: one pass at a time.
		if (this.#removingGates) return;
		this.#removingGates = true;
		try {
			for (const { id } of this.ports.store.gates()) {
				const gate = this.ports.store.gate(id);
				if (gate === undefined) continue;
				const plan = this.ports.tasks.plan();
				const held = plan.heldBy(id);
				const loop = plan.satisfierLoop(id);
				if (loop !== undefined) {
					this.#takeGateOff(gate, held, loop, true);
					continue;
				}
				for (const taskId of held) {
					const task = this.ports.store.task(taskId);
					if (task === undefined) continue;
					if (this.ports.store.gate(id) === undefined) break;
					const no = cards ? plan.cardsRefuse(taskId) : undefined;
					if (no?.read === true)
						this.#takeGateOff(
							gate,
							[taskId],
							`カードがもうブロックされていない: ${no.why}`,
							false,
						);
				}
			}
		} finally {
			this.#removingGates = false;
		}
	}

	#removingGates = false;

	/** `whole`: out of the plan. */
	#takeGateOff(
		gate: Gate,
		taskIds: readonly TaskId[],
		why: string,
		whole: boolean,
	): void {
		const words = `${gateMark(gate.number)} (${termsWords(gate.conditions)}) を ${taskIds.map((id) => this.ports.store.taskMark(id)).join(", ") || "計画"} から外しました (${why})`;
		this.ports.host.log(`[devhub] orchestrator: ${words}`);
		// The notice is kept before the gate goes: a crash cannot lose it.
		this.ports.ledger.addOneOff("gate_removed", [words]);
		if (whole) this.ports.store.removeGate(gate.id, this.ports.now());
		else
			this.ports.store.removeEdges(
				taskIds.map((one) => ({ from: gateRef(gate.id), to: taskRef(one) })),
				this.ports.now(),
			);
	}

	/**
	 * The first met satisfies the gate, once; a party's word is `task gate
	 * pass`'s.
	 */
	watchGates(now: number): void {
		const plan = this.ports.tasks.plan();
		const byKey =
			this.ports.cards.items === undefined
				? undefined
				: itemsById(this.ports.cards.items);
		for (const gate of this.ports.store.gates()) {
			// Met already in this pass (a write of a reading reads again).
			if (this.ports.store.gate(gate.id) === undefined) continue;
			if (plan.gateState(gate.id) !== "open") {
				this.#closedItemMet(gate, byKey);
				continue;
			}
			// The first reading once it is armed is what a change is from.
			const changed = gate.conditions.flatMap((condition) => {
				if (condition.kind !== "changed" || byKey === undefined) return [];
				const item = byKey.get(itemId(condition.item));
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
	 * One of its items read as closed or merged meets it at once — made on one,
	 * kept from before, or waiting behind something else. One not read yet waits
	 * for the read. Whether it was met.
	 */
	#closedItemMet(
		gate: Gate,
		byKey: ReadonlyMap<GitHubItemId, KnownItem> | undefined,
	): boolean {
		if (byKey === undefined || this.ports.store.gate(gate.id) === undefined)
			return false;
		for (const condition of gate.conditions) {
			if (!("item" in condition)) continue;
			const item = byKey.get(itemId(condition.item));
			if (item === undefined || isItemOpen(item.state)) continue;
			this.#gateMet(
				gate.id,
				`${this.ports.cards.conditionRef(condition)}: #${String(item.number)} は既にクローズ済み (${item.state}) のためゲートを即座に解除 — 閉じたものは監視しない`,
			);
			return true;
		}
		return false;
	}

	#gateMet(id: GateId, words: string): void {
		this.ports.store.gateMet(id, words, this.ports.now());
	}
}

/** As a `changed:` condition compares it. */
function itemChange(item: KnownItem): ItemChange {
	const { pull } = item;
	return {
		// Kept on disk: a draft is said as open, and none as `none`.
		state: stateSansDraft(item.state),
		...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
		// A pull request's details, once read (absent: not read, not none).
		...(pull === undefined ? {} : pullStands(pull)),
		assignees: [...(item.assignees ?? [])].sort(),
		lanes: item.boards.map((one) => `${one.ref}: ${laneWords(one)}`),
	};
}
