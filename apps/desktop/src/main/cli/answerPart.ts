/**
 * The parts an answer to an Agent is made of, each under its own heading:
 * what the Agent's instructions name them by (`main/agent/devhubSkill.ts`).
 */

export const answerPart = (name: string, text: string): string =>
	`### ${name}\n${text}`;

export const resultPart = (text: string): string => answerPart("Result", text);
