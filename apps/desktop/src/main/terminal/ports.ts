/**
 * The terminal runtime's port vocabulary.
 *
 * The domain values it accepts and the inspection values it returns.
 * Everything tmux — socket names, session names, marker options, process
 * output — stops inside the runtime; nothing here names any of it except the
 * socket, which is a configured value the settings window shows, and a
 * diagnostic, which may quote what tmux itself said (see `PortFailure`).
 *
 * These types live beside the runtime rather than in the app model because the
 * model must not be able to describe a tmux resource. The model passes targets
 * in and reads inspections out.
 */

import type { PtyId } from "../../model/ptyId.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { existsSync } from "node:fs";
import type { PageId } from "../../model/pageId.js";
import type { MachineId } from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";
import type { AppErrorCode } from "../../model/appError.js";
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

/** Why a runtime operation could not complete. */
export type PortErrorCode =
	| "unavailable"
	| "conflict"
	| "cancelled"
	| "timed_out"
	| "incompatible"
	// A workspace whose directory has been renamed or deleted. Its own
	// condition, because the runtime is not the thing that is wrong: saying
	// "the runtime is unavailable" for a removed worktree sends a reader to
	// look at tmux, which is working perfectly.
	| "root_missing"
	| "root_inaccessible"
	// A tmux client that never reached a server, because the socket it would
	// connect through cannot be used. Never a conflict: there is no server on
	// the other end to be somebody else's. Its own two conditions, because
	// what to do next differs — a path too long for a socket address is fixed
	// by a shorter `TMUX_TMPDIR`, anything else about the socket by looking at
	// the directory tmux names. See `serverReach` in `command.ts`.
	| "socket_path_too_long"
	| "socket_unusable"
	| "failed";

/** What each kind of runtime failure is drawn as, outside an Agent's pane. */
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
 * A runtime failure: a code, and what it was in a sentence of each reader's
 * (`reason`), or the program's words alone (`technical`).
 *
 * # What the isolation between DevHub and a foreign tmux actually protects
 *
 * The rule that matters runs one way: **a session DevHub owns must not be
 * casually attachable from a bare `tmux`.** That is what the dedicated socket
 * name and the marker protocol are for, and nothing here may weaken either of
 * them — DevHub still refuses a socket it cannot prove is its own, and it
 * still never names an unmarked session.
 *
 * The other direction was a rule this comment used to state and no threat
 * required: that a diagnostic must never contain a word tmux said, in case
 * some other server's session names appeared in it. They may. A person reading
 * a DevHub diagnostic is the person running both tmuxes, and the price of the
 * silence was paid every time something went wrong: `tmux kill-session`
 * refusing with a sentence that says exactly what to do next reached the pane
 * as "the Agent runtime refused the request", which names no command, no
 * reason and nothing to try.
 *
 * So what it says is one short sentence naming what DevHub asked for and what
 * it was told — composed at the one place that runs tmux (`TmuxClient`,
 * in `tmuxClient.ts`), so what a refusal says is decided once rather than at forty
 * throw sites. It is bounded: one line, not a transcript, because a diagnostic
 * is something a person reads on a pane and not a log. A failure raised for
 * the *shape* of an answer rather than for a refusal carries its own sentence
 * instead, saying which shape rule the answer broke — no provider output is
 * involved in one of those, and there is nothing of tmux's to quote.
 *
 * The person's sentence is given wherever they could do something about it
 * (start the container, install the program, wait for the machine), with what
 * to do; where they could not, there is only `technical`, and they are given
 * what the code says.
 *
 * # How it is drawn
 *
 * A `NamedFailure`: where it reaches the one conversion outside an Agent's
 * pane — opening a dev container, a folder on a host — it is drawn as the
 * machine's failure its code says (`PORT_FAILURE_SHOWN_AS`), with the
 * person's sentence as the detail. An Agent's pane names it in the Agent's own words
 * instead (`portRefusal`), before it gets that far.
 */
export class PortFailure extends NamedFailure {
	readonly code: PortErrorCode;
	/** See `PortFailureOptions`. */
	readonly reason: Reason | undefined;
	readonly technical: string | undefined;
	/** See `PortFailureOptions.settled`. */
	readonly settled: Promise<void> | undefined;

