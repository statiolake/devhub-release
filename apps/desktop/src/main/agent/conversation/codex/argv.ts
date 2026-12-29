/** Codex's subcommand that speaks its JSON-RPC protocol on stdio. */

import { hasValueAfter } from "../sessionWords.js";
export const APP_SERVER = "app-server";

/**
 * The argv that makes a Codex profile speak `app-server` instead of its TUI.
 *
 * The profile's own arguments come first and the subcommand last, so that
 * global options (`-c key=value`, `--profile`) still apply. Whether every
 * argument a profile may carry is accepted before `app-server` is not yet
 * verified against a real Codex (design §8 stage 0).
 *
 * Before `app-server` there may be options only: Codex takes its first
 * word that is neither an option nor an option's value for its subcommand
 * (`resume`, `exec`, …) or its TUI's prompt, and either one starts the TUI
 * with "app-server" as an argument of its own — on a host's pipe, "stdin is
 * not a terminal" and an exit, which reads as the Agent's and is DevHub's.
 * So such a word is refused here, by the argv, before anything runs. An
 * option is taken to have a value when the next word is not an option: the
 * one reading under which an argv of options only has no such word.
 */
export function appServerArgs(
	profileArgs: readonly string[],
): readonly string[] {
	for (let at = 0; at < profileArgs.length; at += 1) {
		const arg = profileArgs[at]!;
		if (!arg.startsWith("-")) {
			throw new Error(
				`DevHub bug: the GUI Codex argv ${JSON.stringify(profileArgs)} has ${JSON.stringify(arg)} where only options belong, so Codex would start its terminal UI and not app-server`,
			);
		}
		if (!arg.includes("=") && hasValueAfter(profileArgs, at)) at += 1;
	}
	return [...profileArgs, APP_SERVER];
}
