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
 * reported in its own words (`failureAnswer`); the connection is never left
 * hanging and the error is never swallowed.
 *
 * The socket is there before what answers it is: a request that comes while
 * DevHub starts is held until it has (`devhubStart.ts`), in `answerParsed`,
 * `answerTell` and `serveToolchain`, and its command is told so first
 * (`ControlHeld`). What needs nothing of DevHub (a ping, a command line read
 * and refused, `--tell help`) is answered at once.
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
 * Longer than any request DevHub sends — a `tell` carrying its `--attach`
 * files (`MAX_TOTAL` at most, a third longer as base64) the longest, with
 * room for its words and what is around the files; short enough that nothing
 * accumulates. In whole MiB, as its refusal says it.
 */
const MAX_REQUEST_BYTES = (Math.ceil((MAX_TOTAL * 4) / 3 / MIB) + 2) * MIB;

/**
 * The far end of a `toolchain` request: the `devhub` command, as the handler
 * sees it. `send` carries the command's output; what the command sends (its
 * stdin and the end of it) is `onInput`; `onClose` is the command going away
 * (it was interrupted, or its pane died) and the handler stops what it
 * started.
 */
export interface ToolchainConnection {
	/** False: the command has not taken what it was sent yet (`drained`). */
	send(
		frame: Extract<ToolchainFrame, { stdout: string } | { stderr: string }>,
	): boolean;
	/** Once the command has taken what it was sent, or is gone. */
	drained(): Promise<void>;
	/**
	 * Ask the command for its stdin: its bytes, then `null` once. Nothing of it
	 * is sent before, so a program that is not there yet has nothing kept for
	 * it, and the connection is read all along: a command that leaves is
	 * noticed however much it has to send. There is one listener.
	 */
	onInput(listener: (bytes: Uint8Array | null) => void): void;
	onClose(listener: () => void): void;
}

/** The command that asks, to one whose answer may have to wait. */
export interface AskingCommand extends StartWaiter {
	/** It waits from now on, for what `why` says; undefined: for the start. */
	readonly held: (why?: string) => void;
}

/**
 * What answers each request. `machine` is the one the request came from, by
 * the socket it came to (`hostRoads.ts`): the paths in it are that machine's.
 */
export interface ControlHandlers {
	/** Bring DevHub to the front, and change nothing else. */
	readonly activate: CliOpens["activate"];
	/** A folder or a file. Answers with the text the CLI prints. */
	readonly open: CliOpens["open"];
	/**
	 * A `--wait` ended: its editor was closed. Answers with the text the CLI
	 * would print if anyone were reading it.
	 */
	waitEnded(waitMarkerPath: string, machine: MachineId): Promise<string>;
	/** `devhub --agent`; `asker` and `connection` as for `tell`. */
	readonly addAgent: CliRequests["addAgent"];
	version(): Promise<string>;
	/** One reading of the app's own cost, as JSON. */
	metrics(): Promise<string>;
	/** `devhub clipboard copy`: put `text` on this Mac's clipboard. */
	readonly clipboardWrite: CliRequests["clipboardWrite"];
	/** `devhub clipboard paste`: this Mac's clipboard, or a refusal (thrown). */
	readonly clipboardRead: CliRequests["clipboardRead"];
	/**
	 * `devhub toolchain -- <cmd>`: run it and stream it through
	 * `connection`; answers with the exit status, or throws the sentence the
	 * command prints.
	 */
	readonly toolchain: CliRequests["toolchain"];
	/**
	 * `devhub --tell`: see `tell/service.ts`. `asker` is the asking
	 * command: its `gone` aborts when it goes away before it is answered —
	 * interrupted, killed, its connection closed: what waits on its behalf (a
	 * `browser ask`) is withdrawn then. `connection` is the command's, for who runs it
	 * (`whoConnected.ts`).
	 */
	readonly tell: CliTell["tell"];
	/** The task of whoever asks, for a refusal to name: undefined where none is known. */
	readonly taskOf: CliTell["taskOf"];
}

export interface ControlServer {
	readonly socketPath: string;
	close(): Promise<void>;
}

/**
 * How a connection to a socket with nobody behind it fails: none there, one a
 * run that ended left (the command's `Dial` takes the same two for a DevHub
 * that does not run, `cli/socket.go`), or a file that is no socket.
 */
const DIAL_NOBODY: readonly string[] = ["ENOENT", "ECONNREFUSED", "ENOTSOCK"];

