/**
 * The supervisor (`hosts.ts`) against places and a UI host that are fakes:
 * which hosts start where and with what, the page's ends, and the
 * lifecycle — a death restarted under the rule and then down, a drop left
 * disconnected until a wake or the next request, a page that goes or starts
 * again, a UI host started again with every host. The hosts themselves, on
 * this machine and over the fake ssh, are `hosts.real.test.ts`'s.
 */

import { loopTurn } from "../../model/waiting.testKit.js";
import type { WorkspaceId } from "../../model/ids.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { aHostedServer } from "../../model/hostedServer.testKit.js";
import { aBrokerExtension } from "../../ipc/extensionBroker.testKit.js";
import { aHostIdentity } from "../../ipc/extensionHost.testKit.js";
import type { HostedServer } from "../../model/hostedServer.js";
import { Buffer } from "node:buffer";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ExtensionHostEndWire,
	ExtensionHostStateWire,
	HostConfiguration,
	UiHostConnect,
} from "../../ipc/extensionHost.js";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import { parseManifest } from "../../model/extensions/manifestCheck.js";
import type {
	ByteStream,
	NodeProgram,
	StreamEnd,
	StreamRequest,
	ToolchainRuntime,
} from "../runtime/runtime.js";
import { electronShaped } from "../../ipc/eventPort.testKit.js";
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
import { EXTENSION_RESTARTS } from "../../model/restartBudget.js";
import type { SettingsTree } from "../../model/workspaceSettings.js";
import {
	channelOfPort,
	HOST_LINK_PORTS,
	RpcPeer,
} from "../../ipc/extensionHost.js";
import { bothRead, Refusal } from "../../model/refusal.js";
import type { MachineNames } from "../../model/machineName.js";
import { fakeOf } from "../../model/fake.testKit.js";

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
		readonly names: MachineNames,
	) {}

	/** What a program stopped here has said on stderr. */
	stderr = "";
	/** Whether a program here ends when it is stopped. */
	stops = true;

	get runtime(): ToolchainRuntime {
		return fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			id: this.id,
			names: this.names,
			nodeProgram: () => Promise.resolve(this.node),
			environment: () => Promise.resolve({ PATH: "/usr/bin" }),
			spawnStream: (request: StreamRequest) => this.#spawn(request),
		});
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
			if (this.stops)
				resolve({
					code: null,
					signal: "SIGTERM",
					stderr: Buffer.from(this.stderr),
				});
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
				reject(portFailure("unavailable", { reason: bothRead(reason) }));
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
	stderr = "";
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
	lastStderr(): string {
		return this.stderr;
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

/** No extension: the broker's questions are refused (the tests ask them). */
const NO_EXTENSIONS: HostsExtensions = {
	config: () => ({ extensions: [] }),
	deliver: () => Promise.reject(new Error("no extension here")),
	runUi: () => Promise.reject(new Error("no extension here")),
	service: () => Promise.resolve(null),
	files: () => Promise.resolve([]),
	uiHostGone: () => undefined,
};

const TEST_INFO: WorkspacePlaces["info"] = {
	id: aWorkspaceId("w1"),
	label: "w1",
	folder: "/work",
	machine: { kind: "local" },
};

/** The build every fake host here says it is, and main is held to. */
const HOST_DIGEST = "ab".repeat(32);

/** The UI host's hello, of DevHub's own build: what it says before it asks. */
function hello(main: RpcPeer): void {
	main.notify(
		"host/hello",
		aHostIdentity({ roles: ["ui"], pid: 1, digest: HOST_DIGEST }),
	);
}

function setup(
	places: () => Promise<Omit<WorkspacePlaces, "info">>,
	options: {
		inactiveStopMs?: number;
		helloMs?: number;
		stopMs?: number;
		speak?: (main: RpcPeer) => void;
		extensions?: HostsExtensions;
		personSettings?: ExtensionHostsPorts["personSettings"];
		workspaceSettings?: ExtensionHostsPorts["workspaceSettings"];
		programsCovered?: ExtensionHostsPorts["programsCovered"];
		whyUntrusted?: ExtensionHostsPorts["whyUntrusted"];
		waitsForTrust?: ExtensionHostsPorts["waitsForTrust"];
		config?: HostsExtensions["config"];
		languageServers?: ExtensionHostsPorts["languageServers"];
		settingsRefusal?: ExtensionHostsPorts["settingsRefusal"];
		packages?: ExtensionHostsPorts["packages"];
		agents?: ExtensionHostsPorts["agents"];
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
		...(options.helloMs === undefined ? {} : { helloMs: options.helloMs }),
		...(options.stopMs === undefined ? {} : { stopMs: options.stopMs }),
		launchUiHost: () => {
			const ui = new FakeUi(options.speak);
			uis.push(ui);
			return ui;
		},
		extensions: options.extensions ?? NO_EXTENSIONS,
		agents: options.agents ?? (() => ""),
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
		whyUntrusted: options.whyUntrusted ?? (() => Promise.resolve(undefined)),
		waitsForTrust: options.waitsForTrust ?? (() => undefined),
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
		...(options.personSettings === undefined
			? {}
			: { personSettings: options.personSettings }),
		...(options.settingsRefusal === undefined
			? {}
			: { settingsRefusal: options.settingsRefusal }),
		...(options.packages === undefined ? {} : { packages: options.packages }),
		...(options.workspaceSettings === undefined
			? {}
			: { workspaceSettings: options.workspaceSettings }),
	});
	hosts.start();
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
		const machine = new FakePlace("local", {});
		const { hosts, uis } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		const page = new FakePage();
		hosts.attachPage(aWorkspaceId("w1"), page);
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
		const machine = new FakePlace("ssh:box", { host: "box" });
		const container = new FakePlace("container:abc@ssh:box", {
			container: "abc",
			host: "box",
		});
		const { hosts, uis } = setup(() =>
			Promise.resolve({
				machine: machine.runtime,
				toolchain: container.runtime,
			}),
		);
		const page = new FakePage();
		hosts.attachPage(aWorkspaceId("w1"), page);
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
		const machine = new FakePlace("local", {});
		let refuse = true;
		const { hosts } = setup(() =>
			refuse
				? Promise.reject(
						new Refusal(
							"ワークスペース w1 はもう開いていません",
							"このワークスペースはもう開いていません。",
						),
					)
				: Promise.resolve({
						machine: machine.runtime,
						toolchain: machine.runtime,
					}),
		);
		const page = new FakePage();
		hosts.attachPage(aWorkspaceId("w1"), page);
		await expect
			.poll(() => page.last("machine+toolchain"))
			.toEqual({
				roles: ["machine", "toolchain"],
				state: "disconnected",
				message: "このワークスペースはもう開いていません。",
			});
		refuse = false;
		hosts.reconnect(aWorkspaceId("w1"));
		await expect.poll(() => machine.spawned.length).toBe(1);
		hosts.dispose();
	});

	it("say a Node that cannot be had, and are asked again on the next request", async () => {
		const machine = new FakePlace("ssh:old", { host: "old" });
		machine.node = {
			kind: "unavailable",
			reason: {
				message: "glibc 2.17 is too old",
				shown: "glibc が古すぎます。",
			},
		};
		const { hosts } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		const page = new FakePage();
		hosts.attachPage(aWorkspaceId("w1"), page);
		await expect
			.poll(() => page.last("machine+toolchain")?.state)
			.toBe("disconnected");
		expect(page.last("machine+toolchain")?.message).toBe(
			"old で w1 の machine+toolchain ホストを起動できませんでした: glibc が古すぎます。",
		);
		expect(machine.spawned).toHaveLength(0);
		machine.node = { kind: "resolved", path: "/n", environment: {} };
		hosts.reconnect(aWorkspaceId("w1"));
		await expect.poll(() => machine.spawned.length).toBe(1);
		hosts.dispose();
	});

	it("tell the broker, asked for one, that it is up once it is, or why it is not coming, starting a dropped one again", async () => {
		const machine = new FakePlace("local", {});
		const { hosts, uis } = setup(
			() =>
				Promise.resolve({
					machine: machine.runtime,
					toolchain: machine.runtime,
				}),
			{ speak: () => undefined },
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => uis[0]?.main !== undefined).toBe(true);
		const answers: unknown[] = [];
		const ask = (workspace: WorkspaceId) =>
			void uis[0]!
				.main!.request("ext/host", { workspace, role: "machine" })
				.then(({ down }) => answers.push(down));
		ask(aWorkspaceId("w1"));
		await expect.poll(() => machine.spawned.length).toBe(1);
		// Answered at once, so the one before it was heard, and waits.
		ask(aWorkspaceId("elsewhere"));
		await expect.poll(() => answers.length).toBe(1);
		expect(answers[0]).toContain("ワークスペースが閉じている");
		machine.spawned[0]!.drop("the network went");
		await expect.poll(() => answers.length).toBe(2);
		expect(answers[1]).toContain("the network went");
		// Asked again: the host starts again, and is answered for once it is up.
		ask(aWorkspaceId("w1"));
		await expect.poll(() => machine.spawned.length).toBe(2);
		expect(answers).toHaveLength(2);
		const host = new RpcPeer(
			channelOfPort(
				machine.spawned[1]!.request.link!.get(HOST_LINK_PORTS.main)!,
			),
			{ name: "main", anomaly: () => undefined },
		);
		host.notify(
			"host/hello",
			aHostIdentity({
				roles: ["machine", "toolchain"],
				pid: 1,
				digest: HOST_DIGEST,
			}),
		);
		await expect.poll(() => answers.slice(2)).toEqual([null]);
		hosts.dispose();
	});
});

