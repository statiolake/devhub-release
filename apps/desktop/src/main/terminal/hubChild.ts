/**
 * Children on a host, through the host's hub: one `ssh <host> devhub __hub`
 * that runs every command and stream DevHub has there (`cli/hub.go`).
 *
 * An SSH connection allows few sessions at once. One for every Agent as long
 * as it runs (the `tail -f` of its journal) and one more for every command
 * would be ten Agents on a host at most, with the sessions held open crowding
 * out the short ones until a message to an Agent waited for a slot that never
 * came. Through the hub, all of them are one
 * session.
 *
 * What this file hands back is a stand-in for a spawned process: the same
 * stdin, stdout, stderr, `close` and `error` that `childRun.ts` and
 * `streamRun.ts` already read from `spawn`, so that a run through the hub is
 * the same run, with the same caps, deadlines and endings. It runs wherever
 * children are started — in the app, the process host — so the bytes of an
 * Agent's journal still never pass through main.
 *
 * A hub that could not be started — a host `devhub` cannot run on, an
 * ssh that would not connect — fails each child with `EHUB_UNAVAILABLE`, one
 * that went away under them with `EHUB_LOST`, and the next child starts a
 * new one. Which of those to go back to plain ssh on is the runtime's call
 * (`runtime/ssh.ts`).
 */

import { endedAs, type ProgramEnded } from "../../model/endedWords.js";
import { spawnPiped } from "./pipedChild.js";
import { Buffer } from "node:buffer";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";

import { failureText } from "../../model/failure.js";
import type { CommandSpec } from "./childRun.js";
import { programWhy, stderrEnd } from "../../model/programSaid.js";

/*
 * What the hub knows too (`cli/hub.go`) is held to these by
 * `cli/testdata/known.json`: the word that starts it, its protocol, its frames.
 */

/** The `devhub` command's word that starts the hub. */
export const HUB_COMMAND = "__hub";

/** The hub's hello, and the only protocol this side speaks. */
export const HUB_PROTOCOL = "devhub-hub 2";

/** A run through a host's hub: which hub, how to start it, and the script. */
export interface HubRoute {
	/** One hub per key: the host, and the connection it is reached on. */
	readonly key: string;
	/** The `ssh … devhub __hub` that is the hub, if none is running yet. */
	readonly launch: Pick<CommandSpec, "file" | "args" | "env" | "ownSsh">;
	/** What the child runs over there: `/bin/sh -c script`. */
	readonly script: string;
}

/** The codes a hub child fails with (its `error` event's `code`). */
export const HUB_UNAVAILABLE = "EHUB_UNAVAILABLE";
export const HUB_LOST = "EHUB_LOST";

export const HUB_FRAME = {
	start: 1,
	stdin: 2,
	stdinEnd: 3,
	kill: 4,
	hello: 10,
	stdout: 11,
	stderr: 12,
	exit: 13,
	failed: 14,
	taken: 15,
} as const;

const HEADER_BYTES = 9;

/**
 * The most of a child's stdin one frame carries. The hub ends itself, and
 * every child with it, on a frame past its limit (`maxFramePayload`), and a
 * frame is a stretch of the one session in which nothing else is sent.
 */
const STDIN_FRAME_BYTES = 256 * 1024;

/**
 * The most of a child's stdin that is on its way to it: sent, and not said
 * to be taken. The hub keeps what a child has not read yet, so without an end
 * to it a child that reads slowly would have the whole of what is sent kept
 * there. Enough that a far host's link is kept busy in between.
 */
const STDIN_WINDOW_BYTES = 4 * 1024 * 1024;

/** One frame, as the hub reads it. */
export function encodeHubFrame(
	type: number,
	id: number,
	payload: Uint8Array = new Uint8Array(0),
): Buffer {
	const frame = Buffer.alloc(HEADER_BYTES + payload.byteLength);
	frame.writeUInt8(type, 0);
	frame.writeUInt32BE(id, 1);
	frame.writeUInt32BE(payload.byteLength, 5);
	frame.set(payload, HEADER_BYTES);
	return frame;
}

/** One frame, read. */
export interface HubFrame {
	readonly type: number;
	readonly id: number;
	readonly payload: Buffer;
}

/** Frames out of a byte stream that arrives in pieces of any size. */
export class FrameReader {
	#pending: Buffer = Buffer.alloc(0);

