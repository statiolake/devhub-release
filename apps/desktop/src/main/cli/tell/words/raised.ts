/**
 * What an escalation and a trouble in an answer say alike: both were raised.
 */

/** The first line of one: its number, its title and its state. */
export const raisedLine = (ref: string, title: string, state: string): string =>
	`${ref} ${title}  [${state}]`;

/** Where the words of an answer went: the task's agents read them. */
export const WORDS_TO_TASK = "言葉はタスクに伝えます。";

/** Who raised it, and as what. */
export const originLine = (origin: string, how: string): string =>
	`origin: ${origin} (${how})`;
