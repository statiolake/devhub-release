/**
 * The extension hosts for real: the bundle (`build-extension-host.mjs`) run
 * by each place's `nodeProgram` through its `spawnStream`, on this machine
 * (`LocalRuntime`) and over the fake ssh (`SshRuntime`, its Node delivered
 * from a tarball and the host program written by digest, `delivery.ts`).
 *
 * The UI host is the same program's core (`ExtensionHost`, `--ui`) in this
 * process: a utility process needs Electron, and `test/extensionHost/`
 * starts it there. Every pair of the mesh carries a message here: the page
 * asks each of its ends, and main asks each host and the UI host for
 * `host/status`, in which each asks every other peer it holds.
 */

import { THIS_MACHINE } from "../../model/machineId.js";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { identify, isRunning, signalProcess } from "../ownedProcess.testKit.js";
import { ExtensionHost } from "../../extensionHost/host.js";
import { encodeLinkFrame } from "../../ipc/frames.js";
import {
	channelOfPort,
	RpcPeer,
	type ExtensionHostEndWire,
	type ExtensionHostStateWire,
	type HostIdentity,
	type HostStatus,
} from "../../ipc/extensionHost.js";
import { LocalRuntime } from "../runtime/local.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import type { SshRuntime } from "../runtime/ssh.js";
import { deliverHostScript, type HostScript } from "./delivery.js";
import {
	ExtensionHosts,
	type ExtensionHostsPorts,
	type MeshChannel,
	type PageEnds,
	type UiHostProcess,
	type WorkspacePlaces,
} from "./hosts.js";
import { realHosts, type RealHosts } from "./realHosts.fixture.js";
import { bothRead } from "../../model/refusal.js";

let fixture: RealHosts;
let script: HostScript;
beforeAll(async () => {
	fixture = await realHosts();
	script = fixture.script;
}, 60_000);
afterAll(() => fixture.dispose());

const sshRuntime = (): SshRuntime => fixture.sshRuntime();
const channel = (): MeshChannel => fixture.channel();

/** The UI host's core in this process, its ports Node's. */
function inProcessUiHost(): UiHostProcess {
	const host = new ExtensionHost({
		roles: ["ui"],
		pid: process.pid,
		node: process.version,
		digest: script.sha256,
		now: () => performance.now(),
		stderr: () => undefined,
	});
	return {
		connect: (message, port) => host.connect(message.peer, channelOfPort(port)),
		onExit: () => undefined,
		kill: () => host.closeAll(),
		lastStderr: () => "",
	};
}

const PAGE_IDENTITY: HostIdentity = {
	roles: [],
	pid: 0,
	node: "the page",
	digest: "",
};

/** The Editor page: an `RpcPeer` on each end it is handed, answering `host/ping`. */
class TestPage implements PageEnds {
	readonly peers = new Map<string, { generation: number; rpc: RpcPeer }>();
	readonly states: ExtensionHostStateWire[] = [];
	readonly anomalies: string[] = [];

	deliver(end: ExtensionHostEndWire, port: MeshChannel["port1"]): void {
		const key = end.peer.kind === "ui" ? "ui" : end.peer.roles.join("+");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: key,
			anomaly: (text) => this.anomalies.push(text),
		});
		rpc.handle("host/ping", () => PAGE_IDENTITY);
		this.peers.get(key)?.rpc.close();
		this.peers.set(key, { generation: end.generation, rpc });
	}
	state(state: ExtensionHostStateWire): void {
		this.states.push(state);
	}
	stateOf(roles: string): ExtensionHostStateWire["state"] | undefined {
		return this.states.filter((s) => s.roles.join("+") === roles).at(-1)?.state;
	}
	peer(key: string): RpcPeer {
		const found = this.peers.get(key);
		if (found === undefined) throw new Error(`the page has no end to ${key}`);
		return found.rpc;
	}
}

let hosts: ExtensionHosts | undefined;
afterEach(() => {
	hosts?.dispose();
	hosts = undefined;
	fixture.closePorts();
});

