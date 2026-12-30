import type { TaskRowWire } from "./taskManager.js";
import type { TaskSnapshotWire } from "./taskManager.js";
import type { SystemMemoryWire } from "./taskManager.js";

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

export const aTaskSnapshotWire = (
	over: Pick<TaskSnapshotWire, "total" | "system"> & Partial<TaskSnapshotWire>,
): TaskSnapshotWire => ({
	takenAt: 0,
	memoryMetric: "rss",
	rows: [],
	...over,
});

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
