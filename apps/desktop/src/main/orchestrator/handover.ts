/**
 * Members' runs handed over and not read back yet (`docs/orchestrator.md`,
 * "Concurrency: `run_background`"), apart from the limiter that starts them
 * (`runBackground.ts`).
 *
 * **Handed over is not over.** A run whose words the agent took stays
 * `working(task)` until the agent's facts say what it does with them:
 *
 * - **A send** was written into the agent's conversation at a receipt (the
 *   conversation's `written` after it, `WriteReceipt`). It is held until
 *   the agent's facts reach it (`AgentInjection.written`): from there its status
 *   and `sending` say whether it works — the turn the words opened runs
 *   until the CLI ends it. Read off the same reading as the status, so a
 *   pass between the write and the next reading never reads the idle
 *   prompt it was written at (seen in a simulated use: stalled 0.3 s after
 *   the nag).
 *   No clock: an agent that goes ends it (its conversation is gone).
 * - **A start or resume** returns no receipt (its words go through the
 *   agent's own queue). It is held until an agent of the task is at work
 *   or asks the person (`started`), or `HANDOVER_MS` passed — that one
 *   logged, never silently, and said as a failed start when no agent of
 *   the task is there (`lapsed`: the leader's `start_failed`). Between the
 *   start coming up and its first turn the task is not idle: a pass there
 *   must not resume its stopped session a second time (seen in a simulated
 *   use: two agents on one session, 350 ms apart).
 *
 * A run held here still counts against the limit, and a start or resume
 * held here is still in flight.
 */
import { timeLength } from "../../model/amounts.js";
import { type AgentId } from "../../model/ids.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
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
	/** Whether an agent of task `task` is at work now, or asks the person. */
	readonly started: Members["startedTurn"];
	readonly log: (line: string) => void;
	/**
	 * A start or resume handed over whose agent was never seen at work in
	 * `HANDOVER_MS` was released: said as a failed start, not only logged,
	 * when no agent of the task is there (one bound and at rest is the
	 * loop's to nag).
	 */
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

export class Handovers {
	readonly #held: Handed[] = [];

	constructor(private readonly ports: HandoverPorts) {}

	/**
	 * The agent took a run's words now: held until its facts read them.
	 */
	hold({ task, label, kind }: HandedRun, to?: WriteAt): void {
		this.#held.push({
			task,
			label,
			kind,
			at: this.ports.now(),
			...(to === undefined ? {} : { to }),
		});
	}

	/** The tasks a run of which is held. */
	tasks(): readonly TaskId[] {
		return this.#held.map((one) => one.task);
	}

	/** The start or resume of `task` held, by its label; undefined: none. */
	startOf(task: TaskId): string | undefined {
		return this.#held.find((one) => one.task === task && one.kind === "start")
			?.label;
	}

	/** Whether `run` is over: its task done, its words read back, or its agent gone. */
	#over(run: Handed): boolean {
		if (!this.ports.open(run.task)) return true;
		if (run.to === undefined) return this.ports.started(run.task);
		const written = this.ports.written(run.to.agent);
		if (written === undefined) {
			this.ports.log(
				`[run.start] ${taskMark(run.task)}: ${run.label}: its agent went before its facts read the words: released`,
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
				`[run.start] ${taskMark(run.task)}: ${run.label}: handed over ${timeLength(now - run.at, { language: "en" })} ago and its agent never seen at work: released`,
			);
			this.ports.lapsed(run.task, run.label, now - run.at);
		}
		return released;
	}
}
