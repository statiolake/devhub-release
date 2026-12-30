import { call } from "./calls.js";
import { listOf, takes, text } from "./takes.js";

/**
 * A command a key's binding names that is not its page's own (DevHub's, an
 * extension's, the person's `user:`), run by main: settles when it has run,
 * rejects in its own words when it could not.
 */
export const boundCommand = () =>
	call<(command: string, args: readonly string[]) => void>({
		heard: takes(["command", text], ["args", listOf(text)]),
	});
