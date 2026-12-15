/**
 * DevHub's own front door, and the only one.
 *
 * The `devhub` command (`cli/`, a Go binary — `docs/devhub-cli.md`) speaks
 * this protocol over one unix socket in the running app's user-data
 * directory, and so does everything else that asks the running DevHub for
 * something from outside it. Two protocols would be two truths about what
 * "open this" means, and the second one would be the one nobody tested.
 *
 * The command is built with the app and carried inside it, so the two ends
 * are always one build: a request shape changes on both sides in one commit.
 * `cli/testdata/requests.jsonl` is what the command sends, and both suites
 * read it.
 *
 * The framing is one JSON object per line, request then response, then the
 * connection closes. There is no token: the socket lives under the user's own
 * application-support directory, is created 0600 inside a 0700 directory, and
 * a unix socket carries no network reachability. Anything that can read it can
 * already read the state file beside it.
 */

import { join } from "node:path";

/** Where the running app listens. One per user-data directory, so a scratch
 * run and a real one never meet. */
export function controlSocketPath(userDataPath: string): string {
	return join(userDataPath, "devhub", "control.sock");
}

/**
 * The user-data directory a workbench extension is running against.
 *
 * An extension is told its own global-storage directory and nothing else about
 * the app's layout, and that directory is always `<user data>/User/…` (or
 * `<user data>/User/profiles/<id>/…` under a non-default profile). Taking the
 * parent of the last `User` segment therefore gives the user-data directory in
 * both layouts, without an environment variable that a spawned extension host
 * may not have been given.
 */
export function userDataPathFromGlobalStorage(
	globalStoragePath: string,
): string | undefined {
	const marker = "/User/";
	const index = globalStoragePath.lastIndexOf(marker);
	return index <= 0 ? undefined : globalStoragePath.slice(0, index);
}

/** Where `--goto` asks for the cursor. One-based, as every editor counts. */
export interface ControlPosition {
	readonly line: number;
	readonly column: number;
}

