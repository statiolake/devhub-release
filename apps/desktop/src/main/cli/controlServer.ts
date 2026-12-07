/**
 * The socket the `devhub` command talks to.
 *
 * One request per connection: a line of JSON in, a line of JSON out, close —
 * except that an answer asking the command for what only it can read (`--tell`'s
 * piped text, its `--attach` files) leaves the connection open for the request
 * again. Nothing is streamed and nothing is kept, so a client that dies
 * mid-request costs one socket and no state.
 *
 * Every failure becomes `{ ok: false, message }` and is *printed by the CLI* —
 * that is the report, not a log line nobody reads. A handler that throws is
 * reported with its own message; the connection is never left hanging and the
 * error is never swallowed.
 */

import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { failureText } from "../../model/wire.js";
import {
	parseControlRequest,
	parseToolchainInput,
	type ControlOpenRequest,
	type ControlRequest,
	type ControlResponse,
	type ToolchainFrame,
} from "./protocol.js";
import type { TellCommand } from "./tell/command.js";
import { tellFromWords } from "./tell/request.js";

/**
 * Longer than any request DevHub sends — a `tell` carrying its `--attach`
 * files (25 MB at most, as base64) the longest; short enough that nothing
 * accumulates.
 */
const MAX_REQUEST_BYTES = 36 * 1024 * 1024;

/**
 * The far end of a `toolchain` request: the `devhub` command, as the handler
 * sees it. `send` carries the command's output; what the command sends (its
 * stdin and the end of it) is `onInput`; `onClose` is the command going away
 * (it was interrupted, or its pane died) and the handler stops what it
 * started.
 */
export interface ToolchainConnection {
	send(frame: { readonly stdout: string } | { readonly stderr: string }): void;
	/** Bytes of the command's stdin, then `null` once. */
	onInput(listener: (bytes: Uint8Array | null) => void): void;
	onClose(listener: () => void): void;
}

export interface ControlHandlers {
	/**
	 * The person started an operation: this is a command they typed. Called
	 * before it is answered, as a dispatch from the window is.
	 */
	personStarted(): void;
	/** Bring DevHub to the front, and change nothing else. */
	activate(): Promise<string>;
	/** A folder or a file. Answers with the text the CLI prints. */
	open(request: ControlOpenRequest): Promise<string>;
	/**
	 * A `--wait` ended: its editor was closed. Answers with the text the CLI
	 * would print if anyone were reading it.
	 */
	waitEnded(waitMarkerPath: string): Promise<string>;
	addAgent(
		profileId: string,
		args: readonly string[],
		cwd: string,
	): Promise<string>;
	version(): Promise<string>;
	/** One reading of the app's own cost, as JSON. */
	metrics(): Promise<string>;
	/**
	 * `devhub clipboard copy`: put `text` on this Mac's clipboard. `machine`
	 * is the asking command's, `undefined` on this Mac.
	 */
	clipboardWrite(text: string, machine: string | undefined): Promise<void>;
	/** `devhub clipboard paste`: this Mac's clipboard, or a refusal (thrown). */
	clipboardRead(machine: string | undefined): Promise<string>;
	/**
	 * `devhub toolchain -- <cmd>`: run it and stream it through
	 * `connection`; answers with the exit status, or throws the sentence the
	 * command prints.
	 */
	toolchain(
		request: Extract<ControlRequest, { kind: "toolchain" }>,
		connection: ToolchainConnection,
	): Promise<number>;
	/**
	 * `devhub --tell`: see `tell/service.ts`. `gone` aborts when the asking
	 * command goes away before it is answered — interrupted, killed, its
	 * connection closed: what waits on its behalf (a `browser ask`) is
	 * withdrawn then.
	 */
	tell(
		command: TellCommand,
		origin: string | undefined,
		machine?: string | undefined,
		as?: string | undefined,
		context?: string | undefined,
		gone?: AbortSignal,
	): Promise<{ readonly message: string; readonly data: unknown }>;
	/**
	 * The words with what the asking session's context names put where they
	 * were left out (`withContextDefaults`), its live context first. Absent:
	 * the words as typed.
	 */
	tellDefaults?(
		argv: readonly string[],
		origin: string | undefined,
		context: string | undefined,
	): readonly string[];
}

