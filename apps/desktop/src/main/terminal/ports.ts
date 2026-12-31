/**
 * The terminal runtime's port vocabulary: the values it accepts and those it
 * returns. Everything tmux stops inside the runtime, but for the socket's name,
 * which is a configured value the settings window shows, and what a diagnostic
 * quotes (`PortFailure`). The types live here rather than in the app model
 * because the model must not be able to describe a tmux resource.
 */

import type { PtyOwner } from "../pty/ptyServer.js";
import type { PageOf } from "../../model/page.js";
import type { ChildError } from "./childRun.js";
import type { AgentId, PtyId, WorkspaceId } from "../../model/ids.js";
import { existsSync } from "node:fs";
import type {
	MachineId,
	MachineFolder,
	AgentOnMachine,
} from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";
import type { AppErrorCode } from "../../model/appError.js";
import { isByPath } from "../../model/pathNames.js";
import { isValidSocketName } from "../../model/configTables/runtimes.js";
import {
	failureText,
	errorWireAt,
	NamedFailure,
	withReason,
} from "../../model/failure.js";
import type { Reason } from "../../model/refusal.js";
import type { SocketPreflight } from "../../model/socketPreflight.js";
import type { SecretLocations } from "../secrets/secretLaunch.js";
import type { MachineCommand } from "../runtime/runtime.js";
import { causesOf } from "../../model/causesOf.js";

export type PortErrorCode =
	| "unavailable"
	| "conflict"
	| "cancelled"
	| "timed_out"
	| "incompatible"
	// A Workspace whose directory has been renamed or deleted: the runtime is not
	// the thing that is wrong (`failureCatalogue.ts`).
	| "root_missing"
	| "root_inaccessible"
	// A tmux client that never reached a server, because the socket it would
	// connect through cannot be used (`serverReach`). Never a conflict: there is
	// no server on the other end to be somebody else's. Two, because what to do
	// next differs: a path too long for a socket address is fixed by a shorter
	// `TMUX_TMPDIR`, anything else by looking at the directory tmux names.
	| "socket_path_too_long"
	| "socket_unusable"
	| "failed";

export const NOT_REACHABLE = [
	"unavailable",
	"socket_path_too_long",
	"socket_unusable",
] as const satisfies readonly PortErrorCode[];

/** Outside an Agent's pane, whose own words are `portRefusal`'s. */
const PORT_FAILURE_SHOWN_AS: Readonly<Record<PortErrorCode, AppErrorCode>> = {
	unavailable: "machine_unavailable",
	incompatible: "machine_unavailable",
	timed_out: "machine_timed_out",
	cancelled: "operation_cancelled",
	conflict: "machine_command_failed",
	failed: "machine_command_failed",
	root_missing: "workspace_unavailable",
	root_inaccessible: "workspace_unavailable",
	socket_path_too_long: "terminal_socket_path_too_long",
	socket_unusable: "terminal_socket_unusable",
};

/**
 * A runtime failure.
 *
 * The isolation between DevHub and a foreign tmux runs one way: **a session
 * DevHub owns must not be casually attachable from a bare `tmux`.** The
 * dedicated socket name and the marker protocol are for that, and nothing here
 * may weaken either: DevHub refuses a socket it cannot prove is its own, and it
 * never names an unmarked session. A diagnostic may still quote what tmux said,
 * some other server's session names in it too: the person reading it runs both
 * tmuxes, and tmux's refusal is the sentence that says what to do next.
 *
 * What it says is one short sentence naming what DevHub asked for and what it
 * was told, composed at the one place that runs tmux (`TmuxClient`). A failure
 * raised for the _shape_ of an answer says which shape rule the answer broke:
 * there is nothing of tmux's to quote.
 */
export class PortFailure extends NamedFailure {
	readonly code: PortErrorCode;
	readonly reason: Reason | undefined;
	readonly technical: string | undefined;
	readonly settled: Promise<void> | undefined;