/**
 * Take the socket path over, or refuse.
 *
 * A socket file left behind by a crash answers nothing; a socket file with a
 * live DevHub behind it means two mains share one user-data directory, which
 * is the state the single-instance claim exists to prevent. The first is
 * cleared, the second is a startup failure and says so. Which it is is said by
 * the refusal alone (`DIAL_NOBODY`): one that fails otherwise (a DevHub too busy
 * to take a connection) is not nobody.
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

/**
 * Opens the socket `machine`'s requests come to: from here one is heard, and
 * answered once `start` is over.
 */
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
	// Per-user, and only this user: the directory is 0700, made or found
	// (`claimSocketPath`), and the socket 0600.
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

/**
 * How many times one connection is asked again after an answer that asked for
 * something: the command answers the piped text and the files once each.
 */
const MAX_REQUESTS_PER_CONNECTION = 3;

function serve(
	socket: Socket,
	start: DevhubStart<ControlHandlers>,
	machine: MachineId,
): void {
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
	// for it is told (`ControlHandlers.tell`'s `gone`), and one that waits
	// for DevHub's start is dropped.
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
			void answer({ ok: false, message: failureSaid(error) });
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
 * One `toolchain` connection: the request's answer is a stream of frames
 * (`ToolchainFrame`), and what the command sends after it is its stdin. The
 * returned function takes the socket's chunks from then on.
 *
 * The command going (the socket closing before the handler is done) is the
 * handler's to act on: a build must not outlive the pane that asked for it.
 * A line that is not input ends the connection, which does the same, and the
 * command is told why: a host's `devhub` is replaced when this DevHub first
 * reaches the host, and until then one of another version, which sends its
 * stdin unasked, reaches this DevHub over an ssh connection that outlived the
 * one before.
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
	/** What takes the command's stdin, once it was asked for. */
	let input: ((bytes: Uint8Array | null) => void) | undefined;
	const write = (frame: ToolchainFrame): boolean =>
		over || socket.write(`${JSON.stringify(frame)}\n`);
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
				finishWith({ ok: false, message: failureSaid(error) });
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
		socket.end(`${JSON.stringify(frame)}\n`);
	};
	start
		.ended(waiter)
		.then((handlers) => handlers.toolchain(request, connection, machine))
		.then(
			(code) => {
				finishWith({ ok: true, code });
			},
			(error: unknown) => {
				finishWith({ ok: false, message: failureSaid(error) });
			},
		);
	return feed;
}

/** A failure's words, as the command that met it prints them, masked. */
function failureSaid(failure: unknown): string {
	return handedOut.masked(failureAnswer(failure));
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
 * text and a start that is over, and a test that had to bind a unix socket to
 * reach it would be a test about unix sockets. The socket's own properties —
 * the framing, its mode, a stale file — are tested through the real one, which
 * is the other half of the same file.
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
		return { ok: false, message: failureSaid(error) };
	}
	// One line with no connection: nobody to go away, or to be told it waits.
	return answerParsed(request, machine, start, {
		gone: new AbortController().signal,
		held: () => undefined,
	});
}

/** `answerControlRequest` once the line is parsed. */
async function answerParsed(
	request: ControlRequest,
	machine: MachineId,
	start: DevhubStart<ControlHandlers>,
	waiter: AskingCommand,
	connection?: Socket,
): Promise<ControlResponse> {
	// Answered here rather than by a handler, and that is the point: what
	// is being asked is whether there is a DevHub behind this socket, and
	// an answer that depended on the app being able to do something would
	// be a different question with the same name. See `protocol.ts`.
	if (request.kind === "ping")
		return start.over
			? { ok: true, message: "DevHub is running." }
			: { ok: true, message: "DevHub is starting.", starting: true };
	try {
		// Its words are read before DevHub is waited for.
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
		return { ok: false, message: failureSaid(error) };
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
	machine: MachineId,
	start: DevhubStart<ControlHandlers>,
	waiter: AskingCommand,
	connection: Socket | undefined,
): Promise<ControlResponse> {
	// The words as typed: nothing left out is filled from the session's
	// context (the CLI is strict, docs/devhub-cli.md).
	const words = tellFromWords(
		request.argv,
		request.cwd,
		request.home,
		request.stdin,
		request.files,
		request.tty,
	);
	const from = { origin: request.origin, machine };
	// A refusal of the words waits for no start: before it, no task is known.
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
