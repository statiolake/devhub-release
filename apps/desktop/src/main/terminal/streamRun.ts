/**
 * One long-lived child whose stdout is read as it arrives: the half of
 * `openByteStream` (`runtime/byteStream.ts`) that touches `child_process`, run
 * where `childRun.ts`'s is, so in DevHub neither the `spawn` nor the bytes are
 * main's. What an ending means is `openByteStream`'s to decide.
 */

import { childError } from "./childRun.js";
import type { HeardPort } from "../../ipc/eventPort.js";
import type { ProgramBytes } from "../../model/endedWords.js";
import { spawnPiped } from "./pipedChild.js";
import { Buffer } from "node:buffer";
import type { ChildProcess } from "node:child_process";

import { spawnThroughHub, type HubChild } from "./hubChild.js";
import type { ChildOutcome, CommandSpec } from "./childRun.js";
import { StreamLink, type StreamLinkPorts } from "./streamLink.js";

export type { StreamLinkPorts } from "./streamLink.js";

/** How much of a stream's stderr is kept: the end of it, where a reason is. */
const STREAM_STDERR_BYTES = 16 * 1024;

/**
 * Where a stream's bytes go instead of its reader: one end of a
 * `MessagePort`, whose other end is the process that reads them. Each chunk
 * is posted as it is read, then `null` once stdout is over, and the port is
 * closed. Electron's `MessagePortMain` is one.
 */
export interface StreamSink {
	postMessage(message: Uint8Array | null): void;
	close(): void;
}

/**
 * Where a stream's bytes go and come from past its reader, without passing
 * through the process that asked for it. `{}`: the reader's stdout, and a stdin
 * held open and never written.
 */
export type StreamEnds =
	| {
			/**
			 * Where stdout goes instead of the reader's, which then yields none. How
			 * the program ended is still said to who asked.
			 */
			readonly sink?: StreamSink;
			/**
			 * Where stdin comes from instead of a pipe held open: one end of a
			 * `MessagePort` whose other end is the process that writes it. Each
			 * message is a `Uint8Array` written as it is; `null`, or the port's
			 * close, closes stdin. Anything else is a fault that ends the stream.
			 * Electron's `MessagePortMain` is one. It is started where the child runs
			 * (the process host, in main), so messages sent before then wait in it.
			 */
			readonly source?: HeardPort;
			/**
			 * Where stderr goes, whole and in order, besides the last bytes its end
			 * keeps: for a caller that passes a command's two outputs on as two
			 * (`devhub toolchain`).
			 */
			readonly errSink?: StreamSink;
			readonly link?: undefined;
	  }
	| {
			/**
			 * Several ports over the program's stdin and stdout, each by the number
			 * the program knows it by (`streamLink.ts`); the reader's stdout yields
			 * none.
			 */
			readonly link: StreamLinkPorts;
			readonly sink?: undefined;
			readonly source?: undefined;
			readonly errSink?: undefined;
	  };

export function readByCaller(ends: StreamEnds): boolean {
	return ends.sink === undefined && ends.link === undefined;
}

/** Let go of ends that will never be used. */
export function dropStreamEnds(ends: StreamEnds): void {
	sinkOf(ends.sink).end();
	sinkOf(ends.errSink).end();
	ends.source?.close();
	for (const port of ends.link?.values() ?? []) port.close();
}

export type StreamExit =
	| (Omit<ProgramBytes, "stdout"> & {
			readonly kind: "closed";
			readonly fault?: StreamFault;
	  })
	| Extract<ChildOutcome, { readonly kind: "spawn-error" }>;

/**
 * What a stream's source or link found wrong. `broken`: a rule broken while
 * the program ran (a message that is not bytes, a bad frame, a port the link
 * does not have), for which it was ended, so this is why it ended.
 * `cut-off`: its stdout ended inside a frame, which is also what a dropped
 * connection or a kill mid-message looks like, so a refusal or a stop the
 * caller asked for says more than this does (`openByteStream`).
 */
export interface StreamFault {
	readonly kind: "broken" | "cut-off";
	readonly reason: string;
}

export interface StreamRun {
	/** Nothing when it was given a sink or a link. */
	readonly stdout: AsyncIterable<Uint8Array>;
	readonly exit: Promise<StreamExit>;
	/** End it, its process group with it. Nothing once its pipes are closed. */
	kill(): void;
}

export interface StreamRunner {
	open(spawn: CommandSpec, ends: StreamEnds): StreamRun;
}

function sinkOf(sink: StreamEnds["sink"]) {
	let open = sink !== undefined;
	return {
		send: (chunk: Buffer): void => {
			// A copy: a chunk's view can be of a larger buffer, and a port
			// clones the whole buffer under it.
			if (open) sink?.postMessage(new Uint8Array(chunk));
		},
		end: (): void => {
			if (!open) return;
			open = false;
			sink?.postMessage(null);
			sink?.close();
		},
	};
}

