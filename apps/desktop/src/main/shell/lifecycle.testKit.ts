import { hushed } from "../../model/console.testKit.js";
import { shutdown } from "./lifecycle.js";

/**
 * DevHub quitting and held in `phase`, until the answer is called, which ends
 * the shutdown, or `resetLifecycleForTests` is.
 */
export function holdShutdownIn(
	phase: "stopping" | "stopped",
): () => Promise<void> {
	hushed("log");
	const gate = Promise.withResolvers<void>();
	const held = { name: "held", run: () => gate.promise };
	const done = shutdown(
		{ stopping: [], stopped: [], [phase]: [held] },
		{
			log: () => undefined,
			warn: () => undefined,
			deadlineMs: 60_000,
			clock: { after: () => () => undefined },
		},
	);
	return async () => {
		gate.resolve();
		await done;
	};
}
