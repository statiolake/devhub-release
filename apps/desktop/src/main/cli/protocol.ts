/**
 * DevHub's own front door, and the only one: the `devhub` command (`cli/`, a Go
 * binary, `docs/devhub-cli.md`) speaks this protocol over one unix socket in
 * the running app's user-data directory, and so does everything else that asks
 * the running DevHub for something from outside it.
 *
 * The two ends are always one build (`docs/devhub-cli.md`, "One build"): a shape
 * changes on both sides in one commit. What each side writes is in
 * `cli/testdata/`, where the other side's suite reads it
 * (`protocol.fixture.test.ts`, `cli/fixture_test.go`).
 *
 * Which computer a request is from is the socket it came to (`hostRoads.ts`), and
 * one that says it is not heard: a host speaks only for itself.
 *
 * The framing is one JSON object per line, request then response, then the
 * connection closes (`controlServer.ts` has what else a connection may do).
 * There is no token: the socket lives under the user's own application-support
 * directory, is created 0600 inside a 0700 directory, and a unix socket carries
 * no network reachability. Anything that can read it can already read the state
 * file beside it.
 */

import { megabytes } from "../../model/amounts.js";
import { ownDirectory } from "../../model/profile.js";
import { join } from "node:path";
import {
	absolutePath,
	count,
	kinds,
	listOf,
	Malformed,
	mapOf,
	named,
	oneOf,
	optional,
	record,
	such,
	type Take,
	type Taken,
	text,
} from "../../ipc/takes.js";
import { Refusal } from "../../model/refusal.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/**
 * Where the running app listens: one per user-data directory, so a scratch run
 * and a real one never meet.
 */
export function controlSocketPath(userDataPath: string): string {
	return join(ownDirectory(userDataPath), "control.sock");
}

const path = absolutePath;

/**
 * A marker as the command makes one (`MarkerPath`, `cli/wait.go`). DevHub
 * removes it when the wait is over, so nothing else can be named as one.
 */
const marker = such(
	path,
	(given) => /\/devhub-wait-[0-9a-f]+\/marker$/u.test(given),
	"a marker devhub makes (…/devhub-wait-<hex>/marker)",
);

const base64 = such(
	text,
	(given) => /^[A-Za-z0-9+/]*={0,2}$/u.test(given),
	"base64",
);

/** Where `--goto` asks for the cursor, one-based. */
const position = record({ line: count, column: count });

/** The most text the clipboard moves either way over the socket, in UTF-8 bytes. */
export const MAX_CLIPBOARD_BYTES = 16 * 1024 * 1024;
export const MAX_CLIPBOARD_SAID = megabytes(MAX_CLIPBOARD_BYTES);

