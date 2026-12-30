import { describe, expect, it } from "vitest";
import {
	claudeShellEnvironment,
	deliveredClaudeShell,
	noShellRefusal,
} from "./agentShell.js";

const DELIVERED = "/home/me/.devhub-server/bash/5.3.20/bin/bash";

const NAS = { name: "nas", shown: "nas" };

describe("the shell a Claude Agent runs with", () => {
	it("is DevHub's bash, as CLAUDE_CODE_SHELL", () => {
		expect(claudeShellEnvironment(DELIVERED)).toEqual({
			CLAUDE_CODE_SHELL: DELIVERED,
		});
		expect(
			deliveredClaudeShell(NAS, { kind: "installed", path: DELIVERED }),
		).toEqual({ CLAUDE_CODE_SHELL: DELIVERED });
	});

	it("refuses, naming the machine and the reason, when the delivery failed", () => {
		const reason = {
			message:
				"DevHub could not get the bash 5.3.20 it installs on nas (linux-armv7l): 404",
			shown: "DevHub には linux-armv7l のマシンで動く bash がありません。",
		};
		expect(() => deliveredClaudeShell(NAS, { kind: "failed", reason })).toThrow(
			noShellRefusal(NAS, reason),
		);
		const { message, shown } = noShellRefusal(NAS, reason);
		expect(message).toContain("Claude Code on nas runs in DevHub's own bash");
		expect(message).toContain("linux-armv7l");
		expect(message).toContain("404");
		expect(message).toContain("does not fall back");
		expect(shown).toBe(
			"Claude Code を動かす DevHub の bash を nas に用意できないため、エージェントを起動できません。DevHub には linux-armv7l のマシンで動く bash がありません。",
		);
	});
});
