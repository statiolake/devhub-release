import { anAgentId } from "../../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { tellCaller } from "../caller.js";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import { paneCaller } from "./pane.js";
import { onlyReads } from "../../../../model/verbCards.js";
import { setup, viaSocket, desktop } from "../service.testKit.js";
import { THIS_MACHINE } from "../../../../model/machineId.js";

describe("pane and term", () => {
	const fromAgent = parsePaneOrigin(
		"local\tf0000000-0000-4000-8000-000000000001\taaaa1111-0000-4000-8000-000000000000",
	);

	const fromTerminal = parsePaneOrigin(
		"local\tf0000000-0000-4000-8000-000000000001\tnone",
	);

	it("forward the words to the pane service, as the caller asked them", async () => {
		const { ports, service } = setup();
		const answer = await service.run(
			{ verb: "pane", words: ["split", "right"], tty: "/dev/pts/4" },
			fromAgent,
		);
		expect(answer).toEqual({
			message: "pane ran",
			data: { name: "pane" },
			output: false,
		});
		await service.run(
			{ verb: "term-read", words: ["capture", "self"], tty: "/dev/pts/4" },
			fromTerminal,
		);
		expect(ports.paneRuns).toEqual([
			{
				name: "pane",
				words: ["split", "right"],
				caller: {
					actor: {
						kind: "agent",
						agentId: "aaaa1111-0000-4000-8000-000000000000",
					},
					machine: THIS_MACHINE,
					workspaceId: "f0000000-0000-4000-8000-000000000001",
					selfTty: "/dev/pts/4",
					startRecord: expect.any(Function) as unknown,
				},
			},
			{
				name: "term",
				words: ["capture", "self"],
				caller: {
					actor: { kind: "person" },
					machine: THIS_MACHINE,
					workspaceId: "f0000000-0000-4000-8000-000000000001",
					selfTty: "/dev/pts/4",
					startRecord: expect.any(Function) as unknown,
				},
			},
		]);
	});

	it("record an Agent started in a pane as `agent new` does: its starter's, the person's their own, and none from the Orchestrator's side", async () => {
		const { ports, service } = setup();
		const record = async (caller: typeof fromAgent) => {
			await service.run(
				{ verb: "pane", words: ["split", "right", "--kind", "agent"] },
				caller,
			);
			return ports.paneRuns.at(-1)!.caller.startRecord!;
		};
		expect((await record(fromAgent))("started")).toEqual({
			parent: "aaaa1111-0000-4000-8000-000000000000",
		});
		expect((await record(fromTerminal))("started")).toEqual({});
		const asked = await record(fromAgent);
		await ports.manageAgent(anAgentId("aaaa1111-0000-4000-8000-000000000000"));
		expect(() => asked("started")).toThrow(
			/devhub --tell agent new --managed --task <t> … で始めてください/u,
		);
	});

	it("tell a program DevHub did not start by its label, and give it no pane of DevHub's", () => {
		expect(
			paneCaller(
				tellCaller(
					{ origin: undefined, machine: THIS_MACHINE },
					"claude-desktop",
				),
				{
					tty: "/dev/pts/9",
					stdin: "text",
				},
			),
		).toEqual({
			actor: { kind: "external", label: "claude-desktop" },
			machine: THIS_MACHINE,
			stdin: "text",
		});
		// DevHub's own window acting: the person.
		expect(paneCaller(undefined, {})).toEqual({ actor: { kind: "person" } });
	});

	it("are read, not refused, while DevHub quits: the lines that only read", () => {
		expect(onlyReads("pane-read")).toBe(true);
		expect(onlyReads("term-read")).toBe(true);
		expect(onlyReads("term")).toBe(false);
	});
});

describe("callers DevHub did not start", () => {
	it("ask pane and term as themselves, guarded like an Agent", async () => {
		const { ports, service } = setup();
		await viaSocket(
			service,
			["pane", "list", "--workspace", "f0000000-0000-4000-8000-000000000001"],
			desktop,
		);
		expect(ports.paneRuns.map((run) => run.caller.actor)).toEqual([
			{ kind: "external", label: "claude-desktop" },
		]);
	});
});
