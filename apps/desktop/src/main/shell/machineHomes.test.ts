/** Where home is on each machine (`machineHomes.ts`), over machines that answer when the test says. */

import type { MachineId } from "../../model/machineId.js";
import { homedir } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceLocation } from "../../model/location.js";
import { machineOfHost, THIS_MACHINE } from "../../model/machineId.js";

const home = vi.fn<() => Promise<string>>();
vi.mock("../runtime/registry.js", async (original) => ({
	...(await original<typeof import("../runtime/registry.js")>()),
	runtimeFor: () => ({ home: () => home() }),
}));

const { MachineHomes } = await import("./machineHomes.js");

const HOST: MachineId = machineOfHost("build.example.com");
const THERE = workspaceLocation({
	kind: "ssh",
	host: "build.example.com",
	path: "/srv/api",
});

function homes(machines: readonly MachineId[] = [THIS_MACHINE, HOST]) {
	const learned = vi.fn();
	return {
		homes: new MachineHomes({ machines: () => machines, learned }),
		learned,
	};
}

beforeEach(() => {
	home.mockReset();
});

describe("a machine's home", () => {
	it("is this machine's own from the start, and a host's once it has answered", async () => {
		home.mockResolvedValue("/home/user");
		const { homes: known, learned } = homes();
		expect(
			known.homeOf(workspaceLocation({ kind: "local", path: "/projects/app" })),
		).toBe(homedir());
		expect(known.homeOf(THERE)).toBeUndefined();
		// Asked once, however many rows are drawn meanwhile.
		expect(known.homeOf(THERE)).toBeUndefined();
		await vi.waitFor(() => {
			expect(learned).toHaveBeenCalledTimes(1);
		});
		expect(known.homeOf(THERE)).toBe("/home/user");
		expect(home).toHaveBeenCalledTimes(1);
	});

	it("is asked again after the host did not answer", async () => {
		home.mockRejectedValueOnce(new Error("no route"));
		home.mockResolvedValueOnce("/home/user");
		const { homes: known, learned } = homes();
		known.homeOf(THERE);
		await vi.waitFor(() => {
			known.homeOf(THERE);
			expect(home).toHaveBeenCalledTimes(2);
		});
		await vi.waitFor(() => {
			expect(learned).toHaveBeenCalledTimes(1);
		});
	});

	it("is not asked of a machine no Workspace is open on", () => {
		const { homes: known } = homes([THIS_MACHINE]);
		expect(known.homeOf(THERE)).toBeUndefined();
		expect(home).not.toHaveBeenCalled();
	});
});