	constructor(code: PortErrorCode, options?: PortFailureOptions) {
		const titled = errorWireAt(PORT_FAILURE_SHOWN_AS[code]);
		super(
			options?.reason === undefined
				? {
						...titled,
						// Its title is all there is for the person.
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
	/** One short sentence for each reader: what was asked for, and what it was told. */
	readonly reason?: Reason;
	/** That sentence in the program's words alone, where the person could do nothing about it. */
	readonly technical?: string;
	/**
	 * A refusal that holds only until this settles, however it settles: a
	 * terminal refused while its host is opened. The one refused is asked
	 * again then (`terminal/service.ts`), whether the opening connected, met
	 * a master already up, or failed — each of which it says for itself.
	 */
	readonly settled?: Promise<unknown>;
}

/** The `settled` of a refusal, wherever it is in `failure`'s causes. */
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
 * system's `code`. Where a directory of PATH cannot be searched (another
 * user's home) the system says EACCES of a name that is in none of them, not
 * ENOENT.
 */
export function notOnPath(file: string, code: string | undefined): boolean {
	return !file.includes("/") && noProgram(code);
}

/**
 * A program that did not start, by what the system said of it: one word for
 * the program and for the folder it was to run in, so both are named, but
 * for a `cwd` of this machine that is seen to be gone.
 */
export function spawnFailure(
	file: string,
	error: { readonly code?: string | undefined; readonly message: string },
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
 * Cooperative cancellation for one operation.
 *
 * A child token is cancelled by its parent but not the reverse, which is how a
 * superseded attach cancels only its own provider work.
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
	 * Run this when the operation is abandoned, or now if it already has been.
	 *
	 * `check` serves the code that is between two awaits and can look; this
	 * serves the code that is *inside* one and cannot — a directory walk part
	 * way through, a child process with nobody left to read its output. Without
	 * it a token can only be noticed at the seams, and the work that takes the
	 * longest is exactly the work with no seam in it.
	 *
	 * Running immediately when the token is already cancelled is the whole point
	 * rather than a convenience: a caller that registered a moment too late
	 * would otherwise wait forever for an event that has been and gone.
	 *
	 * What it returns takes the listener off again, for work that ends long
	 * before the token does.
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

	/** Throws if this operation has been abandoned. */
	check(): void {
		if (this.cancelled) throw portFailure("cancelled");
	}
}

/**
 * A tmux socket name (`tmux -L <name>`).
 *
 * The value comes from the config file, so it is validated before it can ever
 * reach argv: a name with a separator or a space would be a different socket,
 * or a different argument entirely.
 */
export type SocketName = string & { readonly __brand: "SocketName" };

export function socketName(value: string): SocketName {
	if (!isValidSocketName(value)) throw portFailure("failed");
	return value as SocketName;
}

/**
 * Where a terminal is, as a value.
 *
 * A path is a path on one computer: `/srv/app` on two hosts is two folders and
 * two tmux servers, and a target that carried only the path would be answered
 * by whichever server was asked. So every target names its machine, and every
 * consumer takes its tmux adapter from that name rather than from whichever
 * one it happens to hold.
 */
export interface TerminalMachine {
	readonly machine: MachineId;
}

/**
 * An Agent's session: one workspace's folder, named by the Agent's own id.
 *
 * An Agent is a tmux session like any other, and that is the entire point of
 * retiring the separate Agent runtime: the same socket, the same markers, the
 * same client. What makes it a different *kind* of target is not its transport
 * but its lifetime — a workspace terminal is a place that is created on
 * demand and outlives whatever runs in it, while an Agent session runs one
 * command and ends when that command ends.
 */
export interface AgentTerminalTarget extends TerminalMachine {
	readonly agentId: AgentId;
	readonly workspaceId: WorkspaceId;
	/** Absolute, canonical: the workspace root the Agent runs in. */
	readonly root: string;
}

/**
 * Which terminal a request is about: an Agent's PTY, or a pane of a
 * Workspace's layout. Each is one PTY of its machine's PTY server.
 */
export type TerminalTarget =
	| ({ readonly kind: "agent" } & AgentTerminalTarget)
	| ({ readonly kind: "page" } & PageTerminalTarget);

/** A pane of a Workspace's layout (`model/layoutTree.ts`): its PTY, by its id. */
export interface PageTerminalTarget extends TerminalMachine {
	readonly workspaceId: WorkspaceId;
	readonly pageId: PageId;
	/** Absolute, canonical: the root of the Workspace it belongs to. */
	readonly root: string;
}

export function pageTarget(
	machine: MachineId,
	workspaceId: WorkspaceId,
	pageId: PageId,
	root: string,
): TerminalTarget {
	return { kind: "page", machine, workspaceId, pageId, root };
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
		left.pageId === right.pageId
	);
}

/**
 * What an Agent session is started with.
 *
 * The command is not resolved to an absolute path here. tmux execs it from the
 * server's own environment, which is DevHub's frozen launch environment — the
 * same PATH the workspace terminals get — so a command DevHub can find is a
 * command the Agent can run, and there is no second resolution to disagree
 * with the first.
 */
export interface AgentSessionCommand extends MachineCommand {
	/**
	 * Variables whose values are secrets, by the file DevHub placed each in
	 * on the machine the program runs on (`[[agent_profiles]] secret_env`,
	 * `profileProcess`). The launch script reads each one and deletes its
	 * file just before it starts the program (`secretReaderLines`), so a value
	 * is in no argv and outlives no start on disk.
	 */
	readonly secrets?: SecretLocations;
}

/**
 * A session DevHub owns, as it is written to disk.
 *
 * This is the only durable record of a tmux resource: an unmarked session is
 * counted and never named, so it can never become a kill target after a crash.
 * DevHub makes only the PTY session and its windows; `scratch`, `workspace`,
 * `agent` and `terminal` are sessions a build before the PTY server made,
 * read to adopt their programs and to sweep what is left
 * (`pty/tmux/legacySessions.ts`).
 */
export type OwnedSessionRecord =
	| { readonly kind: "scratch"; readonly sessionName: string }
	| {
			readonly kind: "workspace";
			readonly workspaceId: WorkspaceId;
			readonly sessionName: string;
	  }
	| {
			readonly kind: "agent";
			readonly agentId: AgentId;
			readonly workspaceId: WorkspaceId;
			readonly sessionName: string;
	  }
	| {
			readonly kind: "terminal";
			readonly terminalId: string;
			readonly workspaceId: WorkspaceId;
			readonly sessionName: string;
	  }
	/**
	 * The session every PTY behind the PTY server is a window of
	 * (`pty/ptyServer.ts`): the server's, never closed by a sweep (its
	 * windows are what is accounted for), closed only by a socket change
	 * (`shell/socketChange.ts`).
	 */
	| { readonly kind: "pty-session"; readonly sessionName: string }
	/** One PTY: a window of that session, named by DevHub's id for it. */
	| {
			readonly kind: "pty";
			readonly ptyId: PtyId;
			readonly workspaceId: WorkspaceId | undefined;
			readonly sessionName: string;
	  };

/**
 * What this DevHub's state names, read fresh at each use: its Workspaces and
 * its Agents, by id. A session a build from before owners made that carries
 * one of them is this DevHub's (`TmuxTerminalRuntime.ptyList`): ids are
 * UUIDs this state minted, which no other DevHub's state holds.
 */
export interface StateNames {
	readonly workspaces: ReadonlySet<WorkspaceId>;
	readonly agents: ReadonlySet<PtyId>;
}

/** A marked session as a listing finds it, with the DevHub that made it. */
export interface MarkedSession {
	readonly record: OwnedSessionRecord;
	/** The owner id it carries; undefined for a session from before owners. */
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

export interface TerminalOwnedSessions {
	readonly sessions: readonly OwnedSessionRecord[];
	readonly unknownSessionCount: number;
}

export function terminalOwnedSessions(
	sessions: readonly OwnedSessionRecord[],
	unknownSessionCount: number,
): TerminalOwnedSessions {
	const names = new Set<string>();
	for (const session of sessions) {
		if (names.has(session.sessionName)) throw portFailure("failed");
		names.add(session.sessionName);
	}
	return { sessions, unknownSessionCount };
}

/** One tmux client, attached to one session. */
export interface ClientInfo {
	/** The terminal it draws on; "" for a control client, which has none. */
	readonly tty: string;
	/** The session it is showing. */
	readonly session: string;
}

/** The marked sessions of one machine, for whoever sweeps them or moves them to another socket. */
export interface SessionKeeping {
	/** Whether the machine has a tmux; without one it has no sessions. */
	readonly adapterAvailable: boolean;
	/** This DevHub's owner id (`terminal/owner.ts`). */
	readonly owner: string;
	/** A tmux command line for the person to type. */
	personCommand(args: readonly string[]): string;
	/** Every marked session on the machine's socket, with the DevHub that made it. */
	markedSessions(cancel?: CancellationToken): Promise<readonly MarkedSession[]>;
	/** Kill one, only while it carries `owner`. */
	closeMarkedSession(
		record: OwnedSessionRecord,
		cancel?: CancellationToken,
	): Promise<void>;
	/** Make one from before owners this DevHub's. */
	adoptMarkedSession(
		record: OwnedSessionRecord,
		cancel?: CancellationToken,
	): Promise<void>;
	/** Exclusive access for a socket change; the two below run inside it. */
	beginTransition(cancel?: CancellationToken): Promise<() => void>;
	transitionInspectOwnedSessions(
		socket: SocketName,
		cancel: CancellationToken,
	): Promise<TerminalOwnedSessions>;
	transitionCloseOwnedSession(
		socket: SocketName,
		session: OwnedSessionRecord,
		cancel: CancellationToken,
	): Promise<void>;
}

/**
 * The environment and home every DevHub child is launched with.
 *
 * Frozen at startup: the terminal must not observe an environment that changed
 * under it, and the same values are what the shell inside tmux inherits.
 */
export interface RuntimeLaunchContext {
	/** Absolute. The client's working directory, and what a marked session's root is read against. */
	readonly home: string;
	readonly environment: Readonly<Record<string, string | undefined>>;
}

/** An operation that had no answer in the time it was given. */
export function isTimedOut(failure: unknown): failure is PortFailure {
	return failure instanceof PortFailure && failure.code === "timed_out";
}

/** Whether the system says, by its `code`, that there is no program there it can run. */
export const noProgram = (code: unknown): boolean =>
	code === "ENOENT" || code === "EACCES";

/** No PTY `id` is running on the machine asked: it ended, or was never one. */
export function ptyGone(id: PtyId): PortFailure {
	return portFailure("conflict", {
		reason: {
			message: `No PTY ${id} is running`,
			shown: "このターミナルはもう動いていません。",
		},
	});
}
