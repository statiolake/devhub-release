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
 * are always one build: a shape changes on both sides in one commit. This
 * file declares every one of them; what each side writes is in
 * `cli/testdata/`, where the other side's suite reads it
 * (`protocol.fixture.test.ts`, `cli/fixture_test.go`).
 *
 * A request does not say which computer it is from, and one that does is not
 * heard: DevHub reads it off the socket the request came to, this machine's or
 * a host's own (`hostRoads.ts`), so that a host can speak only for itself.
 *
 * The framing is one JSON object per line, request then response, then the
 * connection closes. There is no token: the socket lives under the user's own
 * application-support directory, is created 0600 inside a 0700 directory, and
 * a unix socket carries no network reachability. Anything that can read it can
 * already read the state file beside it.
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

/** Where the running app listens. One per user-data directory, so a scratch
 * run and a real one never meet. */
export function controlSocketPath(userDataPath: string): string {
	return join(ownDirectory(userDataPath), "control.sock");
}

/** A path from the asking machine's root. */
const path = absolutePath;

/**
 * A marker as the command makes one (`MarkerPath`, `cli/wait.go`; `cli/testdata/requests.jsonl` has one). DevHub removes it when
 * the wait is over, so nothing else can be named as one.
 */
const marker = such(
	path,
	(given) => /\/devhub-wait-[0-9a-f]+\/marker$/u.test(given),
	"a marker devhub makes (…/devhub-wait-<hex>/marker)",
);

/** Bytes, as a line of JSON carries them. */
const base64 = such(
	text,
	(given) => /^[A-Za-z0-9+/]*={0,2}$/u.test(given),
	"base64",
);

/** Where `--goto` asks for the cursor. One-based, as every editor counts. */
const position = record({ line: count, column: count });

/**
 * The most text the clipboard moves either way over the socket, counted in
 * UTF-8 bytes. The command keeps to the same (`cli/testdata/known.json`).
 */
export const MAX_CLIPBOARD_BYTES = 16 * 1024 * 1024;
export const MAX_CLIPBOARD_SAID = megabytes(MAX_CLIPBOARD_BYTES);

/**
 * Every request, by its kind: what each carries, and how it is read. The one
 * declaration of them (`ControlRequest` is its type, `parseControlRequest`
 * its reader); the command's half is held to it by the lines it sends
 * (`cli/testdata/requests.jsonl`).
 */
export const REQUESTS = {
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
	ping: {},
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
	activate: {
		/** The asking `devhub`'s controlling terminal, as an `open`'s. */
		tty: optional(named),
		/** The marker it waits on when the answer says `waiting`, as an `open`'s. */
		terminalMarkerPath: optional(marker),
	},
	/**
	 * A folder or a file the person asked DevHub to open, and — for
	 * `--goto` — where in it. A position is part of an open rather than
	 * a request of its own because it *is* one: the same ancestor walk
	 * picks the same workspace, and the only difference is what the
	 * editor is told once the file is there.
	 */
	open: {
		path,
		cwd: path,
		/**
		 * Which pane the request came from: `<machine>\t<workspaceId>\t<agentId
		 * | "none">`, as the pane's `DEVHUB_ORIGIN` spells it. The Agent is the
		 * difference between "in that window" and "beside the thing in it that
		 * asked".
		 *
		 * It names a pane of the machine the request came from, and one that
		 * names another machine's is refused (`originOnRoad.ts`).
		 *
		 * Absent whenever the caller was not started from a DevHub pane: a
		 * login shell, a script, a Finder drop. That is the honest unknown
		 * and the containing-Workspace rule answers for it.
		 */
		origin: optional(named),
		position: optional(position),
		/**
		 * `--wait`: the file the CLI is holding a terminal open for.
		 *
		 * The workbench deletes this file once the editor is closed, and
		 * the CLI returns when it goes. It rides along with the open for
		 * the same reason a position does — it is a fact about *this*
		 * open, and there is no waiting to be done for a file nobody
		 * opened.
		 */
		waitMarkerPath: optional(marker),
		/**
		 * The asking `devhub`'s controlling terminal, as for a `tell`: an
		 * open from a pane's terminal goes over that pane (an Editor window
		 * on the terminal, which comes back when the window closes).
		 */
		tty: optional(named),
		/**
		 * Without `--wait`, from a terminal: the marker the command waits
		 * on when the answer says `waiting` (the file opened over its own
		 * terminal). Removed like a `--wait`'s.
		 */
		terminalMarkerPath: optional(marker),
	},
	/**
	 * The `--wait` named by this marker is over: the editor was closed.
	 *
	 * Sent by the CLI itself, once, on its way out. The CLI is what
	 * polls the marker, so the CLI is what knows; an app that watched
	 * the same marker would be a second answer to one question, free to
	 * disagree with the first. What DevHub does with it is go back to
	 * whatever was selected before the open — see `waitReturn.ts`.
	 */
	"wait-ended": { waitMarkerPath: marker },
	/** DevHub's version, and the commit it was built from. */
	version: {},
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
	metrics: {},
	/**
	 * `devhub --tell`: one of DevHub's own operations, by name, as the
	 * words typed after `--tell`. The app parses them (`tell/request.ts`,
	 * `tell/command.ts` for the vocabulary, `tell/verbs/` for what
	 * each one does), with paths made absolute against `cwd` and `home`,
	 * which are the asking machine's. `origin` is the asking pane's, as
	 * for `open`: it is how an answer is credited to the Agent that
	 * gave it.
	 */
	tell: {
		argv: listOf(text),
		cwd: path,
		home: path,
		/**
		 * What was piped in (nothing at all, even), sent only after an answer
		 * with `stdin: true` said a `-` in the words stands for text.
		 */
		stdin: optional(text),
		/**
		 * The files the words attach (`--attach PATH`), read where the
		 * command runs — on the host, for a command run on one — and sent
		 * only after an answer with `files` named them: base64, by the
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
		 * The asking `devhub`'s controlling terminal (`/dev/pts/3`), as the
		 * machine names it: the PTY whose terminal it is is the pane
		 * `pane …` / `term …` read `self` as.
		 */
		tty: optional(named),
	},
	/**
	 * `devhub clipboard copy` (and the `pbcopy`, `xclip`, … DevHub puts on a
	 * pane's PATH, `docs/clipboard.md`): text onto this Mac's clipboard, from
	 * a program on whichever machine the command runs.
	 */
	"clipboard-copy": {
		text: such(
			text,
			(given) => Buffer.byteLength(given, "utf8") <= MAX_CLIPBOARD_BYTES,
			`at most ${MAX_CLIPBOARD_SAID} of text`,
		),
	},
	/**
	 * `devhub clipboard paste`: this Mac's clipboard, as the answer's data
	 * (`ClipboardData`). One asked from a host is refused when `[terminal]
	 * remote_clipboard_read` is off.
	 */
	"clipboard-paste": {},
	/**
	 * `devhub toolchain -- <cmd>`: run `argv` in the toolchain of the
	 * Workspace that contains `cwd`, on the asking machine (the container when one
	 * is attached, else the machine itself), and stream it back.
	 *
	 * The one request whose answer is not one line: the connection
	 * stays open and carries `ToolchainFrame`s and `ToolchainInput`s until the
	 * command ends or the command (`devhub`) goes
	 * (`docs/devhub-cli.md`, "Streaming: `devhub toolchain`").
	 * `argv` is the command's words as typed: never a shell string, and
	 * never joined. The caller's environment is not sent: a command
	 * runs in the toolchain's own, as `:!` does.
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
		/** Who asks, as a `tell`'s. */
		origin: optional(named),
	},
};

