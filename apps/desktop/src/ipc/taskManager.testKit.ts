/** A whole one of what `ipc/taskManager.ts` declares, for the tests that make them. */

import type { TaskRowWire } from "./taskManager.js";
import type { TaskSnapshotWire } from "./taskManager.js";
import type { SystemMemoryWire } from "./taskManager.js";

/** A whole `SystemMemoryWire`: a test names what its case is about. */
export const aSystemMemoryWire = (
	over: Pick<SystemMemoryWire, "breakdown"> & Partial<SystemMemoryWire>,
): SystemMemoryWire => ({
	totalBytes: 16 * 1024 ** 3,
	usedBytes: 8 * 1024 ** 3,
	swapUsedBytes: 0,
	swapTotalBytes: 0,
	pressure: "warning",
	pressureSource: "kern.memorystatus_vm_pressure_level",
	...over,
});

/** A whole `TaskSnapshotWire`: a test names what its case is about. */
export const aTaskSnapshotWire = (
	over: Pick<TaskSnapshotWire, "total" | "system"> & Partial<TaskSnapshotWire>,
): TaskSnapshotWire => ({
	takenAt: 0,
	memoryMetric: "rss",
	rows: [],
	...over,
});

/** A whole `TaskRowWire`: a test names what its case is about. */
export const aTaskRowWire = (over: Partial<TaskRowWire> = {}): TaskRowWire => ({
	id: "pid:122",
	kind: "process",
	label: "widget",
	actions: [],
	children: [],
	memoryBytes: 300 * 1024 ** 2,
	residentBytes: 300 * 1024 ** 2,
	cpuPercent: 2,
	processCount: 1,
	...over,
});