export interface ControlServer {
	readonly socketPath: string;
	close(): Promise<void>;
}

/**
 * Take the socket path over, or refuse.
 *
 * A socket file left behind by a crash answers nothing; a socket file with a
 * live DevHub behind it means two mains share one user-data directory, which
 * is the state the single-instance claim exists to prevent. The first is
 * cleared, the second is a startup failure and says so.
 */
async function claimSocketPath(socketPath: string): Promise<void> {
	mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
	const alive = await new Promise<boolean>((resolve) => {
		const probe = connect(socketPath);
		probe.once("connect", () => {
			probe.destroy();
			resolve(true);
		});
		probe.once("error", () => {
			probe.destroy();
			resolve(false);
		});
	});
	if (alive) {
		throw new Error(
			`another DevHub is already listening on ${socketPath} — two instances cannot share one user-data directory`,
		);
	}
	try {
		unlinkSync(socketPath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

export async function startControlServer(
	socketPath: string,
	handlers: ControlHandlers,
): Promise<ControlServer> {
	await claimSocketPath(socketPath);

	const server: Server = createServer((socket) => {
		serve(socket, handlers);
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(socketPath, () => {
			server.off("error", reject);
			resolve();
		});
	});
	// Per-user, and only this user: the directory is 0700 and the socket 0600.
	chmodSync(socketPath, 0o600);
	console.log(`[devhub] control socket listening on ${socketPath}`);

	return {
		socketPath,
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => {
					resolve();
				});
			}),
	};
}

/**
 * How many times one connection is asked again after an answer that asked for
 * something: the command answers the piped text and the files once each.
 */
const MAX_REQUESTS_PER_CONNECTION = 3;

function serve(socket: Socket, handlers: ControlHandlers): void {
	// The request arrives in chunks; they are kept as they came and joined
	// once, when the newline is in, and only the newest chunk is searched for
	// it. A 36 MB `--attach` request is then read in time linear in its size —
	// a string grown by `+=` and searched from the start on every chunk was
	// quadratic: tens of seconds of main's time for one large attachment.
	let chunks: string[] = [];
	let length = 0;
	let requests = 0;
	let busy = false;
	let closed = false;
	/** Set once the request is a `toolchain`: lines now are its input. */
	let streaming: ((chunk: string) => void) | undefined;
	const closeListeners: (() => void)[] = [];
	// The asking command gone (its connection closed): a tell still at work
	// for it is told (`ControlHandlers.tell`'s `gone`).
	const gone = new AbortController();
	closeListeners.push(() => {
		gone.abort();
	});

	const answer = (response: ControlResponse) => {
		if (closed) return;
		const line = `${JSON.stringify(response)}\n`;
		// An answer that asks the command for its piped text or its files
		// leaves the connection open for the request again: on a host, a new
		// connection is a new channel on the ssh connection, and a round trip.
		if (asksAgain(response) && requests < MAX_REQUESTS_PER_CONNECTION) {
			socket.write(line);
			busy = false;
			return;
		}
		closed = true;
		socket.end(line);
	};

	socket.setEncoding("utf8");
	socket.on("data", (chunk: string) => {
		if (closed) return;
		if (streaming !== undefined) {
			streaming(chunk);
			return;
		}
		if (busy) {
			// The command never sends ahead of an answer; one that does is
			// refused rather than queued.
			closed = true;
			socket.destroy();
			return;
		}
		length += chunk.length;
		if (length > MAX_REQUEST_BYTES) {
			answer({ ok: false, message: "the request is too large" });
			return;
		}
		const newline = chunk.indexOf("\n");
		if (newline < 0) {
			chunks.push(chunk);
			return;
		}
		chunks.push(chunk.slice(0, newline));
		const line = chunks.join("");
		chunks = [];
		length = 0;
		busy = true;
		requests += 1;
		let request: ControlRequest;
		try {
			request = parseControlRequest(line);
		} catch (error) {
			void answer({ ok: false, message: failureText(error) });
			return;
		}
		if (request.kind === "toolchain") {
			streaming = serveToolchain(
				request,
				socket,
				handlers,
				closeListeners,
				() => {
					closed = true;
				},
			);
			// What came in the same chunk after the request is already input.
			const rest = chunk.slice(newline + 1);
			if (rest.length > 0) streaming(rest);
			return;
		}
		void answerParsed(request, handlers, gone.signal).then(answer);
	});
	socket.on("error", (error) => {
		// A client that vanished is not DevHub's failure to report; anything
		// else about this socket is, and the log is where a socket lives.
		if ((error as NodeJS.ErrnoException).code === "EPIPE") return;
		console.error(`[devhub] control socket: ${error.message}`);
	});
	socket.on("close", () => {
		closed = true;
		for (const listener of closeListeners) listener();
	});
}