/** Every request, by its kind: what each carries, and how it is read. */
export const REQUESTS = {
	/**
	 * Is there a DevHub behind this socket?
	 *
	 * The answer is the *fact that an answer came back*, which is the one thing a
	 * connection does not establish. A unix socket reverse-forwarded onto a host
	 * with `ssh -R` belongs to the host's sshd, so `connect()` there succeeds long
	 * after the DevHub at the far end has quit, and a `devhub --wait` on the host
	 * would wait forever for a file nobody is left to close.
	 *
	 * So the server loop answers it itself, without a handler: an app too busy to
	 * open a window is still an app that will close the editor.
	 */
	ping: {},
	/**
	 * `devhub`, with nothing after it.
	 *
	 * Not an `open` with no path, because away from DevHub's terminals nothing is
	 * chosen and nothing is revealed: the selection the person left is the
	 * selection they come back to.
	 */
	activate: {
		tty: optional(named),
		terminalMarkerPath: optional(marker),
	},
	open: {
		path,
		cwd: path,
		/**
		 * Which pane the request came from, as its `DEVHUB_ORIGIN` spells it
		 * (`model/paneOrigin.ts`). One that names another machine's is refused
		 * (`originOnRoad.ts`). Absent whenever the caller was not started from a
		 * DevHub pane: a login shell, a script, a Finder drop.
		 */
		origin: optional(named),
		position: optional(position),
		/**
		 * `--wait`: the file the CLI is holding a terminal open for. DevHub deletes
		 * it once the editor is closed, and the CLI returns when it goes.
		 */
		waitMarkerPath: optional(marker),
		tty: optional(named),
		/**
		 * Without `--wait`, from a terminal: the marker the command waits on when the
		 * answer says `waiting`. Removed like a `--wait`'s.
		 */
		terminalMarkerPath: optional(marker),
	},
	/**
	 * The `--wait` named by this marker is over. Sent by the CLI itself, once, on
	 * its way out: it polls the marker, so it is what knows; an app that watched
	 * the same marker would be a second answer to one question. DevHub goes back
	 * to whatever was selected before the open (`waitReturn.ts`).
	 */
	"wait-ended": { waitMarkerPath: marker },
	/** DevHub's version, and the commit it was built from. */
	version: {},
	/**
	 * One reading of what the running app is costing: every process's CPU and
	 * memory, joined to the workbench it is showing, plus the rates DevHub counts
	 * about itself.
	 *
	 * Not a log, because a reading is a thing somebody takes twice a minute apart:
	 * a log would make the interval whatever the log happened to flush at.
	 */
	metrics: {},
	/**
	 * `devhub --tell`: one of DevHub's own operations, as the words typed after
	 * `--tell` (`tell/request.ts`). `cwd` and `home` are the asking machine's;
	 * paths are made absolute against them.
	 */
	tell: {
		argv: listOf(text),
		cwd: path,
		home: path,
		/**
		 * What was piped in (nothing at all, even), sent only after an answer with
		 * `stdin: true`.
		 */
		stdin: optional(text),
		/**
		 * The files the words attach (`--attach PATH`), read where the command runs
		 * and sent only after an answer with `files` named them: base64, by the
		 * absolute path that answer gave.
		 */
		files: optional(
			such(
				mapOf(base64),
				(files) => Object.keys(files).every(isAbsolutePath),
				"files by their absolute paths",
			),
		),
		origin: optional(named),
		/**
		 * The asking `devhub`'s controlling terminal (`/dev/pts/3`), as its machine
		 * names it: the pane it is on is what `pane …` and `term …` read `self` as,
		 * and an `open` or an `activate` goes over that pane.
		 */
		tty: optional(named),
	},
	/**
	 * Text onto this Mac's clipboard, from a program on whichever machine the
	 * command runs (`docs/clipboard.md`).
	 */
	"clipboard-copy": {
		text: such(
			text,
			(given) => Buffer.byteLength(given, "utf8") <= MAX_CLIPBOARD_BYTES,
			`at most ${MAX_CLIPBOARD_SAID} of text`,
		),
	},
	/**
	 * This Mac's clipboard, as `ClipboardData`. One asked from a host is refused
	 * when `[terminal] remote_clipboard_read` is off.
	 */
	"clipboard-paste": {},
	/**
	 * `devhub toolchain -- <cmd>`: run `argv` in the toolchain of the Workspace
	 * that contains `cwd`, on the asking machine (the container when one is
	 * attached, else the machine itself). Its answer is not one line but a stream
	 * (`ToolchainFrame`, `ToolchainInput`; `docs/devhub-cli.md`, "Streaming:
	 * `devhub toolchain`").
	 *
	 * `argv` is the command's words as typed: never a shell string, and never
	 * joined. The caller's environment is not sent: a command runs in the
	 * toolchain's own, as `:!` does.
	 */
	toolchain: {
		argv: such(
			listOf(text),
			([program]) => program !== undefined && program !== "",
			"a command: a program, then its words",
		),
		cwd: path,
		origin: optional(named),
	},
	/** An Agent for the workspace the current directory belongs to. */
	"add-agent": {
		profileId: named,
		args: listOf(text),
		cwd: path,
		origin: optional(named),
	},
};

