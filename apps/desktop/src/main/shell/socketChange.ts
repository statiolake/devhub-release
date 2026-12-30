/**
 * A move of every machine's DevHub sessions to another tmux socket. It ends
 * every PTY of this DevHub's on the socket being left (a process cannot move to
 * another server). Another DevHub's there, a second Mac's on the same host,
 * goes on. The new socket's server is made when a PTY is next spawned.
 */

import { type MachineId } from "../../model/machineId.js";
import {
	CancellationToken,
	socketName,
	type SocketName,
	type SessionKeeping,
} from "../terminal/ports.js";

export type SocketTransition = Pick<
	SessionKeeping,
	"beginTransition" | "transitionEndOwn"
>;

export interface SocketChangeWorld {
	readonly current: string;
	letGo(): void;
	machines(): readonly MachineId[];
	runtimeFor(machine: MachineId): Promise<SocketTransition>;
	/**
	 * Saved with the machines that were not asked: the next sweep of each ends
	 * what is on the socket left.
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

	// The next layout keeps them again on the new socket.
	world.letGo();
	const cancel = new CancellationToken();
	const old = socketName(previous);
	// Every machine, because the config names the socket for all of them at once.
	// A host left behind would keep its sessions running on the old one, where
	// nothing would ever reach them.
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