/**
 * Its stdin, with no source or link, is a pipe held open and never written. It
 * is over when its pipes are: `close`, not `exit`, as a descendant still
 * holding stdout is still writing to it.
 */
export function runStreamHere(
	launch: CommandSpec,
	ends: StreamEnds,
): StreamRun {
	const { sink, source, errSink, link: linkPorts } = ends;
	const child: ChildProcess | HubChild =
		launch.hub === undefined
			? spawnPiped(launch)
			: spawnThroughHub(launch.hub, "pipe");
	/** Its pipes are closed, so its group id may already belong to another. */
	let closed = false;
	const out = sinkOf(sink);
	const err = sinkOf(errSink);
	let fault: StreamFault | undefined;
	const faulted = (reason: string): void => {
		fault ??= { kind: "broken", reason };
		kill();
	};
	const linkFinished = (): void => {
		const cutOff = link?.finished();
		if (cutOff !== undefined) fault ??= { kind: "cut-off", reason: cutOff };
	};

	// Written only through these, so that nothing is written after its end.
	// An error on it (EPIPE) is the program having closed its stdin or gone:
	// how it ended is `exit`'s to say, and an unheard error here would end
	// this whole process — the process host, and every stream in it.
	const stdin = child.stdin;
	stdin?.on("error", () => undefined);
	let stdinOpen = stdin !== null;
	const stdinEnd = {
		write(bytes: Uint8Array): void {
			if (stdinOpen) stdin?.write(bytes);
		},
		end(): void {
			if (!stdinOpen) return;
			stdinOpen = false;
			stdin?.end();
		},
	};
	if (source !== undefined) {
		source.on("message", ({ data }) => {
			if (data === null) stdinEnd.end();
			else if (data instanceof Uint8Array) stdinEnd.write(data);
			else
				faulted(
					`a stream's source sent ${typeof data}, where only bytes or null go`,
				);
		});
		source.on("close", () => stdinEnd.end());
		source.start();
	}
	const link =
		linkPorts === undefined
			? undefined
			: new StreamLink(linkPorts, stdinEnd, faulted);
	if (link !== undefined) {
		child.stdout?.on("data", (chunk: Buffer) => link.received(chunk));
		child.stdout?.on("end", linkFinished);
	}

	if (sink !== undefined) {
		child.stdout?.on("data", (chunk: Buffer) => {
			out.send(chunk);
		});
		child.stdout?.on("end", out.end);
	}
	const exit = new Promise<StreamExit>((resolve) => {
		let settled = false;
		let stderr = Buffer.alloc(0);
		const settle = (outcome: StreamExit): void => {
			if (settled) return;
			settled = true;
			out.end();
			err.end();
			resolve(outcome);
		};
		child.stderr?.on("end", err.end);
		child.stderr?.on("data", (chunk: Buffer) => {
			err.send(chunk);
			stderr = Buffer.concat([stderr, chunk]);
			if (stderr.byteLength > STREAM_STDERR_BYTES) {
				stderr = stderr.subarray(stderr.byteLength - STREAM_STDERR_BYTES);
			}
		});
		child.on("error", (error: NodeJS.ErrnoException) => {
			settle({
				kind: "spawn-error",
				error: childError(error),
			});
		});
		child.on("close", (code, signal) => {
			closed = true;
			// Let go of the held stdin too, so that anything of the program's
			// still reading it — a watcher left behind — sees EOF and ends.
			stdinOpen = false;
			child.stdin?.destroy();
			source?.close();
			linkFinished();
			settle({
				kind: "closed",
				code,
				signal,
				stderr,
				...(fault === undefined ? {} : { fault }),
			});
		});
	});

	async function* read(): AsyncGenerator<Uint8Array> {
		const stdout = child.stdout;
		if (!readByCaller(ends) || stdout === null) return;
		for await (const chunk of stdout) yield chunk as Buffer;
	}

	function kill(): void {
		if (closed) return;
		// Through a hub there is no pid here: the hub ends the group there.
		if (child.pid === undefined) {
			if (launch.hub !== undefined) child.kill("SIGTERM");
			return;
		}
		const pid = child.pid;
		try {
			// The group, and even when the leader has exited: the program may
			// have started children of its own (a `tail` beside a watchdog),
			// and they hold the pipe too.
			// Asked to end, not `endGroup`: a stream's program may close its
			// session with its far side first, as the hub's does there.
			process.kill(-pid, "SIGTERM");
		} catch {
			// Not a swallow: the group is already gone, which is the state
			// this call exists to reach.
		}
	}

	return { stdout: read(), exit, kill };
}

export const RUN_STREAM_HERE: StreamRunner = { open: runStreamHere };
