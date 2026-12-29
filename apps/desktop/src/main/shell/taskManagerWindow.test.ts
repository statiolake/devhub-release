/**
 * The Task Manager window: made once, brought forward, put away by the same
 * command when it is in front — as Settings is — and what each row's action
 * reaches in main.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import {
	aTaskSnapshotWire,
	aSystemMemoryWire,
	aTaskRowWire,
} from "../../ipc/taskManager.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { Refusal } from "../../model/refusal.js";
import type {
	RunningProcess,
	TaskSnapshotWire,
} from "../../ipc/taskManager.js";
import {
	aPage,
	eachWithNoWindow,
	FakeWindow,
	windowIpc,
} from "./pageWindow.testKit.js";
import { aPalette } from "../../model/themes/catalog.testKit.js";

const writeText = vi.fn((_text: string) => Promise.resolve());

vi.mock("../electron.js", async () => ({
	electron: {
		...(await import("./pageWindow.testKit.js")).electron,
		clipboard: { writeText },
	},
}));

const { installTaskManagerWindow, openTaskManagerWindow, taskManagerWindow } =
	await import("./taskManagerWindow.js");
const { TASK_MANAGER_CALLS } = await import("../../ipc/taskManager.js");

const ANALYZER: RunningProcess = {
	pid: 122,
	started: "Tue Nov  3 09:12:02 2026",
	args: "/x/rust-analyzer --stdio",
};
/** One of DevHub's own: it has a row, and no end is offered on it. */
const RENDERER: RunningProcess = {
	pid: 120,
	started: "Tue Nov  3 09:12:00 2026",
	args: "/x/Helper --type=renderer",
};

const TABLE: TaskSnapshotWire = aTaskSnapshotWire({
	system: aSystemMemoryWire({
		totalBytes: 16 * 1024 ** 3,
		usedBytes: 8 * 1024 ** 3,
		breakdown: {
			appBytes: 5 * 1024 ** 3,
			wiredBytes: 2 * 1024 ** 3,
			compressedBytes: 1024 ** 3,
			compressorStoredBytes: 3 * 1024 ** 3,
			cachedBytes: 4 * 1024 ** 3,
			freeBytes: 4 * 1024 ** 3,
		},
		pressure: "normal",
		pressureSource: "test",
	}),
	total: {
		memoryBytes: 300 * 1024 ** 2,
		residentBytes: 300 * 1024 ** 2,
		cpuPercent: 50,
		processCount: 2,
	},
	rows: [
		aTaskRowWire({
			id: "workspace:w1",
			kind: "workspace",
			memoryBytes: 300 * 1024 ** 2,
			residentBytes: 300 * 1024 ** 2,
			cpuPercent: 50,
			processCount: 2,
			actions: ["reveal"],
			workspaceId: aWorkspaceId("w1"),
			children: [
				aTaskRowWire({
					kind: "process",
					label: "rust-analyzer",
					process: ANALYZER,
					memoryBytes: 200 * 1024 ** 2,
					residentBytes: 200 * 1024 ** 2,
					cpuPercent: 48,
					processCount: 1,
					actions: ["kill"],
				}),
				aTaskRowWire({
					id: "pid:120",
					kind: "process",
					label: "Renderer",
					process: RENDERER,
					memoryBytes: 100 * 1024 ** 2,
					residentBytes: 100 * 1024 ** 2,
					cpuPercent: 2,
					processCount: 1,
				}),
			],
		}),
	],
});

const host = {
	preloadPath: "/preload/taskManager.js",
	read: vi.fn(() =>
		Promise.resolve({
			table: TABLE,
			endable: new Map([[ANALYZER.pid, ANALYZER]]),
		}),
	),
	processAt: vi.fn(
		(pid: number): Promise<RunningProcess | undefined> =>
			Promise.resolve([ANALYZER, RENDERER].find((one) => one.pid === pid)),
	),
	stopAgent: vi.fn(),
	reveal: vi.fn(),
	signal: vi.fn(),
};
installTaskManagerWindow(host);

const page = aPage("devhub-app://shell/task-manager.html");
const call = (channel: string, ...args: unknown[]) =>
	windowIpc.ask(page, { channel }, ...args);

eachWithNoWindow();

describe("opening the Task Manager", () => {
	it("makes its own window, with its own page and preload", () => {
		openTaskManagerWindow();
		expect(FakeWindow.made).toHaveLength(1);
		const [window] = FakeWindow.made;
		expect(window!.url).toBe("devhub-app://shell/task-manager.html");
		expect(window!.options.title).toBe("DevHub Task Manager");
		expect(window!.options.webPreferences?.preload).toBe(
			"/preload/taskManager.js",
		);
	});

	it("brings an open one forward rather than making a second", () => {
		openTaskManagerWindow();
		openTaskManagerWindow();
		expect(FakeWindow.made).toHaveLength(1);
		expect(FakeWindow.made[0]!.focus).toHaveBeenCalledTimes(1);
	});

	it("closes it when it is the window in front, and makes a fresh one after", () => {
		openTaskManagerWindow();
		FakeWindow.made[0]!.focused = true;
		expect(taskManagerWindow.isFocused()).toBe(true);
		openTaskManagerWindow();
		expect(FakeWindow.made[0]!.destroyed).toBe(true);
		openTaskManagerWindow();
		expect(FakeWindow.made).toHaveLength(2);
	});

	it("wears a new theme on its ground", () => {
		openTaskManagerWindow();
		taskManagerWindow.applyPalette(aPalette({ chrome: "#123456" }));
		const [window] = FakeWindow.made;
		expect(window!.setBackgroundColor).toHaveBeenCalledWith("#123456");
	});
});

