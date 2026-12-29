/**
 * A change of the terminal socket: every machine's DevHub sessions move from
 * the socket being left to the new one, and that socket becomes DevHub's.
 *
 * A move ends every PTY of this DevHub's on the socket being left (a process
 * cannot move to another server). Another DevHub's there, a second Mac's on
 * the same host, goes on. The new socket's server and PTY session are made
 * when a PTY is next spawned.
 */

import { type MachineId } from "../../model/machineId.js";
import {
	CancellationToken,
	socketName,
	type SocketName,
	type SessionKeeping,
} from "../terminal/ports.js";

/** As much of one machine's tmux adapter as a socket change uses. */
export type SocketTransition = Pick<
	SessionKeeping,
	"beginTransition" | "transitionEndOwn"
>;

export interface SocketChangeWorld {
	/** The socket DevHub's sessions are on now. */
	readonly current: string;
	/** Let go of the clients kept on the socket being left. */
	letGo(): void;
	/** Every machine a Workspace is on: its sessions are to be moved. */
	machines(): readonly MachineId[];
	runtimeFor(machine: MachineId): Promise<SocketTransition>;
	/**
	 * Make `next` DevHub's socket, and save it, with the machines that were not
	 * asked: the next sweep of each ends what is on the socket left.
	 */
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
			await runtime.transitionEndOwn(old, cancel);
		} finally {
			release();
		}
	}
	await world.adopt(next);
}
