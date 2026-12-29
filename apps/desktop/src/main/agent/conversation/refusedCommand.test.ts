/** What an Agent takes no command for, by what its transcript says of it. */

import { describe, expect, it } from "vitest";
import {
	EMPTY_SESSION,
	entryId,
	type SessionFacts,
	type Transcript,
	type McpServer,
} from "../../../model/conversation.js";
import {
	tool,
	aSlashCommand,
	aSubagentInfo,
} from "../../../model/conversation.testKit.js";
import { TranscriptFold } from "../../../model/transcriptFold.js";
import type { AskedCommand } from "./protocolAdapter.js";
import { refusedCommand } from "./refusedCommand.js";
import { aSend } from "./commands.testKit.js";
import { fakeOf } from "../../../model/fake.testKit.js";

function transcript(
	session: Partial<SessionFacts> = {},
	facts: Partial<Transcript> = {},
): Transcript {
	const fold = new TranscriptFold();
	fold.apply(tool("told", { spawns: aSubagentInfo({ takesMessages: true }) }));
	fold.apply(
		tool("alone", { spawns: aSubagentInfo({ takesMessages: false }) }),
	);
	return {
		...fold.snapshot(),
		session: { ...EMPTY_SESSION, ...session },
		...facts,
	};
}

const task = (id: string, stoppable: true | { readonly reason: string }) => ({
	id,
	kind: "shell" as const,
	title: id,
	call: undefined,
	startedAt: undefined,
	stoppable,
});

const MCP: Partial<SessionFacts> = {
	commands: [aSlashCommand({ trigger: "/", name: "mcp", route: "mcp" })],
};

describe("a command an Agent does not take", () => {
	const offering = transcript(
		{ ...MCP, goals: { by: "cli", pause: false, budget: false } },
		{
			backgroundTasks: [task("b1", true), task("b2", { reason: "もう終わり" })],
			foregroundTasks: [{ id: "w", call: entryId("wait") }],
			mcp: {
				servers: [
					fakeOf<McpServer>("McpServer", {
						name: "db",
						actions: ["reconnect"],
					}),
				],
				pluginErrors: [],
				working: [],
				failure: undefined,
			},
		},
	);
	const taken: readonly AskedCommand[] = [
		{ kind: "instruct", subagent: entryId("told"), text: "" },
		{ kind: "stop-task", task: "b1" },
		{ kind: "background", call: undefined },
		{ kind: "background", call: entryId("wait") },
		{ kind: "mcp", request: { action: "refresh" } },
		{ kind: "mcp", request: { action: "reconnect", server: "db" } },
		{ kind: "goal", request: { action: "clear" } },
		{ kind: "interrupt" },
	];
	const refused: readonly AskedCommand[] = [
		{ kind: "instruct", subagent: entryId("alone"), text: "" },
		{ kind: "stop-task", task: "b2" },
		{ kind: "stop-task", task: "gone" },
		{ kind: "background", call: entryId("other") },
		{ kind: "mcp", request: { action: "disable", server: "db" } },
		{ kind: "mcp", request: { action: "reconnect", server: "nowhere" } },
		{ kind: "goal", request: { action: "pause" } },
	];

	it("is never a message, which only the queue writes", () => {
		const words = aSend("go");
		// @ts-expect-error -- the type is what refuses it.
		const asked: AskedCommand = words as { kind: "send" } & typeof words;
		expect(asked).toBeDefined();
	});

	it("is one its adapter does not offer, and no other", () => {
		for (const command of taken)
			expect(
				refusedCommand(offering, command),
				JSON.stringify(command),
			).toBeUndefined();
		for (const command of refused)
			expect(
				refusedCommand(offering, command),
				JSON.stringify(command),
			).toBeDefined();
	});

	it("says a task's own reason", () => {
		expect(refusedCommand(offering, { kind: "stop-task", task: "b2" })).toBe(
			"もう終わり",
		);
	});

	it("is every one of these, for an Agent that tells of nothing", () => {
		const nothing = transcript();
		for (const command of taken.slice(1, -1))
			expect(
				refusedCommand(nothing, command),
				JSON.stringify(command),
			).toBeDefined();
	});
});
