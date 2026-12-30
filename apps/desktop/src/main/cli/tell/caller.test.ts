import { describe, expect, it } from "vitest";
import { parseControlRequest } from "../protocol.js";
import { parseTellArguments } from "./command.js";
import { tellFromWords } from "./request.js";
import { callerKey, tellCaller } from "./caller.js";
import { parsePaneOrigin } from "../../../model/paneOrigin.js";
import {
	coordinator,
	setup,
	viaSocket,
	outside,
	desktop,
} from "./service.testKit.js";
import { THIS_MACHINE, machineOfHost } from "../../../model/machineId.js";

describe("who asks", () => {
	it("reads the caller out of DEVHUB_ORIGIN", () => {
		// Scratch is a Workspace with an id, as any other.
		expect(coordinator).toEqual({
			machine: THIS_MACHINE,
			workspaceId: "f0000000-0000-4000-8000-00000000005c",
			agentId: "bbbb2222-0000-4000-8000-000000000000",
		});
		expect(
			parsePaneOrigin("ssh:box\tf0000000-0000-4000-8000-000000000001\tnone"),
		).toEqual({
			machine: "ssh:box",
			workspaceId: "f0000000-0000-4000-8000-000000000001",
			agentId: undefined,
		});
		expect(parsePaneOrigin(undefined)).toBeUndefined();
		expect(parsePaneOrigin("garbage")).toBeUndefined();
	});

	it("knows a caller by its machine alone when no pane says more", () => {
		expect(
			tellCaller({ origin: undefined, machine: machineOfHost("box") }),
		).toEqual({
			machine: machineOfHost("box"),
			workspaceId: undefined,
			agentId: undefined,
			paneless: true,
		});
		// Where it runs is where it came from, whatever the pane is called.
		expect(
			tellCaller({
				origin: "ssh:box\tf0000000-0000-4000-8000-000000000001\tnone",
				machine: machineOfHost("other"),
			}).machine,
		).toBe("ssh:other");
		expect(tellCaller({ origin: undefined, machine: THIS_MACHINE })).toEqual({
			machine: THIS_MACHINE,
			workspaceId: undefined,
			agentId: undefined,
			paneless: true,
		});
	});
});

describe("callers DevHub did not start", () => {
	it("are one reader per --as label, all unlabelled ones being 'external'", async () => {
		expect(callerKey(outside)).toBe("outside:external");
		expect(
			callerKey(
				tellCaller({ origin: undefined, machine: machineOfHost("box") }),
			),
		).toBe("outside:external");
		expect(callerKey(desktop)).toBe("outside:claude-desktop");
		expect(
			callerKey(
				tellCaller(
					{ origin: undefined, machine: machineOfHost("box") },
					"claude-desktop",
				),
			),
		).toBe("outside:claude-desktop");
		const { service } = setup();
		// What one has read is not what the other has.
		const first = await viaSocket(service, ["agent", "wait", "--any"], desktop);
		expect(first.data).toMatchObject({ reached: true });
		await viaSocket(service, ["agent", "requests", "aaaa"], desktop);
		const again = await viaSocket(
			service,
			["agent", "wait", "--any", "--timeout", "2"],
			desktop,
		);
		expect(again.data).toMatchObject({ reached: false });
		const other = await viaSocket(
			service,
			["agent", "wait", "--any", "--timeout", "2"],
			outside,
		);
		expect(other.data).toMatchObject({ reached: true });
	});

	it("take --as only outside DevHub, and a label that is a name", () => {
		expect(() =>
			tellCaller(
				{
					origin:
						"local\tf0000000-0000-4000-8000-000000000001\taaaa1111-0000-4000-8000-000000000000",
					machine: THIS_MACHINE,
				},
				"me",
			),
		).toThrow(/--as は DevHub が起動していない呼び出し元のためのものです/u);
		expect(
			parseTellArguments(["--as", "claude-desktop", "--json", "agent", "list"]),
		).toEqual({
			kind: "tell",
			command: { verb: "agent-list" },
			json: true,
			as: "claude-desktop",
		});
		expect(
			parseTellArguments(["--as", "has space", "agent", "list"]).kind,
		).toBe("invalid");
		// And across the socket: the words go as typed, and the app reads them.
		const request = parseControlRequest(
			JSON.stringify({
				kind: "tell",
				argv: ["--as", "claude-desktop", "agent", "list"],
				cwd: "/",
				home: "/h",
			}),
		);
		if (request.kind !== "tell") throw new Error("not a tell");
		expect(
			tellFromWords(request.argv, request.cwd, request.home, undefined),
		).toMatchObject({ kind: "tell", as: "claude-desktop" });
		expect(
			tellFromWords(["--as", "a b", "agent", "list"], "/", "/h", undefined),
		).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/--as には名前を渡してください/u),
		});
	});
});