describe("the lifecycle", () => {
	async function started() {
		const machine = new FakePlace("ssh:box", { host: "box" });
		const fixture = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		const page = new FakePage();
		fixture.hosts.attachPage(aWorkspaceId("w1"), page);
		await expect.poll(() => machine.spawned.length).toBe(1);
		return { ...fixture, machine, page };
	}

	it("restarts a host that dies, 5 times in 3 minutes, then leaves it down with its last stderr", async () => {
		const { hosts, machine, page, advance } = await started();
		for (let death = 1; death <= EXTENSION_RESTARTS.restarts; death += 1) {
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
			"box の w1 の machine+toolchain ホストが終了コード 7 で終了しました: first\nTypeError: no\n    at host.js:1（再起動の上限に達しました: 3 分間に 5 回）",
		);
		expect(machine.spawned).toHaveLength(EXTENSION_RESTARTS.restarts + 1);
		// Each restart handed the page a new end, newer than the last.
		const generations = page.ends
			.filter((end) => end.peer.kind === "host")
			.map((end) => end.generation);
		expect(generations).toEqual([...generations].sort((a, b) => a - b));
		expect(generations).toHaveLength(EXTENSION_RESTARTS.restarts + 1);
		hosts.dispose();
	});

	it("forgets deaths older than 3 minutes", async () => {
		const { hosts, machine, advance } = await started();
		for (let death = 1; death <= EXTENSION_RESTARTS.restarts + 2; death += 1) {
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
			"box の w1 の machine+toolchain ホストとの接続が切れました: マシンを使用できません。ssh: connect to host box: Connection refused",
		);
		expect(machine.spawned).toHaveLength(1);
		hosts.reconnectDropped();
		await expect.poll(() => machine.spawned.length).toBe(2);
		hosts.dispose();
	});

	it("says nothing is lost of a host it ends itself, though its stream fails as DevHub goes", async () => {
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { hosts, machine, log } = await started();
		hosts.dispose();
		machine.spawned[0]!.drop("could not be started: DevHub is quitting");
		await loopTurn();
		expect(warned).not.toHaveBeenCalled();
		expect(log).toEqual([]);
		warned.mockRestore();
	});

	it("keeps the hosts when the page goes, starts new ones for a page that starts again, and ends them with the Workspace, none as a restart", async () => {
		const { hosts, machine, page, log } = await started();
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		hosts.detachPage(aWorkspaceId("w1"), page);
		expect(machine.spawned[0]!.cancelled()).toBe(false);
		hosts.attachPage(aWorkspaceId("w1"), page);
		await expect.poll(() => machine.spawned.length).toBe(2);
		expect(machine.spawned[0]!.cancelled()).toBe(true);
		hosts.sync([aWorkspaceId("w1")], new Set());
		expect(machine.spawned[1]!.cancelled()).toBe(false);
		hosts.sync([], new Set());
		expect(machine.spawned[1]!.cancelled()).toBe(true);
		await Promise.resolve();
		expect(machine.spawned).toHaveLength(2);
		expect(log).toEqual([]);
		hosts.dispose();
	});

	it("tell the broker once of a Workspace whose Agents changed", async () => {
		const machine = new FakePlace("local", {});
		const agents: Record<string, string> = { w1: "one", w2: "two" };
		const told: string[] = [];
		const { hosts, uis } = setup(
			() =>
				Promise.resolve({
					machine: machine.runtime,
					toolchain: machine.runtime,
				}),
			{
				agents: (workspace) => agents[workspace] ?? "",
				speak: (main) => {
					main.on("broker/agentsChanged", ({ workspace }) => {
						told.push(workspace);
					});
				},
			},
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => uis[0]?.main).toBeDefined();
		// Opened: nobody was told what its Agents were before.
		hosts.sync(
			[aWorkspaceId("w1"), aWorkspaceId("w2")],
			new Set([aWorkspaceId("w1")]),
		);
		agents["w2"] = "two, three";
		hosts.sync(
			[aWorkspaceId("w1"), aWorkspaceId("w2")],
			new Set([aWorkspaceId("w1")]),
		);
		hosts.sync(
			[aWorkspaceId("w1"), aWorkspaceId("w2")],
			new Set([aWorkspaceId("w1")]),
		);
		await expect.poll(() => told).toEqual(["w2"]);
		agents["w1"] = "";
		hosts.sync(
			[aWorkspaceId("w1"), aWorkspaceId("w2")],
			new Set([aWorkspaceId("w1")]),
		);
		await expect.poll(() => told).toEqual(["w2", "w1"]);
		hosts.dispose();
	});

	it("start with the Workspace, before its page, and hand the page their ends when it comes", async () => {
		const machine = new FakePlace("local", {});
		const { hosts, uis } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		expect(uis).toHaveLength(1);
		const page = new FakePage();
		hosts.attachPage(aWorkspaceId("w1"), page);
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
		for (let death = 0; death <= EXTENSION_RESTARTS.restarts; death += 1)
			uis.at(-1)!.exit(1);
		expect(uis).toHaveLength(EXTENSION_RESTARTS.restarts + 1);
		expect(page.last("ui")).toEqual({
			roles: ["ui"],
			state: "down",
			message:
				"UI ホストが終了コード 1 で終了しました（再起動の上限に達しました: 3 分間に 5 回）",
		});
		hosts.dispose();
	});

	it("starts a UI host that is down once more when a page host asks for its port, and tells it if that one dies too", async () => {
		const { hosts, uis } = await started();
		const side = new FakePage();
		hosts.attachSide(aWorkspaceId("w1"), side);
		for (let death = 0; death <= EXTENSION_RESTARTS.restarts; death += 1)
			uis.at(-1)!.exit(1);
		const down = uis.length;
		expect(side.last("ui")?.state).toBe("down");
		const ports = side.ends.length;
		hosts.attachSide(aWorkspaceId("w1"), side);
		expect(uis).toHaveLength(down + 1);
		expect(side.last("ui")?.state).toBe("starting");
		expect(side.ends).toHaveLength(ports + 1);
		// Its restarts are spent still: this death is the last too.
		uis.at(-1)!.exit(1);
		expect(uis).toHaveLength(down + 1);
		expect(side.last("ui")?.state).toBe("down");
		hosts.dispose();
	});
});

