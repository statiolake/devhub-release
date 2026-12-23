/**
 * Main's ear on each machine's PTYs (`machineWatch.ts`): what the end of a
 * machine's stream is read as, and by whom.
 */

import { machineOfHost } from "../../model/machineId.js";
import { PTY_SESSION } from "../pty/tmux/names.js";
import { expect, it, vi } from "vitest";
import type { MachinePtyEvent } from "../ptyHost/protocol.js";
import type { PtyHostClient } from "../ptyHost/client.js";
import { machineStreamKey, MachineWatch } from "./machineWatch.js";
import type { TmuxTerminalRuntime } from "./tmux.js";
import { fakeOf } from "../../model/fake.testKit.js";

const HOST = machineOfHost("example.com");

function world() {
	let ended: (stream: string, reason: string) => void = () => undefined;
	const ptyHost = {
		onPtyEvent: (_listener: (stream: string, event: MachinePtyEvent) => void) =>
			undefined,
		onMachineEnded: (listener: typeof ended) => {
			ended = listener;
		},
		watchMachine: vi.fn(),
	};
	const planEnded = vi.fn();
	const adapter = {
		streamClient: () => ({
			file: "/usr/bin/tmux",
			args: ["attach-session", "-t", `=${PTY_SESSION}`],
			cwd: "/home/user",
			env: {},
		}),
		ptyPlan: () => ({ launch: {}, ended: planEnded }),
		server: { streamLost: vi.fn(() => true) },
	};
	/** The machine's adapter, while DevHub is on it. */
	const on = { machine: true };
	const runtime = fakeOf<TmuxTerminalRuntime>("TmuxTerminalRuntime", adapter);
	const runtimeFor = vi.fn(() => Promise.resolve(runtime));
	const onServerLost = vi.fn();
	const watch = new MachineWatch({
		ptyHost: fakeOf<PtyHostClient>("PtyHostClient", ptyHost),
		runtimeFor,
		built: () => (on.machine ? runtimeFor() : undefined),
		onEvent: () => undefined,
		onServerLost,
		failed: (failure) => {
			throw failure;
		},
	});
	const end = (reason: string) => ended(machineStreamKey(HOST), reason);
	return { watch, end, on, runtimeFor, adapter, onServerLost, planEnded };
}

it("reads why a machine's stream ended, for the server's loss", async () => {
	const { watch, end, onServerLost, planEnded } = world();
	await watch.watch(HOST);
	end("server exited unexpectedly");
	await vi.waitFor(() => {
		expect(onServerLost).toHaveBeenCalledExactlyOnceWith(HOST);
	});
	expect(planEnded).toHaveBeenCalledOnce();
});

it("makes nothing of the end of one on a machine let go of, and does not go back to it", async () => {
	const { watch, end, on, runtimeFor, adapter, planEnded } = world();
	await watch.watch(HOST);
	runtimeFor.mockClear();
	on.machine = false;
	end("lost server");
	expect(planEnded).toHaveBeenCalledOnce();
	expect(runtimeFor).not.toHaveBeenCalled();
	expect(adapter.server.streamLost).not.toHaveBeenCalled();
});
