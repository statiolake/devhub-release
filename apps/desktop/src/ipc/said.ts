import { family, nothing, push, send } from "./calls.js";

/**
 * The document's way to know that it has heard all that main has said: it
 * asks, and main says so after it, in the order of what it says. Its preload
 * alone has it, for a call whose answer is to come after that
 * (`Call.afterSaid`).
 */
export const SAID_CALLS = family(
	"said",
	{
		askSaid: send<() => void>({ heard: nothing }),
		onSaid: push<null>(),
	},
	"window",
);