describe("a host that says nothing", () => {
	it.each([
		["with its last stderr", true, ": loading\nwaiting for a lock"],
		["though it does not end", false, ": まだ終了していません"],
	])(
		"is ended at the deadline, told to everyone who waits %s, and started again when asked for",
		async (_what, stops, why) => {
			const machine = new FakePlace("ssh:box", { host: "box" });
			machine.stderr = "loading\nwaiting for a lock\n";
			machine.stops = stops;
			const { hosts, uis } = setup(
				() =>
					Promise.resolve({
						machine: machine.runtime,
						toolchain: machine.runtime,
					}),
				{ speak: hello, helloMs: 300, stopMs: 50 },
			);
			const page = new FakePage();
			hosts.attachPage(aWorkspaceId("w1"), page);
			await expect.poll(() => machine.spawned.length).toBe(1);
			const ask = () =>
				uis[0]!.main!.request("ext/host", {
					workspace: aWorkspaceId("w1"),
					role: "machine",
				});
			const said = `box の w1 の machine+toolchain ホストが起動から 0.3 秒たっても応答しないため、停止しました${why}`;
			await expect(Promise.all([ask(), ask()])).resolves.toEqual([
				{ down: said },
				{ down: said },
			]);
			expect(machine.spawned[0]!.cancelled()).toBe(true);
			expect(page.last("machine+toolchain")).toMatchObject({
				state: "disconnected",
				message: said,
			});
			const again = ask();
			await expect.poll(() => machine.spawned.length).toBe(2);
			const host = new RpcPeer(
				channelOfPort(
					machine.spawned[1]!.request.link!.get(HOST_LINK_PORTS.main)!,
				),
				{ name: "main", anomaly: () => undefined },
			);
			hello(host);
			await expect(again).resolves.toEqual({ down: null });
			// Its deadline went with its hello.
			await new Promise((done) => setTimeout(done, 350));
			expect(page.last("machine+toolchain")?.state).toBe("running");
			expect(machine.spawned).toHaveLength(2);
			hosts.dispose();
		},
	);

	it("is the UI host too: ended, down with its last stderr, and started again when a page asks for its port", async () => {
		const machine = new FakePlace("local", {});
		const { hosts, uis } = setup(
			() =>
				Promise.resolve({
					machine: machine.runtime,
					toolchain: machine.runtime,
				}),
			{ helloMs: 50 },
		);
		const side = new FakePage();
		hosts.attachSide(aWorkspaceId("w1"), side);
		uis[0]!.stderr = "waiting for a lock\n";
		await expect
			.poll(() => side.last("ui"))
			.toEqual({
				roles: ["ui"],
				state: "down",
				message:
					"UI ホストが起動から 0.1 秒たっても応答しないため、停止しました: waiting for a lock",
			});
		expect(uis[0]!.killed).toBe(true);
		hosts.attachSide(aWorkspaceId("w1"), side);
		expect(uis).toHaveLength(2);
		expect(side.last("ui")?.state).toBe("starting");
		hosts.dispose();
	});
});

