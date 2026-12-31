/**
 * The kernel's word on who connected is played by `peer` here; the walk itself
 * is checked through a real socket at the end.
 */

import type { AgentId, PageId, PtyId } from "../../model/ids.js";
import {
	anAgentId,
	aPtyId,
	aWorkspaceId,
	aPageId,
} from "../../model/ids.testKit.js";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createServer, Socket, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { PeerAnswer, PeerRoots } from "../secrets/ssh/sshPeer.js";
import { callerDecides } from "./tell/mayRun.js";
import { tellCaller } from "./tell/caller.js";
import {
	settledCaller,
	whoConnected,
	type Connected,
	type ConnectedPorts,
} from "./whoConnected.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type { TellCommand } from "./tell/command.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const AGENT = anAgentId("aaaa1111-0000-4000-8000-000000000000");
const OTHER = anAgentId("bbbb2222-0000-4000-8000-000000000000");

type Ptys = Awaited<ReturnType<ConnectedPorts["ptys"]>>;

const ownedBy = (agentId: AgentId, pid: number): Ptys[number] => ({
	id: aPtyId(`pty-${agentId}`),
	owner: { kind: "agent", agentId },
	pid,
});

const PTYS: Ptys = [
	ownedBy(AGENT, 10),
	ownedBy(OTHER, 20),
	{ id: aPtyId("r1"), owner: { kind: "terminal" }, pid: 30 },
	{ id: aPtyId("r2"), owner: { kind: "terminal" }, pid: 40 },
	{ id: aPtyId("r3"), owner: { kind: "terminal" } },
	{ id: aPtyId("r4"), owner: { kind: "terminal" }, pid: 60 },
	{ id: aPtyId("unshown"), owner: { kind: "terminal" }, pid: 70 },
];

/** The page of each terminal shown. */
const PAGES: ReadonlyMap<PtyId, PageId> = new Map(
	["r1", "r2", "r3", "r4"].map((name) => [aPtyId(name), aPageId(`p-${name}`)]),
);

async function where(
	answer: (roots: PeerRoots) => PeerAnswer,
	ptys: () => Promise<Ptys> = () => Promise.resolve(PTYS),
	ownSsh: ReturnType<ConnectedPorts["ownSsh"]> = [],
): Promise<Connected> {
	return whoConnected(new Socket(), {
		devhub: "/app/devhub",
		ptys,
		ownSsh: () => ownSsh,
		pageOfPty: (id) => PAGES.get(id),
		openedBy: (pageId) => (pageId === "p-r2" ? AGENT : undefined),
		usedByOthers: (pageId) => pageId === "p-r2" || pageId === "p-r4",
		peer: async (_devhub, _socket, roots) => answer(await roots()),
	});
}

const under = (root: number) => (): PeerAnswer => ({
	kind: "within",
	root,
	pid: 99,
	command: "devhub",
});

describe("where the process that connected was started", () => {
	it("is an Agent's in its PTY, and in a terminal it opened", async () => {
		expect(await where(under(10))).toEqual({ kind: "agent", agentId: AGENT });
		expect(await where(under(20))).toEqual({ kind: "agent", agentId: OTHER });
		expect(await where(under(40))).toEqual({
			kind: "agent",
			agentId: AGENT,
			opened: true,
		});
	});

	it("is a terminal that no Agent opened, saying when others have used it, or none of DevHub's PTYs", async () => {
		expect(await where(under(30))).toEqual({ kind: "terminal" });
		expect(await where(under(60))).toEqual({ kind: "terminal", others: true });
		// Of one no page shows, who has used it is not known.
		expect(await where(under(70))).toEqual({ kind: "terminal", others: true });
		expect(
			await where(() => ({ kind: "outside", pid: 99, command: "devhub" })),
		).toEqual({ kind: "elsewhere" });
	});

	it("looks among the PTYs whose program runs, and says when there is none", async () => {
		const asked: PeerRoots[] = [];
		const outside = (roots: PeerRoots): PeerAnswer => {
			asked.push(roots);
			return { kind: "outside", pid: 99, command: "devhub" };
		};
		await where(outside);
		await where(outside, () => Promise.resolve([]));
		expect(asked).toEqual([
			{ kind: "pids", pids: [10, 20, 30, 40, 60, 70] },
			expect.objectContaining({ kind: "none" }),
		]);
	});

	it("is DevHub's own ssh, for the host that one goes to", async () => {
		const running = [
			{ pid: 70, host: "build" },
			{ pid: 80, host: "other" },
		];
		const ptys = () => Promise.resolve([]);
		expect(await where(under(80), ptys, running)).toEqual({
			kind: "own-ssh",
			host: "other",
		});
		// Any other process DevHub started is in none of these.
		expect(
			await where(
				() => ({ kind: "outside", pid: 99, command: "devhub" }),
				ptys,
				running,
			),
		).toEqual({ kind: "elsewhere" });
	});

	it("is unknown, with why, when it could not be read", async () => {
		expect(await where(() => ({ kind: "unknown", reason: "ps" }))).toEqual({
			kind: "unknown",
			reason: "ps",
		});
	});
});

