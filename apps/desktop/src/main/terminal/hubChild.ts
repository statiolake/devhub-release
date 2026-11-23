/**
 * Children on a host, through the host's hub: one `ssh <host> devhub __hub`
 * that runs every command and stream DevHub has there (`cli/hub.go`).
 *
 * An SSH connection allows few sessions at once, and DevHub used to spend one
 * on every Agent for as long as it ran (the `tail -f` of its journal) and one
 * more on every command — so a host carried ten Agents at most, and the
 * sessions held open crowded out the short ones until a message to an Agent
 * waited for a slot that never came. Through the hub, all of them are one
 * session.
 *
 * What this file hands back is a stand-in for a spawned process: the same
 * stdin, stdout, stderr, `close` and `error` that `childRun.ts` and
 * `streamRun.ts` already read from `spawn`, so that a run through the hub is
 * the same run, with the same caps, deadlines and endings. It runs wherever
 * children are started — in the app, the process host — so the bytes of an
 * Agent's journal still never pass through main.
 *
 * A hub that could not be started — a host whose `devhub` predates it, an
 * ssh that would not connect — fails each child with `EHUB_UNAVAILABLE`, one
 * that went away under them with `EHUB_LOST`, and the next child starts a
 * new one. Which of those to go back to plain ssh on is the runtime's call
 * (`runtime/ssh.ts`).
 */

import { Buffer } from "node:buffer";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";

import { cleanSpawnArgs } from "./cleanSpawn.js";

/** The hub's hello, and the only protocol this side speaks (`cli/hub.go`). */
export const HUB_PROTOCOL = "devhub-hub 1";

/** A run through a host's hub: which hub, how to start it, and the script. */
export interface HubRoute {
	/** One hub per key: the host, and the connection it is reached on. */
	readonly key: string;
	/** The `ssh … devhub __hub` that is the hub, if none is running yet. */
	readonly launch: {
		readonly file: string;
		readonly args: readonly string[];
		readonly env: Readonly<Record<string, string | undefined>>;
	};
	/** What the child runs over there: `/bin/sh -c script`. */
	readonly script: string;
}

/** The codes a hub child fails with (its `error` event's `code`). */
export const HUB_UNAVAILABLE = "EHUB_UNAVAILABLE";
export const HUB_LOST = "EHUB_LOST";

const FRAME = {
	start: 1,
	stdin: 2,
	stdinEnd: 3,
	kill: 4,
	hello: 10,
	stdout: 11,
	stderr: 12,
	exit: 13,
	failed: 14,
} as const;

const HEADER_BYTES = 9;

/** One frame, as the hub reads it. */
export function encodeFrame(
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

/** Frames out of a byte stream that arrives in pieces of any size. */
export class FrameReader {
	#pending: Buffer = Buffer.alloc(0);

	push(chunk: Buffer): {
		readonly type: number;
		readonly id: number;
		readonly payload: Buffer;
	}[] {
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

	constructor(
		private readonly connection: HubConnection,
		private readonly id: number,
		stdinMode: "pipe" | "none",
	) {
		super();
		let ended = false;
		const end = (): void => {
			if (ended) return;
			ended = true;
			connection.send(FRAME.stdinEnd, id);
		};
		this.stdin =
			stdinMode === "pipe"
				? new Writable({
						write: (chunk: Buffer, _encoding, done) => {
							if (!ended) connection.send(FRAME.stdin, id, chunk);
							done();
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
		const name =
			typeof signal === "number" ? "TERM" : signal.replace(/^SIG/u, "");
		this.connection.send(FRAME.kill, this.id, Buffer.from(name, "utf8"));
		return true;
	}

	/** The hub said how it ended: after every byte, so the pipes end first. */
	exited(code: number | null, signal: string | null): void {
		if (this.#over) return;
		this.#over = true;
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
		this.stdout.end();
		this.stderr.end();
		this.emit("error", error);
	}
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
		const program = cleanSpawnArgs(
			route.launch.file,
			route.launch.args,
			undefined,
			route.launch.env,
		);
		this.#process = spawn(program.file, [...program.args], {
			env: route.launch.env as NodeJS.ProcessEnv,
			stdio: ["pipe", "pipe", "pipe"],
			detached: true,
		});
		this.#process.stdout?.on("data", (chunk: Buffer) => {
			for (const frame of this.#reader.push(chunk)) this.#frame(frame);
		});
		this.#process.stderr?.on("data", (chunk: Buffer) => {
			this.#stderr = (this.#stderr + chunk.toString("utf8")).slice(-4096);
		});
		// A write to a hub that is going is answered by its `close`, which
		// fails every child; the EPIPE says nothing more.
		this.#process.stdin?.on("error", () => undefined);
		this.#process.on("error", (error) => {
			this.#end(error.message);
		});
		this.#process.on("close", (code, signal) => {
			this.#end(
				this.#stderr.trim().split("\n").at(-1)?.trim() ||
					`ssh exited ${signal ?? String(code)}`,
			);
		});
	}

	get gone(): boolean {
		return this.#gone;
	}

	start(script: string, stdinMode: "pipe" | "none"): HubChild {
		const id = this.#nextId++;
		const child = new HubChild(this, id, stdinMode);
		this.#children.set(id, child);
		this.send(
			FRAME.start,
			id,
			Buffer.from(
				JSON.stringify({
					script,
					stdin: stdinMode === "pipe" ? "pipe" : "none",
				}),
				"utf8",
			),
		);
		return child;
	}

	send(type: number, id: number, payload?: Uint8Array): void {
		if (this.#gone) return;
		this.#process.stdin?.write(encodeFrame(type, id, payload));
	}

	#frame(frame: {
		readonly type: number;
		readonly id: number;
		readonly payload: Buffer;
	}): void {
		if (frame.type === FRAME.hello) {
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
			case FRAME.stdout:
				child.stdout.write(Buffer.from(frame.payload));
				return;
			case FRAME.stderr:
				child.stderr.write(Buffer.from(frame.payload));
				return;
			case FRAME.exit: {
				this.#children.delete(frame.id);
				const exit = JSON.parse(frame.payload.toString("utf8")) as {
					code: number | null;
					signal: string | null;
				};
				child.exited(exit.code ?? null, exit.signal ?? null);
				return;
			}
			case FRAME.failed:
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
	stdinMode: "pipe" | "none",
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
