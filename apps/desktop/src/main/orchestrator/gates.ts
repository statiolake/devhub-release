import type { Ledger } from "./ledger.js";
import {
	gateMark,
	taskMark,
	type GateId,
	type TaskId,
} from "../../model/orchestrationIds.js";
import { isItemOpen, type KnownItem } from "../../model/github.js";
import {
	gateRef,
	isTaskRef,
	refId,
	taskRef,
	type Gate,
} from "../../model/plan.js";
import { type NewGate, gateNote } from "../../model/gateRules.js";
import type { TaskStore } from "./taskStore.js";
import { itemsByKey } from "./invariant.js";
import {
	termWords,
	changeWords,
	type ItemChange,
} from "../../model/gateTerms.js";
import { laneItem } from "./taskCards.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskPlan } from "./taskPlan.js";
import type { TaskCards } from "./taskCards.js";

export interface GatesPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log">;
	readonly store: Pick<
		TaskStore,
		| "createGate"
		| "editGate"
		| "emptiedGates"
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
	readonly now: () => number;
	readonly tasks: TaskPlan;
	readonly cards: TaskCards;
	/** Read everything again. */
	readonly observe: () => void;
}

/**
 * The plan's gates (`docs/orchestrator.md`): what one waits on read,
 * the gate met or taken off where the gate rule does
 * not let it stand.
 */
export class Gates {
	constructor(private readonly ports: GatesPorts) {}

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
		const how = `リーダーが通した${note === undefined || note.trim() === "" ? "" : `: ${gateNote(note)}`}`;
		return this.ports.store.gateMet(id, how, this.ports.now());
	}

	/**
	 * `task gate edit`: given new conditions (`--until`), the plan is read
	 * again — a condition already
	 * true is met at once, as a new gate's is (`newGate`).
	 */
	editGate(id: GateId, edit: Parameters<TaskStore["editGate"]>[1]): Gate {
		const gate = this.ports.store.editGate(id, edit, this.ports.now());
		if (edit.until === undefined) return gate;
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

	/** Take `gate` off `tasks` (or out of the plan, `whole`), and say so. */
	#takeGateOff(
		gate: Gate,
		tasks: readonly TaskId[],
		why: string,
		whole: boolean,
	): void {
		const words = `${gateMark(gate.id)} (${gate.conditions.map(termWords).join("; ")}) を ${tasks.map(taskMark).join(", ") || "計画"} から外しました (${why})`;
		this.ports.host.log(`[devhub] orchestrator: ${words}`);
		// The notice is kept before the gate goes: a crash cannot lose it.
		this.ports.ledger.addOneOff("gate_removed", [words]);
		if (whole) this.ports.store.removeGate(gate.id, this.ports.now());
		else
			this.ports.store.removeEdges(
				tasks.map((one) => ({ from: gateRef(gate.id), to: taskRef(one) })),
				this.ports.now(),
			);
	}

	/**
	 * The open gates' conditions, read: an item changed since the gate was
	 * armed, a time come. The first met satisfies the gate, once (latched);
	 * a party's word is `task gate pass`'s.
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

	/** Gate `id` met by `words`: latched. */
	#gateMet(id: GateId, words: string): void {
		this.ports.store.gateMet(id, words, this.ports.now());
	}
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
