/**
 * The parts an answer to an Agent is made of, each under its own heading:
 * what the Agent's instructions name them by (`main/agent/devhubSkill.ts`).
 */

/** One part of an answer: `text` under `name`. */
export const answerPart = (name: string, text: string): string =>
	`### ${name}\n${text}`;

/** What the command came to: the first part of an answer that has several. */
export const resultPart = (text: string): string => answerPart("Result", text);
