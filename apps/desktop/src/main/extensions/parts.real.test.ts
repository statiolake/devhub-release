/**
 * Parts and the broker for real: an extension of three parts, its
 * `machine` and `toolchain` parts each a process under its seat belt in the
 * real host program, on this machine and over the fake ssh, its `ui` part
 * an in-process stand-in for the runner's Worker with the same
 * context. Every call between them goes through the broker in the UI host
 * (here the same program's core in this process), and is in its log.
 */

import type { JsonValue } from "../../model/jsonValue.js";
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	identify,
	isRunning,
	type OwnedProcess,
} from "../ownedProcess.testKit.js";
import { Broker } from "../../extensionHost/broker/broker.js";
import { ExtensionHost } from "../../extensionHost/host.js";
import { PartContext } from "../../extensionHost/parts/context.js";
import type { BrokerExtension } from "../../ipc/extensionBroker.js";
import {
	channelOfPort,
	RpcPeer,
	type ExtensionHostEndWire,
	type ExtensionHostStateWire,
} from "../../ipc/extensionHost.js";
import { EXTENSION_API_VERSION } from "../../model/extensions/apiMembers.js";
import { parseManifest } from "../../model/extensions/manifestCheck.js";
import { deliverHostScript } from "../extensionHosts/delivery.js";
import {
	ExtensionHosts,
	type MeshChannel,
	type MeshPort,
	type PageEnds,
	type UiHostProcess,
} from "../extensionHosts/hosts.js";
import {
	realHosts,
	type RealHosts,
} from "../extensionHosts/realHosts.fixture.js";
import { LocalRuntime } from "../runtime/local.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { asked } from "./approval.js";
import { deliverExtension } from "./deliver.js";
import { sha256Of } from "./install.js";
import { makeTgz } from "./tgz.fixture.js";

const FAKE_SERVER = fileURLToPath(
	new URL("../../extensionHost/lsp/fixtures/fakeServer.mjs", import.meta.url),
);

const MANIFEST = {
	name: "sample",
	title: "Sample",
	version: "1.0.0",
	apiVersion: 5,
	activation: ["startup"],
	parts: {
		ui: { main: "dist/ui.js", capabilities: ["ui.read"] },
		machine: {
			main: "dist/machine.js",
			node: { fs: { read: ["${root}", "${git}"] } },
			capabilities: ["ui.notify", "clipboard.read"],
		},
		toolchain: {
			main: "dist/toolchain.js",
			node: { exec: ["pwd"], fs: { read: ["${root}"] } },
			capabilities: ["languages"],
			// The LSP client's fake server (a part talks to it).
			servers: [
				{
					id: "fake",
					command: [process.execPath, FAKE_SERVER, "${root}/record.jsonl"],
					languages: ["rust"],
				},
			],
		},
	},
};

/** CommonJS, as a bundle may be. */
const MACHINE = `
const { PermissionError } = require("@devhub/api");
let context;
exports.deactivate = () => context.log.info("deactivated");
exports.activate = (ctx) => {
  context = ctx;
  ctx.log.info("pid " + process.pid);
  ctx.handle("hello", (who) => "machine got " + who);
  ctx.handle("toolchain", () => ctx.part("toolchain").call("where"));
  ctx.handle("clip", async () => {
    try {
      return { text: await ctx.clipboard.read() };
    } catch (e) {
      return { permission: e instanceof PermissionError, capability: e.capability ?? null, hostsLine: e.hostsLine ?? null };
    }
  });
  ctx.handle("secret", () => { ctx.log.info("the token is SECRET-123"); return null; });
  ctx.handle("pid", () => process.pid);
  // The folder is a linked worktree: its HEAD is in the main checkout's
  // .git, readable through \${git} alone.
  ctx.handle("git", async () => {
    const { watchGit } = require("@devhub/api/std/watch");
    const watch = await watchGit(ctx, ctx.place.root, () => undefined);
    watch.close();
    return watch.mode;
  });
  ctx.handle("outside", () => {
    try { require("node:fs").readFileSync("/etc/hostname"); return "read"; }
    catch (e) { return e.code; }
  });
  ctx.handle("crash", () => { setTimeout(() => process.exit(3), 20); return "bye"; });
};
`;

