/**
 * The start as one ordered list of named steps, as the shutdown is
 * (`lifecycle.ts`). Everything that is said of a step is said on the step: its
 * name is what the startup trace marks once it is over, what a quit that finds
 * it under way says, and what a start that failed there names; and what it
 * opens is what waited for it (`startGate.ts`).
 *
 * What a step makes is handed to every step after it (`Had`), and to none
 * before: that one part is made on another is said by what its step takes, and
 * a step that takes what is made later does not compile.
 */

import { stepTrace } from "./startSteps.js";
import { failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import { StartupRefusal } from "../diagnostics/mainErrors.js";
import { startupTrace } from "../diagnostics/startupTrace.js";
import { startGate, type Opened } from "../startGate.js";
import { startStep } from "./lifecycle.js";

export interface StartStep<Had, Made> {
	/** What it does, for the person: one word of the trace, so without spaces. */
	readonly name: string;
	readonly run: (had: Had) => Made | Promise<Made>;
	/** What is answered and carried out from its end on; the last step's: everything. */
	readonly opens?: ((had: Had & Made) => readonly Opened[]) | "everything";
}

// What it takes is there: checked as it is added (`StartPlan.step`).
type AnyStep = StartStep<never, unknown>;

export class StartPlan<Had> {
	readonly #steps: readonly AnyStep[];

	private constructor(steps: readonly AnyStep[]) {
		this.#steps = steps;
	}

	/** A start that begins with nothing made. */
	static readonly begin: StartPlan<unknown> = new StartPlan<unknown>([]);

	/** And then `step`, on what the steps before it made. */
	step<Made>(
		step: StartStep<Had, Made>,
	): StartPlan<Made extends object ? Had & Made : Had> {
		return new StartPlan([...this.#steps, step as unknown as AnyStep]);
	}

	/** The steps' names, in order. */
	get names(): readonly string[] {
		return this.#steps.map(({ name }) => name);
	}

	/**
	 * Each step in its order. A quit ends it at the step under way
	 * (`startStep`); a step that fails ends it, said with the step's name.
	 */
	async carryOut(): Promise<Had> {
		startGate.begin();
		const had: Record<string, unknown> = {};
		for (const step of this.#steps as readonly StartStep<unknown, unknown>[]) {
			try {
				Object.assign(had, await startStep(step.name, () => step.run(had)));
			} catch (error: unknown) {
				throw failedAt(step.name, error);
			}
			startupTrace(stepTrace(step.name));
			if (step.opens !== undefined)
				startGate.open(
					step.opens === "everything" ? "everything" : step.opens(had),
				);
		}
		return had as Had;
	}
}

/** What a start failed with at `step`; one DevHub refuses is said whole as it is. */
export function failedAt(step: string, cause: unknown): unknown {
	if (cause instanceof StartupRefusal) return cause;
	const at = `起動の「${step}」で失敗しました。`;
	if (cause instanceof Refusal)
		return new Refusal(
			`DevHub's start failed at ${step}: ${cause.message}`,
			`${at}${cause.shown}`,
			{ cause },
		);
	const failed = new Error(`${at}${failureText(cause)}`, { cause });
	// Where it happened is what whoever mends it reads.
	if (cause instanceof Error && cause.stack !== undefined)
		failed.stack = `${at}\n${cause.stack}`;
	return failed;
}
