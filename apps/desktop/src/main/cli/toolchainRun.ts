/**
 * `devhub toolchain -- <cmd>`: the app's half (`docs/devhub-cli.md`,
 * "Streaming: `devhub toolchain`").
 *
 * The command runs through the Workspace's `ToolchainRuntime` as `spawnStream`,
 * with its stdin from a port the command's input feeds and its stderr into a
 * sink of its own, so that the two outputs reach the command as two and the
 * command can put them on its own two. The words are the argv and nothing is
 * joined: no shell is started by DevHub (the user's own `sh -c 'a && b'` is
 * their word). The working directory is the command's, named as the toolchain
 * names it, and a directory the container does not see is refused rather than
 * run in the wrong one.
 *
 * A command that is cut off (the command interrupted, its pane gone) is
 * killed: `kill()` ends its process group on the machine, and through
 * `docker exec -i` the client going takes the program's stdin with it.
 */

import { Buffer } from "node:buffer";
import { constants } from "node:os";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";
import type { LinkPort } from "../terminal/streamLink.js";
import type { ControlRequest } from "./protocol.js";
import { workspaceRootFor } from "./resolve.js";
import type { ToolchainConnection } from "./controlServer.js";

/** A pair of entangled ports: Electron's `MessageChannelMain` in DevHub. */
export interface PortPair {
	readonly port1: LinkPort;
	readonly port2: LinkPort;
}

/** Where a request runs: the toolchain, and the directory as it names it. */
export interface ToolchainTarget {
	readonly toolchain: ToolchainRuntime;
	/** Absolute, in the toolchain. */
	readonly cwd: string;
}

/**
 * The Workspace a command's directory belongs to, by the ancestor walk a file
 * uses, and its toolchain; the directory as that toolchain names it.
 * `here` is canonical, on the machine. Outside every Workspace, and a
 * directory the container does not see, are refused by name.
 */
export async function toolchainTargetFor(
	here: string,
	roots: readonly string[],
	toolchainOf: (root: string) => Promise<ToolchainRuntime>,
): Promise<ToolchainTarget> {
	const root = workspaceRootFor(here, roots);
	if (root === undefined) {
		throw new Error(
			`${here} is not inside any open DevHub workspace, so there is no toolchain for it. Open the folder first with 'devhub <folder>'.`,
		);
	}
	const toolchain = await toolchainOf(root);
	const cwd = toolchain.paths.toToolchain(here);
	if (cwd === undefined) {
		throw new Error(
			`${here} is not in the container of the workspace at ${root}.`,
		);
	}
	return { toolchain, cwd };
}

/**
 * The status a shell reports for a program that ended: its own, or 128 plus
 * the signal that ended it.
 */
export function exitStatus(code: number | null, signal: string | null): number {
	if (code !== null) return code;
	const number =
		signal === null
			? undefined
			: (constants.signals as Record<string, number | undefined>)[signal];
	if (number === undefined) {
		throw new Error(
			`the command ended without an exit status (${signal ?? "no signal"})`,
		);
	}
	return 128 + number;
}

/**
 * Run `request.argv` on `target` and pass its output through `connection`;
 * answers with the exit status once both outputs are over.
 */
export async function runToolchain(
	request: Extract<ControlRequest, { kind: "toolchain" }>,
	target: ToolchainTarget,
	connection: ToolchainConnection,
	channel: () => PortPair,
): Promise<number> {
	const cancel = new CancellationToken();
	connection.onClose(() => {
		cancel.cancel();
	});
	// The program's environment is the toolchain's own: the caller's is not
	// sent, and a local `spawnStream` with none would run with no `PATH`.
	const env = await target.toolchain.environment();

	const stdin = channel();
	const stderr = channel();
	// Messages on a port wait for `start`; the command's stdin that arrives
	// before the program is up is queued in `stdin.port1` until then.
	connection.onInput((bytes) => {
		stdin.port1.postMessage(bytes);
	});
	cancel.onCancelled(() => {
		stdin.port1.close();
	});
	const errorsOver = new Promise<void>((resolve) => {
		stderr.port1.on("message", ({ data }) => {
			if (data === null) {
				resolve();
				return;
			}
			if (data instanceof Uint8Array) {
				connection.send({ stderr: Buffer.from(data).toString("base64") });
			}
		});
		stderr.port1.on("close", resolve);
		stderr.port1.start();
	});

	const running = target.toolchain.spawnStream({
		argv: request.argv,
		cwd: target.cwd,
		env,
		cancel,
		from: stdin.port2,
		errTo: stderr.port2,
	});
	const outputOver = (async () => {
		for await (const chunk of running.stdout) {
			connection.send({ stdout: Buffer.from(chunk).toString("base64") });
		}
	})();
	try {
		const end = await running.ended;
		// Both outputs are told before the status is, so that nothing the
		// command wrote arrives after the exit.
		await outputOver;
		await errorsOver;
		return exitStatus(end.code, end.signal);
	} catch (failure: unknown) {
		running.kill();
		throw failure;
	} finally {
		stdin.port1.close();
		stderr.port1.close();
	}
}
