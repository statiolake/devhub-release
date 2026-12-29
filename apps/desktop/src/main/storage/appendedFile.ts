/**
 * A log of DevHub's own, kept a line at a time (`appendPrivate`): a line is on
 * disk when `append` returns, or waits to be (`waitingWrites.ts`).
 */

import { appendPrivate } from "./jsonFile.js";
import { WaitingWrites } from "./waitingWrites.js";

export class AppendedFile extends WaitingWrites<string> {
	/** `what`: what its lines are a record of, for the person: 「エージェントがしたこと」. */
	constructor(path: string, what: string) {
		super({
			path,
			missing: (since) => `${since} 以後の、${what}`,
			write: (lines) => {
				appendPrivate(path, lines.map((line) => `${line}\n`).join(""));
			},
		});
	}

	/** `line`, without its end, is the last of the log. */
	append(line: string): void {
		this.add([line]);
	}
}
