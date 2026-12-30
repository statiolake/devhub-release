import { machineOfHost, THIS_MACHINE } from "../../model/machineId.js";
import type { MachineId } from "../../model/machineId.js";
import { describe, expect, it } from "vitest";
import {
	changeSocket,
	type SocketChangeWorld,
	type SocketTransition,
} from "./socketChange.js";

class FakeWorld implements SocketChangeWorld {
	current = "devhub";
	readonly calls: string[] = [];
	adopted: string | undefined;
	machines_: readonly MachineId[] = [THIS_MACHINE];
	/** What a machine's sessions cannot be ended for. */
	failure: Error | undefined;

	letGo(): void {
		this.calls.push("letGo");
	}

	machines(): readonly MachineId[] {
		return this.machines_;
	}

	async runtimeFor(): Promise<SocketTransition> {
		const calls = this.calls;
		return {
			beginTransition: async () => {
				calls.push("beginTransition");
				return () => calls.push("release");
			},
			transitionEndOwn: async (socket) => {
				calls.push(`transitionEndOwn ${socket}`);
				if (this.failure !== undefined) throw this.failure;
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
			"transitionEndOwn devhub",
			"release",
		]);
		expect(world.adopted).toBe("devhub-2");
	});

	it("stays on the old one while a machine's sessions there could not be ended", async () => {
		const world = new FakeWorld();
		world.failure = new Error("the host does not answer");
		await expect(changeSocket(world, "devhub-2")).rejects.toBe(world.failure);
		expect(world.calls.at(-1)).toBe("release");
		expect(world.adopted).toBeUndefined();
	});

	it("ends every machine's, a host's too", async () => {
		const world = new FakeWorld();
		world.machines_ = [THIS_MACHINE, machineOfHost("test-host")];
		await changeSocket(world, "devhub-2");
		expect(
			world.calls.filter((call) => call === "transitionEndOwn devhub"),
		).toHaveLength(2);
		expect(world.adopted).toBe("devhub-2");
	});

	it("does nothing for the socket it is on", async () => {
		const world = new FakeWorld();
		await changeSocket(world, "devhub");
		expect(world.calls).toEqual([]);
		expect(world.adopted).toBeUndefined();
	});
});