export type ControlRequest =
	| {
			/**
			 * Is there a DevHub behind this socket?
			 *
			 * Not a command: the answer is the *fact that an answer came back*,
			 * which is the one thing a connection does not establish. A unix
			 * socket reverse-forwarded onto a host with `ssh -R` belongs to the
			 * host's sshd, so `connect()` there succeeds long after the DevHub at
			 * the far end has quit — and `devhub --wait` on the host, whose whole
			 * job is to stop waiting when there is nobody left to close the file,
			 * waited forever. `git commit` over there never came back.
			 *
			 * So it is answered here, by the server loop itself, without going
			 * through a handler. "DevHub is running" must not be a claim about
			 * what DevHub can currently *do*: an app too busy to open a window is
			 * still an app that will close the editor, and an app that is gone
			 * answers nothing at all, which is the whole distinction.
			 */
			readonly kind: "ping";
	  }
	| {
			/**
			 * `devhub`, with nothing after it: typed in one of DevHub's
			 * terminals, an empty Editor over that terminal, as `devhub
			 * <file>` opens a file there (an editor run with no file);
			 * anywhere else, DevHub brought to the front.
			 *
			 * It is a request of its own rather than an `open` with no path
			 * because away from DevHub's terminals it is not an open — nothing
			 * is chosen, nothing is revealed, and the selection the person
			 * left is the selection they come back to. Every other request
			 * here ends by bringing DevHub forward; this one is that ending on
			 * its own.
			 */
			readonly kind: "activate";
			/** Which computer the asking `devhub` runs on, as an `open`'s. */
			readonly machine?: string;
			/** The asking `devhub`'s controlling terminal, as an `open`'s. */
			readonly tty?: string;
			/** The marker it waits on when the answer says `waiting`, as an `open`'s. */
			readonly terminalMarkerPath?: string;
	  }
	| {
			/**
			 * A folder or a file the person asked DevHub to open, and — for
			 * `--goto` — where in it. A position is part of an open rather than
			 * a request of its own because it *is* one: the same ancestor walk
			 * picks the same workspace, and the only difference is what the
			 * editor is told once the file is there.
			 */
			readonly kind: "open";
			readonly path: string;
			readonly cwd: string;
			/**
			 * Which computer `path` is a path on: `local`, or `ssh:<host>` — a
			 * `RuntimeId`, the key everything about a machine is filed under.
			 *
			 * Absent means `local`, because that is what every caller that
			 * cannot say is: the launcher in this Mac's PATH, and a Finder
			 * open. A `devhub` run on a host says so, and it must — a path is
			 * a path on one computer, and `/srv/app` on two of them is one
			 * root to a matcher that was not told which is asking. The answer
			 * it gives then is not a slower open, it is a file opened from the
			 * wrong disk into a window that is not showing it.
			 */
			readonly machine?: string;
			/**
			 * Which pane the request came from: `<machine>\t<workspaceId |
			 * "scratch">\t<agentId | "none">`, as the pane's `DEVHUB_ORIGIN`
			 * spells it. The Agent is the difference between "in that window"
			 * and "beside the thing in it that asked".
			 *
			 * Separate from `machine` because they answer separate questions.
			 * `machine` is which computer the *path* is on; `origin` is which
			 * window is *asking*. A local terminal inside an SSH Workspace's
			 * window does not exist, but a local terminal opening a path while
			 * an SSH Workspace shares the root does — so one cannot be read off
			 * the other.
			 *
			 * Absent whenever the caller was not started from a DevHub pane: a
			 * login shell, a script, a Finder drop. That is the honest unknown
			 * and the containing-Workspace rule answers for it.
			 */
			readonly origin?: string;
			readonly position?: ControlPosition;
			/**
			 * `--wait`: the file the CLI is holding a terminal open for.
			 *
			 * The workbench deletes this file once the editor is closed, and
			 * the CLI returns when it goes. It rides along with the open for
			 * the same reason a position does — it is a fact about *this*
			 * open, and there is no waiting to be done for a file nobody
			 * opened.
			 */
			readonly waitMarkerPath?: string;
			/**
			 * The asking `devhub`'s controlling terminal, as for a `tell`: an
			 * open from a pane's terminal goes over that pane (an Editor window
			 * on the terminal, which comes back when the window closes).
			 */
			readonly tty?: string;
			/**
			 * Without `--wait`, from a terminal: the marker the command waits
			 * on when the answer says `waiting` (the file opened over its own
			 * terminal). Removed like a `--wait`'s.
			 */
			readonly terminalMarkerPath?: string;
	  }
	| {
			/**
			 * The `--wait` named by this marker is over: the editor was closed.
			 *
			 * Sent by the CLI itself, once, on its way out. The CLI is what
			 * polls the marker, so the CLI is what knows; an app that watched
			 * the same marker would be a second answer to one question, free to
			 * disagree with the first. What DevHub does with it is go back to
			 * whatever was selected before the open — see `waitReturn.ts`.
			 */
			readonly kind: "wait-ended";
			readonly waitMarkerPath: string;
	  }
	| {
			/** DevHub's version, and the commit it was built from. */
			readonly kind: "version";
	  }
	| {
			/**
			 * One reading of what the running app is costing: every process's
			 * CPU and memory, joined to the workbench it is showing, plus the
			 * rates DevHub counts about itself.
			 *
			 * It goes over this socket rather than to a log because the only
			 * process that can answer it is the running one, and because a
			 * reading is a thing somebody takes twice a minute apart — a log
			 * would make the interval whatever the log happened to flush at.
			 */
			readonly kind: "metrics";
	  }
	| {
			/**
			 * `devhub --tell`: one of DevHub's own operations, by name, as the
			 * words typed after `--tell`. The app parses them (`tell/request.ts`,
			 * `tell/command.ts` for the vocabulary, `tell/service.ts` for what
			 * each one does), with paths made absolute against `cwd` and `home`,
			 * which are the asking machine's. `origin` is the asking pane's, as
			 * for `open`: it is how an answer is credited to the Agent that
			 * gave it.
			 */
			readonly kind: "tell";
			readonly argv: readonly string[];
			readonly cwd: string;
			readonly home: string;
			/**
			 * What was piped in, sent only after an answer with `stdin: true`
			 * said a `-` in the words stands for text.
			 */
			readonly stdin?: string;
			/**
			 * The files the words attach (`--attach PATH`), read where the
			 * command runs — on the host, for a command run on one — and sent
			 * only after an answer with `files` named them: base64, by the
			 * absolute path that answer gave.
			 */
			readonly files?: Readonly<Record<string, string>>;
			readonly origin?: string;
			/**
			 * The asking session's `DEVHUB_CONTEXT`: its role and subject, the
			 * start-time hint (`orchestrator/sessionContext.ts`).
			 */
			readonly context?: string;
			/**
			 * Which computer the asking `devhub` runs on (`DEVHUB_MACHINE`, set
			 * by the shim DevHub writes on a host or in a container), so the
			 * paths in the command are read on that machine even when no pane
			 * origin says so: an Agent's own shell, a script on the host.
			 */
			readonly machine?: string;
			/**
			 * The asking `devhub`'s controlling terminal (`/dev/pts/3`), as the
			 * machine names it: the PTY whose terminal it is is the pane
			 * `pane …` / `term …` read `self` as.
			 */
			readonly tty?: string;
	  }
	| {
			/**
			 * `devhub clipboard copy|paste` (and the `pbcopy`, `xclip`, … DevHub
			 * puts on a pane's PATH, `docs/clipboard.md`): this Mac's clipboard,
			 * for a program on whichever machine the command runs. `machine` is
			 * the asking command's (`DEVHUB_MACHINE`): a paste asked from a host
			 * is refused when `[terminal] remote_clipboard_read` is off.
			 */
			readonly kind: "clipboard";
			readonly op: "copy" | "paste";
			/** A copy's text, at most `MAX_CLIPBOARD_BYTES`. */
			readonly text?: string;
			readonly machine?: string;
	  }
	| {
			/**
			 * `devhub toolchain -- <cmd>`: run `argv` in the toolchain of the
			 * Workspace that contains `cwd`, on `machine` (the container when one
			 * is attached, else the machine itself), and stream it back.
			 *
			 * The one request whose answer is not one line: the connection
			 * stays open and carries `ToolchainFrame`s both ways until the
			 * command ends or the command (`devhub`) goes
			 * (`docs/devhub-cli.md`, "Streaming: `devhub toolchain`").
			 * `argv` is the command's words as typed: never a shell string, and
			 * never joined. The caller's environment is not sent: a command
			 * runs in the toolchain's own, as `:!` does.
			 */
			readonly kind: "toolchain";
			readonly argv: readonly string[];
			readonly cwd: string;
			readonly machine?: string;
			readonly origin?: string;
	  }
	| {
			/** An Agent for the workspace the current directory belongs to. */
			readonly kind: "add-agent";
			readonly profileId: string;
			readonly args: readonly string[];
			readonly cwd: string;
	  };

