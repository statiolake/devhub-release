/**
 * The supervisor (`hosts.ts`) against places and a UI host that are fakes:
 * which hosts start where and with what, the page's ends, and the
 * lifecycle — a death restarted under the rule and then down, a drop left
 * disconnected until a wake or the next request, a page that goes or starts
 * again, a UI host started again with every host. The hosts themselves, on
 * this machine and over the fake ssh, are `hosts.real.test.ts`'s.
 */

import { Buffer } from "node:buffer";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import type {
	ExtensionHostEndWire,
	ExtensionHostStateWire,
	HostConfiguration,
	UiHostConnect,
} from "../../ipc/extensionHost.js";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import { parseManifest } from "../../ipc/extensionManifest.js";
import type {
	ByteStream,
	NodeProgram,
	StreamEnd,
	StreamRequest,
	ToolchainRuntime,
} from "../runtime/runtime.js";
import { electronShaped } from "../runtime/testPorts.js";
import { IDENTITY_PATH_MAP, pathMapFromMounts } from "../runtime/pathMap.js";
import { portFailure } from "../terminal/ports.js";
import {
	ExtensionHosts,
	type MeshChannel,
	type MeshPort,
	type PageEnds,
	type UiHostProcess,
	type HostsExtensions,
	type ExtensionHostsPorts,
	type WorkspacePlaces,
} from "./hosts.js";
import { MAX_RESTARTS } from "../../extensionHost/restarts.js";
import type { SettingsTree } from "../../model/workspaceSettings.js";
import {
	channelOfPort,
	HOST_LINK_PORTS,
	RpcPeer,
	type LspServerConfigWire,
} from "../../ipc/extensionHost.js";

const opened: MessagePort[] = [];
afterEach(() => {
	for (const port of opened.splice(0)) port.close();
});

function channel(): MeshChannel {
	const { port1, port2 } = new MessageChannel();
	opened.push(port1, port2);
	return { port1: electronShaped(port1), port2: electronShaped(port2) };
}

interface Spawned {
	readonly request: StreamRequest;
	/** The host exits with `end`. */
	exit(end: Partial<StreamEnd>): void;
	/** Its transport refuses: `ended` rejects. */
	drop(reason: string): void;
	readonly cancelled: () => boolean;
}

class FakePlace {
	readonly spawned: Spawned[] = [];
	node: NodeProgram = {
		kind: "resolved",
		path: "/opt/node",
		environment: { ELECTRON_RUN_AS_NODE: "1" },
	};

	constructor(
		readonly id: string,
		readonly where: string,
	) {}

	get runtime(): ToolchainRuntime {
		return {
			id: this.id,
			where: this.where,
			nodeProgram: () => Promise.resolve(this.node),
			environment: () => Promise.resolve({ PATH: "/usr/bin" }),
			spawnStream: (request: StreamRequest) => this.#spawn(request),
		} as unknown as ToolchainRuntime;
	}

	#spawn(request: StreamRequest): ByteStream {
		let resolve: (end: StreamEnd) => void = () => undefined;
		let reject: (failure: Error) => void = () => undefined;
		const ended = new Promise<StreamEnd>((ok, fail) => {
			resolve = ok;
			reject = fail;
		});
		let cancelled = false;
		const closeLink = (): void => {
			for (const port of request.link?.values() ?? []) port.close();
		};
		request.cancel.onCancelled(() => {
			cancelled = true;
			closeLink();
			resolve({ code: null, signal: "SIGTERM", stderr: Buffer.alloc(0) });
		});
		this.spawned.push({
			request,
			exit: (end) => {
				closeLink();
				resolve({
					code: end.code ?? 1,
					signal: end.signal ?? null,
					stderr: end.stderr ?? Buffer.alloc(0),
				});
			},
			drop: (reason) => {
				closeLink();
				reject(portFailure("unavailable", { detail: reason }));
			},
			cancelled: () => cancelled,
		});
		return {
			stdout: (async function* () {})(),
			ended,
			kill: () => request.cancel.cancel(),
		};
	}
}

class FakeUi implements UiHostProcess {
	readonly connects: UiHostConnect[] = [];
	#exit: ((code: number) => void) | undefined;
	killed = false;
	/** The broker's end of main's control port, when a test speaks on it. */
	main: RpcPeer | undefined;

	constructor(readonly speak?: (main: RpcPeer) => void) {}

	connect(message: UiHostConnect, port: MeshPort): void {
		this.connects.push(message);
		if (message.peer.kind === "main" && this.speak !== undefined) {
			this.main = new RpcPeer(channelOfPort(port), {
				name: "main",
				anomaly: () => undefined,
			});
			this.speak(this.main);
		}
	}
	onExit(listener: (code: number) => void): void {
		this.#exit = listener;
	}
	kill(): void {
		this.killed = true;
	}
	exit(code: number): void {
		this.#exit?.(code);
	}
}

class FakePage implements PageEnds {
	readonly ends: ExtensionHostEndWire[] = [];
	readonly states: ExtensionHostStateWire[] = [];
	deliver(end: ExtensionHostEndWire, port: MeshPort): void {
		this.ends.push(end);
		void port;
	}
	state(state: ExtensionHostStateWire): void {
		this.states.push(state);
	}
	last(roles: string): ExtensionHostStateWire | undefined {
		return this.states.filter((s) => s.roles.join("+") === roles).at(-1);
	}
}

/** No extension: the broker's questions are refused (XT3's tests ask them). */
const NO_EXTENSIONS: HostsExtensions = {
	config: () => ({ extensions: [] }),
	approve: () => Promise.reject(new Error("no extension here")),
	deliver: () => Promise.reject(new Error("no extension here")),
	runUi: () => Promise.reject(new Error("no extension here")),
	service: () => Promise.resolve(null),
	paths: () => Promise.resolve([]),
	uiHostGone: () => undefined,
};

const TEST_INFO: WorkspacePlaces["info"] = {
	id: "w1",
	label: "w1",
	folder: "/work",
	machine: { kind: "local" },
};

/** The build every fake host here says it is, and main is held to. */
const HOST_DIGEST = "ab".repeat(32);

/** The UI host's hello, of DevHub's own build: what it says before it asks. */
function hello(main: RpcPeer): void {
	main.notify("host/hello", {
		roles: ["ui"],
		pid: 1,
		node: "v24",
		digest: HOST_DIGEST,
	});
}