const request = kinds("kind", REQUESTS);
export type ControlRequest = Taken<typeof request>;

export type ControlOpenRequest = Extract<ControlRequest, { kind: "open" }>;
export type ControlActivateRequest = Extract<
	ControlRequest,
	{ kind: "activate" }
>;

export interface ControlResponse {
	readonly ok: boolean;
	/** Printed as it is. */
	readonly message: string;
	readonly data?: unknown;
	/** `--json` was asked for: the command prints `data`. */
	readonly json?: boolean;
	/**
	 * A `tell` refused as a command line, not as an operation: the command prints
	 * it with its hint and exits 2, as for its own options.
	 */
	readonly usage?: true;
	/**
	 * A `-` in a `tell`'s words stands for text: the command reads what is piped
	 * in and sends the request again with `stdin`.
	 */
	readonly stdin?: true;
	/**
	 * A `tell`'s words attach these (absolute paths on the command's machine): it
	 * reads them and sends the request again with `files`.
	 */
	readonly files?: readonly string[];
	/**
	 * Landed over the asking command's own terminal: the command waits until it is
	 * closed, as with `--wait`.
	 */
	readonly waiting?: true;
	/**
	 * A `ping` met while DevHub starts: it is there, but it is not the one that
	 * opened a file for a `--wait` begun before.
	 */
	readonly starting?: true;
}

/**
 * The line that comes before a request's answer when the request waits: for
 * DevHub to start, or for what `message` says, in words complete on their own
 * (`shell/panesWait.ts`). The command says so where a person or an Agent reads
 * it, and reads on for the answer.
 */
export interface ControlHeld {
	readonly held: true;
	readonly message?: string;
}

export interface ClipboardData {
	readonly text: string;
}

export type OpenAnswer = Pick<ControlResponse, "message" | "waiting">;

/**
 * One line from the app on a `toolchain` connection.
 *
 * `stdout` and `stderr` carry bytes (base64) as the command wrote them, in the
 * order each stream wrote them; the connection ends with one `ok: true` (the
 * exit status, signals as 128+n) or one `ok: false` (nothing ran, or the
 * transport failed: the sentence the command prints, exit 1). `stdin` asks for
 * the command's stdin, once, as the program is about to run: a command that is
 * refused, or waits for the start, sends nothing of it. After that the command
 * sends `stdin` bytes, then one `stdinEnd`.
 */
export type ToolchainFrame =
	| ControlHeld
	| { readonly stdin: true }
	| { readonly stdout: string }
	| { readonly stderr: string }
	| { readonly ok: true; readonly code: number }
	| { readonly ok: false; readonly message: string };

const toolchainInput = such(
	record({ stdin: optional(base64), stdinEnd: optional(oneOf(true)) }),
	({ stdin, stdinEnd }) => (stdin === undefined) !== (stdinEnd === undefined),
	"`stdin` or `stdinEnd`",
);
export type ToolchainInput = Taken<typeof toolchainInput>;

function read<T>(take: Take<T>, line: string, what: string): T {
	try {
		return take(JSON.parse(line), what);
	} catch (error) {
		if (!(error instanceof Malformed || error instanceof SyntaxError))
			throw error;
		const wrong =
			error instanceof Malformed
				? `${error.what} is not ${error.meant}`
				: `${what} is not a line of JSON`;
		throw new Refusal(
			`DevHub への要求が読めないため、何も実行していません (${wrong})。要求は devhub コマンドが組み立てるので、devhub から実行してください (devhub --help)。`,
		);
	}
}

export const parseToolchainInput = (line: string): ToolchainInput =>
	read(toolchainInput, line, "input");

export const parseControlRequest = (line: string): ControlRequest =>
	read(request, line, "request");
