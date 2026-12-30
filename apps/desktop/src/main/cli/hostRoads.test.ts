import {
	machineId,
	machineOfHost,
	THIS_MACHINE,
} from "../../model/machineId.js";
import { statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppModel } from "../../model/appModel.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { socketAnswers } from "../../model/scratch.testKit.js";
import type { ControlHandlers } from "./controlServer.js";
import { DevhubStart } from "./devhubStart.js";
import { HostRoads } from "./hostRoads.js";
import { checkOrigin } from "./originOnRoad.js";
import { makeSocketDir } from "../../model/temp.testKit.js";

let scratch: string;
let roads: HostRoads;
beforeEach(() => {
	scratch = makeSocketDir();
	roads = new HostRoads({
		userDataPath: scratch,
		home: scratch,
		start: new DevhubStart<ControlHandlers>(),
	});
});
afterEach(async () => {
	await roads.close();
});

describe("a host's road", () => {
	it("is one socket a host, the same whenever asked, its owner's alone, and never this machine's", async () => {
		const [box, again, other] = await Promise.all([
			roads.socketOf(machineOfHost("box")),
			roads.socketOf(machineOfHost("box")),
			roads.socketOf(machineOfHost("other")),
		]);
		expect(again).toBe(box);
		expect(other).not.toBe(box);
		expect(statSync(box).mode & 0o777).toBe(0o600);
		expect(statSync(join(scratch, "hosts")).mode & 0o777).toBe(0o700);
		await expect(roads.socketOf(THIS_MACHINE)).rejects.toThrow();
	});

	it("is closed with the rest when DevHub quits", async () => {
		const box = await roads.socketOf(machineOfHost("box"));
		expect(await socketAnswers(box)).toBe(true);
		await roads.close();
		expect(await socketAnswers(box)).toBe(false);
		await expect(roads.socketOf(machineOfHost("box"))).rejects.toThrow(
			"quitting",
		);
	});
});

describe("the pane a request names", () => {
	const model = fakeOf<AppModel>("AppModel", {
		workspaces: [
			{
				id: "f0000000-0000-4000-8000-00000000004e",
				machine: THIS_MACHINE,
				agents: [{ id: "30000000-0000-4000-8000-00000000004e" }],
			},
			{
				id: "f0000000-0000-4000-8000-00000000007e",
				machine: machineOfHost("box"),
				agents: [{ id: "30000000-0000-4000-8000-00000000007e" }],
			},
		],
	});
	const from =
		(machine: "local" | "ssh:box", origin: string | undefined) => () =>
			checkOrigin({ origin, machine: machineId(machine) }, model);

	it("is one of the machine it came from, an Agent or a terminal", () => {
		expect(
			from(
				"ssh:box",
				"ssh:box\tf0000000-0000-4000-8000-00000000007e\t30000000-0000-4000-8000-00000000007e",
			),
		).not.toThrow();
		expect(
			from("ssh:box", "ssh:box\tf0000000-0000-4000-8000-00000000007e\tnone"),
		).not.toThrow();
		expect(
			from(
				"local",
				"local\tf0000000-0000-4000-8000-00000000004e\t30000000-0000-4000-8000-00000000004e",
			),
		).not.toThrow();
		expect(from("ssh:box", undefined)).not.toThrow();
		// A pane outlives its Workspace.
		expect(from("ssh:box", "ssh:box\tclosed\tnone")).not.toThrow();
	});

	it("is refused when it is another machine's, however it is spelt", () => {
		for (const origin of [
			"local\tf0000000-0000-4000-8000-00000000004e\t30000000-0000-4000-8000-00000000004e",
			"local\tf0000000-0000-4000-8000-00000000004e\tnone",
			"ssh:box\tf0000000-0000-4000-8000-00000000004e\tnone",
			"ssh:box\tf0000000-0000-4000-8000-00000000004e\t30000000-0000-4000-8000-00000000004e",
			"ssh:box\tf0000000-0000-4000-8000-00000000007e\t30000000-0000-4000-8000-00000000004e",
			"ssh:other\tf0000000-0000-4000-8000-00000000007e\tnone",
		])
			expect(from("ssh:box", origin), origin).toThrow(/届いた経路/u);
		expect(
			from(
				"local",
				"ssh:box\tf0000000-0000-4000-8000-00000000007e\t30000000-0000-4000-8000-00000000007e",
			),
		).toThrow(/届いた経路/u);
	});
});