function setup(
	places: () => Promise<Omit<WorkspacePlaces, "info">>,
	options: {
		inactiveStopMs?: number;
		speak?: (main: RpcPeer) => void;
		extensions?: HostsExtensions;
		files?: ExtensionHostsPorts["files"];
		personSettings?: ExtensionHostsPorts["personSettings"];
		workspaceSettings?: ExtensionHostsPorts["workspaceSettings"];
		programsCovered?: ExtensionHostsPorts["programsCovered"];
		languageServers?: ExtensionHostsPorts["languageServers"];
	} = {},
) {
	let now = 0;
	const uis: FakeUi[] = [];
	const log: string[] = [];
	const failures: string[] = [];
	const unread: [string, string | undefined][] = [];
	const serverProblems: [string, string, string[]][] = [];
	const hosts = new ExtensionHosts({
		channel,
		...(options.inactiveStopMs === undefined
			? {}
			: { inactiveStopMs: options.inactiveStopMs }),
		launchUiHost: () => {
			const ui = new FakeUi(options.speak);
			uis.push(ui);
			return ui;
		},
		extensions: options.extensions ?? NO_EXTENSIONS,
		places: async () => ({ info: TEST_INFO, ...(await places()) }),
		hostProgram: (place) => Promise.resolve(`/home/${place.id}/host.js`),
		hostDigest: () => Promise.resolve(HOST_DIGEST),
		uiNode: () =>
			Promise.resolve({
				kind: "resolved",
				path: "/app/Electron",
				environment: { ELECTRON_RUN_AS_NODE: "1" },
			}),
		devhubVersion: "1.0.0",
		languageServers: options.languageServers ?? (() => Promise.resolve([])),
		programsCovered:
			options.programsCovered ??
			((_workspace, targets) => Promise.resolve(targets.map(() => undefined))),
		serverProblems: (workspace, source, problems) =>
			serverProblems.push([
				workspace,
				source,
				problems.map((one) => `${one.file}: ${one.message}`),
			]),
		now: () => now,
		log: (line) => log.push(line),
		failed: (workspace, message) =>
			failures.push(`${workspace ?? "-"}: ${message}`),
		settingsUnread: (workspace, message) =>
			unread.push([workspace ?? "-", message]),
		...(options.files === undefined ? {} : { files: options.files }),
		...(options.personSettings === undefined
			? {}
			: { personSettings: options.personSettings }),
		...(options.workspaceSettings === undefined
			? {}
			: { workspaceSettings: options.workspaceSettings }),
	});
	return {
		hosts,
		uis,
		log,
		failures,
		unread,
		serverProblems,
		advance: (ms: number) => (now += ms),
	};
}

describe("a Workspace's hosts", () => {
	it("are one process with both roles when the toolchain is the machine", async () => {
		const machine = new FakePlace("local", "");
		const { hosts, uis } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		const page = new FakePage();
		hosts.attachPage("w1", page);
		await expect.poll(() => machine.spawned.length).toBe(1);
		const { request } = machine.spawned[0]!;
		expect(request.argv).toEqual([
			"/opt/node",
			"/home/local/host.js",
			"--machine",
			"--toolchain",
			"--workspace=w1",
		]);
		expect(request.env).toEqual({
			PATH: "/usr/bin",
			ELECTRON_RUN_AS_NODE: "1",
		});
		expect([...(request.link?.keys() ?? [])]).toEqual([0, 1, 2]);
		expect(page.ends).toEqual([
			{ generation: 1, peer: { kind: "ui" } },
			{
				generation: 2,
				peer: { kind: "host", roles: ["machine", "toolchain"] },
			},
		]);
		expect(uis).toHaveLength(1);
		expect(uis[0]!.connects).toEqual([
			{ type: "connect", peer: { kind: "main" } },
			{ type: "connect", peer: { kind: "page", workspace: "w1" } },
			{
				type: "connect",
				peer: {
					kind: "host",
					workspace: "w1",
					roles: ["machine", "toolchain"],
				},
				// The broker's only word on what the host's parts may do.
				place: { machine: { kind: "local" }, container: false },
			},
		]);
		hosts.dispose();
		expect(machine.spawned[0]!.cancelled()).toBe(true);
		expect(uis[0]!.killed).toBe(true);
	});

	it("are a machine host and a toolchain host, each on its place, when a container is attached", async () => {
		const machine = new FakePlace("ssh:box", " on box");
		const container = new FakePlace("container:abc@ssh:box", " in abc on box");
		const { hosts, uis } = setup(() =>
			Promise.resolve({
				machine: machine.runtime,
				toolchain: container.runtime,
			}),
		);
		const page = new FakePage();
		hosts.attachPage("w1", page);
		await expect.poll(() => container.spawned.length).toBe(1);
		expect(machine.spawned[0]!.request.argv.slice(2)).toEqual([
			"--machine",
			"--workspace=w1",
		]);
		expect(container.spawned[0]!.request.argv.slice(1)).toEqual([
			"/home/container:abc@ssh:box/host.js",
			"--toolchain",
			"--workspace=w1",
		]);
		expect(page.ends.map((end) => end.peer)).toEqual([
			{ kind: "ui" },
			{ kind: "host", roles: ["machine"] },
			{ kind: "host", roles: ["toolchain"] },
		]);
		// No port joins the two: each has its page, the UI host and main.
		expect(uis[0]!.connects.filter((c) => c.peer.kind === "host")).toHaveLength(
			2,
		);
		hosts.dispose();
	});

	it("say why when their places cannot be had, and are asked again on the next request", async () => {
		const machine = new FakePlace("local", "");
		let refuse = true;
		const { hosts } = setup(() =>
			refuse
				? Promise.reject(
						new Error("this DevHub cannot run a toolchain in a container yet"),
					)
				: Promise.resolve({
						machine: machine.runtime,
						toolchain: machine.runtime,
					}),
		);
		const page = new FakePage();
		hosts.attachPage("w1", page);
		await expect
			.poll(() => page.last("machine+toolchain"))
			.toEqual({
				roles: ["machine", "toolchain"],
				state: "disconnected",
				message: "this DevHub cannot run a toolchain in a container yet",
			});
		refuse = false;
		hosts.reconnect("w1");
		await expect.poll(() => machine.spawned.length).toBe(1);
		hosts.dispose();
	});

	it("say a Node that cannot be had, and are asked again on the next request", async () => {
		const machine = new FakePlace("ssh:old", " on old");
		machine.node = { kind: "unavailable", reason: "glibc 2.17 is too old" };
		const { hosts } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		const page = new FakePage();
		hosts.attachPage("w1", page);
		await expect
			.poll(() => page.last("machine+toolchain")?.state)
			.toBe("disconnected");
		expect(page.last("machine+toolchain")?.message).toBe(
			"the machine+toolchain host of w1 could not be started on old: glibc 2.17 is too old",
		);
		expect(machine.spawned).toHaveLength(0);
		machine.node = { kind: "resolved", path: "/n", environment: {} };
		hosts.reconnect("w1");
		await expect.poll(() => machine.spawned.length).toBe(1);
		hosts.dispose();
	});
});