/** An ES module using the std, as a bundle may be. */
const TOOLCHAIN = `
import { apiVersion } from "@devhub/api";
import { exec } from "@devhub/api/std/exec";
/** A deactivate that never ends: the part is killed 5 s after it. */
export function deactivate() {
  return new Promise(() => {});
}
export async function activate(ctx) {
  ctx.log.info("pid " + process.pid);
  ctx.handle("where", async () => ({
    root: ctx.place.root,
    api: apiVersion,
    pwd: (await exec(ctx, ["pwd"], { cwd: ctx.place.root })).stdout.trim(),
    workspace: ctx.workspace.info.id,
  }));
  ctx.handle("machine", () => ctx.part("machine").call("hello", "toolchain"));
  // Its own server, both ways.
  ctx.handle("lsp", async () => {
    const heard = [];
    ctx.languages.onNotification("fake", "fake/pong", (p) => heard.push(p));
    ctx.languages.onNotification("fake", "fake/answered", (p) => heard.push(p));
    ctx.languages.onRequest("fake", "fake/ask", (p) => ({ part: p }));
    const echo = await ctx.languages.sendRequest("fake", "fake/echo", { a: 1 });
    ctx.languages.sendNotification("fake", "fake/ping", { n: 2 });
    for (let i = 0; i < 500 && heard.length < 2; i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    let refused = null;
    try {
      await ctx.languages.sendRequest("theirs", "fake/echo", {});
    } catch (e) {
      refused = e.message;
    }
    return { echo, heard, refused };
  });
}
`;

const REPOSITORY = "me/sample.devhub";

let fixture: RealHosts;
let scratch: string;
let extensionDirectory: string;
let folder: string;
let tgz: Uint8Array;
beforeAll(async () => {
	fixture = await realHosts();
	// Canonical: on a Mac tmpdir() is under /var, a symlink to /private/var.
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "devhub-parts-")));
	extensionDirectory = join(scratch, "extension");
	folder = join(scratch, "work");
	mkdirSync(join(extensionDirectory, "dist"), { recursive: true });
	// The Workspace's folder is a linked worktree of a repository beside it.
	const checkout = join(scratch, "checkout");
	mkdirSync(checkout);
	const git = (...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@t", ...args],
			{
				cwd: checkout,
				stdio: "ignore",
			},
		);
	git("init", "-q", "-b", "main");
	git("commit", "-q", "--allow-empty", "-m", "one");
	git("worktree", "add", "-q", "-b", "work", folder);
	// A package.json above the extension saying "module" is outside a
	// part's read grant: it does not make the CommonJS part ESM.
	writeFileSync(join(scratch, "package.json"), '{ "type": "module" }\n');
	const files: Record<string, string> = {
		"manifest.json": JSON.stringify(MANIFEST),
		"dist/machine.js": MACHINE,
		"dist/toolchain.js": TOOLCHAIN,
		"dist/ui.js": "",
	};
	for (const [name, body] of Object.entries(files)) {
		writeFileSync(join(extensionDirectory, name), body);
	}
	tgz = makeTgz([
		{ name: "dist", type: "5", mode: 0o755 },
		...Object.entries(files).map(([name, body]) => ({ name, body })),
	]);
}, 60_000);
afterAll(async () => {
	await fixture.dispose();
	rmSync(scratch, { recursive: true, force: true });
});

class TestPage implements PageEnds {
	readonly peers = new Map<string, RpcPeer>();
	readonly states: ExtensionHostStateWire[] = [];

	deliver(end: ExtensionHostEndWire, port: MeshChannel["port1"]): void {
		const key = end.peer.kind === "ui" ? "ui" : end.peer.roles.join("+");
		this.peers.get(key)?.close();
		this.peers.set(
			key,
			new RpcPeer(channelOfPort(port), { name: key, anomaly: () => undefined }),
		);
	}
	state(state: ExtensionHostStateWire): void {
		this.states.push(state);
	}
	stateOf(roles: string): ExtensionHostStateWire["state"] | undefined {
		return this.states.filter((s) => s.roles.join("+") === roles).at(-1)?.state;
	}
	ui(): RpcPeer {
		const found = this.peers.get("ui");
		if (found === undefined) throw new Error("the page has no end to ui");
		return found;
	}
}

interface Run {
	readonly hosts: ExtensionHosts;
	readonly broker: Broker;
	readonly page: TestPage;
	/** The ui part's context, once the broker activated it. */
	readonly ui: Promise<PartContext>;
	grant(hostKey: string, capability: "clipboard.read"): void;
	/** The extension disabled (`false`) or enabled again. */
	enable(enabled: boolean): void;
}

let running: ExtensionHosts | undefined;
afterEach(() => {
	running?.dispose();
	running = undefined;
	fixture.closePorts();
});

