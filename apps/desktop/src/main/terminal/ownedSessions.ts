/**
 * The sessions on a machine that DevHub made: which they are, each as the
 * record a cleanup keeps, and ending exactly one. What the sweep of what no
 * longer belongs to anything (`shell/sessionSweep.ts`) and a change of the
 * socket (`shell/socketChange.ts`) work on.
 *
 * Every destructive command looks at the server (`TmuxServer.look`)
 * immediately before it runs, and reads the result back afterwards.
 */

import { isDeepStrictEqual } from "node:util";
import { PTY_SESSION } from "../pty/tmux/names.js";
import { refuseEnding, toAdopt } from "./owner.js";
import {
	type SocketName,
	CancellationToken,
	terminalPreflight,
	type MarkedSession,
	portFailure,
	type OwnedSessionRecord,
	type TerminalOwnedSessions,
	terminalOwnedSessions,
} from "./ports.js";
import type { SocketPreflight } from "../../model/socketPreflight.js";
import type { PtyWindow } from "./ptyWindows.js";
import { lookAtServer } from "./serverLook.js";
import type { TmuxClient } from "./tmuxClient.js";
import type { TmuxServer, ServerCalls } from "./tmuxServer.js";
import {
	isMarked,
	markedRecord,
	OWNER_OPTION,
	type SessionInfo,
} from "./tmuxSessions.js";

export class OwnedSessions {
	constructor(
		private readonly o: {
			readonly client: TmuxClient;
			readonly server: TmuxServer;
			/** This DevHub's owner id (`TmuxTerminalRuntimeOptions.owner`). */
			readonly owner: string;
			/** This person's home there: a session DevHub made names it. */
			readonly home: string;
			/** False on a machine with no usable tmux. */
			readonly available: () => boolean;
			/** The PTYs, which are windows and are ended as such. */
			readonly ptys: OwnedPtys;
		},
	) {}

	get adapterAvailable(): boolean {
		return this.o.available();
	}

	get owner(): string {
		return this.o.owner;
	}

	/**
	 * What a person types on this machine to run `args` on DevHub's tmux
	 * server there. For what DevHub says it leaves to the person (a stray
	 * session: look at it, end it).
	 */
	personCommand(args: readonly string[]): string {
		return this.o.client.personCommand(this.o.server.socket(), args);
	}

	/** What a socket looks like: no server, not DevHub's, or how many sessions of its are there. Read only. */
	async preflight(
		requestedSocketName: SocketName,
		cancel = new CancellationToken(),
	): Promise<SocketPreflight> {
		return this.o.server.operation(
			cancel,
			async (at) => {
				const seen = await lookAtServer(at);
				if (seen === "wrong") {
					return terminalPreflight(requestedSocketName, "wrong_marker", 0, 0);
				}
				if (seen.serverPid === "") {
					return terminalPreflight(requestedSocketName, "target_absent", 0, 0);
				}
				const { sessions } = seen;
				const owned = sessions.filter((session) =>
					isMarked(session, this.o.home),
				).length;
				const unknown = Math.max(0, sessions.length - owned);
				return terminalPreflight(
					requestedSocketName,
					owned === 0 ? "target_devhub_empty" : "marked_sessions",
					owned,
					unknown,
				);
			},
			requestedSocketName,
		);
	}

	/**
	 * Every marked session on this machine's effective socket, with the
	 * DevHub that made it (`OWNER_OPTION`): what the sweep decides on.
	 */
	async markedSessions(
		cancel = new CancellationToken(),
	): Promise<readonly MarkedSession[]> {
		return this.o.server.operation(cancel, async (at) => {
			const { sessions, windows } = await this.o.server.look(at);
			return [
				...sessions.flatMap((session) => {
					const record = markedRecord(session, this.o.home);
					return record === undefined ? [] : [{ record, owner: session.owner }];
				}),
				// Each PTY is accounted for as a window: whose it is, and
				// whether this DevHub's model names it, is the window's.
				// A Workspace terminal's pane is its session's, which is
				// accounted for above.
				...windows.flatMap((window) =>
					window.kind === "terminal"
						? []
						: [
								{
									record: {
										kind: "pty" as const,
										ptyId: window.id,
										workspaceId: window.workspaceId,
										sessionName: PTY_SESSION,
									},
									owner: window.owner,
								},
							],
				),
			];
		});
	}

	/**
	 * Kill one marked session on this machine's effective socket, which must
	 * be this DevHub's (`OWNER_OPTION`) when it is killed: one that is not —
	 * another DevHub's, or one from before owners that this DevHub has not
	 * adopted — is a conflict and stays.
	 */
	async closeMarkedSession(
		record: OwnedSessionRecord,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (record.kind === "pty-session") throw portFailure("conflict");
		if (record.kind === "pty") {
			// The sweep's rule, read on the window itself: only this DevHub's.
			const window = (await this.o.ptys.ptyWindowsAll(cancel)).find(
				(one) => one.id === record.ptyId,
			);
			if (window === undefined) return;
			refuseEnding(`PTY ${record.ptyId}`, window.owner, this.o.owner);
			await this.o.ptys.ptyKill(record.ptyId, cancel);
			return;
		}
		return this.o.server.holding(cancel, async (at) => {
			await this.closeOwnedSession(at, record, this.o.owner);
		});
	}

