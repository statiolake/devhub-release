/**
 * The extension hosts for real (`realHosts.fixture.ts`). `test/extensionHost/`
 * starts the UI host as Electron does.
 */

import { aNumberedWorkspaceId } from "../../model/ids.testKit.js";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { identify, isRunning, signalProcess } from "../ownedProcess.testKit.js";
import { encodeLinkFrame } from "../../ipc/frames.js";
import { type HostStatus } from "../../ipc/extensionHost.js";
import { LocalRuntime } from "../runtime/local.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import type { HostScript } from "./delivery.js";
import type { ExtensionHosts } from "./hosts.js";
import {
	realHosts,
	type RealHosts,
	REAL_WORKSPACE,
	STARTS_MS,
	TestPage,
} from "./realHosts.fixture.js";
import { aHostedServer } from "../../model/hostedServer.testKit.js";

let fixture: RealHosts;
let script: HostScript;
beforeAll(async () => {
	fixture = await realHosts();
	script = fixture.script;
}, 60_000);
afterAll(() => fixture.dispose());

let hosts: ExtensionHosts | undefined;
afterEach(() => {
	hosts?.dispose();
	hosts = undefined;
	fixture.closePorts();
});

function supervise(
	...given: Parameters<RealHosts["supervise"]>
): ExtensionHosts {
	hosts = fixture.supervise(...given);
	return hosts;
}

function pageOf(supervisor: ExtensionHosts): TestPage {
	const page = new TestPage();
	supervisor.attachPage(REAL_WORKSPACE, page);
	return page;
}

function kinds(status: HostStatus): string[] {
	return status.peers
		.map(
			(peer) =>
				`${peer.peer.kind}${peer.peer.kind === "host" ? `:${peer.peer.roles.join("+")}` : ""}=${peer.answered ? "answered" : peer.error}`,
		)
		.sort();
}

describe.each([
	[
		"this machine",
		() => ({ machine: new LocalRuntime(), toolchain: undefined }),
	],
	[
		"the fake ssh",
		() => ({ machine: fixture.sshRuntime(), toolchain: undefined }),
	],
	[
		"this machine with its toolchain over the fake ssh",
		() => ({ machine: new LocalRuntime(), toolchain: fixture.sshRuntime() }),
	],
] as const)("hosts on %s", (_where, make) => {
	it("start, and carry a message through every pair of the mesh", async () => {
		const made = make();
		const machine = made.machine;
		const toolchain: ToolchainRuntime = made.toolchain ?? machine;
		const supervisor = supervise({ machine, toolchain });
		const page = pageOf(supervisor);
		const roles =
			toolchain === machine ? ["machine+toolchain"] : ["machine", "toolchain"];
		for (const role of roles) {
			await page.toBe("running", role);
		}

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
		const statuses = await supervisor.workspaceStatus(REAL_WORKSPACE);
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
			// Enough for the program to have started and said its line.
			{ helloMs: 4_000, hostProgram: () => Promise.resolve(path) },
		);
		const page = pageOf(supervisor);
		await page.toBe("disconnected");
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
		const page = pageOf(supervisor);
		await page.toBe("running");
		const first = page.peers.get("machine+toolchain")!;
		const { pid } = await first.rpc.request("host/ping", null);
		expect(signalProcess(identify(pid), "SIGKILL")).toBe(true);

		await expect
			.poll(() => page.peers.get("machine+toolchain")!.generation, {
				timeout: STARTS_MS,
			})
			.toBeGreaterThan(first.generation);
		await page.toBe("running");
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
						aHostedServer({
							name: "bare",
							command: ["node", "--version"],
							languages: ["rust"],
						}),
					]),
				programsCovered: (_workspace, targets) => {
					asked.push(targets);
					return Promise.resolve(
						targets.map(() => "信頼されていない作業ツリーの中にあります"),
					);
				},
			},
		);
		const page = pageOf(supervisor);
		await page.toBe("running");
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
			[script.path, "--machine", `--workspace=${aNumberedWorkspaceId(1)}`],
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
		child.stdin.write(
			encodeLinkFrame({ kind: "message", port: 9, message: null }),
		);
		const { code, stderr } = await exited;
		expect(code).toBe(1);
		expect(stderr).toContain(
			"the link broke: a frame named port 9, which this host does not have",
		);
	}, 30_000);
});