describe("who a caller is taken for", () => {
	const settled = (
		origin: string | undefined,
		connected: Connected,
		label?: string,
	) =>
		settledCaller(
			tellCaller({ origin, machine: THIS_MACHINE }, label),
			connected,
			() => aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
		);
	const inAgent: Connected = { kind: "agent", agentId: AGENT };

	it.each([
		["nothing: the variable dropped", undefined, undefined],
		[
			"no Agent: a terminal",
			"local\tf0000000-0000-4000-8000-000000000001\tnone",
			undefined,
		],
		[
			"another Agent",
			`local\tf0000000-0000-4000-8000-000000000001\t${OTHER}`,
			undefined,
		],
		[
			"a host's terminal",
			"ssh:box\tf0000000-0000-4000-8000-000000000001\tnone",
			undefined,
		],
		["a name of its own", undefined, "script"],
	])(
		"is the Agent whose process it is, though it says it is %s",
		(_said, origin, label) => {
			expect(settled(origin, inAgent, label)).toEqual({
				machine: THIS_MACHINE,
				agentId: AGENT,
				workspaceId: "f0000000-0000-4000-8000-000000000001",
			});
		},
	);

	it("is in the Workspace its own origin names, Scratch too, when it drops that", () => {
		const scratch = aWorkspaceId("cccc3333-0000-4000-8000-000000000000");
		expect(
			settledCaller(
				tellCaller({ origin: undefined, machine: THIS_MACHINE }),
				inAgent,
				() => scratch,
			),
		).toEqual(
			tellCaller({
				origin: `local\t${scratch}\t${AGENT}`,
				machine: THIS_MACHINE,
			}),
		);
	});

	it("is as it says when that is so", () => {
		const claimed = tellCaller({
			origin: `local\tf0000000-0000-4000-8000-000000000001\t${AGENT}`,
			machine: THIS_MACHINE,
		});
		expect(settledCaller(claimed, inAgent, () => undefined)).toEqual(claimed);
	});

	it("is DevHub's own ssh by its process alone: no Agent and not the person, whatever it says", () => {
		for (const origin of [
			undefined,
			"local\tf0000000-0000-4000-8000-000000000001\tnone",
			`local\tf0000000-0000-4000-8000-000000000001\t${OTHER}`,
		])
			expect(settled(origin, { kind: "own-ssh", host: "build" })).toMatchObject(
				{
					machine: "local",
					agentId: undefined,
					workspaceId: undefined,
					ownSsh: "build",
					proof: { kind: "none" },
				},
			);
		for (const connected of [
			inAgent,
			{ kind: "terminal" },
			{ kind: "elsewhere" },
		] as const)
			expect(settled(undefined, connected).ownSsh).toBeUndefined();
	});

	it("is the Agent that opened the terminal, which a refusal can say", () => {
		expect(
			settled("local\tf0000000-0000-4000-8000-000000000001\tnone", {
				...inAgent,
				opened: true,
			}),
		).toMatchObject({ agentId: AGENT, opened: true });
	});

	it("is known to be the person only in a terminal nobody else has used; elsewhere, one that names no Agent is not, with why", () => {
		const terminal = tellCaller({
			origin: "local\tf0000000-0000-4000-8000-000000000001\tnone",
			machine: THIS_MACHINE,
		});
		expect(
			settled("local\tf0000000-0000-4000-8000-000000000001\tnone", {
				kind: "terminal",
			}),
		).toEqual({
			...terminal,
			proof: { kind: "terminal" },
		});
		expect(
			settled("local\tf0000000-0000-4000-8000-000000000001\tnone", {
				kind: "terminal",
				others: true,
			}),
		).toEqual({
			...terminal,
			proof: {
				kind: "none",
				reason: expect.stringContaining("文字を送った") as string,
			},
		});
		for (const origin of [
			undefined,
			"local\tf0000000-0000-4000-8000-000000000001\tnone",
			"ssh:box\tf0000000-0000-4000-8000-000000000001\tnone",
		])
			expect(settled(origin, { kind: "elsewhere" }).proof).toEqual({
				kind: "none",
				reason: expect.stringContaining("ホストやコンテナの中") as string,
			});
		// One that names an Agent is that Agent, never the person.
		expect(
			settled(`local\tf0000000-0000-4000-8000-000000000001\t${OTHER}`, {
				kind: "terminal",
			}).proof,
		).toBeUndefined();
		// A host's Agent comes through DevHub's ssh, which no PTY here started.
		const there = tellCaller({
			origin: `ssh:box\tf0000000-0000-4000-8000-000000000001\t${OTHER}`,
			machine: machineOfHost("box"),
		});
		expect(
			settledCaller(there, { kind: "elsewhere" }, () => undefined),
		).toEqual(there);
	});

	it("is refused, saying what to do, when it names no Agent and could not be checked; an Agent goes on as itself", () => {
		const unknown: Connected = { kind: "unknown", reason: "ps が答えなかった" };
		expect(() =>
			settled("local\tf0000000-0000-4000-8000-000000000001\tnone", unknown),
		).toThrow(
			/何もしていません \(ps が答えなかった\)。もう一度実行してください/u,
		);
		expect(() => settled(undefined, unknown)).toThrow(/何もしていません/u);
		expect(
			settled(`local\tf0000000-0000-4000-8000-000000000001\t${AGENT}`, unknown)
				.agentId,
		).toBe(AGENT);
	});
});

