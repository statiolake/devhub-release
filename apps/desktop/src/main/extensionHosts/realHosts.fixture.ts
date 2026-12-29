/**
 * The extension hosts for real, shared by the tests that run them
 * (`hosts.real.test.ts`, the `parts.real.test.ts`): the host program
 * bundled, a fake `ssh` that runs its command here with its own home, the
 * test's Node delivered as a host's, and mesh ports of Node's.
 */

import type { PortPair } from "../../ipc/eventPort.js";
import { deliveredDirectory } from "../runtime/machineHome.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { makeSocketDir } from "../../model/scratch.testKit.js";
import { SshRuntime } from "../runtime/ssh.js";
import { electronShaped } from "../../ipc/eventPort.testKit.js";
import type { ToolDelivery } from "../runtime/toolDelivery.js";
import { readHostScript, type HostScript } from "./delivery.js";
import { fakeSshFolder } from "../runtime/fakeSsh.fixture.js";
import {
	fakeSsh,
	FAKE_ENVIRONMENT,
	fakeRuntime,
} from "../runtime/sshRuntime.testKit.js";
import { aHostIdentity } from "../../ipc/extensionHost.testKit.js";
import {
	type ExtensionHostOptions,
	ExtensionHost,
} from "../../extensionHost/host.js";
import {
	RpcPeer,
	channelOfPort,
	type ExtensionHostEndWire,
	type ExtensionHostStateWire,
} from "../../ipc/extensionHost.js";
import { type PageEnds, type UiHostProcess } from "./hosts.js";

export interface RealHosts {
	readonly script: HostScript;
	/** The fake ssh's home: where a host's deliveries land. */
	readonly remoteHome: string;
	/** An SSH runtime on `build-box.example.com`, run here by the fake ssh. */
	sshRuntime(): SshRuntime;
	channel(): PortPair;
	/** Every port `channel` made, closed. */
	closePorts(): void;
	dispose(): Promise<void>;
}

export async function realHosts(): Promise<RealHosts> {
	const bin = fakeSshFolder();
	const sockets = makeSocketDir("xhost");
	const remoteHome = await mkdtemp(join(tmpdir(), "devhub-hosts-home-"));
	const workshop = await mkdtemp(join(tmpdir(), "devhub-hosts-build-"));
	const { buildExtensionHost } = (await import(
		// @ts-expect-error: a script, with no types.
		"../../../scripts/build-extension-host.mjs"
	)) as { buildExtensionHost: (outDir: string) => Promise<string> };
	await buildExtensionHost(join(workshop, "extension-host"));
	const script = await readHostScript(join(workshop, "extension-host"));

	/**
	 * The delivered Node, as a host is given it: a tarball with `bin/node`,
	 * here the Node this test runs on (Electron's as Node, or a plain one).
	 */
	const node: ToolDelivery = {
		tool: "node",
		version: "test",
		directory: deliveredDirectory("node"),
		tarball: async () => {
			const top = join(workshop, "node-test");
			await mkdir(join(top, "bin"), { recursive: true });
			await writeFile(
				join(top, "bin", "node"),
				`#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${process.execPath}' "$@"\n`,
				{ mode: 0o755 },
			);
			const archive = join(workshop, "node-test.tar.gz");
			execFileSync("tar", ["czf", archive, "-C", workshop, "node-test"]);
			return {
				bytes: new Uint8Array(await readFile(archive)),
				topLevelDirectory: "node-test",
				verifiedSha256: "0".repeat(64),
			};
		},
	};

	const opened: MessagePort[] = [];
	return {
		script,
		remoteHome,
		sshRuntime: () =>
			fakeRuntime({
				controlDirectory: join(sockets, "c"),
				ssh: fakeSsh(join(bin, "ssh")),
				localEnvironment: {
					...FAKE_ENVIRONMENT,
					HOME: remoteHome,
				},
				node,
			}),
		channel: () => {
			const { port1, port2 } = new MessageChannel();
			opened.push(port1, port2);
			return { port1: electronShaped(port1), port2: electronShaped(port2) };
		},
		closePorts: () => {
			for (const port of opened.splice(0)) port.close();
		},
		dispose: async () => {
			await rm(sockets, { recursive: true, force: true });
			await rm(remoteHome, { recursive: true, force: true });
			await rm(workshop, { recursive: true, force: true });
		},
	};
}

/**
 * The UI host's core in this process, its ports Node's: a utility process
 * needs Electron. `attach`: what takes each peer it holds.
 */
export function inProcessUiHost(
	digest: string,
	attach?: ExtensionHostOptions["attach"],
): UiHostProcess {
	const host = new ExtensionHost({
		roles: ["ui"],
		pid: process.pid,
		node: process.version,
		digest,
		now: () => performance.now(),
		stderr: () => undefined,
		...(attach === undefined ? {} : { attach }),
	});
	return {
		connect: (message, port) =>
			host.connect(message.peer, channelOfPort(port), message.place),
		onExit: () => undefined,
		kill: () => host.closeAll(),
		lastStderr: () => "",
	};
}

const PAGE_IDENTITY = aHostIdentity({ roles: [], pid: 0, node: "the page" });

/** The Editor page: an `RpcPeer` on each end it is handed, answering `host/ping`. */
export class TestPage implements PageEnds {
	readonly peers = new Map<string, { generation: number; rpc: RpcPeer }>();
	readonly states: ExtensionHostStateWire[] = [];
	readonly anomalies: string[] = [];

	deliver(end: ExtensionHostEndWire, port: PortPair["port1"]): void {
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
