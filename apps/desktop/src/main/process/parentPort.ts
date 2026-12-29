import { type ParentPort, parentPortOf } from "../../ipc/eventPort.js";
import { failureStack } from "../../model/failure.js";

/**
 * This process's, or a refusal: `what` (the program) runs as nothing else.
 *
 * From here on a failure nobody caught is the process's end, since going on
 * half-done would be worse: main sees it exit, says what that means where it
 * shows, and starts another (`supervised.ts`, and each program's client).
 */
export function parentPort<P>(what: string): ParentPort<P> {
	const port = parentPortOf<P>();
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