	constructor(code: PortErrorCode, options?: PortFailureOptions) {
		const titled = errorWireAt(PORT_FAILURE_SHOWN_AS[code]);
		super(
			options?.reason === undefined
				? {
						...titled,
						technical:
							options?.technical ??
							`terminal runtime ${code.replaceAll("_", " ")}`,
					}
				: withReason(titled, options.reason),
			{ cause: options?.cause },
		);
		this.name = "PortFailure";
		this.code = code;
		this.reason = options?.reason;
		this.technical = options?.technical;
		this.settled = options?.settled?.then(
			() => undefined,
			() => undefined,
		);
	}
}

export interface PortFailureOptions extends ErrorOptions {
	/**
	 * What was asked for, and what it was told, where the person could do
	 * something about it (start the container, install the program, wait for the
	 * machine): with what to do.
	 */
	readonly reason?: Reason;
	/**
	 * That sentence in the program's words alone, where they could not: they are
	 * given what the code says.
	 */
	readonly technical?: string;
	/**
	 * A refusal that holds only until this settles, however it settles: a
	 * terminal refused while its host is opened (`reviveWhenSettled`).
	 */
	readonly settled?: Promise<unknown>;
}

/** Wherever it is in `failure`'s causes. */
export function refusalSettled(failure: unknown): Promise<void> | undefined {
	return causesOf(failure)
		.map((at) => (at instanceof PortFailure ? at.settled : undefined))
		.find((settled) => settled !== undefined);
}

export function portFailure(
	code: PortErrorCode,
	options?: PortFailureOptions,
): PortFailure {
	return new PortFailure(code, options);
}

/** `work`, or the caller giving up on it first. */
export function untilCancelled<T>(
	work: Promise<T>,
	cancel: CancellationToken,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		cancel.onCancelled(() => {
			reject(portFailure("cancelled"));
		});
		work.then(resolve, reject);
	});
}

/**
 * Whether a program that did not start is a name that is not on PATH, by the
 * system's `code`. Where a directory of PATH cannot be searched (another user's
 * home) the system says EACCES of a name that is in none of them, not ENOENT.
 */
export function notOnPath(file: string, code: string | undefined): boolean {
	return !isByPath(file) && noProgram(code);
}

/**
 * A program that did not start. The system has one word for the program and for
 * the folder it was to run in, so both are named, but for a `cwd` of this
 * machine that is seen to be gone.
 */
export function spawnFailure(
	file: string,
	error: Pick<ChildError, "message"> & Partial<ChildError>,
	cause: unknown = error,
	cwd?: string,
): PortFailure {
	const { code } = error;
	if (code === "ENOENT" && cwd !== undefined && !existsSync(cwd))
		return portFailure("unavailable", {
			reason: {
				message: `${file} could not be started: the folder ${cwd} is not there (${failureText(error)})`,
				shown: `フォルダ ${cwd} が見つからないため、実行できませんでした。フォルダを元の場所に戻してから、もう一度試してください。`,
			},
			cause,
		});
	return portFailure(noProgram(code) ? "unavailable" : "failed", {
		reason: {
			message: `${file} could not be started: ${failureText(error)}`,
			shown:
				code === "ENOENT"
					? `${file} か作業フォルダが見つからないため、起動できませんでした。`
					: code === "EACCES"
						? `${notOnPath(file, code) ? `${file} が見つからないか` : `${file} を実行する権限がないか`}、作業フォルダを開く権限がないため、起動できませんでした。`
						: code === "EMFILE" || code === "ENFILE" || code === "EAGAIN"
							? `開けるファイルかプロセスの数の上限に達しているため、${file} を起動できませんでした（${code}）。使っていないターミナルやアプリを閉じてから、もう一度試してください。`
							: `${file} を起動できませんでした（${code ?? failureText(error)}）。`,
		},
		cause,
	});
}

/**
 * Cooperative cancellation for one operation. A child token is cancelled by its
 * parent but not the reverse, which is how a superseded attach cancels only its
 * own work.
 */
export class CancellationToken {
	private cancelled = false;
	private readonly children = new Set<CancellationToken>();
	private readonly listeners = new Listeners<() => void>();

	get isCancelled(): boolean {
		return this.cancelled;
	}