function supervise(
	places: Omit<WorkspacePlaces, "info">,
	servers: Pick<ExtensionHostsPorts, "languageServers" | "programsCovered"> = {
		languageServers: () => Promise.resolve([]),
		programsCovered: (_workspace, targets) =>
			Promise.resolve(targets.map(() => undefined)),
	},
	deadline: Pick<ExtensionHostsPorts, "helloMs"> &
		Partial<Pick<ExtensionHostsPorts, "hostProgram">> = {},
): ExtensionHosts {
	const local = places.machine.id === THIS_MACHINE ? places.machine : undefined;
	hosts = new ExtensionHosts({
		channel,
		launchUiHost: inProcessUiHost,
		hostDigest: () => Promise.resolve(script.sha256),
		extensions: {
			config: () => ({ extensions: [] }),
			deliver: () => Promise.reject(new Error("no extension here")),
			runUi: () => Promise.reject(new Error("no extension here")),
			service: () => Promise.resolve(null),
			files: () => Promise.resolve([]),
			uiHostGone: () => undefined,
		},
		agents: () => "",
		places: () =>
			Promise.resolve({
				info: {
					id: "w1",
					label: "w1",
					folder: "/work",
					machine: { kind: "local" },
				},
				...places,
			}),
		hostProgram: (place: ToolchainRuntime) =>
			place.id === local?.id
				? Promise.resolve(script.path)
				: deliverHostScript(place, script, ".devhub-server/extension-host"),
		uiNode: () =>
			Promise.resolve({
				kind: "unavailable",
				reason: bothRead("not in this test"),
			}),
		devhubVersion: "1.0.0",
		...servers,
		...deadline,
		now: () => Date.now(),
		log: () => undefined,
		failed: () => undefined,
		settingsUnread: () => undefined,
		whyUntrusted: () => Promise.resolve(undefined),
		waitsForTrust: () => undefined,
		serverProblems: () => undefined,
	});
	hosts.start();
	return hosts;
}

function kinds(status: HostStatus): string[] {
	return status.peers
		.map(
			(peer) =>
				`${peer.peer.kind}${peer.peer.kind === "host" ? `:${peer.peer.roles.join("+")}` : ""}=${peer.answered ? "answered" : peer.error}`,
		)
		.sort();
}

const STARTS_MS = 30_000;

describe.each([
	[
		"this machine",
		() => ({ machine: new LocalRuntime(), toolchain: undefined }),
	],
	["the fake ssh", () => ({ machine: sshRuntime(), toolchain: undefined })],
	[
		"this machine with its toolchain over the fake ssh",
		() => ({ machine: new LocalRuntime(), toolchain: sshRuntime() }),
	],
] as const)("hosts on %s", (_where, make) => {
	it("start, and carry a message through every pair of the mesh", async () => {
		const made = make();
		const machine = made.machine;
		const toolchain: ToolchainRuntime = made.toolchain ?? machine;
		const supervisor = supervise({ machine, toolchain });
		const page = new TestPage();
		supervisor.attachPage("w1", page);
		const roles =
			toolchain === machine ? ["machine+toolchain"] : ["machine", "toolchain"];
		for (const role of roles) {
			await expect
				.poll(() => page.stateOf(role), { timeout: STARTS_MS })
				.toBe("running");
		}

		// The page and each of its ends.
		await expect(
			page.peer("ui").request("host/ping", null),
		).resolves.toMatchObject({
			roles: ["ui"],
		});
		for (const role of roles) {
			await expect(
				page.peer(role).request("host/ping", null),
			).resolves.toMatchObject({ roles: role.split("+") });
		}

		// Main and each host; each host and the page, and the UI host.
		const statuses = await supervisor.workspaceStatus("w1");
		expect(statuses.map((status) => status.identity.roles.join("+"))).toEqual(
			roles,
		);
		for (const status of statuses) {
			expect(kinds(status)).toEqual(["page=answered", "ui=answered"]);
		}

		// Main and the UI host; the UI host and the page, and each host.
		expect(kinds(await supervisor.uiStatus())).toEqual(
			["page=answered", ...roles.map((role) => `host:${role}=answered`)].sort(),
		);
		expect(page.anomalies).toEqual([]);
	}, 60_000);

	it("end a program that never says hello, with what it said on stderr", async () => {
		const { machine } = make();
		const silent = `console.error("waiting for a lock"); setInterval(() => {}, 1000);\n`;
		const path = join(fixture.remoteHome, "silent.js");
		await writeFile(path, silent);
		const supervisor = supervise(
			{ machine, toolchain: machine },
			undefined,
			// Enough for the program to have started and said its line.
			{ helloMs: 4_000, hostProgram: () => Promise.resolve(path) },
		);
		const page = new TestPage();
		supervisor.attachPage("w1", page);
		await expect
			.poll(() => page.stateOf("machine+toolchain"), { timeout: STARTS_MS })
			.toBe("disconnected");
		expect(page.states.at(-1)?.message).toContain(
			"ホストが起動から 4 秒たっても応答しないため、停止しました: ",
		);
		expect(page.states.at(-1)?.message).toContain("waiting for a lock");
	}, 60_000);

	it("restart a host that dies, handing the page a new end, and end it with the Workspace", async () => {
		const made = make();
		const supervisor = supervise({
			machine: made.machine,
			toolchain: made.machine,
		});
		const page = new TestPage();
		supervisor.attachPage("w1", page);
		await expect
			.poll(() => page.stateOf("machine+toolchain"), { timeout: STARTS_MS })
			.toBe("running");
		const first = page.peers.get("machine+toolchain")!;
		const { pid } = await first.rpc.request("host/ping", null);
		expect(signalProcess(identify(pid), "SIGKILL")).toBe(true);

		await expect
			.poll(() => page.peers.get("machine+toolchain")!.generation, {
				timeout: STARTS_MS,
			})
			.toBeGreaterThan(first.generation);
		await expect
			.poll(() => page.stateOf("machine+toolchain"), { timeout: STARTS_MS })
			.toBe("running");
		const second = await page
			.peer("machine+toolchain")
			.request("host/ping", null);
		expect(second.pid).not.toBe(pid);
		const secondHost = identify(second.pid);

		// EOF on its stdin when the Workspace closes: it ends.
		supervisor.sync([], new Set());
		await expect
			.poll(() => isRunning(secondHost), { timeout: STARTS_MS })
			.toBe(false);
	}, 90_000);
});