describe("the lifecycle", () => {
	async function started() {
		const machine = new FakePlace("ssh:box", " on box");
		const fixture = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		const page = new FakePage();
		fixture.hosts.attachPage("w1", page);
		await expect.poll(() => machine.spawned.length).toBe(1);
		return { ...fixture, machine, page };
	}

	it("restarts a host that dies, 5 times in 3 minutes, then leaves it down with its last stderr", async () => {
		const { hosts, machine, page, advance } = await started();
		for (let death = 1; death <= MAX_RESTARTS; death += 1) {
			machine.spawned.at(-1)!.exit({ code: 1 });
			await expect.poll(() => machine.spawned.length).toBe(death + 1);
			advance(10_000);
		}
		machine.spawned.at(-1)!.exit({
			code: 7,
			stderr: Buffer.from("first\nTypeError: no\n    at host.js:1\n"),
		});
		await expect.poll(() => page.last("machine+toolchain")?.state).toBe("down");
		expect(page.last("machine+toolchain")?.message).toBe(
			"the machine+toolchain host of w1 on box exited with code 7: first\nTypeError: no\n    at host.js:1 (it has been restarted as often as the rule allows: 5 times in 3 minutes)",
		);
		expect(machine.spawned).toHaveLength(MAX_RESTARTS + 1);
		// Each restart handed the page a new end, newer than the last.
		const generations = page.ends
			.filter((end) => end.peer.kind === "host")
			.map((end) => end.generation);
		expect(generations).toEqual([...generations].sort((a, b) => a - b));
		expect(generations).toHaveLength(MAX_RESTARTS + 1);
		hosts.dispose();
	});

	it("forgets deaths older than 3 minutes", async () => {
		const { hosts, machine, advance } = await started();
		for (let death = 1; death <= MAX_RESTARTS + 2; death += 1) {
			machine.spawned.at(-1)!.exit({ code: 1 });
			await expect.poll(() => machine.spawned.length).toBe(death + 1);
			advance(60_000);
		}
		hosts.dispose();
	});

	it("leaves a host whose link dropped disconnected, and starts it again on a wake", async () => {
		const { hosts, machine, page } = await started();
		machine.spawned[0]!.drop("ssh: connect to host box: Connection refused");
		await expect
			.poll(() => page.last("machine+toolchain")?.state)
			.toBe("disconnected");
		expect(page.last("machine+toolchain")?.message).toContain(
			"on box was disconnected: The machine is unavailable. ssh: connect to host box: Connection refused",
		);
		expect(machine.spawned).toHaveLength(1);
		hosts.resumed();
		await expect.poll(() => machine.spawned.length).toBe(2);
		hosts.dispose();
	});

	it("keeps the hosts when the page goes, starts new ones for a page that starts again, and ends them with the Workspace, none as a restart", async () => {
		const { hosts, machine, page, log } = await started();
		hosts.sync(["w1"], new Set(["w1"]));
		hosts.detachPage("w1", page);
		expect(machine.spawned[0]!.cancelled()).toBe(false);
		hosts.attachPage("w1", page);
		await expect.poll(() => machine.spawned.length).toBe(2);
		expect(machine.spawned[0]!.cancelled()).toBe(true);
		hosts.sync(["w1"], new Set());
		expect(machine.spawned[1]!.cancelled()).toBe(false);
		hosts.sync([], new Set());
		expect(machine.spawned[1]!.cancelled()).toBe(true);
		await Promise.resolve();
		expect(machine.spawned).toHaveLength(2);
		expect(log).toEqual([]);
		hosts.dispose();
	});

	it("start with the Workspace, before its page, and hand the page their ends when it comes", async () => {
		const machine = new FakePlace("local", "");
		const { hosts, uis } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		expect(uis).toHaveLength(1);
		const page = new FakePage();
		hosts.attachPage("w1", page);
		expect(page.ends).toEqual([
			{ generation: 2, peer: { kind: "ui" } },
			{
				generation: 1,
				peer: { kind: "host", roles: ["machine", "toolchain"] },
			},
		]);
		expect(page.last("machine+toolchain")?.state).toBe("starting");
		expect(machine.spawned).toHaveLength(1);
		hosts.dispose();
	});

	it("starts the UI host again with every Workspace's hosts, and the page's port to it", async () => {
		const { hosts, machine, page, uis } = await started();
		uis[0]!.exit(1);
		expect(uis).toHaveLength(2);
		await expect.poll(() => machine.spawned.length).toBe(2);
		expect(machine.spawned[0]!.cancelled()).toBe(true);
		expect(page.ends.map((end) => end.peer.kind)).toEqual([
			"ui",
			"host",
			"ui",
			"host",
		]);
		expect(uis[1]!.connects.map((c) => c.peer.kind)).toEqual([
			"main",
			"page",
			"host",
		]);
		hosts.dispose();
	});

	it("leaves the UI host down after 5 deaths in 3 minutes, and says so to every page", async () => {
		const { hosts, page, uis } = await started();
		for (let death = 0; death <= MAX_RESTARTS; death += 1) uis.at(-1)!.exit(1);
		expect(uis).toHaveLength(MAX_RESTARTS + 1);
		expect(page.last("ui")).toEqual({
			roles: ["ui"],
			state: "down",
			message:
				"the UI host exited with code 1, and has been restarted as often as the rule allows",
		});
		hosts.dispose();
	});
});

describe("a host of another build", () => {
	const OTHER = "cd".repeat(32);

	it("stops a Workspace's host whose host.js is not DevHub's, tells it nothing, and leaves it down", async () => {
		const machine = new FakePlace("ssh:box", " on box");
		const { hosts } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		const page = new FakePage();
		hosts.attachPage("w1", page);
		await expect.poll(() => machine.spawned.length).toBe(1);
		const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		rpc.notify("host/hello", {
			roles: ["machine", "toolchain"],
			pid: 1,
			node: "v24",
			digest: OTHER,
		});
		const configuration = rpc.request("host/configuration", null);
		// Not answered: refused, or its port closed first.
		await expect(configuration).rejects.toThrow();
		await expect.poll(() => page.last("machine+toolchain")?.state).toBe("down");
		expect(page.last("machine+toolchain")?.message).toBe(
			`the machine+toolchain host of w1 runs a host.js other than this DevHub's (sha256 ${OTHER.slice(0, 16)}…, this DevHub's ${HOST_DIGEST.slice(0, 16)}…), so it is stopped and not started again: on this Mac, reopen DevHub (its host.js changed while it ran); on a host or in a container, remove extension-host/${HOST_DIGEST.slice(0, 16)} from its data folder so the next start delivers it again`,
		);
		// Its end is not a death to restart.
		machine.spawned[0]!.exit({ code: 1 });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(machine.spawned).toHaveLength(1);
		expect(page.last("machine+toolchain")?.state).toBe("down");
		hosts.dispose();
	});

	it("kills a UI host of another build, says so, and does not start it again", async () => {
		let configuration: Promise<unknown> | undefined;
		const { hosts, uis, failures } = setup(() => new Promise(() => undefined), {
			speak: (main) => {
				main.notify("host/hello", {
					roles: ["ui"],
					pid: 1,
					node: "v24",
					digest: OTHER,
				});
				// Heard at once: it fails before the test looks.
				configuration = main.request("host/configuration", null).then(
					() => "answered",
					() => "not answered",
				);
			},
		});
		const page = new FakePage();
		hosts.attachPage("w1", page);
		await expect.poll(() => page.last("ui")?.state).toBe("down");
		// Not answered: refused, or its port closed first.
		await expect(configuration).resolves.toBe("not answered");
		expect(uis[0]?.killed).toBe(true);
		expect(failures).toEqual([
			expect.stringMatching(
				/^-: the UI host runs a host\.js other than this DevHub's/u,
			),
		]);
		uis[0]!.exit(1);
		expect(uis).toHaveLength(1);
		hosts.dispose();
	});
});