describe("where who asks decides", () => {
	it("is what the grants hold, what is the person's alone and the starts of an Agent", () => {
		for (const verb of [
			"secrets-askpass",
			"agent-access",
			"agent-answer",
			"agent-ask",
			"secrets-approve",
			"secrets-exec",
			"secrets-set",
			"orchestrator-pause",
			"workspace-manage",
			"pane",
			"pane-read",
			"term",
			"term-read",
			"browser-navigate",
			"agent-new",
			"issue-assign",
			"agent-resume",
		])
			expect(callerDecides(fakeOf<TellCommand>("TellCommand", { verb }))).toBe(
				true,
			);
		expect(callerDecides({ verb: "agent-list" })).toBe(false);
	});
});

/**
 * The kernel's word, through a real socket. `devhub __peer` is played by the
 * pid the client itself writes down, since the command is not built here
 * (`cli/peer_linux_test.go` checks it); the walk up the parents is `ps`'s.
 */
describe("the walk from the process that connected", () => {
	const children: ChildProcess[] = [];
	let server: Server | undefined;
	let dir: string | undefined;
	afterEach(() => {
		for (const child of children.splice(0)) child.kill("SIGKILL");
		server?.close();
		if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	});

	it("finds an Agent's PTY above a process with no environment of DevHub's, in a session of its own", async () => {
		dir = makeTempDir("dh-who-");
		const path = join(dir, "s.sock");
		const pidFile = join(dir, "pid");
		const devhub = join(dir, "devhub");
		writeFileSync(devhub, `#!/bin/sh\ncat '${pidFile}'\n`, { mode: 0o700 });
		const client = `
			require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
			require("node:net").connect(${JSON.stringify(path)});
			setTimeout(() => {}, 60000);`;
		const connected = new Promise<Socket>((resolve) => {
			server = createServer(resolve).listen(path);
		});
		// The PTY's program, which starts the client detached: setsid, with
		// nothing in its environment.
		const root = spawn(
			process.execPath,
			[
				"-e",
				`require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(client)}], { detached: true, stdio: "ignore", env: {} });
				setTimeout(() => {}, 60000);`,
			],
			{ stdio: "ignore" },
		);
		children.push(root);
		const socket = await connected;
		const ports = (pid: number): ConnectedPorts => ({
			devhub,
			ptys: () => Promise.resolve([ownedBy(AGENT, pid)]),
			ownSsh: () => [],
			pageOfPty: () => undefined,
			openedBy: () => undefined,
			usedByOthers: () => false,
		});
		expect(await whoConnected(socket, ports(root.pid!))).toEqual({
			kind: "agent",
			agentId: AGENT,
		});
		const other = spawn("sleep", ["60"], { stdio: "ignore" });
		children.push(other);
		expect(await whoConnected(socket, ports(other.pid!))).toEqual({
			kind: "elsewhere",
		});
		socket.destroy();
		const pid = spawnSync("cat", [pidFile]).stdout.toString();
		process.kill(Number(pid), "SIGKILL");
	});
});
