/**
 * What an escalation and a trouble in an answer say alike: both were raised.
 */

export const raisedLine = (ref: string, title: string, state: string): string =>
	`${ref} ${title}  [${state}]`;

export const WORDS_TO_TASK = "言葉はタスクに伝えます。";

export const originLine = (origin: string, how: string): string =>
	`origin: ${origin} (${how})`;