	/**
	 * Make a marked session from before owners this DevHub's: written only
	 * on the exact session, and only when it has no owner yet.
	 */
	async adoptMarkedSession(
		record: OwnedSessionRecord,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (record.kind === "pty-session") return;
		if (record.kind === "pty") {
			await this.o.ptys.ptyAdoptWindow(record.ptyId, cancel);
			return;
		}
		// An Agent's session made this DevHub's is moved into `devhub-pty`
		// by the next listing (`ptyList`), as every session of its own is.
		return this.o.server.operation(cancel, async (at) => {
			const current = await this.findOwned(at, record);
			if (!current) return;
			if (
				!toAdopt(
					`tmux session ${record.sessionName}`,
					current.owner,
					this.o.owner,
				)
			)
				return;
			const output = await at.run([
				"set-option",
				"-t",
				record.sessionName,
				OWNER_OPTION,
				this.o.owner,
			]);
			if (!output.success) throw output.refusal();
		});
	}

	/** Exclusive access for a socket change (`TmuxServer.beginTransition`). */
	async beginTransition(cancel = new CancellationToken()): Promise<() => void> {
		return this.o.server.beginTransition(cancel);
	}

	// The two below run *inside* a held transition permit, so they must not
	// take the gate again. They are the only way to touch a socket that is not
	// DevHub's own, which is what a socket change is.

	async transitionInspectOwnedSessions(
		socket: SocketName,
		cancel: CancellationToken,
	): Promise<TerminalOwnedSessions> {
		return this.inspectOwnedSessions(this.o.server.calls(socket, cancel));
	}

	async transitionCloseOwnedSession(
		socket: SocketName,
		session: OwnedSessionRecord,
		cancel: CancellationToken,
	): Promise<void> {
		return this.closeOwnedSession(this.o.server.calls(socket, cancel), session);
	}

	/**
	 * The exact marked sessions on a socket.
	 *
	 * This is the only operation that turns provider metadata into durable
	 * cleanup records. Unmarked sessions stay an opaque count and never become
	 * kill targets.
	 */
	private async inspectOwnedSessions(
		at: ServerCalls,
	): Promise<TerminalOwnedSessions> {
		await this.o.server.ensureVersion(at);
		const { sessions } = await this.o.server.look(at);
		const owned = sessions.flatMap(
			(session) => markedRecord(session, this.o.home) ?? [],
		);
		return terminalOwnedSessions(
			owned,
			Math.max(0, sessions.length - owned.length),
		);
	}

	private async closeOwnedSession(
		at: ServerCalls,
		expected: OwnedSessionRecord,
		/** Kill it only when this DevHub made it (the sweep's rule). */
		owner?: string,
	): Promise<void> {
		await this.o.server.ensureVersion(at);
		// Whose the server is and the session on it are one look, just before
		// the kill, so a replaced session or a server that is not DevHub's
		// cannot turn this exact record into a broad, name-based destructive
		// operation.
		const current = await this.findOwned(at, expected);
		if (!current) return;
		if (owner !== undefined)
			refuseEnding(
				`tmux session ${expected.sessionName}`,
				current.owner,
				owner,
			);

		const output = await at.run(["kill-session", "-t", expected.sessionName]);
		if (!output.success) throw output.refusal();
		// Confirm the destructive operation's result: completion stays
		// idempotent across a crash, and a replacement is never mistaken for
		// the session that was meant to be removed.
		const { sessions: remaining } = await this.o.server.look(at);
		const survivor = remaining.find(
			(session) => session.name === expected.sessionName,
		);
		if (!survivor) return;
		throw portFailure(this.is(survivor, expected) ? "failed" : "conflict");
	}

	/**
	 * The exact session for a record, or nothing when it is already gone.
	 *
	 * A same-named session that is not the record is a conflict: it must stay
	 * intact.
	 */
	private async findOwned(
		at: ServerCalls,
		expected: OwnedSessionRecord,
	): Promise<SessionInfo | undefined> {
		const { sessions } = await this.o.server.look(at);
		const exact = sessions.find(
			(session) =>
				session.name === expected.sessionName && this.is(session, expected),
		);
		if (exact) return exact;
		if (sessions.some((session) => session.name === expected.sessionName)) {
			throw portFailure("conflict");
		}
		return undefined;
	}

	/** The session is the record's: what marks it now makes the same record. */
	private is(session: SessionInfo, expected: OwnedSessionRecord): boolean {
		return isDeepStrictEqual(markedRecord(session, this.o.home), expected);
	}
}

/** What of the PTYs a sweep asks for (`TmuxTerminalRuntime`). */
interface OwnedPtys {
	ptyWindowsAll(cancel: CancellationToken): Promise<readonly PtyWindow[]>;
	ptyKill(id: string, cancel: CancellationToken): Promise<void>;
	ptyAdoptWindow(id: string, cancel: CancellationToken): Promise<void>;
}
