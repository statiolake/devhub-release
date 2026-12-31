/**
 * The sessions on a machine that DevHub made, for the sweep
 * (`shell/sessionSweep.ts`) and a change of the socket
 * (`shell/socketChange.ts`).
 *
 * Every destructive command looks at the server (`TmuxServer.look`) immediately
 * before it runs, and reads the result back afterwards.
 */

import { isDeepStrictEqual } from "node:util";
import {
	currentWindowTarget,
	PTY_SESSION,
	sessionTarget,
} from "../pty/tmux/names.js";
import { refuseEnding, toAdopt } from "./owner.js";
import {
	type SocketName,
	CancellationToken,
	terminalPreflight,
	type MarkedSession,
	portFailure,
	type OwnedSessionRecord,
	type SessionKeeping,
} from "./ports.js";
import type { SocketPreflight } from "../../model/socketPreflight.js";
import { lookAtServer, serverRuns } from "./serverLook.js";
import type { TmuxClient } from "./tmuxClient.js";
import type { TmuxServer, ServerCalls } from "./tmuxServer.js";
import {
	isMarked,
	markedRecord,
	OWNER_OPTION,
	type SessionInfo,
} from "./tmuxSessions.js";
import type { TmuxTerminalRuntime } from "./tmux.js";

export class OwnedSessions implements SessionKeeping {
	constructor(
		private readonly o: {
			readonly client: TmuxClient;
			readonly server: TmuxServer;
			readonly owner: string;
			/** This person's home there. */
			readonly home: string;
			readonly available: () => boolean;
			readonly ptys: OwnedPtys;
		},
	) {}

	get adapterAvailable(): boolean {
		return this.o.available();
	}

	get owner(): string {
		return this.o.owner;
	}

	personCommand(args: readonly string[]): string {
		return this.o.client.personCommand(this.o.server.socket(), args);
	}

	/** Read only. */
	async preflight(
		requestedSocketName: SocketName,
		cancel = new CancellationToken(),
	): Promise<SocketPreflight> {
		return this.o.server.operation(
			cancel,
			async (at) => {
				const seen = await lookAtServer(at);
				if (seen.kind === "foreign") {
					return terminalPreflight(requestedSocketName, "wrong_marker", 0, 0);
				}
				if (!serverRuns(seen.look)) {
					return terminalPreflight(requestedSocketName, "target_absent", 0, 0);
				}
				const { sessions } = seen.look;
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
				// A PTY is accounted for as its window.
				...windows.map((window) => ({
					record: {
						kind: "pty" as const,
						ptyId: window.id,
						runs: window.owner,
						workspaceId: window.workspaceId,
						sessionName: PTY_SESSION,
					},
					owner: window.devhub,
				})),
			];
		});
	}

	async closeMarkedSession(
		record: OwnedSessionRecord,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (record.kind === "pty-session") throw portFailure("conflict");
		if (record.kind === "pty") {
			const window = (await this.o.ptys.ptyWindowsAll(cancel)).find(
				(one) => one.id === record.ptyId,
			);
			if (window === undefined) return;
			refuseEnding(`PTY ${record.ptyId}`, window.devhub, this.o.owner);
			await this.o.ptys.ptyKill(record.ptyId, cancel);
			return;
		}
		return this.o.server.holding(cancel, async (at) => {
			await this.closeOwnedSession(at, record);
		});
	}

	async adoptMarkedSession(
		record: OwnedSessionRecord,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (record.kind === "pty-session") return;
		if (record.kind === "pty") {
			await this.o.ptys.ptyAdoptWindow(record.ptyId, cancel);
			return;
		}
		// The next listing (`ptyList`) moves an Agent's into `devhub-pty`.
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
			await at.must([
				"set-option",
				"-t",
				currentWindowTarget(record.sessionName),
				OWNER_OPTION,
				this.o.owner,
			]);
		});
	}

	async beginTransition(cancel = new CancellationToken()): Promise<() => void> {
		return this.o.server.beginTransition(cancel);
	}

	/**
	 * End its PTYs, each with all it started, and its sessions from before them.
	 * Another DevHub's stays, in the session its PTYs share with these.
	 */
	async transitionEndOwn(
		socket: SocketName,
		cancel: CancellationToken,
	): Promise<void> {
		const { server, owner, home, ptys } = this.o;
		const at = () => server.calls(socket, cancel);
		await server.ensureVersion(at());
		const { sessions, windows } = await server.look(at());
		for (const window of windows)
			if (window.devhub === owner) await ptys.ptyEnd(at(), window.id);
		for (const session of sessions) {
			const record = markedRecord(session, home);
			if (record === undefined || record.kind === "pty-session") continue;
			if (session.owner === owner) await this.closeOwnedSession(at(), record);
		}
	}

	private async closeOwnedSession(
		at: ServerCalls,
		expected: OwnedSessionRecord,
	): Promise<void> {
		await this.o.server.ensureVersion(at);
		// One look at the server and the session, just before the kill, so a
		// replaced one of either cannot turn this record into a kill by name alone.
		const current = await this.findOwned(at, expected);
		if (!current) return;
		refuseEnding(
			`tmux session ${expected.sessionName}`,
			current.owner,
			this.o.owner,
		);

		await at.must(["kill-session", "-t", sessionTarget(expected.sessionName)]);
		// Read back, so that a crash in between is done again safely and a
		// replacement is never mistaken for the session that was to go.
		const survivor = await this.named(at, expected);
		if (!survivor) return;
		throw portFailure(this.is(survivor, expected) ? "failed" : "conflict");
	}

	/**
	 * The session of a record; none when it is already gone. A session of its
	 * name that is not the record's is a conflict, and stays.
	 */
	private async findOwned(
		at: ServerCalls,
		expected: OwnedSessionRecord,
	): Promise<SessionInfo | undefined> {
		const there = await this.named(at, expected);
		if (there !== undefined && !this.is(there, expected))
			throw portFailure("conflict");
		return there;
	}

	/** tmux has one of a name; it need not be the record's. */
	private async named(
		at: ServerCalls,
		{ sessionName }: OwnedSessionRecord,
	): Promise<SessionInfo | undefined> {
		const { sessions } = await this.o.server.look(at);
		return sessions.find((session) => session.name === sessionName);
	}

	private is(session: SessionInfo, expected: OwnedSessionRecord): boolean {
		return isDeepStrictEqual(markedRecord(session, this.o.home), expected);
	}
}

type OwnedPtys = Pick<
	TmuxTerminalRuntime,
	"ptyWindowsAll" | "ptyKill" | "ptyEnd" | "ptyAdoptWindow"
>;
