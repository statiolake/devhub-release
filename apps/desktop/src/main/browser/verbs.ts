/**
 * What `devhub --tell browser …` asks of the browser, as its cards declare
 * it (`model/browserVerbCards.ts`), and how the log and the pane say it.
 * `driver.ts` runs it.
 */

import { BROWSER_VERB_CARDS } from "../../model/browserVerbCards.js";
import type { VerbCard } from "../../model/verbCards.js";
import type { TellCommand } from "../cli/tell/command.js";

/** A command of `devhub --tell browser`, by the browser's own name of its verb. */
type OfTheBrowser<C> = C extends {
	readonly verb: `browser-${infer Verb}`;
}
	? Omit<C, "verb" | "cwd"> & { readonly verb: Verb }
	: never;
export type BrowserCommand = OfTheBrowser<TellCommand>;

/** The command `devhub --tell` read, handed to the browser. */
export function toBrowser(
	command: Extract<TellCommand, { readonly verb: `browser-${string}` }>,
): BrowserCommand {
	const { cwd: _cwd, verb, ...asked } = command;
	return {
		...asked,
		verb: verb.slice("browser-".length),
	} as unknown as BrowserCommand;
}

/** The card of `command`'s verb. */
export function browserCard(command: BrowserCommand): VerbCard {
	return BROWSER_VERB_CARDS[`browser-${command.verb}`];
}

/**
 * Whether `command` needs no turn (`VerbCard.watches`): the Agent may watch
 * while the person types, and asks them for what only they can do.
 */
export function watches(command: BrowserCommand): boolean {
	const { watches } = browserCard(command);
	if (watches === undefined || watches === true) return watches === true;
	return (
		watches in command && command[watches as keyof typeof command] === true
	);
}

/** What the log says `command` acted on (`VerbCard.target`). */
export function auditTarget(command: BrowserCommand): { target?: string } {
	const target = browserCard(command).target?.(command);
	return target === undefined ? {} : { target };
}

/** What the pane says the Agent is doing (`VerbCard.doing`), in its words. */
export function describe(command: BrowserCommand): string {
	const { doing } = browserCard(command);
	return doing?.(auditTarget(command).target ?? "") ?? command.verb;
}