/**
 * One `toolchain` connection: the request's answer is a stream of frames
 * (`ToolchainFrame`), and what the command sends after it is its stdin. The
 * returned function takes the socket's chunks from then on.
 *
 * The command going (the socket closing before the handler is done) is the
 * handler's to act on: a build must not outlive the pane that asked for it.
 * A line that is not input ends the connection, which does the same.
 */
function serveToolchain(
	request: Extract<ControlRequest, { kind: "toolchain" }>,
	socket: Socket,
	handlers: ControlHandlers,
	closeListeners: (() => void)[],
	finish: () => void,
): (chunk: string) => void {
	let pending = "";
	let over = false;
	const input: ((bytes: Uint8Array | null) => void)[] = [];
	const write = (frame: ToolchainFrame) => {
		if (!over) socket.write(`${JSON.stringify(frame)}\n`);
	};
	const connection: ToolchainConnection = {
		send: write,
		onInput: (listener) => {
			input.push(listener);
		},
		onClose: (listener) => {
			closeListeners.push(listener);
		},
	};
	const feed = (chunk: string) => {
		pending += chunk;
		for (;;) {
			const newline = pending.indexOf("\n");
			if (newline < 0) return;
			const line = pending.slice(0, newline);
			pending = pending.slice(newline + 1);
			let bytes: Uint8Array | null;
			try {
				const parsed = parseToolchainInput(line);
				bytes = "stdin" in parsed ? Buffer.from(parsed.stdin, "base64") : null;
			} catch (error) {
				console.error(`[devhub] toolchain input: ${failureText(error)}`);
				socket.destroy();
				return;
			}
			for (const listener of input) listener(bytes);
		}
	};
	const finishWith = (frame: ToolchainFrame) => {
		over = true;
		finish();
		socket.end(`${JSON.stringify(frame)}\n`);
	};
	handlers.toolchain(request, connection).then(
		(code) => {
			finishWith({ ok: true, code });
		},
		(error: unknown) => {
			finishWith({ ok: false, message: failureText(error) });
		},
	);
	return feed;
}

/** An answer the command replies to on the same connection. */
function asksAgain(response: ControlResponse): boolean {
	return (
		!response.ok &&
		(response.stdin === true ||
			(response.files !== undefined && response.files.length > 0))
	);
}

/**
 * One request, answered — the whole protocol, with no socket in it.
 *
 * Exported because it is the part worth testing on its own: everything the
 * dispatch decides (which handler, what a thrown handler becomes, how a
 * resolve's two outcomes are spelled on the wire) is a function of a line of
 * text and a set of handlers, and a test that had to bind a unix socket to
 * reach it would be a test about unix sockets. The socket's own properties —
 * the framing, its mode, a stale file — are tested through the real one, which
 * is the other half of the same file.
 */
export async function answerControlRequest(
	line: string,
	handlers: ControlHandlers,
): Promise<ControlResponse> {
	let request: ControlRequest;
	try {
		request = parseControlRequest(line);
	} catch (error) {
		return { ok: false, message: failureText(error) };
	}
	// One line with no connection to go away: nothing aborts it.
	return answerParsed(request, handlers, new AbortController().signal);
}