	cancel(): void {
		if (this.cancelled) return;
		this.cancelled = true;
		for (const child of this.children) child.cancel();
		this.children.clear();
		this.listeners.tell();
		this.listeners.clear();
	}

	/**
	 * Run this when the operation is abandoned, or now if it already has been: a
	 * caller that registered a moment too late would wait forever. It is for the
	 * code that is _inside_ an await and cannot `check`: a directory walk part
	 * way through, a child process with nobody left to read its output.
	 *
	 * What it returns takes the listener off again.
	 */
	onCancelled(listener: () => void): () => void {
		if (this.cancelled) {
			listener();
			return () => undefined;
		}
		return this.listeners.add(listener);
	}

	child(): CancellationToken {
		const child = new CancellationToken();
		if (this.cancelled) child.cancel();
		else this.children.add(child);
		return child;
	}

	check(): void {
		if (this.cancelled) throw portFailure("cancelled");
	}
}

/**
 * A tmux socket name (`tmux -L <name>`), from the config file: validated before
 * it can reach argv, since a name with a separator or a space would be a
 * different socket, or a different argument entirely.
 */
export type SocketName = string & { readonly __brand: "SocketName" };

export function socketName(value: string): SocketName {
	if (!isValidSocketName(value)) throw portFailure("failed");
	return value as SocketName;
}

/** In its Workspace's folder. */
export interface AgentTerminalTarget extends MachineFolder, AgentOnMachine {
	readonly workspaceId: WorkspaceId;
}

/**
 * Which terminal a request is about: its folder and the machine that is on
 * (`docs/remote-ssh.md`, "Agents and terminals on the host").
 */
export type TerminalTarget =
	| ({ readonly kind: "agent" } & AgentTerminalTarget)
	| ({ readonly kind: "page" } & PageTerminalTarget);

/** A terminal page of a Workspace. */
export interface PageTerminalTarget extends MachineFolder {
	readonly workspaceId: WorkspaceId;
	readonly page: PageOf<"terminal">;
}

export function pageTarget(
	machine: MachineId,
	workspaceId: WorkspaceId,
	page: PageOf<"terminal">,
	root: string,
): TerminalTarget {
	return { kind: "page", machine, workspaceId, page, root };
}

export function agentTarget(
	machine: MachineId,
	agentId: AgentId,
	workspaceId: WorkspaceId,
	root: string,
): TerminalTarget {
	return { kind: "agent", machine, agentId, workspaceId, root };
}

export function sameTarget(
	left: TerminalTarget,
	right: TerminalTarget,
): boolean {
	if (left.kind !== right.kind) return false;
	if (left.machine !== right.machine) return false;
	if (left.kind === "agent") {
		// The Agent id is the whole identity: a workspace can be reopened at a
		// different root, and the Agent running in it is still that Agent.
		return right.kind === "agent" && left.agentId === right.agentId;
	}
	return (
		right.kind === "page" &&
		left.workspaceId === right.workspaceId &&
		left.page.id === right.page.id
	);
}

/**
 * What an Agent session is started with. The command is not resolved to an
 * absolute path here: tmux execs it from the server's own environment, whose
 * PATH the Workspace's terminals have too, so there is no second resolution to
 * disagree with the first.
 */
export interface AgentSessionCommand extends MachineCommand {
	/**
	 * Variables whose values are secrets, by the file DevHub placed each in on
	 * the machine the program runs on. The launch script reads them
	 * (`secretReaderLines`).
	 */
	readonly secrets?: SecretLocations;
}

/**
 * A session DevHub owns, as it is written to disk: the only durable record of a
 * tmux resource. An unmarked session is counted and never named, so it can
 * never become a kill target after a crash. DevHub makes only the PTY session
 * and its windows; `scratch`, `workspace`, `agent` and `terminal` are of a
 * build before the PTY server, read to adopt their programs and to sweep what
 * is left (`pty/tmux/legacySessions.ts`).
 */
