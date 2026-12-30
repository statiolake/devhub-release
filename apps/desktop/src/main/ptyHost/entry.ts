/**
 * The pty host as an Electron utility process: `host.ts` on the port to main,
 * each machine's stream a tmux control client on pipes.
 */

import { builtPath } from "../shell/appRoot.js";
import type { ToPtyHost } from "./protocol.js";
import { parentPort } from "../process/parentPort.js";
import {
	spawn,
	type ChildProcess,
	type ChildProcessByStdio,
} from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { readFile } from "node:fs/promises";
import { failureText } from "../../model/failure.js";
import { ownedSpawnArgs } from "../terminal/cleanSpawn.js";
import { ownSshChild, tellOwnSshTo } from "../terminal/ownSsh.js";
import type { PtyLaunch } from "../terminal/pty.js";
import { spawnThroughHub, type HubChild } from "../terminal/hubChild.js";
import { LibGhosttyVt } from "./vt/libghosttyVt.js";
import {
	TmuxMachineStream,
	type StreamProcess,
} from "../pty/tmux/machineStream.js";
import { PtyHost, type HostPort } from "./host.js";
import type { FromPtyHost } from "./protocol.js";

const port = parentPort<HostPort>("the pty host");
const say = (message: FromPtyHost) => port.postMessage(message);
tellOwnSshTo(say);
/** The machine streams' control clients, those through a hub apart. */
const clients = new Set<ChildProcess>();

/** `ends`: the event its end is told by. */
function controlClient(
	child: ChildProcessByStdio<Writable | null, Readable, Readable> | HubChild,
	ends: "close" | "exit",
): StreamProcess {
	let exited = false;
	const exitListeners: ((code?: number) => void)[] = [];
	const exit = (code?: number): void => {
		if (exited) return;
		exited = true;
		for (const listener of exitListeners) listener(code);
	};
	const say = (text: string) => {
		console.error("[devhub] tmux control client:", text);
	};
	child.on(ends, (code: number | null) => exit(code ?? undefined));
	child.on("error", (error: Error) => {
		say(failureText(error));
		exit(undefined);
	});
	child.stderr.on("data", (chunk: Buffer) => {
		say(chunk.toString().trimEnd());
	});
	// A write after the child has gone is the end, said by `exit`, not a failure.
	child.stdin?.on("error", () => undefined);
	return {
		write: (text) => {
			if (!exited) child.stdin?.write(text);
		},
		onData: (listener) => {
			child.stdout.on("data", (chunk: Buffer) =>
				listener(new Uint8Array(chunk)),
			);
		},
		onExit: (listener) => {
			exitListeners.push(listener);
		},
		kill: () => {
			child.kill("SIGTERM");
		},
	};
}

/**
 * On pipes nothing echoes or wraps. The client must not outlive this host,
 * however it ends, and its stdin closing is not enough (`ownedSpawnArgs`).
 */
function spawnPipes(launch: PtyLaunch): StreamProcess {
	if (launch.hub !== undefined)
		return controlClient(spawnThroughHub(launch.hub, "pipe"), "close");
	const owned = ownedSpawnArgs(launch);
	const child = spawn(owned.file, [...owned.args], {
		cwd: launch.cwd,
		env: launch.env,
		stdio: ["pipe", "pipe", "pipe"],
	});
	ownSshChild(launch.ownSsh, child);
	clients.add(child);
	child.once("exit", () => clients.delete(child));
	child.once("error", () => clients.delete(child));
	return controlClient(child, "exit");
}

const host = new PtyHost({
	post: say,
	loadVt: async () =>
		LibGhosttyVt.load(await readFile(builtPath("terminalEngine"))),
	openStream: (launch, ended, configRefused) =>
		new TmuxMachineStream({
			process: spawnPipes(launch),
			ended,
			configRefused,
			anomaly: (text) => {
				console.error(`[devhub] PTY stream: ${text}`);
			},
		}),
});

port.on("message", ({ data, ports }) => {
	host.receive(data as ToPtyHost, ports);
});

// Main ends this host on quit and on "Restart Terminals": each client is
// detached, and whatever is left is told to end as the process exits, by any
// path that runs `exit` (a tmux client ends on SIGTERM whatever output it had
// queued). The paths that run nothing here (SIGKILL, a crash of the runtime)
// are `ownedSpawnArgs`'s to cover, and this is all there is where its helper is
// missing.
process.once("SIGTERM", () => {
	host.stopAll();
	process.exit(0);
});
process.once("exit", () => {
	for (const child of clients) child.kill("SIGTERM");
});
