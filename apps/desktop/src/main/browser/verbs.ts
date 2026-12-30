/**
 * What `devhub --tell browser …` asks of the browser, as its cards declare it
 * (`model/browserVerbCards.ts`), and how the log and the pane say it.
 */

import { BROWSER_VERB_CARDS } from "../../model/browserVerbCards.js";
import type { VerbCard } from "../../model/verbCards.js";
import type { TellCommand } from "../cli/tell/command.js";
import type { TellAnswer } from "../cli/tell/ports.js";

/** What a verb answers: Playwright MCP's sections, and the data `--json` prints. */
export interface DriverAnswer extends TellAnswer {
	readonly data: Record<string, unknown>;
}

/** By the browser's own name of its verb. */
type OfTheBrowser<C> = C extends {
	readonly verb: `browser-${infer Verb}`;
}
	? Omit<C, "verb" | "cwd"> & { readonly verb: Verb }
	: never;
export type BrowserCommand = OfTheBrowser<TellCommand>;

/**
 * The command line's verbs are one list, where the browser's have its name
 * before them.
 */
export function toBrowser(
	command: Extract<TellCommand, { readonly verb: `browser-${string}` }>,
): BrowserCommand {
	const { cwd: _cwd, verb, ...asked } = command;
	return {
		...asked,
		verb: verb.slice("browser-".length),
	} as unknown as BrowserCommand;
}

export function browserCard(command: BrowserCommand): VerbCard {
	return BROWSER_VERB_CARDS[`browser-${command.verb}`];
}

/** Whether `command` needs no turn (`VerbCard.watches`). */
export function watches(command: BrowserCommand): boolean {
	const { watches } = browserCard(command);
	if (watches === undefined || watches === true) return watches === true;
	return (
		watches in command && command[watches as keyof typeof command] === true
	);
}

/** `VerbCard.target`, for the log. */
export function auditTarget(command: BrowserCommand): { target?: string } {
	const target = browserCard(command).target?.(command);
	return target === undefined ? {} : { target };
}

/** `VerbCard.doing`, in the card's words. */
export function describe(command: BrowserCommand): string {
	const { doing } = browserCard(command);
	return doing?.(auditTarget(command).target ?? "") ?? command.verb;
}
