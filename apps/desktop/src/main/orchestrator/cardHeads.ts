import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { isItemOpen } from "../../model/github.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
import type { ShownHeads } from "../../model/escalations.js";
import { failureText } from "../../model/failure.js";
import type { Task } from "../../model/tasks.js";
import type { TaskStore } from "./taskStore.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskCards } from "./taskCards.js";

export interface CardHeadsPorts extends Pick<OrchestratorLoop, "observe"> {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "branchHeads" | "log">;
	readonly store: Pick<TaskStore, "fillOwnHead" | "tasks">;
	readonly cards: Pick<TaskCards, "taskPull" | "cardState">;
}

/** The head of each open task's member's worktree, and of the pull request a question was shown on. */
export class CardHeads {
	constructor(private readonly ports: CardHeadsPorts) {}

	/**
	 * Each open task's member worktree HEAD, read by git when a turn of one
	 * of its agents ends (`branchHeads`, "HEAD"): part of the nag's
	 * fingerprint, so a commit the member made counts as the task moving.
	 * Not kept: read once before the task is first judged (`readHeads`),
	 * since a head not read is not a head that moved (`notReadKinds`).
	 * Null: git has none, or could not say.
	 */
	readonly #localHeads = new Map<TaskId, string | null>();

	/** The tasks whose HEAD is being read, each with the last read asked: the turn's end not read yet. */
	readonly #headReads = new Map<TaskId, symbol>();

	/** Whether open task `task`'s member's HEAD is still to be read a first time. */
	headNotRead(task: Task): boolean {
		return task.agents.length > 0 && !this.#localHeads.has(task.id);
	}

	/** The HEAD of each open task's member read a first time (`#localHeads`). */
	readHeads(): void {
		for (const task of this.ports.store.tasks())
			if (this.headNotRead(task) && !this.#headReads.has(task.id))
				this.readHead(task.id);
	}

	readHead(id: TaskId): void {
		const read = Symbol("read");
		this.#headReads.set(id, read);
		// One asked since is of a later end: what this says is not said over it.
		const last = () => this.#headReads.get(id) === read;
		void this.ports.host
			.branchHeads(id, ["HEAD"])
			.then(
				(heads) => {
					if (!last()) return;
					const head = heads["HEAD"];
					if (head === undefined) this.#localHeads.set(id, null);
					else {
						this.#localHeads.set(id, head);
						this.ports.store.fillOwnHead(id, head);
					}
				},
				(error: unknown) => {
					this.ports.host.log(
						`[loop] ${taskMark(id)}: its worktree's HEAD could not be read: ${failureText(error)}`,
					);
					// The one read before stands: not read is not moving.
					if (last() && !this.#localHeads.has(id))
						this.#localHeads.set(id, null);
				},
			)
			.finally(() => {
				if (!last()) return;
				this.#headReads.delete(id);
				this.ports.observe();
			});
	}

	/**
	 * Where `task`'s pull request is as a question about it is shown
	 * (`Escalation.shownHeads`), off what is read already; undefined: it
	 * links none, one merged or closed already (no question is about it any
	 * more: `Escalations.withdrawSettled`), or its head is not read yet. The question never waits for
	 * the member's `HEAD`: being read (`readHead`), it is filled in when git
	 * answers.
	 */
	shownHeads(task: Task): ShownHeads | undefined {
		const pull = this.ports.cards.taskPull(task);
		if (
			pull?.head === undefined ||
			!isItemOpen(this.ports.cards.cardState(pull.key) ?? "closed")
		)
			return undefined;
		const own = this.#headReads.has(task.id)
			? undefined
			: (this.#localHeads.get(task.id) ?? undefined);
		return {
			pull: pull.key,
			head: pull.head,
			...(own === undefined ? {} : { own }),
		};
	}

	/** Task `id`'s member's head as last read; null: git has none, or it is not read. */
	own(id: TaskId): string | null {
		return this.#localHeads.get(id) ?? null;
	}

	/** Whether task `id`'s head is being read. */
	reading(id: TaskId): boolean {
		return this.#headReads.has(id);
	}

	/** Only what an open task holds is kept. */
	keep(open: (id: TaskId) => boolean): void {
		for (const id of [...this.#localHeads.keys()])
			if (!open(id)) this.#localHeads.delete(id);
	}

	/** What it holds by task (`OrchestratorService.retainedCounts`). */
	retained(): Readonly<Record<string, number>> {
		return {
			localHeads: this.#localHeads.size,
			headReads: this.#headReads.size,
		};
	}
}