describe("activity (decision 16)", () => {
	/** A host that says hello on its control port and keeps what main tells it. */
	function speakAsHost(spawned: { request: StreamRequest }): string[] {
		const heard: string[] = [];
		const port = spawned.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		rpc.on("host/suspend", () => heard.push("suspend"));
		rpc.on("host/resume", () => heard.push("resume"));
		rpc.notify("host/hello", {
			roles: ["machine", "toolchain"],
			pid: 1,
			node: "v24",
			digest: HOST_DIGEST,
		});
		return heard;
	}

	it("stops an inactive Workspace's parts and servers, brings them back when it is active, and shows a part that did not come back", async () => {
		const machine = new FakePlace("local", "");
		const broker: string[] = [];
		const { hosts, failures } = setup(
			() =>
				Promise.resolve({
					machine: machine.runtime,
					toolchain: machine.runtime,
				}),
			{
				inactiveStopMs: 20,
				speak: (main) => {
					main.on("broker/suspend", ({ workspace }) =>
						broker.push(`suspend ${workspace}`),
					);
					main.handle("broker/resume", ({ workspace }) => {
						broker.push(`resume ${workspace}`);
						return {
							failures: ["the toolchain part of Fixture did not start"],
						};
					});
				},
			},
		);
		const page = new FakePage();
		hosts.sync(["w1"], new Set(["w1"]));
		hosts.attachPage("w1", page);
		await expect.poll(() => machine.spawned.length).toBe(1);
		const heard = speakAsHost(machine.spawned[0]!);
		await expect
			.poll(() => page.last("machine+toolchain")?.state)
			.toBe("running");
		hosts.sync(["w1"], new Set());
		// Active again before the time: nothing stops.
		hosts.sync(["w1"], new Set(["w1"]));
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(heard).toEqual([]);
		hosts.sync(["w1"], new Set());
		await expect.poll(() => heard).toEqual(["suspend"]);
		expect(broker).toEqual(["suspend w1"]);
		expect(machine.spawned[0]!.cancelled()).toBe(false);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => heard).toEqual(["suspend", "resume"]);
		expect(broker).toEqual(["suspend w1", "resume w1"]);
		await expect
			.poll(() => failures)
			.toEqual(["w1: the toolchain part of Fixture did not start"]);
		hosts.dispose();
	});

	it("says a host that is down while no page is there to show it", async () => {
		const machine = new FakePlace("local", "");
		const { hosts, failures } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		hosts.sync(["w1"], new Set(["w1"]));
		for (let death = 0; death <= MAX_RESTARTS; death++) {
			await expect.poll(() => machine.spawned.length).toBe(death + 1);
			machine.spawned[death]!.exit({ code: 1 });
		}
		await expect.poll(() => failures.length).toBe(1);
		expect(failures[0]).toContain("restarted as often as the rule allows");
		hosts.dispose();
	});
});

describe("the UI host's servers (LS14)", () => {
	it("are the ui parts' approved servers, ${node} this Mac's, sent again after an approval and a change", async () => {
		const machine = new FakePlace("local", "");
		const manifest = parseManifest(
			JSON.stringify({
				name: "ghost",
				title: "Ghost",
				version: "1.0.0",
				apiVersion: 2,
				activation: ["startup"],
				parts: {
					ui: {
						main: "dist/ui.js",
						capabilities: ["languages"],
						servers: [
							{
								id: "ghost",
								command: ["${node}", "${extension}/server/main.js", "--stdio"],
								languages: ["*"],
							},
						],
					},
				},
			}),
		);
		if (!manifest.ok) throw new Error(JSON.stringify(manifest));
		let approved: BrokerExtension["approved"] = null;
		const ghost = (): BrokerExtension => ({
			repository: "o/ghost",
			manifest: manifest.manifest,
			tag: "v1",
			approved,
			grants: [],
			directory: "/mac/extensions/ghost",
			secrets: {},
		});
		const told: unknown[] = [];
		let configuration: Promise<HostConfiguration> | undefined;
		let folder: Promise<{ folder: string | null }> | undefined;
		const { hosts, uis } = setup(
			() =>
				Promise.resolve({
					machine: machine.runtime,
					toolchain: machine.runtime,
				}),
			{
				extensions: {
					...NO_EXTENSIONS,
					config: () => ({ extensions: [ghost()] }),
					approve: () => {
						approved = { ui: ["languages", "host.exec"] };
						return Promise.resolve({ ui: ["languages", "host.exec"] });
					},
				},
				speak: (main) => {
					main.on("host/servers", ({ servers }) => told.push(servers));
					hello(main);
					configuration = main.request("host/configuration", null);
					folder = main.request("host/folder", { workspace: "w1" });
				},
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => configuration).toBeDefined();
		// Not approved yet: not run.
		expect((await configuration!).servers).toEqual([]);
		expect(await folder!).toEqual({ folder: "/work" });
		hosts.reconfigure();
		await expect.poll(() => told).toEqual([[]]);
		await uis[0]!.main!.request("ext/approve", { repository: "o/ghost" });
		await expect.poll(() => told.length).toBe(2);
		expect(told[1]).toEqual([
			{
				name: "ghost",
				source: { kind: "part", extension: "o/ghost" },
				command: [
					"/app/Electron",
					"/mac/extensions/ghost/server/main.js",
					"--stdio",
				],
				languages: ["*"],
				rootMarkers: [],
				rootRequired: false,
				disable: [],
				settings: {},
				initOptions: {},
				// DevHub's own Node: not judged at the spawn.
				delivered: 1,
				extensionWords: ["/mac/extensions/ghost/server/main.js"],
				env: { ELECTRON_RUN_AS_NODE: "1" },
			},
		]);
		hosts.dispose();
	});

	it("gives the UI host's servers the tree up to the person's layer, and tells them its change", async () => {
		const told: unknown[] = [];
		let configuration: Promise<HostConfiguration> | undefined;
		const { hosts } = setup(() => new Promise(() => undefined), {
			personSettings: () =>
				Promise.resolve({
					settings: { gopls: { staticcheck: true } },
					problems: [],
				}),
			speak: (main) => {
				main.on("host/workspaceSettings", (params) => told.push(params));
				hello(main);
				configuration = main.request("host/configuration", null);
			},
		});
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => configuration).toBeDefined();
		expect((await configuration!).workspaceSettings).toEqual({
			gopls: { staticcheck: true },
		});
		hosts.personSettingsChanged({ gopls: { staticcheck: false } });
		await expect
			.poll(() => told)
			.toEqual([{ settings: { gopls: { staticcheck: false } } }]);
		hosts.dispose();
	});

	it("keeps the UI host's servers at the tree last read when a read fails, and says so while it holds", async () => {
		let reads = 0;
		const configurations: Promise<HostConfiguration>[] = [];
		const { hosts, failures, unread, log } = setup(
			() => new Promise(() => undefined),
			{
				personSettings: () =>
					++reads === 2
						? Promise.reject(new Error("the disk is gone"))
						: Promise.resolve({
								settings: { gopls: { staticcheck: reads === 1 } },
								problems: [],
							}),
				speak: (main) => {
					hello(main);
					configurations.push(main.request("host/configuration", null));
					configurations.push(main.request("host/configuration", null));
					configurations.push(main.request("host/configuration", null));
				},
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => configurations.length).toBe(3);
		const [first, second, third] = await Promise.all(configurations);
		expect(first!.workspaceSettings).toEqual({ gopls: { staticcheck: true } });
		expect(second!.workspaceSettings).toEqual({ gopls: { staticcheck: true } });
		expect(third!.workspaceSettings).toEqual({ gopls: { staticcheck: false } });
		const line =
			"the settings of the UI host could not be read, so its servers start with what they last were: the disk is gone";
		// A standing notice of its own, down once a read succeeds again.
		expect(unread).toEqual([
			["-", line],
			["-", undefined],
		]);
		expect(failures).toEqual([]);
		expect(log).toContain(line);
		hosts.dispose();
	});

	it("tells the broker a Workspace's settings changed (decision 23)", async () => {
		const told: unknown[] = [];
		const machine = new FakePlace("local", "");
		const place = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		const { hosts, uis } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				speak: (main) => {
					main.on("broker/workspaceSettings", (params) => told.push(params));
				},
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => uis[0]?.main).toBeDefined();
		hosts.workspaceSettingsChanged("w1", { ruff: { path: ["/x"] } });
		await expect
			.poll(() => told)
			.toEqual([{ workspace: "w1", settings: { ruff: { path: ["/x"] } } }]);
		hosts.dispose();
	});

	it("answers the broker a tree it was not told, a Workspace's or the person's", async () => {
		let main: RpcPeer | undefined;
		const { hosts } = setup(() => new Promise(() => undefined), {
			personSettings: () =>
				Promise.resolve({
					settings: { copilot: { proxy: "p" } },
					problems: [],
				}),
			workspaceSettings: (workspace) =>
				Promise.resolve({
					settings: { docker: { log_tail: workspace === "w1" ? 50 : 0 } },
					problems: [],
				}),
			speak: (peer) => {
				main = peer;
			},
		});
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => main).toBeDefined();
		await expect(
			main!.request("broker/settingsTree", { workspace: "w1" }),
		).resolves.toEqual({ docker: { log_tail: 50 } });
		await expect(
			main!.request("broker/settingsTree", { workspace: null }),
		).resolves.toEqual({ copilot: { proxy: "p" } });
		hosts.dispose();
	});
});