	push(chunk: Buffer): HubFrame[] {
		this.#pending =
			this.#pending.byteLength === 0
				? chunk
				: Buffer.concat([this.#pending, chunk]);
		const frames = [];
		for (;;) {
			if (this.#pending.byteLength < HEADER_BYTES) break;
			const size = this.#pending.readUInt32BE(5);
			if (this.#pending.byteLength < HEADER_BYTES + size) break;
			frames.push({
				type: this.#pending.readUInt8(0),
				id: this.#pending.readUInt32BE(1),
				payload: this.#pending.subarray(HEADER_BYTES, HEADER_BYTES + size),
			});
			this.#pending = this.#pending.subarray(HEADER_BYTES + size);
		}
		return frames;
	}
}

class HubError extends Error {
	constructor(
		message: string,
		readonly code: string,
	) {
		super(message);
	}
}

/** Whether what is started is given a stdin. */
export type StdinMode = "pipe" | "none";

/**
 * One child on the far side, as `spawn`'s `ChildProcess` would have been.
 *
 * Only what the two runners read: the pipes, `close(code, signal)` after both
 * output pipes have ended, `error`, and `kill`. There is no pid here — the
 * process is the hub's — so `kill` is a frame, and it ends the child's whole
 * process group over there.
 */
export class HubChild extends EventEmitter {
	readonly pid: undefined = undefined;
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly stdin: Writable | null;
	#over = false;
	/** Its stdin sent and not taken yet, in bytes, and what waits for less of it. */
	#untaken = 0;
	#roomed: (() => void) | undefined;

	constructor(
		private readonly connection: HubConnection,
		private readonly id: number,
		stdinMode: StdinMode,
	) {
		super();
		let ended = false;
		const end = (): void => {
			if (ended) return;
			ended = true;
			connection.send(HUB_FRAME.stdinEnd, id);
		};
		this.stdin =
			stdinMode === "pipe"
				? new Writable({
						// Each frame once the one before it has gone, so that what
						// other children send goes in between.
						write: (chunk: Buffer, _encoding, done) => {
							const from = (at: number): void => {
								if (ended || this.#over || at >= chunk.byteLength) {
									done();
									return;
								}
								if (this.#untaken >= STDIN_WINDOW_BYTES) {
									this.#roomed = () => {
										from(at);
									};
									return;
								}
								const next = at + STDIN_FRAME_BYTES;
								const bytes = chunk.subarray(at, next);
								this.#untaken += bytes.byteLength;
								connection.send(HUB_FRAME.stdin, id, bytes, () => {
									from(next);
								});
							};
							from(0);
						},
						final: (done) => {
							end();
							done();
						},
						destroy: (_error, done) => {
							end();
							done(null);
						},
					})
				: null;
	}

	kill(signal: NodeJS.Signals | number = "SIGTERM"): boolean {
		if (this.#over) return false;
		const name = typeof signal === "number" ? "SIGTERM" : signal;
		this.connection.send(HUB_FRAME.kill, this.id, Buffer.from(name, "utf8"));
		return true;
	}

	/** The hub said that it took `bytes` more of its stdin. */
	taken(bytes: number): void {
		this.#untaken -= bytes;
		this.#goOn();
	}

	#goOn(): void {
		const roomed = this.#roomed;
		this.#roomed = undefined;
		roomed?.();
	}

	/** The hub said how it ended: after every byte, so the pipes end first. */
	exited({ code, signal }: ProgramEnded): void {
		if (this.#over) return;
		this.#over = true;
		this.#goOn();
		let open = 2;
		const closed = (): void => {
			open -= 1;
			if (open === 0) this.emit("close", code, signal);
		};
		this.stdout.once("end", closed);
		this.stderr.once("end", closed);
		// As a spawned child's: `close` waits for its pipes to be read to
		// their end, and both runners read both of them.
		this.stdout.end();
		this.stderr.end();
	}

	/** It never ran, or the hub went: `error`, as a failed spawn says it. */
	failed(error: HubError): void {
		if (this.#over) return;
		this.#over = true;
		this.#goOn();
		this.stdout.end();
		this.stderr.end();
		this.emit("error", error);
	}
}

/** What the hub is asked to start (`hubStart` in `cli/hub.go`). */
export interface HubStart {
	/** For `/bin/sh -c`. */
	readonly script: string;
	readonly stdin: StdinMode;
}

/** One running hub, and the children it carries. */
class HubConnection {
	readonly #process: ChildProcess;
	readonly #children = new Map<number, HubChild>();
	readonly #reader = new FrameReader();
	#nextId = 1;
	#ready = false;
	#gone = false;
	#stderr = "";

	constructor(
		route: HubRoute,
		private readonly onGone: () => void,
	) {
		this.#process = spawnPiped({ ...route.launch, cwd: undefined });
		this.#process.stdout?.on("data", (chunk: Buffer) => {
			for (const frame of this.#reader.push(chunk)) this.#frame(frame);
		});
		this.#process.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
			this.#stderr = stderrEnd(this.#stderr, chunk);
		});
		// A write to a hub that is going is answered by its `close`, which
		// fails every child; the EPIPE says nothing more.
		this.#process.stdin?.on("error", () => undefined);
		this.#process.on("error", (error) => {
			this.#end(failureText(error));
		});
		this.#process.on("close", (code, signal) => {
			this.#end(
				programWhy(this.#stderr) ||
					`ssh ended with ${endedAs({ code, signal })}`,
			);
		});
	}

	get gone(): boolean {
		return this.#gone;
	}

	start(script: string, stdinMode: StdinMode): HubChild {
		const id = this.#nextId++;
		const child = new HubChild(this, id, stdinMode);
		this.#children.set(id, child);
		this.send(
			HUB_FRAME.start,
			id,
			Buffer.from(
				JSON.stringify({ script, stdin: stdinMode } satisfies HubStart),
				"utf8",
			),
		);
		return child;
	}

	/** `sent`: once the frame has gone; never, when the hub has (`#end` fails every child). */
	send(
		type: number,
		id: number,
		payload?: Uint8Array,
		sent?: () => void,
	): void {
		if (this.#gone) return;
		this.#process.stdin?.write(encodeHubFrame(type, id, payload), (error) => {
			if (!error) sent?.();
		});
	}

	#frame(frame: HubFrame): void {
		if (frame.type === HUB_FRAME.hello) {
			if (frame.payload.toString("utf8") === HUB_PROTOCOL) {
				this.#ready = true;
				return;
			}
			this.#stderr = `the host's hub speaks ${JSON.stringify(frame.payload.toString("utf8"))}, not ${HUB_PROTOCOL}`;
			this.#process.kill("SIGTERM");
			return;
		}
		const child = this.#children.get(frame.id);
		if (child === undefined) return;
		switch (frame.type) {
			case HUB_FRAME.stdout:
				child.stdout.write(Buffer.from(frame.payload));
				return;
			case HUB_FRAME.stderr:
				child.stderr.write(Buffer.from(frame.payload));
				return;
			case HUB_FRAME.taken:
				child.taken(frame.payload.readUInt32BE(0));
				return;
			case HUB_FRAME.exit: {
				this.#children.delete(frame.id);
				const { code, signal } = JSON.parse(
					frame.payload.toString("utf8"),
				) as Partial<ProgramEnded>;
				child.exited({ code: code ?? null, signal: signal ?? null });
				return;
			}
			case HUB_FRAME.failed:
				this.#children.delete(frame.id);
				child.failed(
					new HubError(
						`the host's hub could not start it: ${frame.payload.toString("utf8")}`,
						HUB_UNAVAILABLE,
					),
				);
				return;
		}
	}

	#end(reason: string): void {
		if (this.#gone) return;
		this.#gone = true;
		this.onGone();
		const code = this.#ready ? HUB_LOST : HUB_UNAVAILABLE;
		const said = this.#ready
			? `the connection to the host's hub was lost: ${reason}`
			: `the host's hub could not be started: ${reason}`;
		for (const child of this.#children.values())
			child.failed(new HubError(said, code));
		this.#children.clear();
	}
}

const hubs = new Map<string, HubConnection>();

/** A child through `route`'s hub, starting the hub if none is running. */
export function spawnThroughHub(
	route: HubRoute,
	stdinMode: StdinMode,
): HubChild {
	let hub = hubs.get(route.key);
	if (hub === undefined || hub.gone) {
		const fresh: HubConnection = new HubConnection(route, () => {
			if (hubs.get(route.key) === fresh) hubs.delete(route.key);
		});
		hubs.set(route.key, fresh);
		hub = fresh;
	}
	return hub.start(route.script, stdinMode);
}
