/**
 * Which shell Claude Code gets on a machine: DevHub's own bash, always.
 *
 * Claude Code runs its Bash tool in the shell `CLAUDE_CODE_SHELL` names (a
 * bash or a zsh), else `$SHELL`, else whichever zsh or bash it finds on
 * `PATH`. DevHub runs only the binaries it carries or delivers, never whatever
 * happens to be installed (`docs/bundled-binaries.md`), so a Claude Agent is
 * given DevHub's bash as `CLAUDE_CODE_SHELL`, **for that Agent's process
 * only** (not `SHELL`: tmux sets a pane's `SHELL` to its `default-shell`
 * whatever the session's environment says, and `CLAUDE_CODE_SHELL` is what
 * Claude Code reads first):
 *
 * - **this Mac**: the bash inside the app (`out/bash`, `bundledBash.ts`);
 * - **an SSH host**: the static bash DevHub builds (`scripts/build_bash.py`)
 *   and carries in the app (`out/host-tools`), delivered the way tmux is, under
 *   `~/.devhub-server/bash/<version>`.
 *
 * The login shell, tmux's `default-shell` and every terminal stay the
 * person's: their zsh in their panes is theirs. When the delivery fails — an
 * architecture the app carries no bash for, a build without its host tools —
 * the Agent does not start, with a sentence naming the machine and why.
 */

import { type Reason, Refusal } from "../../model/refusal.js";

/** What delivering DevHub's bash came to. */
export type DeliveredBash =
	| { readonly kind: "installed"; readonly path: string }
	| { readonly kind: "failed"; readonly reason: Reason };

/** The environment a Claude Agent runs with for `bash`, DevHub's own. */
export function claudeShellEnvironment(
	bash: string,
): Readonly<Record<string, string>> {
	return { CLAUDE_CODE_SHELL: bash };
}

/**
 * The environment a Claude Agent on `machine` runs with, or a throw whose
 * sentence names the machine and the reason.
 */
export function deliveredClaudeShell(
	machine: { readonly name: string; readonly shown: string },
	delivered: DeliveredBash,
): Readonly<Record<string, string>> {
	if (delivered.kind === "installed") {
		return claudeShellEnvironment(delivered.path);
	}
	throw noShellRefusal(machine, delivered.reason);
}

/** Why a Claude Agent cannot start for want of a shell. */
export function noShellRefusal(
	machine: { readonly name: string; readonly shown: string },
	reason: Reason,
): Refusal {
	const { name } = machine;
	return new Refusal(
		`Claude Code on ${name} runs in DevHub's own bash, and DevHub could ` +
			`not put it there: ${reason.message}. DevHub does not fall back to a bash or zsh ` +
			`installed on ${name}; check that ${name} can be reached and that ` +
			`DevHub carries a bash for its architecture, then start the Agent again.`,
		`Claude Code を動かす DevHub の bash を ${machine.shown} に用意できないため、エージェントを起動できません。${reason.shown}`,
	);
}