function run(
	machine: ToolchainRuntime,
	toolchain: ToolchainRuntime,
	where: { kind: "local" } | { kind: "ssh"; host: string },
): Run {
	let enabled = true;
	let extension: BrokerExtension;
	const manifest = parseManifest(JSON.stringify(MANIFEST));
	if (!manifest.ok) throw new Error("the sample's manifest is refused");
	extension = {
		repository: REPOSITORY,
		manifest: manifest.manifest,
		tag: "v1.0.0",
		// Allowed in Settings ▸ Extensions: only an allowed one is configured.
		approved: asked(manifest.manifest),
		grants: [],
		directory: extensionDirectory,
		secrets: {},
	};
	const broker = new Broker({
		now: () => performance.now(),
		log: () => undefined,
	});
	broker.serve("clipboard.read", () => "clipboard text");
	broker.redactions.add("SECRET-123");
	let uiHost: ExtensionHost | undefined;
	let resolveUi!: (context: PartContext) => void;
	const ui = new Promise<PartContext>((resolve) => (resolveUi = resolve));
	const launchUiHost = (): UiHostProcess => {
		uiHost = new ExtensionHost({
			roles: ["ui"],
			pid: process.pid,
			node: process.version,
			digest: fixture.script.sha256,
			now: () => performance.now(),
			stderr: () => undefined,
			attach: (peer, rpc, place) => broker.attach(peer, rpc, place),
		});
		const host = uiHost;
		return {
			connect: (message, port) =>
				host.connect(message.peer, channelOfPort(port), message.place),
			onExit: () => undefined,
			kill: () => host.closeAll(),
			lastStderr: () => "",
		};
	};
	/** The runner's Worker for the ui part (the runner's), here in this process. */
	const runUi = (repository: string, port: MeshPort): Promise<void> => {
		const rpc = new RpcPeer(channelOfPort(port), {
			name: "the broker",
			anomaly: () => undefined,
		});
		let context: PartContext | undefined;
		rpc.handle("part/activate", (init) => {
			context = new PartContext(init, {
				call: (member, args, subscription) =>
					rpc.request("ext/call", {
						extension: repository,
						role: "ui",
						member,
						args,
						...(subscription === undefined ? {} : { subscription }),
					}),
				notify: (member, args) =>
					rpc.notify("ext/notify", {
						extension: repository,
						role: "ui",
						member,
						args,
					}),
				unsubscribe: (subscription) =>
					rpc.notify("ext/unsubscribe", {
						extension: repository,
						role: "ui",
						subscription,
					}),
				callPart: (to, method, args) =>
					rpc.request(
						"part/call",
						{ extension: repository, from: "ui", to, method, args },
						60_000,
					),
			});
			context.ctx.handle("ping", () => "ui pong");
			resolveUi(context);
			return null;
		});
		rpc.handle("part/call", (params) =>
			context!.callHandler(params.method, params.args),
		);
		return Promise.resolve();
	};
	const local = new LocalRuntime().id;
	const hosts = new ExtensionHosts({
		channel: () => fixture.channel(),
		launchUiHost,
		hostDigest: () => Promise.resolve(fixture.script.sha256),
		extensions: {
			config: () => ({ extensions: enabled ? [extension] : [] }),
			deliver: async (_repository, place) =>
				place.id === local
					? extensionDirectory
					: (await deliverExtension(place, sha256Of(tgz), tgz)).directory,
			runUi,
			service: () => Promise.resolve(null),
			files: () => Promise.resolve([]),
			uiHostGone: () => undefined,
		},
		places: () =>
			Promise.resolve({
				info: { id: "w1", label: "w1", folder, machine: where },
				machine,
				toolchain,
			}),
		agents: () => "",
		uiNode: () => new LocalRuntime().nodeProgram(),
		devhubVersion: "1.0.0",
		hostProgram: (place) =>
			place.id === local
				? Promise.resolve(fixture.script.path)
				: deliverHostScript(
						place,
						fixture.script,
						".devhub-server/extension-host",
					),
		languageServers: () => Promise.resolve([]),
		now: () => Date.now(),
		log: () => undefined,
		failed: () => undefined,
		settingsUnread: () => undefined,
		programsCovered: (_workspace, targets) =>
			Promise.resolve(targets.map(() => undefined)),
		whyUntrusted: () => Promise.resolve(undefined),
		waitsForTrust: () => undefined,
		serverProblems: () => undefined,
	});
	hosts.start();
	running = hosts;
	const page = new TestPage();
	hosts.attachPage("w1", page);
	return {
		hosts,
		broker,
		page,
		ui,
		grant: (hostKey, capability) => {
			extension = { ...extension, grants: [[hostKey, [capability]]] };
			hosts.reconfigure();
		},
		enable: (now) => {
			enabled = now;
			hosts.reconfigure();
		},
	};
}

