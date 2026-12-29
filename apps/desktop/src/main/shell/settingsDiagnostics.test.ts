/**
 * What "Copy Diagnostics" copies (`diagnosticsText`): which kind of program
 * each is, and nothing that can name the person, who pastes it into issues.
 */

import { expect, it, vi } from "vitest";

vi.mock("../electron.js", async () => import("./pageWindow.testKit.js"));

const { diagnosticsText } = await import("./settingsWindow.js");

it("says each program's kind, and no path, user name or host name", () => {
	const HOME = "/Users/alice";
	const at = (path: string) => ({
		kind: "absolute_path" as const,
		value: `${HOME}/${path}`,
	});
	const text = diagnosticsText({
		runtime: {
			resolved: {
				shell: at("bin/zsh"),
				git: { kind: "command_name", value: "git-alice" },
				op: at("bin/op"),
				tmux: at("bin/tmux"),
			},
			agentPrograms: {},
			loginEnvironment: `Imported from ${HOME}/bin/zsh on alice-laptop.example.com.`,
		},
		diagnostics: {
			runId: "run-1",
			previousExit: "unclean",
		},
	});
	expect(JSON.parse(text)).toEqual({
		runId: "run-1",
		previousExit: "unclean",
		programs: {
			shell: "absolute_path",
			git: "command_name",
			op: "absolute_path",
			tmux: "absolute_path",
		},
	});
	expect(text).not.toMatch(/\/|alice|laptop|example/u);
});