describe("a server's program, on this machine", () => {
	it("is asked of main just before its spawn, as the path found on PATH, and not run when refused", async () => {
		const asked: (readonly string[])[] = [];
		const supervisor = supervise(
			{ machine: new LocalRuntime(), toolchain: new LocalRuntime() },
			{
				languageServers: () =>
					Promise.resolve([
						{
							name: "bare",
							source: { kind: "settings" },
							command: ["node", "--version"],
							languages: ["rust"],
							rootMarkers: [],
							rootRequired: false,
							disable: [],
							settings: {},
							initOptions: {},
						},
					]),
				programsCovered: (_workspace, targets) => {
					asked.push(targets);
					return Promise.resolve(
						targets.map(() => "信頼されていない作業ツリーの中にあります"),
					);
				},
			},
		);
		const page = new TestPage();
		supervisor.attachPage("w1", page);
		await expect
			.poll(() => page.stateOf("machine+toolchain"), { timeout: STARTS_MS })
			.toBe("running");
		const host = page.peer("machine+toolchain");
		host.notify("doc/open", {
			doc: 1,
			file: { on: "machine", path: "/work/src/main.rs" },
			language: "rust",
			version: 1,
			text: "x\n",
			eol: "\n",
		});
		await expect
			.poll(
				async () =>
					(await host.request("lsp/info", null)).instances[0]?.message,
				{ timeout: STARTS_MS },
			)
			.toMatch(
				/^bare を起動しません: プログラム "\/[^"]*\/node": 信頼されていない作業ツリーの中にあります \(:lsp restart で起動し直すと、もう一度確かめます\)$/u,
			);
		expect(asked).toHaveLength(1);
		expect(asked[0]?.[0]).toMatch(/^\/.*\/node$/u);
	}, 60_000);
});

describe("the host program on its own", () => {
	/** The bundle as a link host, its stdio piped to this test. */
	function linkHost() {
		const child = spawn(
			process.execPath,
			[script.path, "--machine", "--workspace=w1"],
			{
				env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
				stdio: ["pipe", "pipe", "pipe"],
			},
		);
		let stderr = "";
		child.stderr.on("data", (chunk: Buffer) => (stderr += String(chunk)));
		child.stdout.resume();
		const exited = new Promise<{ code: number | null; stderr: string }>(
			(resolve) => child.once("close", (code) => resolve({ code, stderr })),
		);
		return { child, exited };
	}

	it("ends, with 0, at EOF on its stdin: DevHub let go, or its link dropped", async () => {
		const { child, exited } = linkHost();
		child.stdin.end();
		await expect(exited).resolves.toMatchObject({ code: 0 });
	}, 30_000);

	it("ends, with 1 and why, on a frame for a port it does not have", async () => {
		const { child, exited } = linkHost();
		child.stdin.write(encodeLinkFrame({ port: 9, message: null }));
		const { code, stderr } = await exited;
		expect(code).toBe(1);
		expect(stderr).toContain(
			"the link broke: a frame named port 9, which this host does not have",
		);
	}, 30_000);
});
