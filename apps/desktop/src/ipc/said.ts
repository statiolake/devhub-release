import { family, nothing, push, send } from "./calls.js";

/**
 * The document asks, and main says so in the order of what it says: the
 * document has then heard all that main said before. Its preload alone has it,
 * for a call whose answer is to come after that (`Call.afterSaid`).
 */
export const SAID_CALLS = family(
	"said",
	{
		askSaid: send<() => void>({ heard: nothing }),
		onSaid: push<null>(),
	},
	"window",
);
