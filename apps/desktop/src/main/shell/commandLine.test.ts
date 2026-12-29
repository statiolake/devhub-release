/**
 * A line of the command line, read and run (`commandLine.ts`): each through
 * what its key runs, for what the line was opened on. How a line is read is
 * `model/commandLine.test.ts`'s, what it names
 * `model/commandLineEntries.test.ts`'s, a row of an extension that does not
 * run `extensionNotRunning.test.ts`'s.
 */

import { anAgentId, anAgentProfileId } from "../../model/ids.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { describe, expect, it, vi } from "vitest";
import { commandLineEntries } from "../../model/commandLineEntries.js";
import { extensionRowId } from "../../model/commands.js";
import { workspaceId } from "../../model/ids.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import type { PaneAnswer } from "../pane/paneCall.js";
import {
	CommandLine,
	type CommandLineNow,
	type CommandLinePorts,
} from "./commandLine.js";
import { groundOf } from "./chords.testKit.js";
import type { ChordHost } from "./keyboard.js";
import { quietNotices } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

const W = workspaceId("550e8400-e29b-41d4-a716-446655440001");
const AGENT = anAgentId("550e8400-e29b-41d4-a716-4466554400b1");
const REVIEW = "alice/review-relay";

function world() {
	const switchProfile = vi.fn(async () => undefined);
	const runTaskCommand = vi.fn(async () => undefined);
	const paneRun = vi.fn();
	const openLog = vi.fn();
	const keys: Pick<ChordHost, "ground" | "open_log"> = {
		ground: () => groundOf(scratchModel()),
		open_log: openLog,
	};
	const answer: PaneAnswer = { message: "", data: null, output: false };
	const line = new CommandLine(
		fakeOf<CommandLinePorts>("CommandLinePorts", {
			notices: quietNotices(),
			keys: () => keys as ChordHost,
			closeQuestions: { switchProfile },
			extensionCommands: { runTaskCommand },
			extensions: { pointToSettings: () => false, forget: () => false },
			panes: { run: paneRun, service: () => ({ run: async () => answer }) },
		}),
	);
	const now: CommandLineNow = {
		entries: commandLineEntries({
			bindings: [],
			available: () => true,
			profiles: [{ id: anAgentProfileId("codex"), label: "Codex" }],
			task: {
				id: taskId(7),
				offers: [{ repository: REVIEW, entry: { id: "open", title: "開く" } }],
			},
			extensions: [{ repository: REVIEW, title: "Review", palette: [] }],
		}),
		workspaceId: W,
		taskId: taskId(7),
		agentId: AGENT,
	};
	const run = (text: string) => line.run(now, text);
	return { run, switchProfile, runTaskCommand, paneRun, openLog };
}

describe("a line of the command line", () => {
	it("naming nothing DevHub has is refused with why", async () => {
		const { run } = world();
		expect(await run("no_such_command")).toMatchObject({ kind: "refused" });
	});

	it("naming a command of DevHub's does what its key does", async () => {
		const { run, openLog } = world();
		expect(await run("open_log")).toBeUndefined();
		expect(openLog).toHaveBeenCalledOnce();
	});

	it("naming one that has nothing to act on by now is refused with its title", async () => {
		// Offered when the line opened; Scratch, in view now, has no Agent.
		const { run } = world();
		expect(await run("restart_agent")).toMatchObject({
			kind: "refused",
			reason: expect.stringContaining("今は何もできません"),
		});
	});

	it("asking what a command does is answered with it, and runs nothing", async () => {
		const { run, paneRun } = world();
		expect(await run("pane --help")).toMatchObject({
			kind: "help",
			command: ":pane --help",
		});
		expect(paneRun).not.toHaveBeenCalled();
	});

	it("on the panes is run as typed, by the panes' own way of saying what came of it", async () => {
		const { run, paneRun } = world();
		expect(await run("pane list")).toBeUndefined();
		expect(paneRun).toHaveBeenCalledOnce();
	});

	it("naming a profile switches the Agent the line was opened on", async () => {
		const { run, switchProfile } = world();
		expect(await run("agent_profile:codex")).toBeUndefined();
		expect(switchProfile).toHaveBeenCalledExactlyOnceWith(AGENT, "codex");
	});

	it("naming a task's entry runs it on the task the line was opened on", async () => {
		const { run, runTaskCommand } = world();
		expect(
			await run(extensionRowId(REVIEW, { kind: "task", id: "open" })),
		).toBeUndefined();
		expect(runTaskCommand).toHaveBeenCalledExactlyOnceWith(7, REVIEW, "open");
	});

	it("forgetting an approval that is not kept says so", async () => {
		const { run } = world();
		expect(await run(extensionRowId(REVIEW, { kind: "forget" }))).toMatchObject(
			{
				kind: "refused",
				reason: `${REVIEW} の承認は記録されていません`,
			},
		);
	});
});
