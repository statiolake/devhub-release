/**
 * `devhub toolchain -- <cmd>`: the app's half (`docs/devhub-cli.md`,
 * "Streaming: `devhub toolchain`").
 *
 * The program's stderr has a sink of its own, so that the two outputs reach the
 * command as two. When the command goes away, `kill()` ends the program's
 * process group on the machine; through `docker exec -i` the client going takes
 * the program's stdin with it.
 */

import type { PortPair } from "../../ipc/eventPort.js";
import { Buffer } from "node:buffer";
import { constants } from "node:os";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";
import type { ControlRequest } from "./protocol.js";
import { OPEN_THE_FOLDER, workspaceRootFor } from "./resolve.js";
import type { ToolchainConnection } from "./controlServer.js";
import { Refusal } from "../../model/refusal.js";

export interface ToolchainTarget {
	readonly toolchain: ToolchainRuntime;
	/** The directory as the toolchain names it, absolute. */
	readonly cwd: string;
}

/** `here` is canonical, on the machine. */
export async function toolchainTargetFor(
	here: string,
	roots: readonly string[],
	toolchainOf: (root: string) => Promise<ToolchainRuntime>,
): Promise<ToolchainTarget> {
	const root = workspaceRootFor(here, roots);
	if (root === undefined) {
		throw new Refusal(
			`${here} は開いているどのワークスペースにも入っていないので、ツールチェーンがありません。${OPEN_THE_FOLDER}`,
		);
	}
	const toolchain = await toolchainOf(root);
	const cwd = toolchain.paths.toToolchain(here);
	if (cwd === undefined) {
		throw new Refusal(
			`${here} は ${root} のワークスペースのコンテナの中にありません。コンテナから見えるフォルダで実行してください。`,
		);
	}
	return { toolchain, cwd };
}

/** As a shell reports a program that ended. */
export function exitStatus(code: number | null, signal: string | null): number {
	if (code !== null) return code;
	const number =
		signal === null
			? undefined
			: (constants.signals as Record<string, number | undefined>)[signal];
	if (number === undefined) {
		throw new Refusal(
			`コマンドは終わりましたが、終了ステータスが分かりません (${signal ?? "シグナルもなし"})。`,
		);
	}
	return 128 + number;
}

/** Answers with the exit status once both outputs are over. */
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
		// No env: the toolchain's own.
		cancel,
		source: stdin.port2,
		errSink: stderr.port2,
	});
	const outputOver = (async () => {
		for await (const chunk of running.stdout) {
			// Read on only as fast as the command takes it: `yes` into a pager
			// would otherwise wait in main's memory.
			if (!connection.send({ stdout: Buffer.from(chunk).toString("base64") }))
				await connection.drained();
		}
	})();
	try {
		const end = await running.ended;
		// So that nothing the program wrote arrives after its exit status.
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
