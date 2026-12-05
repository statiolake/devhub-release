/**
 * DevHub's `quick_text` steps: one short natural-language question to the
 * `quick_text` purpose's profile, as a one-shot CLI run with no session and
 * no tools to speak of — Claude Code's `-p`, Codex's `exec`. Two uses:
 * summarising a decision for the log, and picking which of many open
 * escalations a person's worded answer touches (`relatedPrompt`), after the
 * answer has gone (`OrchestratorService.answer`). Only optimisations: with
 * no usable `quick_text` profile the step is skipped.
 */

import { execFile } from "node:child_process";
import {
	withSecretReader,
	type SecretLocations,
} from "../secrets/secretLaunch.js";
import type { OtherEscalation } from "./events.js";

/** The longest a `quick_text` step may take before it is given up on. */
export const QUICK_ASK_TIMEOUT_MS = 60_000;

/** The part of a profile a one-shot run needs. */
export interface QuickProfile {
	readonly kind: string;
	readonly command: string;
	readonly args: readonly string[];
	readonly env: Readonly<Record<string, string>>;
	/** Where its secrets are here (`profileProcess`), read as it starts. */
	readonly secrets: SecretLocations;
}

/**
 * The argv of a one-shot run of `prompt` on `profile`: Claude's `-p`
 * (print mode, after the profile's own arguments: `--model`, `--effort`),
 * Codex's `exec` (the profile's `-m` / `-c model_reasoning_effort=…` go
 * before it, as Codex's global options). Undefined: a kind with no
 * one-shot mode DevHub knows.
 */
export function quickArgs(
	profile: QuickProfile,
	prompt: string,
): readonly string[] | undefined {
	if (profile.kind === "claude") return [...profile.args, "-p", prompt];
	if (profile.kind === "codex")
		return [...profile.args, "exec", "--skip-git-repo-check", prompt];
	return undefined;
}

/** The question an answer's related escalations are picked with. */
export function relatedPrompt(
	answer: {
		readonly id: number;
		readonly title: string;
		readonly text: string;
	},
	candidates: readonly OtherEscalation[],
): string {
	return [
		"You classify. Do not run tools. Reply with escalation ids only, comma-separated, or NONE.",
		`A person answered escalation !${String(answer.id)} 「${answer.title}」 with:`,
		answer.text,
		"Which of these other open escalations might this answer settle or change?",
		...candidates.map(
			(one) => `!${String(one.id)}: %${String(one.taskId)} 「${one.title}」`,
		),
	].join("\n");
}

/**
 * The ids of `candidates` a reply names; undefined when it names none and
 * does not say NONE (it did not answer the question: every one goes).
 */
export function relatedIds(
	reply: string,
	candidates: readonly OtherEscalation[],
): readonly number[] | undefined {
	const known = new Set(candidates.map((one) => one.id));
	const ids = [...reply.matchAll(/\d+/gu)]
		.map((match) => Number(match[0]))
		.filter((id) => known.has(id));
	if (ids.length > 0) return [...new Set(ids)];
	return /\bNONE\b/u.test(reply) ? [] : undefined;
}

/** Run `prompt` on `profile` once: its standard output, trimmed. */
export function quickAsk(
	profile: QuickProfile,
	prompt: string,
	environment: Readonly<Record<string, string | undefined>>,
	cwd: string,
): Promise<string> {
	const args = quickArgs(profile, prompt);
	if (args === undefined)
		return Promise.reject(
			new Error(`a ${profile.kind} profile has no one-shot mode`),
		);
	const [file, ...argv] = withSecretReader(
		[profile.command, ...args],
		profile.secrets,
	);
	return new Promise((resolve, reject) => {
		execFile(
			file!,
			argv,
			{
				cwd,
				env: { ...environment, ...profile.env },
				timeout: QUICK_ASK_TIMEOUT_MS,
				maxBuffer: 1024 * 1024,
			},
			(error, stdout) => {
				if (error !== null) reject(error);
				else resolve(String(stdout).trim());
			},
		);
	});
}