/**
 * An `open`, whole.
 *
 * The handler takes the request rather than its fields spread out, because the
 * fields are what an open *is* — a path, the machine it is on, where in it,
 * and what is waiting for it — and a positional list of them is a list every
 * caller has to keep in the same order as every other one. Extracted from the
 * union rather than declared beside it so there is one statement of the shape.
 */
export type ControlOpenRequest = Extract<ControlRequest, { kind: "open" }>;
export type ControlActivateRequest = Extract<
	ControlRequest,
	{ kind: "activate" }
>;

export interface ControlResponse {
	readonly ok: boolean;
	/**
	 * What the CLI prints, as-is. Usually one sentence; a listing and an
	 * install transcript are several lines, and they are still one answer.
	 */
	readonly message: string;
	/** A `tell` answer, as data: what `devhub --tell --json` prints. */
	readonly data?: unknown;
	/** A `tell` answer: `--json` was asked for, so the command prints `data`. */
	readonly json?: boolean;
	/**
	 * A `tell` refused as a command line, not as an operation: the command
	 * prints it with its hint and exits 2, as for its own options.
	 */
	readonly usage?: true;
	/**
	 * A `tell` whose words have a `-` standing for text: the command reads
	 * what is piped in and sends the request again with `stdin`.
	 */
	readonly stdin?: true;
	/**
	 * A `tell` whose words attach files: the command reads these (absolute
	 * paths on its machine) and sends the request again with `files`.
	 */
	readonly files?: readonly string[];
	/**
	 * An `open` that landed over the asking command's own terminal: the
	 * command waits until it is closed, as with `--wait`.
	 */
	readonly waiting?: true;
}