describe("a host of another build", () => {
	const OTHER = "cd".repeat(32);

	it("stops a Workspace's host whose host.js is not DevHub's, tells it nothing, and leaves it down", async () => {
		const machine = new FakePlace("ssh:box", { host: "box" });
		const { hosts } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		const page = new FakePage();
		hosts.attachPage(aWorkspaceId("w1"), page);
		await expect.poll(() => machine.spawned.length).toBe(1);
		const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		rpc.notify(
			"host/hello",
			aHostIdentity({ roles: ["machine", "toolchain"], pid: 1, digest: OTHER }),
		);
		const configuration = rpc.request("host/configuration", null);
		// Not answered: refused, or its port closed first.
		await expect(configuration).rejects.toThrow();
		await expect.poll(() => page.last("machine+toolchain")?.state).toBe("down");
		expect(page.last("machine+toolchain")?.message).toBe(
			`w1 の machine+toolchain ホストはこの DevHub のものと違う host.js で動いているため（sha256 ${OTHER.slice(0, 16)}…、この DevHub のものは ${HOST_DIGEST.slice(0, 16)}…）、停止し、起動し直しません。このマシンなら DevHub を開き直してください（動いている間に host.js が変わりました）。ホストやコンテナなら、そのデータフォルダから extension-host/${HOST_DIGEST.slice(0, 16)} を消すと、次の起動で配り直します`,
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
				main.notify(
					"host/hello",
					aHostIdentity({ roles: ["ui"], pid: 1, digest: OTHER }),
				);
				// Heard at once: it fails before the test looks.
				configuration = main.request("host/configuration", null).then(
					() => "answered",
					() => "not answered",
				);
			},
		});
		const page = new FakePage();
		hosts.attachPage(aWorkspaceId("w1"), page);
		await expect.poll(() => page.last("ui")?.state).toBe("down");
		// Not answered: refused, or its port closed first.
		await expect(configuration).resolves.toBe("not answered");
		expect(uis[0]?.killed).toBe(true);
		expect(failures).toEqual([
			expect.stringMatching(
				/^-: UI ホストはこの DevHub のものと違う host\.js で動いているため/u,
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
		rpc.notify(
			"host/hello",
			aHostIdentity({
				roles: ["machine", "toolchain"],
				pid: 1,
				digest: HOST_DIGEST,
			}),
		);
		return heard;
	}

	it("stops an inactive Workspace's parts and servers, brings them back when it is active, and shows a part that did not come back", async () => {
		const machine = new FakePlace("local", {});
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
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		hosts.attachPage(aWorkspaceId("w1"), page);
		await expect.poll(() => machine.spawned.length).toBe(1);
		const heard = speakAsHost(machine.spawned[0]!);
		await expect
			.poll(() => page.last("machine+toolchain")?.state)
			.toBe("running");
		hosts.sync([aWorkspaceId("w1")], new Set());
		// Active again before the time: nothing stops.
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(heard).toEqual([]);
		hosts.sync([aWorkspaceId("w1")], new Set());
		await expect.poll(() => heard).toEqual(["suspend"]);
		expect(broker).toEqual(["suspend w1"]);
		expect(machine.spawned[0]!.cancelled()).toBe(false);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => heard).toEqual(["suspend", "resume"]);
		expect(broker).toEqual(["suspend w1", "resume w1"]);
		await expect
			.poll(() => failures)
			.toEqual(["w1: the toolchain part of Fixture did not start"]);
		hosts.dispose();
	});

	it("says a host that is down while no page is there to show it", async () => {
		const machine = new FakePlace("local", {});
		const { hosts, failures } = setup(() =>
			Promise.resolve({ machine: machine.runtime, toolchain: machine.runtime }),
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		for (let death = 0; death <= EXTENSION_RESTARTS.restarts; death++) {
			await expect.poll(() => machine.spawned.length).toBe(death + 1);
			machine.spawned[death]!.exit({ code: 1 });
		}
		await expect.poll(() => failures.length).toBe(1);
		expect(failures[0]).toContain("再起動の上限に達しました");
		hosts.dispose();
	});
});

describe("the UI host's servers", () => {
	it("are the ui parts' approved servers, ${node} this Mac's, sent again after an approval and a change", async () => {
		const machine = new FakePlace("local", {});
		const manifest = parseManifest(
			JSON.stringify({
				name: "ghost",
				title: "Ghost",
				version: "1.0.0",
				apiVersion: 5,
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
		// Not allowed for `ui` yet (Settings ▸ Extensions' Allow is main's).
		let approved: BrokerExtension["approved"] = {};
		const ghost = (): BrokerExtension =>
			aBrokerExtension({
				repository: "o/ghost",
				manifest: manifest.manifest,
				tag: "v1",
				approved,
				directory: "/mac/extensions/ghost",
			});
		const told: unknown[] = [];
		let configuration: Promise<HostConfiguration> | undefined;
		let folder: Promise<{ folder: string | null }> | undefined;
		const { hosts } = setup(
			() =>
				Promise.resolve({
					machine: machine.runtime,
					toolchain: machine.runtime,
				}),
			{
				extensions: {
					...NO_EXTENSIONS,
					config: () => ({ extensions: [ghost()] }),
				},
				speak: (main) => {
					main.on("host/servers", ({ servers }) => told.push(servers));
					hello(main);
					configuration = main.request("host/configuration", null);
					folder = main.request("host/folder", {
						workspace: aWorkspaceId("w1"),
					});
				},
			},
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => configuration).toBeDefined();
		// Not approved yet: not run.
		expect((await configuration!).servers).toEqual([]);
		expect(await folder!).toEqual({ folder: "/work" });
		hosts.reconfigure();
		await expect.poll(() => told).toEqual([[]]);
		// Allowed: the extensions changed, and the servers are told.
		approved = { ui: ["languages", "host.exec"] };
		hosts.reconfigure();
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
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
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
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		const configurations: Promise<HostConfiguration>[] = [];
		const { hosts, failures, unread, log } = setup(
			() => new Promise(() => undefined),
			{
				personSettings: () =>
					++reads === 2
						? Promise.reject(new Error("EIO: i/o error, read"))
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
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => configurations.length).toBe(3);
		const [first, second, third] = await Promise.all(configurations);
		expect(first!.workspaceSettings).toEqual({ gopls: { staticcheck: true } });
		expect(second!.workspaceSettings).toEqual({ gopls: { staticcheck: true } });
		expect(third!.workspaceSettings).toEqual({ gopls: { staticcheck: false } });
		const line =
			"UI ホスト の設定を読めなかったため、言語サーバーは前回の設定で起動します: ディスクの読み書きに失敗しました";
		// A standing notice of its own, down once a read succeeds again.
		expect(unread).toEqual([
			["-", line],
			["-", undefined],
		]);
		expect(failures).toEqual([]);
		expect(log).toContain(line);
		// What the file system said is on main's log.
		expect(warned.mock.calls).toEqual([
			[
				"[devhub] the settings of the extensions' host were not read: EIO: i/o error, read",
			],
		]);
		warned.mockRestore();
		hosts.dispose();
	});

	it("tells the broker a Workspace's settings changed (decision 23)", async () => {
		const told: unknown[] = [];
		const machine = new FakePlace("local", {});
		const place = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
		const { hosts, uis } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				speak: (main) => {
					main.on("broker/workspaceSettings", (params) => told.push(params));
				},
			},
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => uis[0]?.main).toBeDefined();
		hosts.workspaceSettingsChanged(aWorkspaceId("w1"), {
			ruff: { path: ["/x"] },
		});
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
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => main).toBeDefined();
		await expect(
			main!.request("broker/settingsTree", { workspace: aWorkspaceId("w1") }),
		).resolves.toEqual({ docker: { log_tail: 50 } });
		await expect(
			main!.request("broker/settingsTree", { workspace: null }),
		).resolves.toEqual({ copilot: { proxy: "p" } });
		hosts.dispose();
	});
});

describe("programs in an untrusted folder (A program in a folder)", () => {
	it("does not start a server whose program is in one, leaves out such a default, says so for the Workspace, and builds them again when trust changes", async () => {
		const machine = new FakePlace("local", {});
		const place = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
		let trusted = false;
		let treeReads = 0;
		const asked: [string | undefined, readonly string[], string][] = [];
		const server = (
			name: string,
			command: readonly string[],
			settings: SettingsTree = {},
			source: HostedServer["source"] = { kind: "settings" },
		): HostedServer =>
			aHostedServer({ name, source, command, languages: ["python"], settings });
		const { hosts, serverProblems } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				languageServers: () =>
					Promise.resolve([
						server("relative", ["bin/server", "--stdio"]),
						server("bare", ["gopls"]),
						{
							...server("packaged", []),
							unavailable: "パッケージ x を用意できませんでした",
						},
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
								? "ワークスペースのフォルダ /work の中にあり、そのフォルダは信頼されていません"
								: undefined,
						),
					);
				},
			},
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		const resent: (readonly HostedServer[])[] = [];
		const order: string[] = [];
		rpc.on("host/servers", ({ servers }) => {
			resent.push(servers);
			order.push("servers");
		});
		rpc.on("host/recheck", () => order.push("recheck"));
		rpc.notify(
			"host/hello",
			aHostIdentity({
				roles: ["machine", "toolchain"],
				pid: 1,
				digest: HOST_DIGEST,
			}),
		);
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
				'言語サーバー relative は "bin/server" を実行しますが、ワークスペースのフォルダ /work の中にあり、そのフォルダは信頼されていません。そのため起動しません',
				{},
			],
			["bare", undefined, {}],
			["packaged", "パッケージ x を用意できませんでした", {}],
			["py", undefined, { other: 1 }],
		]);
		// What runs is the path judged, not one its root would resolve.
		expect(servers[0]!.command).toEqual(["/work/bin/server", "--stdio"]);
		expect(servers[1]!.command).toEqual(["gopls"]);
		expect(serverProblems.at(-1)).toEqual([
			"w1",
			"machine+toolchain host",
			[
				"[editor.language_servers.packaged]: パッケージ x を用意できませんでした",
				'[editor.language_servers.relative]: 言語サーバー relative は "bin/server" を実行しますが、ワークスペースのフォルダ /work の中にあり、そのフォルダは信頼されていません。そのため起動しません',
				`o/py のマニフェスト: 言語サーバー py の既定値 "ruff.interpreter" は ".venv/bin/python" を指していますが、ワークスペースのフォルダ /work の中にあり、そのフォルダは信頼されていません。リポジトリにあるプログラムが実行されてしまうため、使いません`,
			],
		]);
		// What the host says does not run is said for a server the person
		// declared, never for an extension's own, and goes when it runs.
		const missing = (name: string) => ({
			server: name,
			message: `${name} が PATH にありません`,
			reason: `プログラム ${name} が PATH にありません`,
		});
		rpc.notify("host/serverFailures", {
			failures: [missing("bare"), missing("py")],
		});
		await expect
			.poll(() => serverProblems.at(-1))
			.toEqual([
				"w1",
				"machine+toolchain host running",
				["[editor.language_servers.bare]: bare が PATH にありません"],
			]);
		rpc.notify("host/serverFailures", { failures: [missing("py")] });
		await expect
			.poll(() => serverProblems.at(-1))
			.toEqual(["w1", "machine+toolchain host running", []]);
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
			["packaged", "パッケージ x を用意できませんでした", {}],
			[
				"py",
				undefined,
				{ ruff: { interpreter: [".venv/bin/python"] }, other: 1 },
			],
		]);
		expect(serverProblems.at(-1)).toEqual([
			"w1",
			"machine+toolchain host",
			[
				"[editor.language_servers.packaged]: パッケージ x を用意できませんでした",
			],
		]);
		// Then each running server is asked about again.
		await expect.poll(() => order).toEqual(["servers", "recheck"]);
		// Not trusted again: refused again.
		trusted = false;
		await hosts.trustChanged();
		await expect.poll(() => resent.length).toBe(2);
		expect(resent[1]![0]!.unavailable).toMatch(
			/信頼されていません。そのため起動しません$/u,
		);
		hosts.dispose();
	});

	it("judges each program a host asks about just before its spawn, in its place's frame, a package's own exempt", async () => {
		const machine = new FakePlace("local", {});
		const place = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
		let cloned = false;
		let changeTrust = 0;
		let dropped = false;
		const deliveredAsked: (readonly boolean[])[] = [];
		const asked: (readonly string[])[] = [];
		const wire = (
			name: string,
			command: readonly string[],
			extra: Partial<HostedServer> = {},
		): HostedServer =>
			aHostedServer({
				name,
				source: { kind: "part", extension: "o/x" },
				command,
				languages: ["python"],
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
								? "信頼されていない作業ツリーの中にあります"
								: undefined,
						),
					);
				},
			},
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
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
			(
				await rpc.request("host/program", {
					server,
					root: "/work",
					argv,
					programs,
				})
			).refused?.reason ?? null;
		// Not this DevHub's build said yet: told nothing.
		await expect(program("bare", ["/usr/bin/gopls"])).rejects.toThrow(
			/has not said it is this DevHub's build/u,
		);
		rpc.notify(
			"host/hello",
			aHostIdentity({
				roles: ["machine", "toolchain"],
				pid: 1,
				digest: HOST_DIGEST,
			}),
		);
		await rpc.request("host/configuration", null);
		asked.length = 0;
		// The name as the host found it on PATH.
		expect(await program("bare", ["/home/me/clone/gopls"])).toBeNull();
		// A clone that appears there after it was last judged (and the
		// folder's trust taken back after the servers were sent): refused
		// at the next spawn, the same path asked about again.
		cloned = true;
		expect(await program("bare", ["/home/me/clone/gopls"])).toBe(
			'プログラム "/home/me/clone/gopls": 信頼されていない作業ツリーの中にあります',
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
			/信頼されていない作業ツリーの中にあります$/u,
		);
		// A word that named `${root}`, by its text wherever a part's
		// resolveLaunch put it, and every absolute word: judged.
		asked.length = 0;
		expect(
			await program("rooted", ["/ext/ls", "--stdio", "--root=/work/sub"]),
		).toBe(
			'引数 "/work/--root=/work/sub": 信頼されていない作業ツリーの中にあります',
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
			'引数 "/home/me/clone/p.so": 信頼されていない作業ツリーの中にあります',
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
				'[editor.language_servers.bare]: 言語サーバー bare は実行しません: 引数 "/home/me/clone/p.so": 信頼されていない作業ツリーの中にあります',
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
			"確かめるたびに、信頼するフォルダが変わりました（3 回）",
		);
		// The programs its settings name, as the host gives them.
		expect(
			await program(
				"bare",
				["/usr/bin/gopls"],
				[{ key: "ruff.interpreter", value: "/work/.venv/bin/python" }],
			),
		).toBe(
			'ruff.interpreter が指すプログラム "/work/.venv/bin/ruff": 信頼されていない作業ツリーの中にあります',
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
			/^言語サーバー rooted は "--root=\/work\/sub" を実行しますが、信頼されていない作業ツリーの中にあります。そのため起動しません$/u,
		);
		expect(spawnSaid("rooted")).toEqual([]);
		expect(
			serverProblems
				.filter(([, source]) => source === "machine+toolchain host")
				.at(-1)?.[2],
		).toEqual([
			'o/x のマニフェスト: 言語サーバー rooted は "--root=/work/sub" を実行しますが、信頼されていない作業ツリーの中にあります。そのため起動しません',
		]);
		// One it was not given, and a program not found as a path.
		expect(await program("other", ["/usr/bin/x"])).toBe(
			"DevHub はこのホストに other という言語サーバーを渡していません",
		);
		// Not given (or no longer, once judged): no problem said for it.
		expect(spawnSaid("other")).toBeUndefined();
		expect(await program("bare", ["./gopls"])).toBe(
			'プログラム "./gopls" が絶対パスではありません',
		);
		hosts.dispose();
	});

	it("judges a container's programs as the container names them, through mounts that are not the same path", async () => {
		const machine = new FakePlace("local", {});
		const container = new FakePlace("container:abc", { container: "abc" });
		const machinePlace = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
		const paths = pathMapFromMounts([
			{ type: "bind", source: "/work", destination: "/workspaces/w" },
		]);
		const containerPlace = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...container.runtime,
			paths,
		});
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
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => container.spawned.length).toBe(1);
		const port = container.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		rpc.notify(
			"host/hello",
			aHostIdentity({ roles: ["toolchain"], pid: 1, digest: HOST_DIGEST }),
		);
		const { servers } = await rpc.request("host/configuration", null);
		// Judged, and run, as the container's path: the machine's would not
		// be there.
		expect(asked).toEqual([["w1", ["/workspaces/w/bin/server"], "toolchain"]]);
		expect(servers[0]!.command).toEqual(["/workspaces/w/bin/server"]);
		expect(
			(
				await rpc.request("host/program", {
					root: "/work",
					server: "relative",
					argv: ["/workspaces/w/bin/server"],
					programs: [
						{ key: "ruff.path", value: "/workspaces/w/.venv/bin/ruff" },
					],
				})
			).refused?.reason ?? null,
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
		const machine = new FakePlace("local", {});
		const container = new FakePlace("container:abc", { container: "abc" });
		const machinePlace = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
		const containerPlace = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...container.runtime,
			paths: pathMapFromMounts([
				{ type: "bind", source: "/elsewhere", destination: "/e" },
			]),
		});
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
							trusted ? undefined : "フォルダ /work は信頼されていません",
						),
					);
				},
			},
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => container.spawned.length).toBe(1);
		const port = container.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		rpc.notify(
			"host/hello",
			aHostIdentity({ roles: ["toolchain"], pid: 1, digest: HOST_DIGEST }),
		);
		await rpc.request("host/configuration", null);
		const program = async () =>
			(
				await rpc.request("host/program", {
					root: "/work",
					server: "bare",
					argv: ["/usr/bin/gopls"],
					programs: [],
				})
			).refused?.reason ?? null;
		expect(await program()).toBe(
			`プログラム "/usr/bin/gopls": ワークスペースのフォルダ /work がコンテナ abc にマウントされていないため、そこのプログラムはフォルダの中にあるものとして扱います: フォルダ /work は信頼されていません`,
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
				apiVersion: 5,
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
		const ghost: BrokerExtension = aBrokerExtension({
			repository: "o/ghost",
			manifest: manifest.manifest,
			tag: "v1",
			approved: { ui: ["languages", "host.exec"] },
			directory: "/mac/extensions/ghost",
		});
		const machine = new FakePlace("local", {});
		const place = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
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
								? "信頼されていない作業ツリーの中にあります"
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
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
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
			(
				await main.request("host/program", {
					server,
					root: "/work",
					argv,
					programs,
				})
			).refused?.reason ?? null;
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
			'ruff.path が指すプログラム "/home/me/clone/ruff": 信頼されていない作業ツリーの中にあります',
		);
		expect(
			await program(
				"ghost",
				["/app/Electron"],
				[{ key: "ruff.path", value: "${workspaceFolder}/ruff" }],
			),
		).toBe(
			'ruff.path が指す "${workspaceFolder}/ruff" はワークスペースのフォルダの中ですが、このホストにはワークスペースのフォルダがありません',
		);
		expect(await program("other", ["/usr/bin/x"])).toBe(
			"DevHub はこのホストに other という言語サーバーを渡していません",
		);
		hosts.dispose();
	});

	it("tells every host again when trust changes, one that fails said for its Workspace and the others still told", async () => {
		const machine = new FakePlace("local", {});
		const container = new FakePlace("container:abc", { container: "abc" });
		const machinePlace = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
		const containerPlace = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...container.runtime,
			paths: pathMapFromMounts([
				{ type: "bind", source: "/work", destination: "/work" },
			]),
		});
		let failMachine = false;
		const { hosts, serverProblems } = setup(
			() =>
				Promise.resolve({ machine: machinePlace, toolchain: containerPlace }),
			{
				languageServers: (_workspace, roles) =>
					failMachine && roles.includes("machine")
						? Promise.reject(
								portFailure("unavailable", {
									reason: {
										message: "ssh: connect to host box: No route to host",
										shown: "box に接続できません。",
									},
								}),
							)
						: Promise.resolve([]),
			},
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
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
			rpc.notify(
				"host/hello",
				aHostIdentity({
					roles: [name as "machine" | "toolchain"],
					pid: 1,
					digest: HOST_DIGEST,
				}),
			);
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
				"信頼: 信頼が変わった後に言語サーバーを判断し直せなかったため、それぞれ起動するときに確かめます: マシンを使用できません。box に接続できません。",
			],
		]);
		hosts.dispose();
	});

	it("forwards a restart the settings ask for to each of the Workspace's hosts, its servers sent first, and every change in the order it came", async () => {
		const machine = new FakePlace("local", {});
		const place = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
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
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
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
		rpc.notify(
			"host/hello",
			aHostIdentity({
				roles: ["machine", "toolchain"],
				pid: 1,
				digest: HOST_DIGEST,
			}),
		);
		await rpc.request("host/configuration", null);
		hosts.workspaceSettingsChanged(aWorkspaceId("w1"), { a: 1 });
		hosts.workspaceSettingsChanged(aWorkspaceId("w1"), {}, true);
		hosts.workspaceSettingsChanged(aWorkspaceId("w1"), { b: 2 });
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

	it("sends a Workspace's host its servers again when the settings change, with a refused file said beside them, and once a package is installed", async () => {
		const machine = new FakePlace("local", {});
		const place = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
		let refusal: string | undefined;
		let names: string[] = [];
		let installed: (() => void) | undefined;
		let changed: (() => void) | undefined;
		const tryAgain = vi.fn();
		const lookAgain = vi.fn();
		const { hosts } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				languageServers: (_workspace, _roles, _place, done) => {
					installed = done;
					return Promise.resolve(
						names.map((name) => ({
							name,
							source: { kind: "settings" as const },
							command: [name],
							languages: ["go"],
							rootMarkers: [],
							rootRequired: false,
							disable: [],
							settings: {},
							initOptions: {},
						})),
					);
				},
				settingsRefusal: () => refusal,
				packages: {
					installed: () => Promise.reject(new Error("no part asks for one")),
					tryAgain,
					lookAgain,
					onDidChange: (listener) => {
						changed = listener;
					},
				},
			},
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
		if (port === undefined) throw new Error("no control port");
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "host",
			anomaly: () => undefined,
		});
		const told: unknown[] = [];
		rpc.on("host/servers", ({ servers, problems }) =>
			told.push([servers.map((one) => one.name), problems ?? []]),
		);
		rpc.notify(
			"host/hello",
			aHostIdentity({
				roles: ["machine", "toolchain"],
				pid: 1,
				digest: HOST_DIGEST,
			}),
		);
		expect((await rpc.request("host/configuration", null)).servers).toEqual([]);
		// A Workspace opened: a package that failed before is looked for anew.
		expect(tryAgain).toHaveBeenCalledOnce();
		// `[editor.language_servers.gopls]` added while the host runs.
		names = ["gopls"];
		hosts.reconfigure();
		await expect.poll(() => told).toEqual([[["gopls"], []]]);
		// The file refused: the servers are what DevHub runs on, and why.
		refusal = "settings.toml: editor は拒否されました: unknown_key";
		hosts.reconfigure();
		await expect
			.poll(() => told.at(-1))
			.toEqual([
				["gopls"],
				["settings.toml: editor は拒否されました: unknown_key"],
			]);
		// A package installed after the host was answered: told again.
		refusal = undefined;
		installed!();
		await expect.poll(() => told.at(-1)).toEqual([["gopls"], []]);
		// One that failed tried again: done once every host has been told.
		names = ["gopls", "taplo"];
		await hosts.serversAgain();
		await expect.poll(() => told.at(-1)).toEqual([["gopls", "taplo"], []]);
		// A file of one that does not run opened: its package looked for again,
		// and every host told once that came out otherwise.
		rpc.notify("host/serversWanted", { servers: ["taplo"] });
		await expect.poll(() => lookAgain.mock.calls).toEqual([[place, ["taplo"]]]);
		names = ["taplo"];
		changed!();
		await expect.poll(() => told.at(-1)).toEqual([["taplo"], []]);
		hosts.dispose();
	});

	it.each(["the machine", "a container"])(
		"starts no language server while the folder is not trusted, whatever its program, and each at once when it is (on %s)",
		async (on) => {
			const machine = new FakePlace("local", {});
			const box = new FakePlace("box", {});
			const place = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
				...machine.runtime,
				paths: IDENTITY_PATH_MAP,
			});
			const toolchain =
				on === "the machine"
					? place
					: fakeOf<ToolchainRuntime>("ToolchainRuntime", {
							...box.runtime,
							paths: IDENTITY_PATH_MAP,
						});
			let untrusted: string | undefined = "フォルダ /work を信頼していないため";
			const waits: unknown[] = [];
			const { hosts, serverProblems } = setup(
				() => Promise.resolve({ machine: place, toolchain }),
				{
					// The program is the machine's own: nothing of the folder.
					languageServers: (_workspace, roles) =>
						Promise.resolve(
							roles.includes("toolchain")
								? [
										{
											name: "gopls",
											source: { kind: "settings" },
											command: ["/usr/bin/gopls"],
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
					whyUntrusted: (_workspace, asked) =>
						Promise.resolve(
							untrusted !== undefined
								? { reason: bothRead(untrusted) }
								: asked === undefined
									? undefined
									: {
											reason: bothRead(
												"リポジトリ /other/clone を信頼していないため",
											),
											other: {
												folder: asked.root,
												trust: { unknown: "" },
												asked,
											},
										},
						),
					waitsForTrust: (...given) => waits.push(given),
				},
			);
			hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
			const runs = on === "the machine" ? machine : box;
			await expect.poll(() => runs.spawned.length).toBe(1);
			const port = runs.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
			if (port === undefined) throw new Error("no control port");
			const rpc = new RpcPeer(channelOfPort(port), {
				name: "host",
				anomaly: () => undefined,
			});
			const resent: (string | undefined)[] = [];
			rpc.on("host/servers", ({ servers }) =>
				resent.push(...servers.map((one) => one.untrusted)),
			);
			rpc.notify(
				"host/hello",
				aHostIdentity({
					roles:
						on === "the machine" ? ["machine", "toolchain"] : ["toolchain"],
					pid: 1,
					digest: HOST_DIGEST,
				}),
			);
			const { servers } = await rpc.request("host/configuration", null);
			expect(servers.map((one) => one.untrusted)).toEqual([untrusted]);
			rpc.notify("host/serversWanted", { servers: ["gopls"] });
			await expect.poll(() => waits).toEqual([["w1", { servers: ["gopls"] }]]);

			// Trusted: sent as one that runs, and its spawn allowed.
			untrusted = undefined;
			await hosts.trustChanged();
			await expect.poll(() => resent).toEqual([undefined]);
			const asked = {
				server: "gopls",
				root: "/work",
				argv: ["/usr/bin/gopls"],
				programs: [],
			};
			expect(await rpc.request("host/program", asked)).toEqual({
				refused: null,
			});

			// A file of another repository: what the server would run is that
			// one's, whose own trust it needs. It is no fault of the server.
			expect(
				await rpc.request("host/program", { ...asked, root: "/other/clone" }),
			).toEqual({
				refused: {
					kind: "untrusted",
					reason: "リポジトリ /other/clone を信頼していないため",
					folder: "/other/clone",
				},
			});
			expect(waits.at(-1)).toEqual([
				"w1",
				{
					servers: ["gopls"],
					other: {
						folder: "/other/clone",
						trust: { unknown: "" },
						asked: {
							root: "/other/clone",
							where: "machine",
						},
					},
				},
			]);

			// Not any more, before the host was sent its servers again: the
			// spawn is where it is refused, and it is no fault of the server.
			untrusted = "フォルダ /work を信頼していないため";
			expect(await rpc.request("host/program", asked)).toEqual({
				refused: { kind: "untrusted", reason: untrusted, folder: null },
			});
			expect(serverProblems.flatMap(([, , problems]) => problems)).toEqual([]);
			hosts.dispose();
		},
	);

	it("starts a part that can run the folder's code only where the folder is trusted, and one that only draws anywhere", async () => {
		const machine = new FakePlace("local", {});
		const place = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
			...machine.runtime,
			paths: IDENTITY_PATH_MAP,
		});
		const extension = (name: string, exec: readonly string[]) => {
			const parsed = parseManifest(
				JSON.stringify({
					name,
					title: name,
					version: "1.0.0",
					apiVersion: 5,
					parts: {
						machine: {
							main: "dist/machine.js",
							capabilities: [],
							node: { exec, fs: { read: ["${root}"] } },
						},
					},
				}),
			);
			if (!parsed.ok) throw new Error(JSON.stringify(parsed));
			return {
				repository: `me/${name}`,
				manifest: parsed.manifest,
				tag: "v1",
				approved: {},
				grants: [],
				directory: `/${name}`,
				secrets: {},
			};
		};
		let untrusted: string | undefined =
			"フォルダ /work を信頼していないため、起動していません";
		const waits: unknown[] = [];
		const { hosts, uis } = setup(
			() => Promise.resolve({ machine: place, toolchain: place }),
			{
				extensions: {
					...NO_EXTENSIONS,
					config: () => ({
						extensions: [extension("runs", ["make"]), extension("draws", [])],
					}),
					deliver: (repository) => Promise.resolve(`/there/${repository}`),
				},
				whyUntrusted: () =>
					Promise.resolve(
						untrusted === undefined
							? undefined
							: { reason: { message: "For an Agent", shown: untrusted } },
					),
				waitsForTrust: (...given) => waits.push(given),
				speak: () => undefined,
			},
		);
		hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
		await expect.poll(() => machine.spawned.length).toBe(1);
		const broker = uis[0]!.main!;
		let changed = 0;
		broker.on("broker/trustChanged", () => (changed += 1));
		const deliver = (repository: string) =>
			broker.request("ext/deliver", {
				repository,
				workspace: aWorkspaceId("w1"),
				role: "machine",
			});
		expect(await deliver("me/draws")).toMatchObject({
			directory: "/there/me/draws",
			byTrust: false,
		});
		expect(await deliver("me/runs")).toEqual({
			untrusted: `拡張機能 runs は、${untrusted}`,
		});
		expect(waits).toEqual([["w1", { extensions: ["runs"] }]]);
		untrusted = undefined;
		await hosts.trustChanged();
		await expect.poll(() => changed).toBe(1);
		expect(await deliver("me/runs")).toMatchObject({
			directory: "/there/me/runs",
			byTrust: true,
		});
		hosts.dispose();
	});

	it.each([
		[
			"cannot be told",
			() => Promise.reject(new Refusal("no machine")),
			/場所を判断できなかったため、信頼されていないフォルダにあるものとして扱います: no machine/u,
		],
		[
			"is told for other than each",
			() => Promise.resolve([]),
			/場所を判断できなかったため、信頼されていないフォルダにあるものとして扱います/u,
		],
	])(
		"counts every program as not allowed when where they are %s",
		async (_, programsCovered, said) => {
			const machine = new FakePlace("local", {});
			const place = fakeOf<ToolchainRuntime>("ToolchainRuntime", {
				...machine.runtime,
				paths: IDENTITY_PATH_MAP,
			});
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
					programsCovered,
				},
			);
			hosts.sync([aWorkspaceId("w1")], new Set([aWorkspaceId("w1")]));
			await expect.poll(() => machine.spawned.length).toBe(1);
			const port = machine.spawned[0]!.request.link?.get(HOST_LINK_PORTS.main);
			if (port === undefined) throw new Error("no control port");
			const rpc = new RpcPeer(channelOfPort(port), {
				name: "host",
				anomaly: () => undefined,
			});
			rpc.notify(
				"host/hello",
				aHostIdentity({
					roles: ["machine", "toolchain"],
					pid: 1,
					digest: HOST_DIGEST,
				}),
			);
			const { servers } = await rpc.request("host/configuration", null);
			expect(servers[0]!.unavailable).toMatch(said);
			hosts.dispose();
		},
	);
});
