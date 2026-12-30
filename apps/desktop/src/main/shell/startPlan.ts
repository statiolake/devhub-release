/**
 * The start as one ordered list of named steps, as the shutdown is
 * (`lifecycle.ts`). What a step makes is handed to every step after it, and to
 * none before (`docs/process-model.md`).
 */

import { stepTrace } from "./startSteps.js";
import { failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import { StartupRefusal } from "../diagnostics/mainErrors.js";
import { startupTrace } from "../diagnostics/startupTrace.js";
import { startGate, type Opened } from "../startGate.js";
import { startStep } from "./lifecycle.js";

export interface StartStep<Had, Made> {
	/** For the person, and one word of the trace: no spaces. */
	readonly name: string;
	readonly run: (had: Had) => Made | Promise<Made>;
	/**
	 * What waited for it (`startGate.ts`), answered and carried out from its end
	 * on.
	 */
	readonly opens?: ((had: Had & Made) => readonly Opened[]) | "everything";
}

// What it takes is there: `StartPlan.step` checks it.
type AnyStep = StartStep<never, unknown>;

export class StartPlan<Had> {
	readonly #steps: readonly AnyStep[];

	private constructor(steps: readonly AnyStep[]) {
		this.#steps = steps;
	}

	static readonly begin: StartPlan<unknown> = new StartPlan<unknown>([]);

	step<Made>(
		step: StartStep<Had, Made>,
	): StartPlan<Made extends object ? Had & Made : Had> {
		return new StartPlan([...this.#steps, step as unknown as AnyStep]);
	}

	get names(): readonly string[] {
		return this.#steps.map(({ name }) => name);
	}

	/**
	 * A quit ends it at the step under way; a step that fails ends it, said with
	 * the step's name.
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

/** What DevHub refuses is said whole, as it is. */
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
	if (cause instanceof Error && cause.stack !== undefined)
		failed.stack = `${at}\n${cause.stack}`;
	return failed;
}