/** What an `open` did: the sentence, and whether the command is to wait for it. */
export interface OpenAnswer {
	readonly message: string;
	readonly waiting?: true;
}

/**
 * One line of a `toolchain` connection, either way, after its request.
 *
 * App to command: `stdout` and `stderr` carry bytes (base64) as the command
 * wrote them, in the order each stream wrote them; the connection ends with
 * one `done` (the exit status, signals as 128+n) or one `refused` (nothing
 * ran, or the transport failed: the sentence the command prints, exit 1).
 * Command to app: `stdin` bytes, then one `stdinEnd`.
 */
export type ToolchainFrame =
	| { readonly stdout: string }
	| { readonly stderr: string }
	| { readonly ok: true; readonly code: number }
	| { readonly ok: false; readonly message: string };

/** What the command sends after the request: its stdin, then its end. */
export type ToolchainInput =
	| { readonly stdin: string }
	| { readonly stdinEnd: true };

/** Reject a line the command sent on a `toolchain` connection that is not input. */
export function parseToolchainInput(line: string): ToolchainInput {
	const value: unknown = JSON.parse(line);
	if (typeof value !== "object" || value === null)
		throw new Error("a toolchain input must be a JSON object");
	const record = value as Record<string, unknown>;
	if (record["stdinEnd"] === true) return { stdinEnd: true };
	const bytes = record["stdin"];
	if (typeof bytes !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/u.test(bytes))
		throw new Error("stdin must be base64");
	return { stdin: bytes };
}

/** Reject anything that is not a request this server understands. */
export function parseControlRequest(line: string): ControlRequest {
	const value: unknown = JSON.parse(line);
	if (typeof value !== "object" || value === null) {
		throw new Error("a control request must be a JSON object");
	}
	const record = value as Record<string, unknown>;
	switch (record["kind"]) {
		case "ping":
			return { kind: "ping" };
		case "activate":
			return {
				kind: "activate",
				...(record["machine"] === undefined
					? {}
					: { machine: requireString(record["machine"], "machine") }),
				...(record["tty"] === undefined
					? {}
					: { tty: requireString(record["tty"], "tty") }),
				...(record["terminalMarkerPath"] === undefined
					? {}
					: {
							terminalMarkerPath: requireAbsolute(
								record["terminalMarkerPath"],
								"terminalMarkerPath",
							),
						}),
			};
		case "open":
			return {
				kind: "open",
				path: requireAbsolute(record["path"], "path"),
				cwd: requireAbsolute(record["cwd"], "cwd"),
				...(record["machine"] === undefined
					? {}
					: { machine: requireString(record["machine"], "machine") }),
				...(record["origin"] === undefined
					? {}
					: { origin: requireString(record["origin"], "origin") }),
				...(record["position"] === undefined
					? {}
					: { position: requirePosition(record["position"]) }),
				...(record["waitMarkerPath"] === undefined
					? {}
					: {
							waitMarkerPath: requireAbsolute(
								record["waitMarkerPath"],
								"waitMarkerPath",
							),
						}),
				...(record["tty"] === undefined
					? {}
					: { tty: requireString(record["tty"], "tty") }),
				...(record["terminalMarkerPath"] === undefined
					? {}
					: {
							terminalMarkerPath: requireAbsolute(
								record["terminalMarkerPath"],
								"terminalMarkerPath",
							),
						}),
			};
		case "wait-ended":
			return {
				kind: "wait-ended",
				waitMarkerPath: requireAbsolute(
					record["waitMarkerPath"],
					"waitMarkerPath",
				),
			};
		case "version":
			return { kind: "version" };
		case "metrics":
			return { kind: "metrics" };
		case "tell":
			return {
				kind: "tell",
				argv: requireStrings(record["argv"], "argv"),
				cwd: requireAbsolute(record["cwd"], "cwd"),
				home: requireAbsolute(record["home"], "home"),
				...(record["stdin"] === undefined
					? {}
					: { stdin: requireText(record["stdin"], "stdin") }),
				...(record["files"] === undefined
					? {}
					: { files: requireFiles(record["files"]) }),
				...(record["origin"] === undefined
					? {}
					: { origin: requireString(record["origin"], "origin") }),
				...(record["context"] === undefined
					? {}
					: { context: requireString(record["context"], "context") }),
				...(record["machine"] === undefined
					? {}
					: { machine: requireString(record["machine"], "machine") }),
				...(record["tty"] === undefined
					? {}
					: { tty: requireString(record["tty"], "tty") }),
			};
		case "clipboard":
			return clipboardRequest(record);
		case "toolchain": {
			const argv = requireStrings(record["argv"], "argv");
			if (argv.length === 0 || argv[0] === "")
				throw new Error("argv must name a program");
			return {
				kind: "toolchain",
				argv,
				cwd: requireAbsolute(record["cwd"], "cwd"),
				...(record["machine"] === undefined
					? {}
					: { machine: requireString(record["machine"], "machine") }),
				...(record["origin"] === undefined
					? {}
					: { origin: requireString(record["origin"], "origin") }),
			};
		}
		case "add-agent":
			return {
				kind: "add-agent",
				profileId: requireString(record["profileId"], "profileId"),
				args: requireStrings(record["args"], "args"),
				cwd: requireAbsolute(record["cwd"], "cwd"),
			};
		default:
			throw new Error(`unknown control request: ${String(record["kind"])}`);
	}
}

