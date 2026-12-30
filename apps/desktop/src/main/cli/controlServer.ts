/**
 * The socket the `devhub` command talks to.
 *
 * One request per connection: a line of JSON in, a line of JSON out, close. But
 * an answer asking the command for what only it can read (`--tell`'s piped
 * text, its `--attach` files) leaves the connection open for the request again,
 * and a `toolchain` streams (`serveToolchain`). Nothing is kept, so a client
 * that dies mid-request costs one socket and no state.
 *
 * Every failure becomes `{ ok: false, message }` and is *printed by the CLI*:
 * that is the report, not a log line nobody reads.
 *
 * The socket is there before what answers it is: a request that comes while
 * DevHub starts is held (`devhubStart.ts`).
 */

import { megabytes } from "../../model/amounts.js";
import type { MachineId } from "../../model/machineId.js";
import { PRIVATE_FILE } from "../../model/atomicFile.js";
import { isMissing } from "../../model/isMissing.js";
import { chmodSync, unlinkSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { privateDirectory } from "../runtime/privateDirectory.js";
import { failureAnswer, failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import { handedOut } from "../secrets/handedOut.js";
import { TasksOff } from "../orchestrator/taskStore.js";
import { withTroubleLine } from "../../model/injectedTexts.js";
import {
	parseControlRequest,
	parseToolchainInput,
	type ClipboardData,
	type ControlHeld,
	type ControlRequest,
	type ControlResponse,
	type ToolchainFrame,
} from "./protocol.js";
import type { DevhubStart, StartWaiter } from "./devhubStart.js";
import { MAX_TOTAL } from "../orchestrator/attachments.js";
import { answerJson } from "./tell/answerJson.js";
import { tellFromWords } from "./tell/request.js";
import type { CliTell } from "../shell/tell/cliTell.js";
import type { CliRequests } from "../shell/cliRequests.js";
import type { CliOpens } from "../shell/cliOpens.js";

const MIB = 1024 * 1024;

/**
 * Longer than any request DevHub sends (the longest is a `tell` carrying its
 * `--attach` files, a third longer as base64, with room for its words and what
 * is around the files); short enough that nothing accumulates. In whole MiB, as
 * its refusal says it.
 */
const MAX_REQUEST_BYTES = (Math.ceil((MAX_TOTAL * 4) / 3 / MIB) + 2) * MIB;

/**
 * The far end of a `toolchain` request: the `devhub` command, as the handler
 * sees it.
 */
export interface ToolchainConnection {
	/** False: the command has not taken what it was sent yet (`drained`). */
	send(
		frame: Extract<ToolchainFrame, { stdout: string } | { stderr: string }>,
	): boolean;
	/** Once the command has taken what it was sent, or is gone. */
	drained(): Promise<void>;
	/**
	 * Ask the command for its stdin: its bytes, then `null` once. Nothing of it is
	 * sent before, so a program that is not there yet has nothing kept for it, and
	 * the connection is read all along: a command that leaves is noticed however
	 * much it has to send. There is one listener.
	 */
	onInput(listener: (bytes: Uint8Array | null) => void): void;
	onClose(listener: () => void): void;
}

/**
 * The command that asked, on its connection. `gone` also ends what is under way
 * for it: interrupted, killed or its pane closed, what it waits for is given up
 * and a question put to the person for it is withdrawn.
 */
export interface AskingCommand extends StartWaiter {
	/** `why`: what it waits for; undefined: DevHub's start. */
	readonly held: (why?: string) => void;
}

/**
 * `machine` is the one the request came from, by the socket it came to
 * (`hostRoads.ts`): the paths in it are that machine's.
 */
export interface ControlHandlers {
	readonly activate: CliOpens["activate"];
	/** Answers with the text the CLI prints. */
	readonly open: CliOpens["open"];
	/**
	 * A `--wait` ended: its editor was closed. Answers with what the CLI would
	 * print if anyone were reading it.
	 */
	waitEnded(waitMarkerPath: string, machine: MachineId): Promise<string>;
	readonly addAgent: CliRequests["addAgent"];
	version(): Promise<string>;
	metrics(): Promise<string>;
	readonly clipboardWrite: CliRequests["clipboardWrite"];
	readonly clipboardRead: CliRequests["clipboardRead"];
	/** Answers with the exit status, or throws the sentence the command prints. */
	readonly toolchain: CliRequests["toolchain"];
	readonly tell: CliTell["tell"];
	readonly taskOf: CliTell["taskOf"];
}

export interface ControlServer {
	readonly socketPath: string;
	close(): Promise<void>;
}

/**
 * How a connection to a socket with nobody behind it fails: none there, one a
 * run that ended left (`cli/socket.go` takes the same two for a DevHub that
 * does not run), or a file that is no socket.
 */
const DIAL_NOBODY: readonly string[] = ["ENOENT", "ECONNREFUSED", "ENOTSOCK"];

/**
 * Take the socket path over, or refuse.
 *
 * A socket file left behind by a crash is cleared; one with a live DevHub
 * behind it means two mains share one user-data directory, which the
 * single-instance claim exists to prevent. Only the refusals of `DIAL_NOBODY`
 * say that nobody is there: a DevHub too busy to take a connection fails
 * otherwise.
 */
async function claimSocketPath(socketPath: string): Promise<void> {
	privateDirectory(dirname(socketPath));
	const alive = await new Promise<boolean>((resolve) => {
		const probe = connect(socketPath);
		probe.once("connect", () => {
			probe.destroy();
			resolve(true);
		});
		probe.once("error", (error: NodeJS.ErrnoException) => {
			probe.destroy();
			resolve(!DIAL_NOBODY.includes(error.code ?? ""));
		});
	});
	if (alive) {
		throw new Refusal(
			`別の DevHub がすでに動いています (${socketPath} を使っています)。1 つのデータフォルダを 2 つの DevHub で使うことはできないので、起動しませんでした。動いているほうを使うか、それを終了してから開いてください。`,
		);
	}
	try {
		unlinkSync(socketPath);
	} catch (error) {
		if (!isMissing(error)) throw error;
	}
}

export async function startControlServer(
	socketPath: string,
	start: DevhubStart<ControlHandlers>,
	machine: MachineId,
): Promise<ControlServer> {
	await claimSocketPath(socketPath);

	const server: Server = createServer((socket) => {
		serve(socket, start, machine);
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(socketPath, () => {
			server.off("error", reject);
			resolve();
		});
	});
	// The directory is 0700 (`claimSocketPath`).
	chmodSync(socketPath, PRIVATE_FILE);
	console.log(
		`[devhub] control socket of ${machine} listening on ${socketPath}`,
	);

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

/** The command answers the piped text and the files once each. */
const MAX_REQUESTS_PER_CONNECTION = 3;

function serve(
	socket: Socket,
	start: DevhubStart<ControlHandlers>,
	machine: MachineId,
): void {
	// The chunks are kept as they came and joined once, when the newline is in,
	// and only the newest is searched for it: a string grown by `+=` and searched
	// from the start on every chunk was quadratic, tens of seconds of main's time
	// for one 36 MB `--attach`.
	let chunks: string[] = [];
	let length = 0;
	let requests = 0;
	let busy = false;
	let closed = false;
	/** Set once the request is a `toolchain`: what comes now is its input. */
	let streaming: ((chunk: string) => void) | undefined;
	const closeListeners: (() => void)[] = [];
	const gone = new AbortController();
	closeListeners.push(() => {
		gone.abort();
	});
	const waiter: AskingCommand = {
		gone: gone.signal,
		held: (message) => {
			if (closed) return;
			const line: ControlHeld = {
				held: true,
				...(message === undefined ? {} : { message }),
			};
			socket.write(`${JSON.stringify(line)}\n`);
		},
	};

	const answer = (response: ControlResponse) => {
		if (closed) return;
		const line = `${JSON.stringify(response)}\n`;
		// On a host, a new connection is a new channel on the ssh connection, and a
		// round trip.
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
			answer({
				ok: false,
				message: `渡された内容が大きすぎるため (${megabytes(MAX_REQUEST_BYTES)} まで)、何も実行していません。テキストや添付を減らすか、分けて実行してください。`,
			});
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
			void answer(refusedFor(error));
			return;
		}
		if (request.kind === "toolchain") {
			streaming = serveToolchain(
				request,
				machine,
				socket,
				start,
				waiter,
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
		void answerParsed(request, machine, start, waiter, socket).then(answer);
	});
	socket.on("error", (error) => {
		// A client that vanished is not DevHub's failure to report; anything
		// else about this socket is, and the log is where a socket lives.
		if ((error as NodeJS.ErrnoException).code === "EPIPE") return;
		console.error(`[devhub] control socket: ${failureText(error)}`);
	});
	socket.on("close", () => {
		closed = true;
		for (const listener of closeListeners) listener();
	});
}

/**
 * One `toolchain` connection. The returned function takes the socket's chunks
 * from then on.
 *
 * The command going before the handler is done is the handler's to act on: a
 * build must not outlive the pane that asked for it. A line that is not input
 * ends the connection, which does the same, and the command is told why: a
 * host's `devhub` is replaced when this DevHub first reaches the host, and
 * until then one of another version, which sends its stdin unasked, reaches
 * this DevHub over an ssh connection that outlived the one before.
 */
function serveToolchain(
	request: Extract<ControlRequest, { kind: "toolchain" }>,
	machine: MachineId,
	socket: Socket,
	start: DevhubStart<ControlHandlers>,
	waiter: StartWaiter,
	closeListeners: (() => void)[],
	finish: () => void,
): (chunk: string) => void {
	let pending = "";
	let over = false;
	/** Undefined until the stdin was asked for. */
	let input: ((bytes: Uint8Array | null) => void) | undefined;
	const write = (frame: ToolchainFrame): boolean =>
		over || socket.write(lineOf(frame));
	const connection: ToolchainConnection = {
		send: write,
		drained: () =>
			new Promise((resolve) => {
				if (over || waiter.gone.aborted || !socket.writableNeedDrain) {
					resolve();
					return;
				}
				const taken = () => {
					socket.off("drain", taken);
					waiter.gone.removeEventListener("abort", taken);
					resolve();
				};
				socket.once("drain", taken);
				waiter.gone.addEventListener("abort", taken, { once: true });
			}),
		onInput: (listener) => {
			input = listener;
			write({ stdin: true });
		},
		onClose: (listener) => {
			if (waiter.gone.aborted) listener();
			else closeListeners.push(listener);
		},
	};
	const feed = (chunk: string) => {
		pending += chunk;
		for (;;) {
			const newline = pending.indexOf("\n");
			if (newline < 0) return;
			const line = pending.slice(0, newline);
			pending = pending.slice(newline + 1);
			const taken = input;
			let bytes: Uint8Array | null;
			try {
				if (taken === undefined)
					throw new Refusal(
						"この devhub は動いている DevHub と版が違い、標準入力の渡し方が合わないため、コマンドは実行していません。このマシンの devhub は DevHub が接続したときに入れ替わります。DevHub でこのマシンのワークスペースを開き、ターミナルが表示されてから、もう一度実行してください。",
					);
				const parsed = parseToolchainInput(line);
				bytes =
					parsed.stdin === undefined
						? null
						: Buffer.from(parsed.stdin, "base64");
			} catch (error) {
				console.error(`[devhub] toolchain input: ${failureText(error)}`);
				finishWith(refusedFor(error));
				// Not when the command leaves: what it started ends now.
				socket.destroySoon();
				return;
			}
			taken(bytes);
		}
	};
	const finishWith = (frame: ToolchainFrame) => {
		if (over) return;
		over = true;
		finish();
		socket.end(lineOf(frame));
	};
	start
		.ended(waiter)
		.then((handlers) => handlers.toolchain(request, connection, machine))
		.then(
			(code) => {
				finishWith({ ok: true, code });
			},
			(error: unknown) => {
				finishWith(refusedFor(error));
			},
		);
	return feed;
}

const lineOf = (frame: ToolchainFrame): string => `${JSON.stringify(frame)}\n`;

/** As the command that met it prints it, masked. */
function failureSaid(failure: unknown): string {
	return handedOut.masked(failureAnswer(failure));
}

/** That nothing was done. */
const refusedFor = (failure: unknown) =>
	({ ok: false, message: failureSaid(failure) }) as const;

/** An answer the command replies to on the same connection. */
function asksAgain(response: ControlResponse): boolean {
	return (
		!response.ok &&
		(response.stdin === true ||
			(response.files !== undefined && response.files.length > 0))
	);
}

/**
 * The whole protocol for one line, with no socket in it: for the tests of what
 * the dispatch decides.
 */
export async function answerControlRequest(
	line: string,
	start: DevhubStart<ControlHandlers>,
	machine: MachineId,
): Promise<ControlResponse> {
	let request: ControlRequest;
	try {
		request = parseControlRequest(line);
	} catch (error) {
		return refusedFor(error);
	}
	// One line with no connection: nobody to go away, or to be told it waits.
	return answerParsed(request, machine, start, {
		gone: new AbortController().signal,
		held: () => undefined,
	});
}

async function answerParsed(
	request: ControlRequest,
	machine: MachineId,
	start: DevhubStart<ControlHandlers>,
	waiter: AskingCommand,
	connection?: Socket,
): Promise<ControlResponse> {
	if (request.kind === "ping")
		return start.over
			? { ok: true, message: "DevHub is running." }
			: { ok: true, message: "DevHub is starting.", starting: true };
	try {
		if (request.kind === "tell")
			return await answerTell(request, machine, start, waiter, connection);
		const handlers = await start.ended(waiter);
		switch (request.kind) {
			case "activate":
				return {
					ok: true,
					...(await handlers.activate(request, machine, waiter)),
				};
			case "open":
				return { ok: true, ...(await handlers.open(request, machine, waiter)) };
			case "wait-ended":
				return {
					ok: true,
					message: await handlers.waitEnded(request.waitMarkerPath, machine),
				};
			case "add-agent":
				return {
					ok: true,
					message: await handlers.addAgent(
						request,
						machine,
						waiter,
						connection,
					),
				};
			case "version":
				return { ok: true, message: await handlers.version() };
			case "metrics":
				return { ok: true, message: await handlers.metrics() };
			case "toolchain":
				// A stream, not an answer: `serve` takes it before it gets here.
				throw new Error("a toolchain request is answered as a stream");
			case "clipboard-copy":
				await handlers.clipboardWrite(request.text);
				return { ok: true, message: "" };
			case "clipboard-paste":
				return {
					ok: true,
					message: "",
					data: {
						text: await handlers.clipboardRead(machine),
					} satisfies ClipboardData,
				};
		}
	} catch (error) {
		return refusedFor(error);
	}
}

/**
 * `devhub --tell`'s words, parsed here and run. A failure of the operation is
 * caught here rather than by the caller, for its answer to say `json` too.
 */
async function answerTell(
	request: Extract<ControlRequest, { kind: "tell" }>,
	machine: MachineId,
	start: DevhubStart<ControlHandlers>,
	waiter: AskingCommand,
	connection: Socket | undefined,
): Promise<ControlResponse> {
	const words = tellFromWords(
		request.argv,
		request.cwd,
		request.home,
		request.stdin,
		request.files,
		request.tty,
	);
	const from = { origin: request.origin, machine };
	const refused = async (message: string) =>
		withTroubleLine(
			message,
			"断り",
			await start.made?.taskOf(from, connection),
		);
	switch (words.kind) {
		case "invalid":
			return { ok: false, message: await refused(words.message), usage: true };
		case "help":
			return { ok: true, message: words.usage };
		case "needs-stdin":
			return {
				ok: false,
				message:
					"これはパイプで渡されたテキストを読みます ('-'、secrets set)。パイプで渡して実行してください。",
				stdin: true,
			};
		case "needs-files":
			return {
				ok: false,
				message:
					"--attach のファイルは、コマンドを実行したマシンで読みます。そこの devhub から実行してください。",
				files: words.paths,
			};
		case "tell":
			try {
				const handlers = await start.ended(waiter);
				const answer = await handlers.tell(
					words.command,
					from,
					words.as,
					waiter,
					connection,
				);
				return {
					ok: true,
					message: answer.message,
					data: answerJson(answer.data),
					json: words.json,
				};
			} catch (error) {
				return {
					ok: false,
					// A 困りごと is on the board too: with that off, none can be made.
					message:
						error instanceof TasksOff
							? failureSaid(error)
							: await refused(failureSaid(error)),
					json: words.json,
				};
			}
	}
}