const STARTS_MS = 30_000;

async function call(
	context: PartContext,
	role: "machine" | "toolchain" | "ui",
	method: string,
	...args: JsonValue[]
): Promise<unknown> {
	return context.ctx.part(role).call(method, ...args);
}

describe.each([
	{
		name: "this machine",
		make: () => {
			const machine = new LocalRuntime();
			return { machine, toolchain: machine };
		},
		where: { kind: "local" } as const,
		machinePlace: "local",
		toolchainPlace: "local",
	},
	{
		name: "the fake ssh",
		make: () => {
			const machine = fixture.sshRuntime();
			return { machine, toolchain: machine };
		},
		where: { kind: "ssh", host: "build-box" } as const,
		machinePlace: "build-box",
		toolchainPlace: "build-box",
	},
	{
		name: "this machine, its toolchain a container over the fake ssh",
		make: () => ({
			machine: new LocalRuntime(),
			toolchain: fixture.sshRuntime(),
		}),
		where: { kind: "local" } as const,
		machinePlace: "local",
		toolchainPlace: "local/toolchain",
	},
])("parts on $name", ({ make, where, machinePlace, toolchainPlace }) => {
	it("call each other through the broker, under their seat belts, each call in the log", async () => {
		const { machine, toolchain } = make();
		const setup = run(machine, toolchain, where);
		const { page, broker } = setup;
		const roles =
			machine === toolchain ? ["machine+toolchain"] : ["machine", "toolchain"];
		for (const role of roles) {
			await expect
				.poll(() => page.stateOf(role), { timeout: STARTS_MS })
				.toBe("running");
		}
		// `startup` from the page: the ui part with the others (already
		// started by their hosts' startup); nothing asks the person.
		const { activated } = await page
			.ui()
			.request("ext/activate", { event: "startup" }, 60_000);
		expect(activated.map((part) => part.role).sort()).toEqual([
			"machine",
			"toolchain",
			"ui",
		]);
		const ui = await setup.ui;

		await expect(call(ui, "machine", "hello", "ui")).resolves.toBe(
			"machine got ui",
		);
		await expect(call(ui, "machine", "toolchain")).resolves.toEqual({
			root: folder,
			api: EXTENSION_API_VERSION,
			pwd: folder,
			workspace: "w1",
		});
		await expect(call(ui, "toolchain", "machine")).resolves.toBe(
			"machine got toolchain",
		);
		// The seat belt: outside its fs.read, a read is denied.
		await expect(call(ui, "machine", "outside")).resolves.toBe(
			"ERR_ACCESS_DENIED",
		);
		// ${git}: a linked worktree's git directories, granted by the host.
		await expect(call(ui, "machine", "git")).resolves.toBe("events");

		// A host-sensitive capability: a remote part has it only by a grant.
		const clip = await call(ui, "machine", "clip");
		if (machinePlace === "local") {
			expect(clip).toEqual({ text: "clipboard text" });
		} else {
			expect(clip).toEqual({
				permission: true,
				capability: "clipboard.read",
				hostsLine: `"${machinePlace}" = ["clipboard.read"]`,
			});
			setup.grant(machinePlace, "clipboard.read");
			await expect
				.poll(() => call(ui, "machine", "clip"))
				.toEqual({ text: "clipboard text" });
		}

		// A crash: the part is started again under the restart rule.
		const pid = await call(ui, "machine", "pid");
		await expect(call(ui, "machine", "crash")).resolves.toBe("bye");
		await expect
			.poll(() => call(ui, "machine", "pid").catch(() => pid), {
				timeout: STARTS_MS,
			})
			.not.toBe(pid);
		const info = await page.ui().request("ext/info", { name: "sample" });
		const machineInfo = info.parts.find((part) => part.role === "machine");
		expect(machineInfo?.instances).toEqual([
			{ workspace: "w1", place: machinePlace, state: "running" },
		]);

		// The log: every call, no secret, no text body.
		await call(ui, "machine", "secret");
		const { lines } = await page.ui().request("ext/log", { name: "sample" });
		const text = lines.join("\n");
		expect(text).toContain("ui@local - part.call(machine.hello");
		expect(text).toContain(
			`machine@${machinePlace} - part.call(toolchain.where`,
		);
		expect(text).toContain(
			`toolchain@${toolchainPlace} - part.call(machine.hello`,
		);
		expect(text).toContain(
			`machine@${machinePlace} clipboard.read clipboard.read() done`,
		);
		expect(text).toContain("exited with code 3");
		expect(text).toContain("the token is ●●●● (10 文字)");
		expect(text).not.toContain("SECRET-123");
		expect(text).not.toContain("clipboard text");
		expect(broker.logLines(REPOSITORY)).toEqual(lines);
	}, 120_000);
});

