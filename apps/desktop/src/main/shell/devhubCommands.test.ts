/**
 * The `devhub` command of each machine (`devhubCommands.ts`): installed once,
 * asked for again only after a failure or once the machine was let go of, and
 * a machine that has none said, never refused its terminals. What is put on a
 * machine is `remoteShellRuntime`'s and `main/cli/install.test.ts`'s.
 */

import { machineOfHost } from "../../model/machineId.js";
import type { MachineId } from "../../model/machineId.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Runtime, TerminalLauncher } from "../runtime/runtime.js";
import { DevhubCommands } from "./devhubCommands.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { bothRead } from "../../model/refusal.js";
import { fakeOf } from "../../model/fake.testKit.js";

const HOST: MachineId = machineOfHost("test-host");

const LAUNCHER: TerminalLauncher = {
	unreachable: undefined,
	binDirectory: "/home/user/.devhub/bin",
};

/** A machine whose installation answers what `install` does. */
function machine(install: () => Promise<TerminalLauncher>) {
	const asked: Parameters<Runtime["terminalLauncher"]>[0][] = [];
	const runtime = fakeOf<Runtime>("Runtime", {
		id: HOST,
		names: { host: "test-host" },
		terminalLauncher: (request: (typeof asked)[number]) => {
			asked.push(request);
			return install();
		},
		ptyPlan: undefined,
		deepestExisting: undefined,
		linkAt: () => Promise.resolve(undefined),
	});
	return { runtime, asked };
}

function world() {
	const said: BoardNotice[] = [];
	const commands = new DevhubCommands({
		notices: noticesInto(said),
		userDataPath: "/home/user/.devhub",
		roads: { socketOf: (one) => Promise.resolve(`/roads/${one}`) },
	});
	return { said, commands };
}

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe("the command on a machine", () => {
	it("is installed once however often it is asked for, and says nothing", async () => {
		const { said, commands } = world();
		const { runtime, asked } = machine(async () => LAUNCHER);

		await commands.installDevhubCommand(runtime);
		expect(await commands.terminalLauncherFor(runtime)).toBe(LAUNCHER);

		expect(asked).toHaveLength(1);
		expect(asked[0]!.controlSocketPath).toBe(
			"/home/user/.devhub/devhub/control.sock",
		);
		// What it is forwarded to is that machine's own socket.
		expect(await asked[0]!.roadSocket()).toBe(`/roads/${HOST}`);
		expect(commands.statuses()).toEqual([
			{ machine: HOST, installed: true, reason: undefined },
		]);
		expect(said).toEqual([]);
	});

	it("that could not be installed is said with the machine, not thrown, and asked for again", async () => {
		const { said, commands } = world();
		let there = false;
		const { runtime, asked } = machine(async () => {
			if (!there) throw new Error("the disk is full");
			return LAUNCHER;
		});

		await commands.installDevhubCommand(runtime);

		expect(said).toEqual([
			expect.objectContaining({
				summary: "test-host のターミナルでは devhub コマンドを使用できません。",
			}),
		]);
		expect(commands.statuses()).toEqual([
			{ machine: HOST, installed: false, reason: "the disk is full" },
		]);

		there = true;
		await commands.installDevhubCommand(runtime);
		expect(asked).toHaveLength(2);
		expect(said).toHaveLength(1);
		expect(commands.statuses()).toEqual([
			{ machine: HOST, installed: true, reason: undefined },
		]);
	});

	it("that is there and cannot reach DevHub is said too, and is not installed again", async () => {
		const { said, commands } = world();
		const { runtime, asked } = machine(async () => ({
			...LAUNCHER,
			unreachable: {
				message: "forwarding is refused",
				shown: "転送できませんでした。",
			},
		}));
		await commands.installDevhubCommand(runtime);
		await commands.terminalLauncherFor(runtime);
		expect(asked).toHaveLength(1);
		expect(said).toEqual([
			expect.objectContaining({
				detail: "転送できませんでした。",
				technical: `${HOST}: forwarding is refused`,
			}),
		]);
		expect(commands.statuses()).toEqual([
			{ machine: HOST, installed: true, reason: "forwarding is refused" },
		]);
	});

	it("is read as it is reached now, until the machine is let go of", async () => {
		const { commands } = world();
		const { runtime, asked } = machine(async () => LAUNCHER);
		await commands.terminalLauncherFor(runtime);
		asked[0]!.onStatusChange?.(bothRead("the connection is down"));
		expect(commands.statuses()).toEqual([
			{ machine: HOST, installed: true, reason: "the connection is down" },
		]);

		commands.forget(HOST);
		asked[0]!.onStatusChange?.(undefined);
		expect(commands.statuses()).toEqual([]);
		await commands.terminalLauncherFor(runtime);
		expect(asked).toHaveLength(2);
	});
});