/**
 * The most text the clipboard moves either way over the socket (the command's
 * `MaxClipboardBytes`), counted in UTF-8 bytes as the command counts it. A
 * pane's paste has the same limit (`terminalControl.ts`).
 */
export const MAX_CLIPBOARD_BYTES = 16 * 1024 * 1024;

function clipboardRequest(
	record: Record<string, unknown>,
): Extract<ControlRequest, { kind: "clipboard" }> {
	const op = record["op"];
	const machine =
		record["machine"] === undefined
			? {}
			: { machine: requireString(record["machine"], "machine") };
	if (op === "paste") {
		if (record["text"] !== undefined)
			throw new Error("a clipboard paste carries no text");
		return { kind: "clipboard", op, ...machine };
	}
	if (op !== "copy") throw new Error('op must be "copy" or "paste"');
	const text = requireText(record["text"], "text");
	if (Buffer.byteLength(text, "utf8") > MAX_CLIPBOARD_BYTES)
		throw new Error("the text is over 16 MiB, so nothing was copied");
	return { kind: "clipboard", op, text, ...machine };
}

function requireString(value: unknown, field: string): string {
	if (typeof value !== "string" || value.length === 0 || value.includes("\0")) {
		throw new Error(`${field} must be a non-empty string`);
	}
	return value;
}

/** Any string, the empty one included: piped text can be nothing. */
function requireText(value: unknown, field: string): string {
	if (typeof value !== "string") throw new Error(`${field} must be a string`);
	return value;
}

/** `files`: absolute paths to base64, nothing else. */
function requireFiles(value: unknown): Readonly<Record<string, string>> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new Error("files must be an object of paths to base64");
	const files: Record<string, string> = {};
	for (const [path, bytes] of Object.entries(value)) {
		requireAbsolute(path, "a file's path");
		if (typeof bytes !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/u.test(bytes))
			throw new Error(`files[${JSON.stringify(path)}] must be base64`);
		files[path] = bytes;
	}
	return files;
}

function requireAbsolute(value: unknown, field: string): string {
	const raw = requireString(value, field);
	if (!raw.startsWith("/")) {
		throw new Error(`${field} must be an absolute path`);
	}
	return raw;
}

function requireStrings(value: unknown, field: string): readonly string[] {
	if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
		throw new Error(`${field} must be an array of strings`);
	}
	return value as readonly string[];
}

function requirePosition(value: unknown): ControlPosition {
	if (typeof value !== "object" || value === null) {
		throw new Error("position must be an object");
	}
	const record = value as Record<string, unknown>;
	return {
		line: requireLineOrColumn(record["line"], "line"),
		column: requireLineOrColumn(record["column"], "column"),
	};
}

function requireLineOrColumn(value: unknown, field: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
		throw new Error(`${field} must be a whole number from 1 up`);
	}
	return value;
}
