/**
 * Members' runs handed over and not read back yet (`docs/orchestrator.md`,
 * "Nagging: `no_progress`" has what ends each), apart from the limiter that
 * starts them (`runBackground.ts`). One held here still counts against the
 * limit, and a start or resume is still in flight.
 *
 * - **A send** is held until the agent's facts reach its receipt, read off the
 *   same reading as the status: a pass between the write and the next reading
 *   would read the idle prompt it was written at (seen in a simulated use:
 *   stalled 0.3 s after the nag).
 * - **A start or resume** returns no receipt (its words go through the agent's
 *   own queue), and between its coming up and its first turn a pass must not
 *   resume its stopped session a second time (seen in a simulated use: two
 *   agents on one session, 350 ms apart).
 */
import { timeLength } from "../../model/amounts.js";
import type { AgentId, TaskId } from "../../model/ids.js";
import { readBack } from "../../model/agentReading.js";
import type { WriteReceipt } from "../agent/conversation/reading.js";
import type { Run } from "./runBackground.js";
import type { MemberWords } from "./memberWords.js";
import type { Members } from "./members.js";

/** How long a start or resume handed over may go unseen at work before it is released anyway. */
export const HANDOVER_MS = 120_000;

/** Where a send was written: the agent, and the receipt of it. */
export interface WriteAt extends WriteReceipt {
	readonly agent: AgentId;
}

export interface HandoverPorts {
	/** Whether a task is open: a run of one done, gone or being closed never starts, and one handed over is released. */
	readonly open: (task: TaskId) => boolean;
	readonly now: () => number;
	/** The open agents' facts now: whether `agent` is open, and its `written`. */
	readonly written: (agent: AgentId) => number | undefined;
	readonly started: Members["startedTurn"];
	readonly log: (line: string) => void;
	/** `%12`, for the log. */
	readonly markOf: (task: TaskId) => string;
	readonly lapsed: MemberWords["startLapsed"];
}

/** What of a run is kept once it is handed over. */
type HandedRun = Pick<Run, "task" | "label" | "kind">;

interface Handed extends HandedRun {
	/** When the agent took the words. */
	readonly at: number;
	/** A send's: where it was written. */
	readonly to?: WriteAt;
}

/** The start or resume of `task` among `runs`, by its label; undefined: none. */
export function startOf(
	runs: readonly Pick<Run, "task" | "kind" | "label">[],
	task: TaskId,
): string | undefined {
	return runs.find((one) => one.task === task && one.kind === "start")?.label;
}

export class Handovers {
	readonly #held: Handed[] = [];

	constructor(private readonly ports: HandoverPorts) {}

	/** The agent took a run's words now: held until its facts read them. */
	hold({ task, label, kind }: HandedRun, to?: WriteAt): void {
		this.#held.push({
			task,
			label,
			kind,
			at: this.ports.now(),
			...(to === undefined ? {} : { to }),
		});
	}

	tasks(): readonly TaskId[] {
		return this.#held.map((one) => one.task);
	}

	startOf(task: TaskId): string | undefined {
		return startOf(this.#held, task);
	}

	/** Whether `run` is over: its task done, its words read back, or its agent gone. */
	#over(run: Handed): boolean {
		if (!this.ports.open(run.task)) return true;
		if (run.to === undefined) return this.ports.started(run.task);
		const written = this.ports.written(run.to.agent);
		if (written === undefined) {
			this.ports.log(
				`[run.start] ${this.ports.markOf(run.task)}: ${run.label}: its agent went before its facts read the words: released`,
			);
			return true;
		}
		return readBack(written, run.to.written);
	}

	/**
	 * Release the runs that are over (`#over`), and, logged, a start or
	 * resume unseen at work for `HANDOVER_MS`. Whether any went.
	 */
	settle(): boolean {
		const now = this.ports.now();
		let released = false;
		for (const run of [...this.#held]) {
			const over = this.#over(run);
			const late = run.kind === "start" && now - run.at >= HANDOVER_MS;
			if (!over && !late) continue;
			this.#held.splice(this.#held.indexOf(run), 1);
			released = true;
			if (over) continue;
			this.ports.log(
				`[run.start] ${this.ports.markOf(run.task)}: ${run.label}: handed over ${timeLength(now - run.at, { language: "en" })} ago and its agent never seen at work: released`,
			);
			this.ports.lapsed(run.task, run.label, now - run.at);
		}
		return released;
	}
}
