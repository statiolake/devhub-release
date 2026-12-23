import { failureStack } from "../../model/failure.js";

/**
 * Electron's `process.parentPort`: how a utility process hears main and
 * answers it. `P`: what comes over with a message.
 */
export interface ParentPort<P> {
	on(
		event: "message",
		listener: (event: {
			readonly data: unknown;
			readonly ports: readonly P[];
		}) => void,
	): void;
	postMessage(message: unknown): void;
}

/**
 * This process's, or a refusal: `what` (the program) runs as nothing else.
 *
 * From here on a failure nobody caught is the process's end, since going on
 * half-done would be worse: main sees it exit, says what that means where it
 * shows, and starts another (`supervised.ts`, and each program's client).
 */
export function parentPort<P>(what: string): ParentPort<P> {
	const { parentPort: port } = process as unknown as {
		readonly parentPort?: ParentPort<P>;
	};
	if (port === undefined)
		throw new Error(`${what} runs only as an Electron utility process`);
	process.on("uncaughtException", (error) => {
		console.error(
			`[devhub] ${what} stopped on a failure:`,
			failureStack(error),
		);
		process.exit(70);
	});
	return port;
}
