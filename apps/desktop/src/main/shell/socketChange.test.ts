/**
 * A change of the terminal socket (`socketChange.ts`): the clients are let go
 * of, each machine's sessions on the socket being left are closed, and only
 * then is the new socket DevHub's (its server is made by the next spawn).
 */

import { THIS_MACHINE } from "../../model/machineId.js";
import type { MachineId } from "../../model/machineId.js";
import { describe, expect, it } from "vitest";
import type { OwnedSessionRecord } from "../terminal/ports.js";
import {
	changeSocket,
	type SocketChangeWorld,
	type SocketTransition,
} from "./socketChange.js";

class FakeWorld implements SocketChangeWorld {
	current = "devhub";
	readonly calls: string[] = [];
	adopted: string | undefined;

	letGo(): void {
		this.calls.push("letGo");
	}

	machines(): readonly MachineId[] {
		return [THIS_MACHINE];
	}

	async runtimeFor(): Promise<SocketTransition> {
		const calls = this.calls;
		return {
			beginTransition: async () => {
				calls.push("beginTransition");
				return () => calls.push("release");
			},
			transitionInspectOwnedSessions: async () => {
				calls.push("transitionInspectOwnedSessions");
				return {
					sessions: [
						{ kind: "pty-session", sessionName: "devhub-pty" },
					] as OwnedSessionRecord[],
				};
			},
			transitionCloseOwnedSession: async () => {
				calls.push("transitionCloseOwnedSession");
			},
		};
	}

	async adopt(next: string): Promise<void> {
		this.adopted = next;
	}
}

describe("a change of the terminal socket", () => {
	it("closes each machine's sessions on the old socket, then adopts the new one", async () => {
		const world = new FakeWorld();
		await changeSocket(world, "devhub-2");
		expect(world.calls).toEqual([
			"letGo",
			"beginTransition",
			"transitionInspectOwnedSessions",
			"transitionCloseOwnedSession",
			"release",
		]);
		expect(world.adopted).toBe("devhub-2");
	});

	it("does nothing for the socket it is on", async () => {
		const world = new FakeWorld();
		await changeSocket(world, "devhub");
		expect(world.calls).toEqual([]);
		expect(world.adopted).toBeUndefined();
	});
});