describe("programs in an untrusted folder (A program in the folder)", () => {
	it("does not start a server whose program is in one, leaves out such a default, says so for the Workspace, and builds them again when trust changes", async () => {
		const machine = new FakePlace("local", "");
		const place = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		let trusted = false;
		let treeReads = 0;
		const asked: [string | undefined, readonly string[], string][] = [];
		const server = (
			name: string,
			command: readonly string[],
			settings: SettingsTree = {},
			source: LspServerConfigWire["source"] = { kind: "settings" },
		): LspServerConfigWire => ({
			name,
			source,
			command,
			languages: ["python"],
			rootMarkers: [],
			rootRequired: false,
			disable: [],
			settings,
			initOptions: {},
		});
		const { hosts, serverProblems } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				languageServers: () =>
					Promise.resolve([
						server("relative", ["bin/server", "--stdio"]),
						server("bare", ["gopls"]),
						server(
							"py",
							["node", "/ext/py.js"],
							{ ruff: { interpreter: [".venv/bin/python"] }, other: 1 },
							{
								kind: "part",
								extension: "o/py",
							},
						),
					]),
				workspaceSettings: () => {
					treeReads += 1;
					return Promise.resolve({ settings: {}, problems: [] });
				},
				programsCovered: (workspace, targets, where) => {
					asked.push([workspace, targets, where]);
					return Promise.resolve(
						targets.map((target) =>
							!trusted && target.startsWith("/work/")
								? "it is in the Workspace's folder /work, which is not trusted"
								: undefined,
						),
					);
				},
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		const resent: (readonly LspServerConfigWire[])[] = [];
		const order: string[] = [];
		rpc.on("host/servers", ({ servers }) => {
			resent.push(servers);
			order.push("servers");
		});
		rpc.on("host/recheck", () => order.push("recheck"));
		rpc.notify("host/hello", {
			roles: ["machine", "toolchain"],
			pid: 1,
			node: "v24",
			digest: HOST_DIGEST,
		});
		const { servers } = await rpc.request("host/configuration", null);
		// A bare name is looked for on PATH by the host, and judged as what
		// it found there at its spawn (`host/program`), not here.
		expect(asked).toEqual([
			["w1", ["/work/bin/server", "/work/.venv/bin/ruff"], "machine"],
		]);
		expect(
			servers.map((one) => [one.name, one.unavailable, one.settings]),
		).toEqual([
			[
				"relative",
				'the server relative runs "bin/server", and it is in the Workspace\'s folder /work, which is not trusted, so it is not started',
				{},
			],
			["bare", undefined, {}],
			["py", undefined, { other: 1 }],
		]);
		// What runs is the path judged, not one its root would resolve.
		expect(servers[0]!.command).toEqual(["/work/bin/server", "--stdio"]);
		expect(servers[1]!.command).toEqual(["gopls"]);
		expect(serverProblems.at(-1)).toEqual([
			"w1",
			"machine+toolchain host",
			[
				'[editor.language_servers.relative]: the server relative runs "bin/server", and it is in the Workspace\'s folder /work, which is not trusted, so it is not started',
				`o/py's manifest: the server py's default "ruff.interpreter" names ".venv/bin/python", and it is in the Workspace's folder /work, which is not trusted, so a program a repository holds would run; it is left out`,
			],
		]);
		// Trusted: built again and sent, each as it is now; nothing is said,
		// and the settings tree is not read for it (its read would tell the
		// settings' restart before the servers are sent).
		const readsBefore = treeReads;
		trusted = true;
		await hosts.trustChanged();
		await expect.poll(() => resent.length).toBe(1);
		expect(treeReads).toBe(readsBefore);
		expect(
			resent[0]!.map((one) => [one.name, one.unavailable, one.settings]),
		).toEqual([
			["relative", undefined, {}],
			["bare", undefined, {}],
			[
				"py",
				undefined,
				{ ruff: { interpreter: [".venv/bin/python"] }, other: 1 },
			],
		]);
		expect(serverProblems.at(-1)).toEqual(["w1", "machine+toolchain host", []]);
		// Then each running server is asked about again.
		await expect.poll(() => order).toEqual(["servers", "recheck"]);
		// Not trusted again: refused again.
		trusted = false;
		await hosts.trustChanged();
		await expect.poll(() => resent.length).toBe(2);
		expect(resent[1]![0]!.unavailable).toMatch(
			/not trusted, so it is not started$/u,
		);
		hosts.dispose();
	});

	it("judges each program a host asks about just before its spawn, in its place's frame, a package's own exempt", async () => {
		const machine = new FakePlace("local", "");
		const place = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		let cloned = false;
		let changeTrust = 0;
		let dropped = false;
		const deliveredAsked: (readonly boolean[])[] = [];
		const asked: (readonly string[])[] = [];
		const wire = (
			name: string,
			command: readonly string[],
			extra: Partial<LspServerConfigWire> = {},
		): LspServerConfigWire => ({
			name,
			source: { kind: "part", extension: "o/x" },
			command,
			languages: ["python"],
			rootMarkers: [],
			rootRequired: false,
			disable: [],
			settings: {},
			initOptions: {},
			...extra,
		});
		const { hosts, serverProblems } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				languageServers: () =>
					Promise.resolve(
						[
							{
								...wire("bare", ["gopls"]),
								source: { kind: "settings" as const },
							},
							wire("pkg", ["/devhub/pkg/bin/ls", "--stdio"], {
								delivered: 1,
							}),
							wire("rooted", ["/ext/ls", "--root=/work/sub"], { rooted: [1] }),
							// A package run by DevHub's Python: its first 3 words are
							// DevHub's; a word that named `${root}` never is, nor an
							// argument the person added.
							wire(
								"pyroot",
								[
									"/devhub/python",
									"-I",
									"/work/../sibling",
									"/work/vendor/evil",
									"--pythonpath",
									"/home/me/clone/lib",
								],
								{ delivered: 3, rooted: [2, 3] },
							),
							// A part's program in its delivered extension.
							wire("ext", ["/ext/o/x/bin/ls", "--stdio"], {
								extensionWords: ["/ext/o/x/bin/ls"],
							}),
						].filter((one) => !(dropped && one.name === "pyroot")),
					),
				programsCovered: (_workspace, targets, _where, delivered) => {
					asked.push(targets);
					deliveredAsked.push(delivered ?? []);
					if (changeTrust > 0 && targets[0] === "/usr/bin/gopls") {
						changeTrust -= 1;
						void hosts.trustChanged();
					}
					return Promise.resolve(
						targets.map((target) =>
							cloned &&
							(target.startsWith("/work/") ||
								target.startsWith("/home/me/clone/"))
								? "it is in an untrusted work tree"
								: undefined,
						),
					);
				},
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		const program = async (
			server: string,
			argv: readonly string[],
			programs: readonly { key: string; value: string }[] = [],
		) =>
			(await rpc.request("host/program", { server, argv, programs })).refused;
		// Not this DevHub's build said yet: told nothing.
		await expect(program("bare", ["/usr/bin/gopls"])).rejects.toThrow(
			/has not said it is this DevHub's build/u,
		);
		rpc.notify("host/hello", {
			roles: ["machine", "toolchain"],
			pid: 1,
			node: "v24",
			digest: HOST_DIGEST,
		});
		await rpc.request("host/configuration", null);
		asked.length = 0;
		// The name as the host found it on PATH.
		expect(await program("bare", ["/home/me/clone/gopls"])).toBeNull();
		// A clone that appears there after it was last judged (and the
		// folder's trust taken back after the servers were sent): refused
		// at the next spawn, the same path asked about again.
		cloned = true;
		expect(await program("bare", ["/home/me/clone/gopls"])).toBe(
			'its program "/home/me/clone/gopls": it is in an untrusted work tree',
		);
		expect(asked).toEqual([["/home/me/clone/gopls"], ["/home/me/clone/gopls"]]);
		asked.length = 0;
		// A package's program as it was sent is DevHub's own: judged only
		// for being in the folder; any other is judged in full.
		deliveredAsked.length = 0;
		expect(await program("pkg", ["/devhub/pkg/bin/ls", "--stdio"])).toBeNull();
		expect(asked).toEqual([["/devhub/pkg/bin/ls"]]);
		expect(deliveredAsked).toEqual([[true]]);
		deliveredAsked.length = 0;
		asked.length = 0;
		await program("pyroot", [
			"/devhub/python",
			"-I",
			"/work/../sibling",
			"/work/vendor/evil",
			"--pythonpath",
			"/home/me/clone/lib",
		]);
		expect(asked).toEqual([
			["/devhub/python", "/sibling", "/work/vendor/evil", "/home/me/clone/lib"],
		]);
		expect(deliveredAsked).toEqual([[true, false, false, false]]);
		// The extension's own file, by its text, wherever resolveLaunch
		// put it; the word it put before is judged in full.
		deliveredAsked.length = 0;
		asked.length = 0;
		await program("ext", ["/usr/bin/env", "/ext/o/x/bin/ls", "--stdio"]);
		expect(asked).toEqual([["/usr/bin/env", "/ext/o/x/bin/ls"]]);
		expect(deliveredAsked).toEqual([[false, true]]);
		expect(await program("pkg", ["/home/me/clone/ls"])).toMatch(
			/untrusted work tree$/u,
		);
		// A word that named `${root}`, by its text wherever a part's
		// resolveLaunch put it, and every absolute word: judged.
		asked.length = 0;
		expect(
			await program("rooted", ["/ext/ls", "--stdio", "--root=/work/sub"]),
		).toBe(
			'its argument "/work/--root=/work/sub": it is in an untrusted work tree',
		);
		expect(
			await program("rooted", ["/ext/ls", "--root=/elsewhere"]),
		).toBeNull();
		expect(
			await program("bare", [
				"/usr/bin/gopls",
				"-plugin",
				"/home/me/clone/p.so",
			]),
		).toBe(
			'its argument "/home/me/clone/p.so": it is in an untrusted work tree',
		);
		expect(asked).toEqual([
			["/ext/ls", "/work/--root=/work/sub"],
			["/ext/ls"],
			["/usr/bin/gopls", "/home/me/clone/p.so"],
		]);
		// Said for the Workspace, and taken down once allowed.
		expect(serverProblems.at(-1)).toEqual([
			"w1",
			"machine+toolchain host spawn:bare",
			[
				'[editor.language_servers.bare]: the server bare is not run: its argument "/home/me/clone/p.so": it is in an untrusted work tree',
			],
		]);
		expect(await program("bare", ["/usr/bin/gopls"])).toBeNull();
		expect(serverProblems.at(-1)).toEqual([
			"w1",
			"machine+toolchain host spawn:bare",
			[],
		]);
		// Trust that changes while it is judged: judged again, under the
		// trust after.
		asked.length = 0;
		changeTrust = 1;
		expect(await program("bare", ["/usr/bin/gopls"])).toBeNull();
		// (The trust change builds the servers again too, asking of theirs.)
		expect(
			asked.filter((targets) => targets[0] === "/usr/bin/gopls"),
		).toHaveLength(2);
		changeTrust = 3;
		expect(await program("bare", ["/usr/bin/gopls"])).toBe(
			"which folders are trusted changed each time it was judged (3 times), so it is not run",
		);
		// The programs its settings name, as the host gives them.
		expect(
			await program(
				"bare",
				["/usr/bin/gopls"],
				[{ key: "ruff.interpreter", value: "/work/.venv/bin/python" }],
			),
		).toBe(
			'the program its ruff.interpreter names "/work/.venv/bin/ruff": it is in an untrusted work tree',
		);
		// A server no longer given has its refusal taken down; one sent
		// `unavailable` (`rooted`, since the trust changes above built the
		// servers again with the clone there) is said where that was
		// decided (#gated), not again at its spawn.
		const spawnSaid = (server: string) =>
			serverProblems
				.filter(
					([, source]) => source === `machine+toolchain host spawn:${server}`,
				)
				.at(-1)?.[2];
		expect(spawnSaid("pyroot")).toHaveLength(1);
		dropped = true;
		await hosts.trustChanged();
		await expect.poll(() => spawnSaid("pyroot")).toEqual([]);
		expect(await program("rooted", ["/ext/ls", "--root=/work/sub"])).toMatch(
			/^the server rooted runs "--root=\/work\/sub", and it is in an untrusted work tree, so it is not started$/u,
		);
		expect(spawnSaid("rooted")).toEqual([]);
		expect(
			serverProblems
				.filter(([, source]) => source === "machine+toolchain host")
				.at(-1)?.[2],
		).toEqual([
			'o/x\'s manifest: the server rooted runs "--root=/work/sub", and it is in an untrusted work tree, so it is not started',
		]);
		// One it was not given, and a program not found as a path.
		expect(await program("other", ["/usr/bin/x"])).toBe(
			"DevHub did not give this host a server named other",
		);
		// Not given (or no longer, once judged): no problem said for it.
		expect(spawnSaid("other")).toBeUndefined();
		expect(await program("bare", ["./gopls"])).toBe(
			'its program "./gopls" is not an absolute path',
		);
		hosts.dispose();
	});

	it("judges a container's programs as the container names them, through mounts that are not the same path", async () => {
		const machine = new FakePlace("local", "");
		const container = new FakePlace("container:abc", " in abc");
		const machinePlace = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		const paths = pathMapFromMounts([
			{ type: "bind", source: "/work", destination: "/workspaces/w" },
		]);
		const containerPlace = {
			...container.runtime,
			paths,
		} as unknown as ToolchainRuntime;
		const asked: [string | undefined, readonly string[], string][] = [];
		const { hosts } = setup(
			() =>
				Promise.resolve({ machine: machinePlace, toolchain: containerPlace }),
			{
				languageServers: (_workspace, roles) =>
					Promise.resolve(
						roles.includes("toolchain")
							? [
									{
										name: "relative",
										source: { kind: "settings" },
										command: ["bin/server"],
										languages: ["python"],
										rootMarkers: [],
										rootRequired: false,
										disable: [],
										settings: {},
										initOptions: {},
									},
								]
							: [],
					),
				programsCovered: (workspace, targets, where) => {
					asked.push([workspace, targets, where]);
					return Promise.resolve(targets.map(() => undefined));
				},
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => container.spawned.length).toBe(1);
		const port = container.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		rpc.notify("host/hello", {
			roles: ["toolchain"],
			pid: 1,
			node: "v24",
			digest: HOST_DIGEST,
		});
		const { servers } = await rpc.request("host/configuration", null);
		// Judged, and run, as the container's path: the machine's would not
		// be there.
		expect(asked).toEqual([["w1", ["/workspaces/w/bin/server"], "toolchain"]]);
		expect(servers[0]!.command).toEqual(["/workspaces/w/bin/server"]);
		expect(
			(
				await rpc.request("host/program", {
					server: "relative",
					argv: ["/workspaces/w/bin/server"],
					programs: [
						{ key: "ruff.path", value: "/workspaces/w/.venv/bin/ruff" },
					],
				})
			).refused,
		).toBeNull();
		expect(asked.at(-1)).toEqual([
			"w1",
			["/workspaces/w/bin/server", "/workspaces/w/.venv/bin/ruff"],
			"toolchain",
		]);
		hosts.dispose();
	});

	it("judges every program of a container its folder is not mounted in as in the folder, by its trust", async () => {
		let trusted = false;
		const asked: [string | undefined, readonly string[], string][] = [];
		const machine = new FakePlace("local", "");
		const container = new FakePlace("container:abc", " in abc");
		const machinePlace = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		const containerPlace = {
			...container.runtime,
			paths: pathMapFromMounts([
				{ type: "bind", source: "/elsewhere", destination: "/e" },
			]),
		} as unknown as ToolchainRuntime;
		const { hosts } = setup(
			() =>
				Promise.resolve({ machine: machinePlace, toolchain: containerPlace }),
			{
				languageServers: (_workspace, roles) =>
					Promise.resolve(
						roles.includes("toolchain")
							? [
									{
										name: "bare",
										source: { kind: "settings" },
										command: ["gopls"],
										languages: ["go"],
										rootMarkers: [],
										rootRequired: false,
										disable: [],
										settings: {},
										initOptions: {},
									},
								]
							: [],
					),
				programsCovered: (workspace, targets, where) => {
					asked.push([workspace, targets, where]);
					return Promise.resolve(
						targets.map(() =>
							trusted ? undefined : "the folder /work is not trusted",
						),
					);
				},
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => container.spawned.length).toBe(1);
		const port = container.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		rpc.notify("host/hello", {
			roles: ["toolchain"],
			pid: 1,
			node: "v24",
			digest: HOST_DIGEST,
		});
		await rpc.request("host/configuration", null);
		const program = async () =>
			(
				await rpc.request("host/program", {
					server: "bare",
					argv: ["/usr/bin/gopls"],
					programs: [],
				})
			).refused;
		expect(await program()).toBe(
			`its program "/usr/bin/gopls": the Workspace's folder, /work, is not mounted in abc, so a program there counts as in it: the folder /work is not trusted`,
		);
		expect(asked.at(-1)).toEqual(["w1", ["/work"], "machine"]);
		trusted = true;
		expect(await program()).toBeNull();
		hosts.dispose();
	});

	it("judges the UI host's programs as the person's own, with no folder: a default in a folder left out, an absolute one judged", async () => {
		const manifest = parseManifest(
			JSON.stringify({
				name: "ghost",
				title: "Ghost",
				version: "1.0.0",
				apiVersion: 2,
				activation: ["startup"],
				parts: {
					ui: {
						main: "dist/ui.js",
						capabilities: ["languages"],
						servers: [
							{
								id: "ghost",
								command: ["${node}", "${extension}/server/main.js"],
								languages: ["*"],
								settings: {
									python: { defaultInterpreterPath: ".venv/bin/python" },
									ruff: {
										path: ["bin/ruff"],
										interpreter: ["/opt/py/bin/python"],
									},
									mypy: { path: ["/home/me/clone/mypy"] },
								},
							},
						],
					},
				},
			}),
		);
		if (!manifest.ok) throw new Error(JSON.stringify(manifest));
		const ghost: BrokerExtension = {
			repository: "o/ghost",
			manifest: manifest.manifest,
			tag: "v1",
			approved: { ui: ["languages", "host.exec"] },
			grants: [],
			directory: "/mac/extensions/ghost",
			secrets: {},
		};
		const machine = new FakePlace("local", "");
		const place = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		const asked: [string | undefined, readonly string[], string][] = [];
		let configuration: Promise<HostConfiguration> | undefined;
		const { hosts, uis } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				extensions: {
					...NO_EXTENSIONS,
					config: () => ({ extensions: [ghost] }),
				},
				programsCovered: (workspace, targets, where) => {
					asked.push([workspace, targets, where]);
					return Promise.resolve(
						targets.map((target) =>
							target.startsWith("/home/me/clone/")
								? "it is in an untrusted work tree"
								: undefined,
						),
					);
				},
				speak: (main) => {
					hello(main);
					configuration = main.request("host/configuration", null);
				},
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => configuration).toBeDefined();
		const { servers } = await configuration!;
		// A relative path names no folder's program here;
		// an absolute one is judged as the person's, on this Mac.
		expect(servers[0]!.settings).toEqual({
			ruff: { interpreter: ["/opt/py/bin/python"] },
			mypy: { path: ["/home/me/clone/mypy"] },
		});
		expect(asked).toEqual([[undefined, ["/opt/py/bin/ruff"], "machine"]]);
		const main = uis[0]!.main!;
		const program = async (
			server: string,
			argv: readonly string[],
			programs: readonly { key: string; value: string }[] = [],
		) =>
			(await main.request("host/program", { server, argv, programs })).refused;
		// Its own Node, as sent: not judged.
		expect(
			await program("ghost", [
				"/app/Electron",
				"/mac/extensions/ghost/server/main.js",
			]),
		).toBeNull();
		expect(
			await program(
				"ghost",
				["/app/Electron"],
				[{ key: "ruff.path", value: "/home/me/clone/ruff" }],
			),
		).toBe(
			'the program its ruff.path names "/home/me/clone/ruff": it is in an untrusted work tree',
		);
		expect(
			await program(
				"ghost",
				["/app/Electron"],
				[{ key: "ruff.path", value: "${workspaceFolder}/ruff" }],
			),
		).toBe(
			'ruff.path names "${workspaceFolder}/ruff", a Workspace\'s folder, and this host has none',
		);
		expect(await program("other", ["/usr/bin/x"])).toBe(
			"DevHub did not give this host a server named other",
		);
		hosts.dispose();
	});

	it("tells every host again when trust changes, one that fails said for its Workspace and the others still told", async () => {
		const machine = new FakePlace("local", "");
		const container = new FakePlace("container:abc", " in abc");
		const machinePlace = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		const containerPlace = {
			...container.runtime,
			paths: pathMapFromMounts([
				{ type: "bind", source: "/work", destination: "/work" },
			]),
		} as unknown as ToolchainRuntime;
		let failMachine = false;
		const { hosts, serverProblems } = setup(
			() =>
				Promise.resolve({ machine: machinePlace, toolchain: containerPlace }),
			{
				languageServers: (_workspace, roles) =>
					failMachine && roles.includes("machine")
						? Promise.reject(new Error("the machine went away"))
						: Promise.resolve([]),
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => container.spawned.length).toBe(1);
		const heard: string[] = [];
		const speak = async (spawned: FakePlace, name: string) => {
			const port = spawned.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
			if (port === undefined) throw new Error("no control port");
			const rpc = new RpcPeer(channelOfPort(port), {
				name,
				anomaly: () => undefined,
			});
			rpc.on("host/servers", () => heard.push(`${name} servers`));
			rpc.on("host/recheck", () => heard.push(`${name} recheck`));
			rpc.notify("host/hello", {
				roles: [name as "machine" | "toolchain"],
				pid: 1,
				node: "v24",
				digest: HOST_DIGEST,
			});
			await rpc.request("host/configuration", null);
		};
		await speak(machine, "machine");
		await speak(container, "toolchain");
		failMachine = true;
		await hosts.trustChanged();
		// The machine host is still asked to ask again at each spawn.
		await expect
			.poll(() => [...heard].sort())
			.toEqual(["machine recheck", "toolchain recheck", "toolchain servers"]);
		expect(serverProblems).toContainEqual([
			"w1",
			"machine host",
			[
				"the trust: its servers could not be judged again after the trust changed, so each asks again as it runs: the machine went away",
			],
		]);
		hosts.dispose();
	});

	it("forwards a restart the settings ask for to each of the Workspace's hosts, its servers sent first, and every change in the order it came", async () => {
		const machine = new FakePlace("local", "");
		const place = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		let built = 0;
		let release: (() => void) | undefined;
		const { hosts } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				// The restart's servers come slowly.
				languageServers: () => {
					built += 1;
					if (built === 1) return Promise.resolve([]);
					return new Promise((resolve) => {
						release = () => resolve([]);
					});
				},
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		const told: unknown[] = [];
		rpc.on("host/workspaceSettings", (params) => told.push(params));
		rpc.on("host/servers", () => told.push("servers"));
		rpc.notify("host/hello", {
			roles: ["machine", "toolchain"],
			pid: 1,
			node: "v24",
			digest: HOST_DIGEST,
		});
		await rpc.request("host/configuration", null);
		hosts.workspaceSettingsChanged("w1", { a: 1 });
		hosts.workspaceSettingsChanged("w1", {}, true);
		hosts.workspaceSettingsChanged("w1", { b: 2 });
		await expect.poll(() => release).toBeDefined();
		// The change behind the restart waits for it.
		expect(told).toEqual([{ settings: { a: 1 } }]);
		release!();
		await expect
			.poll(() => told)
			.toEqual([
				{ settings: { a: 1 } },
				"servers",
				{ settings: {}, restart: true },
				{ settings: { b: 2 } },
			]);
		hosts.dispose();
	});

	it("counts every program as not allowed when where they are cannot be told", async () => {
		const machine = new FakePlace("local", "");
		const place = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		const { hosts } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				languageServers: () =>
					Promise.resolve([
						{
							name: "abs",
							source: { kind: "settings" },
							command: ["bin/server"],
							languages: ["python"],
							rootMarkers: [],
							rootRequired: false,
							disable: [],
							settings: {},
							initOptions: {},
						},
					]),
				programsCovered: () => Promise.reject(new Error("no machine")),
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		rpc.notify("host/hello", {
			roles: ["machine", "toolchain"],
			pid: 1,
			node: "v24",
			digest: HOST_DIGEST,
		});
		const { servers } = await rpc.request("host/configuration", null);
		expect(servers[0]!.unavailable).toMatch(
			/could not be told, so it counts as in an untrusted folder: no machine/u,
		);
		hosts.dispose();
	});
});

describe("file kinds (files, when)", () => {
	it("tells a machine host the enabled extensions' kinds, again on a change, and hands main what it reports until the Workspace closes", async () => {
		const machine = new FakePlace("local", "");
		const manifest = parseManifest(
			JSON.stringify({
				name: "swagger",
				title: "Swagger",
				version: "1.0.0",
				apiVersion: 2,
				activation: ["page"],
				files: {
					openapi: { glob: ["**/*.yaml"], keys: ["openapi"] },
				},
				page: { title: "Swagger", when: { workspaceHas: "openapi" } },
				parts: { ui: { main: "dist/ui.js", capabilities: ["page"] } },
			}),
		);
		if (!manifest.ok) throw new Error(JSON.stringify(manifest));
		let enabled = true;
		const swagger: BrokerExtension = {
			repository: "o/swagger",
			manifest: manifest.manifest,
			tag: "v1",
			approved: null,
			grants: [],
			directory: "/mac/extensions/swagger",
			secrets: {},
		};
		const reported: [string, unknown][] = [];
		const place = {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		} as unknown as ToolchainRuntime;
		const { hosts } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				extensions: {
					...NO_EXTENSIONS,
					config: () => ({ extensions: enabled ? [swagger] : [] }),
				},
				files: (workspace, state) => reported.push([workspace, state]),
			},
		);
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		const configured: unknown[] = [];
		rpc.on("host/files/configure", ({ kinds }) => configured.push(kinds));
		rpc.notify("host/hello", {
			roles: ["machine", "toolchain"],
			pid: 1,
			node: "v24",
			digest: HOST_DIGEST,
		});
		const kinds = [
			{
				repository: "o/swagger",
				kind: "openapi",
				glob: ["**/*.yaml"],
				keys: ["openapi"],
			},
		];
		expect((await rpc.request("host/configuration", null)).files).toEqual(
			kinds,
		);
		const state = {
			kinds: [
				{
					repository: "o/swagger",
					kind: "openapi",
					count: 1,
					paths: ["api.yaml"],
				},
			],
		};
		rpc.notify("host/files", state);
		await expect.poll(() => reported).toEqual([["w1", state]]);
		enabled = false;
		hosts.reconfigure();
		await expect.poll(() => configured).toEqual([[]]);
		hosts.sync([], new Set());
		expect(reported.at(-1)).toEqual(["w1", undefined]);
		hosts.dispose();
	});
});
