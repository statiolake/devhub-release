/**
 * One long-lived child whose stdout is read as it arrives: the half of
 * `openByteStream` (`runtime/byteStream.ts`) that touches `child_process`.
 *
 * Like `childRun.ts`, the same code in two places. In DevHub's main process
 * it runs in the process host (`main/processHost/`), so that neither the
 * `spawn` (a fork of main, about 8 ms of its thread) nor the bytes — a remote
 * Agent's journal through `ssh -T`, at whatever rate the Agent writes — are
 * main's. Anywhere else (the conversation engine, the tests, main after the
 * host was given up on) it runs right here.
 *
 * What it does not do is decide what an ending means: the refusal, the
 * session slot a host's stream holds and the cancellation are
 * `openByteStream`'s, on main's side, whichever process the child is a child
 * of.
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
 * through the process that asked for it (`StreamRequest`): one port each way,
 * or a link; the type has one or the other, never both. `{}` is the reader's
 * stdout and a stdin held open and never written.
 */
export type StreamEnds =
	| {
			/**
			 * Where the bytes go instead of the reader's stdout, which then
			 * yields none: one end of a port whose other end is the process that
			 * reads them (a remote Agent's journal, read by the conversation
			 * engine). How the program ended is still said to who asked.
			 */
			readonly sink?: StreamSink;
			/**
			 * Where the program's stdin comes from instead of a pipe held open:
			 * the port is started where the child runs (the process host, in
			 * main).
			 */
			/**
			 * Where stdin comes from: one end of a `MessagePort` whose other end
			 * is the process that writes it. Each message is a `Uint8Array`
			 * written as it is; `null`, or the port's close, closes stdin.
			 * Anything else is a fault that ends the stream. Electron's
			 * `MessagePortMain` is one. It is started where the child runs, so
			 * messages sent before then wait in it.
			 */
			readonly source?: HeardPort;
			/**
			 * Where the program's stderr goes, whole and in order, besides the
			 * last bytes its end keeps: as `sink` gets stdout's. For a caller
			 * that passes a command's two outputs on as two (`devhub toolchain`).
			 */
			readonly errSink?: StreamSink;
			readonly link?: undefined;
	  }
	| {
			/**
			 * Several ports over the program's stdin and stdout, each by the
			 * number the program knows it by (`streamLink.ts`): its stdout is
			 * frames for them, so the reader's yields none, and its stdin ends
			 * once every port is closed. A frame that breaks the rules ends the
			 * stream, which is refused with why.
			 */
			readonly link: StreamLinkPorts;
			readonly sink?: undefined;
			readonly source?: undefined;
			readonly errSink?: undefined;
	  };

/** Whether who asked for the stream reads its stdout: it goes to no port. */
export function readByCaller(ends: StreamEnds): boolean {
	return ends.sink === undefined && ends.link === undefined;
}

/** A sink, a source or a link's ports that will never be used: let go of. */
export function dropStreamEnds(ends: StreamEnds): void {
	ends.sink?.postMessage(null);
	ends.sink?.close();
	ends.errSink?.postMessage(null);
	ends.errSink?.close();
	ends.source?.close();
	for (const port of ends.link?.values() ?? []) port.close();
}

/** How a stream's child ended. */
export type StreamExit =
	| (Omit<ProgramBytes, "stdout"> & {
			readonly kind: "closed";
			/** What its source or link found wrong, if anything. */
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
	/** Every byte of stdout, in order; nothing when it was given a sink or a link. */
	readonly stdout: AsyncIterable<Uint8Array>;
	readonly exit: Promise<StreamExit>;
	/** End it, its process group with it. Nothing once its pipes are closed. */
	kill(): void;
}

export interface StreamRunner {
	open(spawn: CommandSpec, ends: StreamEnds): StreamRun;
}

/**
 * Run one stream here, in this process.
 *
 * Its stdin is the source's or the link's, else a pipe held open and never
 * written (`ByteStream`'s contract); it is over when its pipes are: `close`,
 * not `exit`, as a descendant still holding stdout is still writing to it.
 */
export function runStreamHere(
	launch: CommandSpec,
	ends: StreamEnds,
): StreamRun {
	const { sink, source, errSink, link: linkPorts } = ends;
	// Nothing of this process's open but its stdio (`cleanSpawn.ts`).
	const child: ChildProcess | HubChild =
		launch.hub === undefined
			? spawnPiped(launch)
			: spawnThroughHub(launch.hub, "pipe");
	/** Its pipes are closed, so its group id may already belong to another. */
	let closed = false;
	let sinkOpen = sink !== undefined;
	const endSink = (): void => {
		if (!sinkOpen) return;
		sinkOpen = false;
		sink?.postMessage(null);
		sink?.close();
	};
	let errSinkOpen = errSink !== undefined;
	const endErrSink = (): void => {
		if (!errSinkOpen) return;
		errSinkOpen = false;
		errSink?.postMessage(null);
		errSink?.close();
	};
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
			// A copy: a chunk's view can be of a larger buffer, and a port
			// clones the whole buffer under it.
			if (sinkOpen) sink.postMessage(new Uint8Array(chunk));
		});
		child.stdout?.on("end", endSink);
	}
	const exit = new Promise<StreamExit>((resolve) => {
		let settled = false;
		let stderr = Buffer.alloc(0);
		const settle = (outcome: StreamExit): void => {
			if (settled) return;
			settled = true;
			endSink();
			endErrSink();
			resolve(outcome);
		};
		child.stderr?.on("end", endErrSink);
		child.stderr?.on("data", (chunk: Buffer) => {
			if (errSinkOpen) errSink?.postMessage(new Uint8Array(chunk));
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
		if (sink !== undefined || link !== undefined || stdout === null) return;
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
