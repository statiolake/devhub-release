/**
 * Which shell Claude Code gets on a machine (`docs/remote-ssh.md`, "bash for
 * Claude Code").
 */

import { type Reason, Refusal } from "../../model/refusal.js";
import type { CalledMachine } from "./deliveredTools.js";

export type DeliveredBash =
	| { readonly kind: "installed"; readonly path: string }
	| { readonly kind: "failed"; readonly reason: Reason };

export function claudeShellEnvironment(
	bash: string,
): Readonly<Record<string, string>> {
	return { CLAUDE_CODE_SHELL: bash };
}

export function deliveredClaudeShell(
	machine: CalledMachine,
	delivered: DeliveredBash,
): Readonly<Record<string, string>> {
	if (delivered.kind === "installed") {
		return claudeShellEnvironment(delivered.path);
	}
	throw noShellRefusal(machine, delivered.reason);
}

export function noShellRefusal(
	machine: CalledMachine,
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