const request = kinds("kind", REQUESTS);
export type ControlRequest = Taken<typeof request>;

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
	/**
	 * A `ping` met while DevHub starts: it is there, but it is not the one
	 * that opened a file for a `--wait` begun before.
	 */
	readonly starting?: true;
}

/**
 * The line that comes before a request's answer when the request waits: for
 * DevHub to start (`devhubStart.ts`), or for what `message` says, in words
 * complete on their own (a command that waits for the person's answer,
 * `shell/panesWait.ts`). The command says so where a person or an Agent reads
 * it, and reads on for the answer.
 */
export interface ControlHeld {
	readonly held: true;
	readonly message?: string;
}

/** The `data` of a `clipboard-paste`'s answer. */
export interface ClipboardData {
	readonly text: string;
}

/** What an `open` did: the sentence, and whether the command is to wait for it. */
export type OpenAnswer = Pick<ControlResponse, "message" | "waiting">;

/**
 * One line of a `toolchain` connection, either way, after its request.
 *
 * App to command: `stdout` and `stderr` carry bytes (base64) as the command
 * wrote them, in the order each stream wrote them; the connection ends with
 * one `ok: true` (the exit status, signals as 128+n) or one `ok: false`
 * (nothing ran, or the transport failed: the sentence the command prints,
 * exit 1).
 * Before them all, `held` when DevHub is still starting. `stdin` asks for the
 * command's stdin, once, as the program is about to run: a command that is
 * refused, or waits for the start, sends nothing of it.
 * Command to app: once asked, `stdin` bytes, then one `stdinEnd`.
 */
export type ToolchainFrame =
	| ControlHeld
	| { readonly stdin: true }
	| { readonly stdout: string }
	| { readonly stderr: string }
	| { readonly ok: true; readonly code: number }
	| { readonly ok: false; readonly message: string };

/** What the command sends once it was asked for its stdin: that, then its end. */
const toolchainInput = such(
	record({ stdin: optional(base64), stdinEnd: optional(oneOf(true)) }),
	({ stdin, stdinEnd }) => (stdin === undefined) !== (stdinEnd === undefined),
	"`stdin` or `stdinEnd`",
);
export type ToolchainInput = Taken<typeof toolchainInput>;

/** A line of the command's by its declaration, or what is wrong with it. */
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

/** Reject a line the command sent on a `toolchain` connection that is not input. */
export const parseToolchainInput = (line: string): ToolchainInput =>
	read(toolchainInput, line, "input");

/** Reject anything that is not a request this server understands. */
export const parseControlRequest = (line: string): ControlRequest =>
	read(request, line, "request");
