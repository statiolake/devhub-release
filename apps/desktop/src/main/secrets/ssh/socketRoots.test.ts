import type { PtyOwner } from "../../pty/ptyServer.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import { expect, it } from "vitest";
import { socketRoots } from "./socketRoots.js";

const DEVHUB = { kind: "devhub", host: "build" } as const;
const AGENT = { kind: "agent", agentId: anAgentId("a1") } as const;
const agentPty = (agent: string): PtyOwner => ({
	kind: "agent",
	agentId: anAgentId(agent),
});
const none = (reason: string) => ({
	kind: "none",
	reason: expect.stringContaining(reason) as string,
});

it.each([
	[
		"DevHub's own: every ssh it runs to that host, and to no other",
		DEVHUB,
		{
			ssh: [
				{ pid: 10, host: "build" },
				{ pid: 11, host: "other" },
				{ pid: 12, host: "build" },
			],
		},
		{ kind: "pids", pids: [10, 12] },
	],
	[
		"DevHub's own with none running to it",
		DEVHUB,
		{
			ssh: [{ pid: 11, host: "other" }],
			ptys: [{ owner: agentPty("a1"), pid: 20 }],
		},
		none("ssh が動いていない"),
	],
	[
		"an Agent's: its own PTY's program",
		AGENT,
		{
			ptys: [
				{ owner: agentPty("a2"), pid: 21 },
				{ owner: agentPty("a1"), pid: 20 },
			],
		},
		{ kind: "pids", pids: [20] },
	],
	[
		"an Agent's with no PTY",
		AGENT,
		{
			ssh: [{ pid: 10, host: "build" }],
			ptys: [{ owner: agentPty("a2"), pid: 21 }],
		},
		none("PTY が動いていない"),
	],
	[
		"an Agent's whose program has ended",
		AGENT,
		{
			ptys: [{ owner: agentPty("a1"), exited: { code: 0, signal: null } }],
		},
		none("終わっている"),
	],
	[
		"an Agent's whose program's pid is not known",
		AGENT,
		{ ptys: [{ owner: agentPty("a1") }] },
		none("終わっている"),
	],
])("%s", (_case, owner, running, roots) => {
	expect(socketRoots(owner, running)).toEqual(roots);
});
