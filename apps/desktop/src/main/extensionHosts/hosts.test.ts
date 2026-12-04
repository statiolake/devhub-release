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
import { IDENTITY_PATH_MAP } from "../runtime/pathMap.js";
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
import {
	channelOfPort,
	EXTENSION_HOST_PROTOCOL,
	HOST_LINK_PORTS,
	RpcPeer,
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

function setup(
	places: () => Promise<Omit<WorkspacePlaces, "info">>,
	options: {
		inactiveStopMs?: number;
		speak?: (main: RpcPeer) => void;
		extensions?: HostsExtensions;
		files?: ExtensionHostsPorts["files"];
	} = {},
) {
	let now = 0;
	const uis: FakeUi[] = [];
	const log: string[] = [];
	const failures: string[] = [];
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
		uiNode: () =>
			Promise.resolve({
				kind: "resolved",
				path: "/app/Electron",
				environment: { ELECTRON_RUN_AS_NODE: "1" },
			}),
		devhubVersion: "1.0.0",
		languageServers: () => Promise.resolve([]),
		now: () => now,
		log: (line) => log.push(line),
		failed: (workspace, message) =>
			failures.push(`${workspace ?? "-"}: ${message}`),
		...(options.files === undefined ? {} : { files: options.files }),
	});
	return {
		hosts,
		uis,
		log,
		failures,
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
			protocol: EXTENSION_HOST_PROTOCOL,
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
				apiVersion: 1,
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
			settings: {},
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
				env: { ELECTRON_RUN_AS_NODE: "1" },
			},
		]);
		hosts.dispose();
	});

	it("tells the broker a Workspace's settings changed (decision 23)", async () => {
		const told: unknown[] = [];
		const { hosts, uis } = setup(() => new Promise(() => undefined), {
			speak: (main) => {
				main.on("broker/workspaceSettings", (params) => told.push(params));
			},
		});
		hosts.sync(["w1"], new Set(["w1"]));
		await expect.poll(() => uis[0]?.main).toBeDefined();
		hosts.workspaceSettingsChanged("w1", { ruff: { path: ["/x"] } });
		await expect
			.poll(() => told)
			.toEqual([{ workspace: "w1", settings: { ruff: { path: ["/x"] } } }]);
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
				apiVersion: 1,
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
			settings: {},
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
			protocol: EXTENSION_HOST_PROTOCOL,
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
