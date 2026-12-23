/** A start that is over, for a test about what answers after it. */

import { DevhubStart } from "./devhubStart.js";

export function startedWith<Made>(made: Made): DevhubStart<Made> {
	const start = new DevhubStart<Made>();
	start.done(made);
	return start;
}
