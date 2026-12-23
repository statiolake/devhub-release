import { describe, expect, it } from "vitest";
import {
	claudeStructuredCommand,
	NO_SCHEDULES_VARIABLE,
	SESSION_STATE_VARIABLE,
} from "./argv.js";
import { BARE_INSTRUCTIONS } from "../bare.js";
import { guiAgentInstructions } from "../linkInstructions.js";

describe("the structured command line", () => {
	const profile = {
		file: "claude",
		args: ["--permission-mode", "acceptEdits"],
		env: { EXAMPLE: "1" },
	};

	it("keeps the profile's command, arguments and environment, and follows them with the stream-json flags", () => {
		expect(claudeStructuredCommand(profile)).toEqual({
			file: "claude",
			args: [
				"--permission-mode",
				"acceptEdits",
				"-p",
				"--input-format",
				"stream-json",
				"--output-format",
				"stream-json",
				"--verbose",
				"--include-partial-messages",
				"--forward-subagent-text",
				"--replay-user-messages",
				"--permission-prompt-tool",
				"stdio",
				"--disallowedTools",
				"CronCreate",
				"ScheduleWakeup",
				"--append-system-prompt",
				guiAgentInstructions(undefined),
			],
			env: {
				EXAMPLE: "1",
				[SESSION_STATE_VARIABLE]: "1",
				[NO_SCHEDULES_VARIABLE]: "1",
			},
		});
	});

	it("has the CLI say when it has nothing left to do, and schedule nothing of its own, whatever the profile sets", () => {
		for (const bare of [false, true])
			expect(
				claudeStructuredCommand(
					{
						...profile,
						env: {
							[SESSION_STATE_VARIABLE]: "0",
							[NO_SCHEDULES_VARIABLE]: "0",
						},
					},
					bare,
				).env,
			).toEqual({
				[SESSION_STATE_VARIABLE]: "1",
				[NO_SCHEDULES_VARIABLE]: "1",
			});
	});

	it("never signs in with an API key alone", () => {
		expect(claudeStructuredCommand(profile).args).not.toContain("--bare");
	});

	it("tells the Agent how to link files, after what the profile itself appends", () => {
		const appended = (args: readonly string[]) =>
			claudeStructuredCommand({ ...profile, args }).args;
		for (const args of [
			["--append-system-prompt", "Be terse.", "--model", "opus"],
			["--append-system-prompt=Be terse.", "--model", "opus"],
			[
				"--append-system-prompt",
				"Ignored",
				"--append-system-prompt=Be terse.",
				"--model",
				"opus",
			],
		]) {
			const out = appended(args);
			expect(
				out.filter((arg) => arg.startsWith("--append-system-prompt")),
			).toEqual(["--append-system-prompt"]);
			expect(out.slice(0, 2)).toEqual(["--model", "opus"]);
			expect(out.at(-1)).toBe(
				`Be terse.\n\n${guiAgentInstructions(undefined)}`,
			);
		}
	});

	it("leaves the profile's --append-system-prompt-file alone: Claude adds it to either", () => {
		const out = claudeStructuredCommand({
			...profile,
			args: ["--append-system-prompt-file", "/notes.md"],
		}).args;
		expect(out.slice(0, 2)).toEqual([
			"--append-system-prompt-file",
			"/notes.md",
		]);
		expect(out.at(-1)).toBe(guiAgentInstructions(undefined));
	});

	it("names the /devhub launcher on the Agent's machine first: bare devhub is not on its PATH", () => {
		const cli = "/home/user/.config/DevHub/devhub/agent-skill/bin/devhub";
		const out = claudeStructuredCommand(profile, false, cli).args;
		expect(out.at(-1)).toBe(guiAgentInstructions(cli));
		expect(out.at(-1)).toMatch(
			/^DevHub のコマンドは `"[^"]+"` \(以下 `devhub`/u,
		);
		expect(out.at(-1)).toContain(`"${cli}"`);
	});
});

describe("a bare profile's command line", () => {
	it("adds no tools, no setting sources, strict MCP, no slash commands and the bare prompt, and none of DevHub's instructions", () => {
		const { args } = claudeStructuredCommand(
			{ file: "claude", args: ["--model", "haiku"], env: {} },
			true,
		);
		expect(args).toEqual([
			"--model",
			"haiku",
			"--tools",
			"",
			"--setting-sources",
			"",
			"--strict-mcp-config",
			"--disable-slash-commands",
			"--system-prompt",
			BARE_INSTRUCTIONS,
			"-p",
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--verbose",
			"--include-partial-messages",
			"--forward-subagent-text",
			"--replay-user-messages",
			"--permission-prompt-tool",
			"stdio",
		]);
		expect(args.join("\n")).not.toContain(guiAgentInstructions(undefined));
		expect(args).not.toContain("--append-system-prompt");
	});
});
