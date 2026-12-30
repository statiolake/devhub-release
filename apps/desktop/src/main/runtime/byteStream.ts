/**
 * The one way a `spawnStream` becomes a process, on every machine: a runtime
 * says what to run (`StreamLaunch`), and the release, the cancellation and what
 * an ending means are here for all of them.
 */

import { bufferOf } from "../../model/bytes.js";
import { Buffer } from "node:buffer";

import { programSaid } from "../../model/programSaid.js";
import type { CommandSpec } from "../terminal/childRun.js";
import {
	dropStreamEnds,
	RUN_STREAM_HERE,
	type StreamEnds,
	type StreamExit,
	type StreamRun,
	type StreamRunner,
} from "../terminal/streamRun.js";
import {
	portFailure,
	spawnFailure,
	type CancellationToken,
} from "../terminal/ports.js";
import type { ByteStream, StreamEnd } from "./runtime.js";

export interface StreamLaunch extends CommandSpec {
	/** Called once, when the process is gone or never started. */
	readonly release?: () => void;
	/**
	 * For an ending that is the transport refusing rather than the program
	 * answering.
	 */
	readonly refusal?: (end: StreamEnd) => Error | undefined;
	/**
	 * Cancelled when DevHub lets go of the machine it runs on: the process is
	 * ended with it, or not started.
	 */
	readonly letGo?: CancellationToken;
}

let streamRunner: StreamRunner = RUN_STREAM_HERE;

/**
 * Start every stream through `runner` from now on: the process host
 * (`main/processHost/client.ts`), which keeps the spawn and the bytes off
 * main's thread. `undefined` starts them in this process again.
 */
export function setStreamRunner(runner: StreamRunner | undefined): void {
	streamRunner = runner ?? RUN_STREAM_HERE;
}

export function openByteStream(
	prepare: () => Promise<StreamLaunch>,
	cancel: CancellationToken,
	ends: StreamEnds,
): ByteStream {
	let run: StreamRun | undefined;
	let stopped = false;
	let unheld: (() => void) | undefined;
	const dropEnds = (): void => dropStreamEnds(ends);
	const kill = (): void => {
		stopped = true;
		run?.kill();
	};

	const started: Promise<{ run: StreamRun; launch: StreamLaunch }> =
		(async () => {
			let launch: StreamLaunch;
			try {
				launch = await prepare();
			} catch (failure: unknown) {
				dropEnds();
				throw failure;
			}
			unheld = launch.letGo?.onCancelled(kill);
			if (stopped) {
				unheld?.();
				launch.release?.();
				dropEnds();
				throw portFailure("cancelled", {
					technical: `${launch.file} was stopped before it started`,
				});
			}
			try {
				run = streamRunner.open(
					{
						file: launch.file,
						args: launch.args,
						cwd: launch.cwd,
						env: launch.env,
						...(launch.hub === undefined ? {} : { hub: launch.hub }),
						...(launch.ownSsh === undefined ? {} : { ownSsh: launch.ownSsh }),
					},
					ends,
				);
			} catch (failure: unknown) {
				unheld?.();
				launch.release?.();
				dropEnds();
				throw failure;
			}
			return { run, launch };
		})();

	const ended = started.then(async ({ run: running, launch }) => {
		let exit: StreamExit;
		try {
			exit = await running.exit;
		} finally {
			unheld?.();
			launch.release?.();
		}
		if (exit.kind === "spawn-error") {
			throw spawnFailure(launch.file, exit.error, exit.error, launch.cwd);
		}
		const end: StreamEnd = {
			code: exit.code,
			signal: exit.signal,
			stderr: bufferOf(exit.stderr),
		};
		const fault = exit.fault;
		const faultFailure = () =>
			portFailure("failed", {
				technical: `${launch.file} was ended: ${programSaid(fault?.reason ?? "")}`,
			});
		// Ended for a rule broken: that is why, whatever the signal says.
		if (fault?.kind === "broken") throw faultFailure();
		const refused = launch.refusal?.(end);
		if (refused !== undefined) throw refused;
		if (fault?.kind === "cut-off" && !stopped) throw faultFailure();
		return end;
	});

	// A program that failed to start rejects `ended` while its caller still reads
	// the empty stdout, as it should: without this, Node would report the
	// rejection as unhandled.
	ended.then(
		() => undefined,
		() => undefined,
	);
	cancel.onCancelled(kill);

	async function* read(): AsyncGenerator<Buffer> {
		const running = await started.then(
			({ run: opened }) => opened,
			() => undefined,
		);
		if (running === undefined) return;
		for await (const chunk of running.stdout) {
			yield bufferOf(chunk);
		}
	}

	return { stdout: read(), ended, kill };
}