describe("what a row can do", () => {
	it("hands Stop and Show to the paths DevHub already has", async () => {
		await call(
			TASK_MANAGER_CALLS.stopAgent.channel,
			"550e8400-e29b-41d4-a716-4466554400a1",
		);
		await call(TASK_MANAGER_CALLS.reveal.channel, {
			kind: "agent",
			agentId: "550e8400-e29b-41d4-a716-4466554400a1",
		});
		expect(host.stopAgent).toHaveBeenCalledWith(
			"550e8400-e29b-41d4-a716-4466554400a1",
		);
		expect(host.reveal).toHaveBeenCalledWith({
			kind: "agent",
			agentId: "550e8400-e29b-41d4-a716-4466554400a1",
		});
	});

	const end = (process: RunningProcess) =>
		call(TASK_MANAGER_CALLS.kill.channel, process);

	it("ends a process the window confirmed, with SIGTERM to that one pid", async () => {
		openTaskManagerWindow();
		await call(TASK_MANAGER_CALLS.snapshot.channel);
		await expect(end(ANALYZER)).resolves.toBe(undefined);
		expect(host.signal.mock.calls).toEqual([[122]]);
	});

	it("never ends a process the reading offered no end of: DevHub's own, or any other", async () => {
		await call(TASK_MANAGER_CALLS.snapshot.channel);
		await expect(end(RENDERER)).rejects.toThrow(
			"not one the Task Manager may end",
		);
		const elsewhere = { pid: 999, args: "/usr/bin/somebody-else" };
		host.processAt.mockResolvedValueOnce(elsewhere);
		await expect(end(elsewhere)).rejects.toThrow(
			"not one the Task Manager may end",
		);
		expect(host.signal).not.toHaveBeenCalled();
	});

	it.each<[string, RunningProcess]>([
		["another command line", { ...ANALYZER, args: "/usr/bin/somebody-else" }],
		[
			"a command line that is the end of the other's",
			{ ...ANALYZER, args: "rust-analyzer --stdio" },
		],
		[
			"the same command line, started later",
			{ ...ANALYZER, started: "Tue Nov  3 10:00:00 2026" },
		],
		[
			"the same command line, with no start to compare",
			{ pid: ANALYZER.pid, args: ANALYZER.args },
		],
	])("leaves alone a pid that has become %s", async (_what, now) => {
		await call(TASK_MANAGER_CALLS.snapshot.channel);
		host.processAt.mockResolvedValueOnce(now);
		await expect(end(ANALYZER)).rejects.toThrow(
			"not the one that was confirmed",
		);
		expect(host.signal).not.toHaveBeenCalled();
	});

	it("leaves alone a new process at the pid even once the table offers an end of it", async () => {
		const next = { ...ANALYZER, args: "/bin/zsh -l" };
		host.read.mockResolvedValueOnce({
			table: TABLE,
			endable: new Map([[next.pid, next]]),
		});
		await call(TASK_MANAGER_CALLS.snapshot.channel);
		host.processAt.mockResolvedValueOnce(next);
		await expect(end(ANALYZER)).rejects.toThrow(
			"not the one that was confirmed",
		);
		expect(host.signal).not.toHaveBeenCalled();
	});

	it("leaves alone a pid whose process could not be read, saying why", async () => {
		await call(TASK_MANAGER_CALLS.snapshot.channel);
		host.processAt.mockRejectedValueOnce(
			new Refusal("process 122 was left alone: ps ended with 2", "読めません"),
		);
		await expect(end(ANALYZER)).rejects.toThrow("ps ended with 2");
		expect(host.signal).not.toHaveBeenCalled();
	});

	it("does nothing for a process that has ended by itself", async () => {
		await call(TASK_MANAGER_CALLS.snapshot.channel);
		host.processAt.mockResolvedValueOnce(undefined);
		await expect(end(ANALYZER)).resolves.toBe(undefined);
		expect(host.signal).not.toHaveBeenCalled();
	});

	it("copies the table as text", async () => {
		await call(TASK_MANAGER_CALLS.snapshot.channel);
		await call(TASK_MANAGER_CALLS.copy.channel);
		const [text] = writeText.mock.calls[0] as [string];
		expect(text).toContain("DevHub Task Manager");
		expect(text).toContain("rust-analyzer [122]");
	});
});
