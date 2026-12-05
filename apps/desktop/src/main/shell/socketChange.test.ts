/**
 * A change of the terminal socket (`socketChange.ts`): the clients are let go
 * of, each machine's sessions on the socket being left are closed and its
 * targets made on the new one, and only then is the new socket DevHub's.
 */

import { describe, expect, it } from "vitest";
import type { RuntimeId } from "../runtime/runtime.js";
import {
	scratchTarget,
	type OwnedSessionRecord,
	type TerminalTarget,
} from "../terminal/ports.js";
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

	machines(): readonly RuntimeId[] {
		return ["local"];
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
				return { sessions: [] as OwnedSessionRecord[] };
			},
			transitionCloseOwnedSession: async () => {
				calls.push("transitionCloseOwnedSession");
			},
			transitionEnsureOnSocket: async () => {
				calls.push("transitionEnsureOnSocket");
			},
		};
	}

	targets(): readonly TerminalTarget[] {
		return [scratchTarget("local")];
	}

	async adopt(next: string): Promise<void> {
		this.adopted = next;
	}
}

describe("a change of the terminal socket", () => {
	it("moves each machine's sessions, then adopts the new socket", async () => {
		const world = new FakeWorld();
		await changeSocket(world, "devhub-2");
		expect(world.calls).toEqual([
			"letGo",
			"beginTransition",
			"transitionInspectOwnedSessions",
			"transitionEnsureOnSocket",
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