/** The parts' processes have ended; if not, what is still there, and what the log says. */
async function gone(
	pids: readonly (OwnedProcess | undefined)[],
	broker: Broker,
): Promise<void> {
	try {
		await expect
			.poll(() => pids.filter(isRunning), { timeout: STARTS_MS })
			.toEqual([]);
	} catch (failure: unknown) {
		const still = pids.filter(isRunning).map((owned) => {
			const pid = owned?.pid ?? 0;
			try {
				return execFileSync(
					"ps",
					["-o", "pid=,ppid=,stat=,etime=,args=", "-p", String(pid)],
					{ encoding: "utf8" },
				).trim();
			} catch {
				return `${String(pid)} (ps saw none)`;
			}
		});
		throw new Error(
			`still there:\n${still.join("\n")}\nthe log:\n${broker.logLines(REPOSITORY).slice(-30).join("\n")}`,
			{ cause: failure },
		);
	}
}

/** The pids the parts logged at activation, in order. */
function pids(broker: Broker): (OwnedProcess | undefined)[] {
	return broker
		.logLines(REPOSITORY)
		.flatMap(
			(line) => /(?:machine|toolchain)@\S+ info: pid (\d+)$/u.exec(line) ?? [],
		)
		.filter((_, index) => index % 2 === 1)
		.map((pid) => identify(Number(pid)));
}

describe("a part's own server (decision 14)", () => {
	it("talks to it both ways through the broker, and reaches no other", async () => {
		const machine = new LocalRuntime();
		// Approved: its server is in the host's configuration from its start.
		const setup = run(machine, machine, { kind: "local" });
		const { page, broker } = setup;
		await expect
			.poll(() => page.stateOf("machine+toolchain"), { timeout: STARTS_MS })
			.toBe("running");
		await page.ui().request("ext/activate", { event: "startup" }, 60_000);
		const ui = await setup.ui;
		// A document of its language starts it.
		page.peers.get("machine+toolchain")!.notify("doc/open", {
			doc: 1,
			file: { on: "machine", path: join(folder, "main.rs") },
			language: "rust",
			version: 1,
			text: "x\n",
			eol: "\n",
		});
		await expect
			.poll(
				async () =>
					(await page.peers.get("machine+toolchain")!.request("lsp/info", null))
						.instances[0]?.state,
				{ timeout: STARTS_MS },
			)
			.toBe("running");
		await expect(call(ui, "toolchain", "lsp")).resolves.toEqual({
			echo: { echo: { a: 1 } },
			heard: [{ n: 2 }, { answer: { part: { n: 2 } } }],
			refused: "theirs is not a server the toolchain part of sample declares",
		});
		const log = broker.logLines(REPOSITORY).join("\n");
		expect(log).toMatch(
			/toolchain@local languages languages\.sendRequest\("fake", "fake\/echo", <object, 1 keys>\) done/u,
		);
	}, 60_000);
});

describe("stopping parts", () => {
	it("deactivates each, kills one whose deactivate hangs, and ends them with the Workspace", async () => {
		const machine = new LocalRuntime();
		const setup = run(machine, machine, { kind: "local" });
		const { broker, hosts, page } = setup;
		await expect
			.poll(() => page.stateOf("machine+toolchain"), { timeout: STARTS_MS })
			.toBe("running");
		// `startup`: both parts started by their host's connection.
		await expect
			.poll(() => pids(broker).length, { timeout: STARTS_MS })
			.toBe(2);
		const first = pids(broker);
		expect(first.every(isRunning)).toBe(true);

		// Disabled: machine's deactivate runs; toolchain's never ends, and it
		// is killed 5 s after it was asked.
		setup.enable(false);
		await expect
			.poll(() => broker.logLines(REPOSITORY).join("\n"), {
				timeout: STARTS_MS,
			})
			.toContain("machine@local info: deactivated");
		await gone(first, broker);

		// Enabled again, then the page goes: no part outlives its host.
		setup.enable(true);
		await expect
			.poll(() => pids(broker).length, { timeout: STARTS_MS })
			.toBe(4);
		const second = pids(broker).slice(2);
		expect(second.every(isRunning)).toBe(true);
		hosts.sync([], new Set());
		await gone(second, broker);
		expect(broker.logLines(REPOSITORY).join("\n")).toContain(
			"machine@local info: deactivated",
		);
	}, 90_000);
});