/** `answerControlRequest` once the line is parsed. */
async function answerParsed(
	request: ControlRequest,
	handlers: ControlHandlers,
	gone: AbortSignal,
): Promise<ControlResponse> {
	if (typedByPerson(request)) handlers.personStarted();
	try {
		switch (request.kind) {
			// Answered here rather than by a handler, and that is the point: what
			// is being asked is whether there is a DevHub behind this socket, and
			// an answer that depended on the app being able to do something would
			// be a different question with the same name. See `protocol.ts`.
			case "ping":
				return { ok: true, message: "DevHub is running." };
			case "activate":
				return { ok: true, message: await handlers.activate() };
			case "open":
				return { ok: true, message: await handlers.open(request) };
			case "wait-ended":
				return {
					ok: true,
					message: await handlers.waitEnded(request.waitMarkerPath),
				};
			case "add-agent":
				return {
					ok: true,
					message: await handlers.addAgent(
						request.profileId,
						request.args,
						request.cwd,
					),
				};
			case "version":
				return { ok: true, message: await handlers.version() };
			case "metrics":
				return { ok: true, message: await handlers.metrics() };
			case "tell":
				return await answerTell(request, handlers, gone);
			case "toolchain":
				// A stream, not an answer: `serve` takes it before it gets here.
				throw new Error("a toolchain request is answered as a stream");
			case "clipboard":
				if (request.op === "copy") {
					await handlers.clipboardWrite(request.text ?? "", request.machine);
					return { ok: true, message: "" };
				}
				return {
					ok: true,
					message: "",
					data: { text: await handlers.clipboardRead(request.machine) },
				};
		}
	} catch (error) {
		return { ok: false, message: failureText(error) };
	}
}

/**
 * `devhub --tell`'s words, parsed here and run.
 *
 * What the command does with each answer is in the answer: `usage` is a
 * refusal of the command line (exit 2), `stdin` asks for what is piped in,
 * and `json` says which of `message` and `data` to print — including for a
 * failure of the operation itself, which is why that is caught here rather
 * than by the caller's catch.
 */
async function answerTell(
	request: Extract<ControlRequest, { kind: "tell" }>,
	handlers: ControlHandlers,
	gone: AbortSignal,
): Promise<ControlResponse> {
	const words = tellFromWords(
		handlers.tellDefaults?.(request.argv, request.origin, request.context) ??
			request.argv,
		request.cwd,
		request.home,
		request.stdin,
		request.files,
	);
	switch (words.kind) {
		case "invalid":
			return { ok: false, message: words.message, usage: true };
		case "help":
			return { ok: true, message: words.usage };
		case "needs-stdin":
			return {
				ok: false,
				message:
					"This reads the text from what is piped in ('-', secrets set).",
				stdin: true,
			};
		case "needs-files":
			return {
				ok: false,
				message: "--attach reads the files where the command runs.",
				files: words.paths,
			};
		case "tell":
			try {
				const answer = await handlers.tell(
					words.command,
					request.origin,
					request.machine,
					words.as,
					request.context,
					gone,
				);
				return {
					ok: true,
					message: answer.message,
					data: answer.data,
					json: words.json,
				};
			} catch (error) {
				return { ok: false, message: failureText(error), json: words.json };
			}
	}
}

/**
 * Whether a person typed this — `devhub …` in a terminal — or DevHub's own
 * machinery sent it.
 *
 * A typed command is the person's next operation, exactly as a click in the
 * window is, and it retires what their last one left on screen by the same
 * rule. A ping and a `--wait` ending are nobody's next operation, and neither
 * is a `tell`, which is
 * mostly an Agent asking. Total, so a new request is a compile error here
 * until somebody says which it is.
 */
function typedByPerson(request: ControlRequest): boolean {
	switch (request.kind) {
		case "activate":
		case "open":
		case "add-agent":
		case "version":
		case "metrics":
			return true;
		case "ping":
		case "wait-ended":
		case "toolchain":
		case "tell":
		case "clipboard":
			return false;
	}
}
