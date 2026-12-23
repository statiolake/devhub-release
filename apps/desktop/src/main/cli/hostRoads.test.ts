/** The socket each ssh host's requests come to (`hostRoads.ts`), and what one may say of itself (`originOnRoad.ts`). */

import {
	machineId,
	machineOfHost,
	THIS_MACHINE,
} from "../../model/machineId.js";
import { statSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppModel } from "../../model/appModel.js";
import { fakeOf } from "../../model/fake.testKit.js";
import {
	makeSocketDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import type { ControlHandlers } from "./controlServer.js";
import { DevhubStart } from "./devhubStart.js";
import { HostRoads } from "./hostRoads.js";
import { checkOrigin } from "./originOnRoad.js";

let scratch: string;
let roads: HostRoads;
beforeEach(() => {
	scratch = makeSocketDir("roads");
	roads = new HostRoads({
		userDataPath: scratch,
		home: scratch,
		start: new DevhubStart<ControlHandlers>(),
	});
});
afterEach(async () => {
	await roads.close();
	removeScratchDir(scratch);
});

const answers = (path: string) =>
	new Promise<boolean>((resolve) => {
		const socket = connect(path);
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", () => {
			resolve(false);
		});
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
		expect(await answers(box)).toBe(true);
		await roads.close();
		expect(await answers(box)).toBe(false);
		await expect(roads.socketOf(machineOfHost("box"))).rejects.toThrow(
			"quitting",
		);
	});
});

describe("the pane a request names", () => {
	const model = fakeOf<AppModel>("AppModel", {
		workspaces: [
			{
				id: "here",
				machine: THIS_MACHINE,
				agents: [{ id: "agent-here" }],
			},
			{
				id: "there",
				machine: machineOfHost("box"),
				agents: [{ id: "agent-there" }],
			},
		],
	} as unknown as Partial<AppModel>);
	const from =
		(machine: "local" | "ssh:box", origin: string | undefined) => () =>
			checkOrigin(origin, machineId(machine), model);

	it("is one of the machine it came from, an Agent or a terminal", () => {
		expect(from("ssh:box", "ssh:box\tthere\tagent-there")).not.toThrow();
		expect(from("ssh:box", "ssh:box\tthere\tnone")).not.toThrow();
		expect(from("local", "local\there\tagent-here")).not.toThrow();
		expect(from("ssh:box", undefined)).not.toThrow();
		// A pane outlives its Workspace.
		expect(from("ssh:box", "ssh:box\tclosed\tnone")).not.toThrow();
	});

	it("is refused when it is another machine's, however it is spelt", () => {
		for (const origin of [
			"local\there\tagent-here",
			"local\there\tnone",
			"ssh:box\there\tnone",
			"ssh:box\there\tagent-here",
			"ssh:box\tthere\tagent-here",
			"ssh:other\tthere\tnone",
		])
			expect(from("ssh:box", origin), origin).toThrow(/届いた経路/u);
		expect(from("local", "ssh:box\tthere\tagent-there")).toThrow(/届いた経路/u);
	});
});