export type OwnedSessionRecord = { readonly sessionName: string } & (
	| { readonly kind: "scratch" }
	| {
			readonly kind: "workspace";
			readonly workspaceId: WorkspaceId;
	  }
	| {
			readonly kind: "agent";
			readonly agentId: AgentId;
			readonly workspaceId: WorkspaceId;
	  }
	| {
			readonly kind: "terminal";
			readonly terminalId: string;
			readonly workspaceId: WorkspaceId;
	  }
	/**
	 * The session every PTY is a window of: every DevHub's there, and never
	 * closed as one.
	 */
	| { readonly kind: "pty-session" }
	/** One PTY: a window of that session. */
	| {
			readonly kind: "pty";
			readonly ptyId: PtyId;
			readonly runs: PtyOwner;
			readonly workspaceId: WorkspaceId | undefined;
	  }
);

/**
 * What this DevHub's state names, read fresh at each use. An id is a UUID this
 * state minted, which no other DevHub's state holds: that is what makes a
 * session of no owner that carries one this DevHub's.
 */
export interface StateNames {
	readonly workspaceIds: ReadonlySet<WorkspaceId>;
	readonly agentIds: ReadonlySet<AgentId>;
}

export interface MarkedSession {
	readonly record: OwnedSessionRecord;
	/** Undefined for a session from before owners. */
	readonly owner: string | undefined;
}

export function terminalPreflight(
	requestedSocketName: SocketName,
	state: SocketPreflight["state"],
	ownedSessionCount: number,
	unknownSessionCount: number,
): SocketPreflight {
	if (
		(state === "target_absent" &&
			(ownedSessionCount !== 0 || unknownSessionCount !== 0)) ||
		(state === "target_devhub_empty" && ownedSessionCount !== 0)
	) {
		throw portFailure("failed");
	}
	return {
		requestedSocketName,
		state,
		ownedSessionCount,
		unknownSessionCount,
	};
}

export interface ClientInfo {
	/** "" for a control client, which has none. */
	readonly tty: string;
	readonly session: string;
}

export interface SessionKeeping {
	/** Without a tmux the machine has no sessions. */
	readonly adapterAvailable: boolean;
	readonly owner: string;
	/**
	 * What a person types on this machine to run `args` on DevHub's tmux server
	 * there, for what DevHub leaves to them (a stray session).
	 */
	personCommand(args: readonly string[]): string;
	markedSessions(cancel?: CancellationToken): Promise<readonly MarkedSession[]>;
	/**
	 * Kill one. Another DevHub's, or one from before owners that this DevHub has
	 * not adopted, is a conflict and stays.
	 */
	closeMarkedSession(
		record: OwnedSessionRecord,
		cancel?: CancellationToken,
	): Promise<void>;
	/** Make one from before owners this DevHub's. */
	adoptMarkedSession(
		record: OwnedSessionRecord,
		cancel?: CancellationToken,
	): Promise<void>;
	/** Exclusive access for a socket change, held across the whole of it. */
	beginTransition(cancel?: CancellationToken): Promise<() => void>;
	/** Run inside `beginTransition`: it does not take the gate again. */
	transitionEndOwn(
		socket: SocketName,
		cancel: CancellationToken,
	): Promise<void>;
}

/**
 * Where an anomaly nobody is waiting for goes. `what` names the work that
 * failed as the person reads it, a noun.
 */
export type ReportAnomaly = (failure: unknown, what: string) => void;

/**
 * Frozen at startup: a terminal must not observe an environment that changed
 * under it.
 */
export interface RuntimeLaunchContext {
	/**
	 * Absolute: the client's working directory, and what a marked session's root
	 * is read against.
	 */
	readonly home: string;
	readonly environment: Readonly<Record<string, string | undefined>>;
}

export function isTimedOut(
	failure: unknown,
): failure is PortFailure & { readonly code: "timed_out" } {
	return failure instanceof PortFailure && failure.code === "timed_out";
}

export const noProgram = (code: unknown): boolean =>
	code === "ENOENT" || code === "EACCES";

export function ptyGone(id: PtyId): PortFailure {
	return portFailure("conflict", {
		reason: {
			message: `No PTY ${id} is running`,
			shown: "このターミナルはもう動いていません。",
		},
	});
}
