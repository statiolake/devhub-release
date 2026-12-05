/**
 * A change of the terminal socket: every machine's DevHub sessions move from
 * the socket being left to the new one, and that socket becomes DevHub's.
 *
 * A move closes every DevHub session on the socket being left.
 */

import { hostname } from "node:os";
import type { RuntimeId } from "../runtime/runtime.js";
import {
	CancellationToken,
	socketName,
	type OwnedSessionRecord,
	type SocketName,
	type TerminalTarget,
} from "../terminal/ports.js";

/**
 * A machine as the person knows it, wherever DevHub names one to them: this
 * one by its host name (this computer, when it has none), a host by its own.
 */
export function machineName(machine: RuntimeId): string {
	if (machine !== "local") return machine.slice("ssh:".length);
	const name = hostname();
	return name === "" ? "this computer" : name;
}

/** As much of one machine's tmux adapter as a socket change uses. */
export interface SocketTransition {
	beginTransition(): Promise<() => void>;
	transitionInspectOwnedSessions(
		socket: SocketName,
		cancel: CancellationToken,
	): Promise<{ readonly sessions: readonly OwnedSessionRecord[] }>;
	transitionCloseOwnedSession(
		socket: SocketName,
		session: OwnedSessionRecord,
		cancel: CancellationToken,
	): Promise<void>;
	transitionEnsureOnSocket(
		socket: SocketName,
		target: TerminalTarget,
		cancel: CancellationToken,
	): Promise<void>;
}

export interface SocketChangeWorld {
	/** The socket DevHub's sessions are on now. */
	readonly current: string;
	/** Let go of the clients kept on the socket being left. */
	letGo(): void;
	/** Every machine with sessions to move. */
	machines(): readonly RuntimeId[];
	runtimeFor(machine: RuntimeId): Promise<SocketTransition>;
	/** What must be on the new socket on `machine`. */
	targets(machine: RuntimeId): readonly TerminalTarget[];
	/** Make `next` DevHub's socket, and save it. */
	adopt(next: SocketName): Promise<void>;
}

export async function changeSocket(
	world: SocketChangeWorld,
	name: string,
): Promise<void> {
	const next = socketName(name);
	const previous = world.current;
	if (next === previous) return;

	// The kept clients are on the old socket: let go of them, and the next
	// layout keeps them again on the new one.
	world.letGo();
	const cancel = new CancellationToken();
	const old = socketName(previous);
	// One migration per machine, because a socket is one tmux server's and
	// the config names it for every machine at once. A host left behind
	// would keep its sessions on the old socket, which DevHub would never
	// look at again — the sessions would be running with nothing that can
	// reach them, which is the one outcome this whole flow exists to avoid.
	for (const machine of world.machines()) {
		const runtime = await world.runtimeFor(machine);
		const release = await runtime.beginTransition();
		try {
			const owned = await runtime.transitionInspectOwnedSessions(old, cancel);
			for (const record of owned.sessions) {
				await runtime.transitionCloseOwnedSession(old, record, cancel);
			}
			for (const target of world.targets(machine)) {
				await runtime.transitionEnsureOnSocket(next, target, cancel);
			}
		} finally {
			release();
		}
	}
	await world.adopt(next);
}
