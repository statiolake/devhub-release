/**
 * The Task Manager window's contract with the main process.
 *
 * The page asks for a snapshot while it is visible, about every two seconds,
 * and draws it; everything it can do to what it shows is one request here,
 * carried out by main through the same path the rest of DevHub uses (Stop is
 * an Agent's stop). See
 * `docs/task-manager.md`.
 */

import type { AgentId } from "../model/ids.js";
import { type Bridge, call, family, nothing } from "./calls.js";
import {
	agent,
	type PageGiven,
	kinds,
	optional,
	record,
	type Taken,
	takes,
	text,
	whole,
	workspace,
} from "./takes.js";

/** How hard the OS says memory is pressed; `unknown` where it cannot say. */
export type MemoryPressureWire = "normal" | "warning" | "critical" | "unknown";

export type TaskRowKind =
	| "workspace"
	| "agent"
	| "group"
	| "process"
	| "devhub"
	| "pty-server"
	| "other";

/** What a row offers. Main decides; the page only draws what it is given. */
export type TaskActionWire = "stop" | "reveal" | "kill";

const runningProcess = record({
	pid: whole,
	/** When it started, as `ps` says it; absent where `ps` did not. */
	started: optional(text),
	/** The whole command line. */
	args: text,
});

/**
 * One process, not only its pid: once a process has ended, its pid is the
 * next one's to have. Two readings are of one process only when all of this
 * is the same (`sameProcess`).
 */
export type RunningProcess = Taken<typeof runningProcess>;

export function sameProcess(a: RunningProcess, b: RunningProcess): boolean {
	return a.pid === b.pid && a.started === b.started && a.args === b.args;
}

export interface TaskRowWire {
	/** Stable across refreshes, so a collapsed row stays collapsed. */
	readonly id: string;
	readonly kind: TaskRowKind;
	readonly label: string;
	/** What the row is, said more exactly: a folder, a session. */
	readonly detail?: string;
	/** A process row's own process. */
	readonly process?: RunningProcess;
	/**
	 * The footprint of the row and everything under it: what it costs
	 * wherever its pages are, compressed and swapped out included.
	 */
	readonly memoryBytes: number;
	/** What of `memoryBytes` is in RAM now. */
	readonly residentBytes: number;
	readonly cpuPercent: number;
	readonly processCount: number;
	readonly actions: readonly TaskActionWire[];
	readonly workspaceId?: string;
	readonly agentId?: string;
	readonly children: readonly TaskRowWire[];
}

/**
 * Where the machine's memory is, the way Activity Monitor breaks it down.
 * The five parts add up to the total. See `docs/task-manager.md`.
 */
export interface MemoryBreakdownWire {
	/** Processes' own (anonymous) memory, purgeable excluded. */
	readonly appBytes: number;
	/** Wired down: the kernel's, never compressed or paged. */
	readonly wiredBytes: number;
	/** RAM the compressor occupies. */
	readonly compressedBytes: number;
	/** What the compressor holds, uncompressed: what `compressedBytes` stores. */
	readonly compressorStoredBytes: number;
	/** File-backed and purgeable: given back as soon as something needs it. */
	readonly cachedBytes: number;
	/** Not used for anything. */
	readonly freeBytes: number;
}

export interface SystemMemoryWire {
	readonly totalBytes: number;
	/** App, wired and compressed: Activity Monitor's "Memory Used". */
	readonly usedBytes: number;
	readonly breakdown: MemoryBreakdownWire;
	readonly swapUsedBytes: number;
	readonly swapTotalBytes: number;
	readonly pressure: MemoryPressureWire;
	readonly pressureSource: string;
}

/**
 * Where a row's two memory figures come from: macOS's physical footprint
 * (`devhub-footprint`) with the resident set as in RAM; Linux's `VmRSS +
 * VmSwap` with `VmRSS`; or, where neither could be read, `ps`'s resident set
 * for both.
 */
export type MemoryMetricWire = "footprint" | "rss-swap" | "rss";

export interface TaskSnapshotWire {
	readonly takenAt: number;
	readonly memoryMetric: MemoryMetricWire;
	readonly system: SystemMemoryWire;
	/** Every row added up: what DevHub costs this machine. */
	readonly total: {
		readonly memoryBytes: number;
		readonly residentBytes: number;
		readonly cpuPercent: number;
		readonly processCount: number;
	};
	readonly rows: readonly TaskRowWire[];
}

/** What Reveal goes to. */
const taskReveal = kinds("kind", {
	workspace: { workspaceId: workspace },
	agent: { agentId: agent },
});
export type TaskReveal = Taken<typeof taskReveal>;

/** What the Task Manager window asks of main: a snapshot, and what a row offers. */
export const TASK_MANAGER_CALLS = family("taskManager", {
	snapshot: call<() => TaskSnapshotWire>({ heard: nothing }),
	stopAgent: call<(agentId: string) => void, [AgentId]>({
		heard: takes(["agentId", agent]),
	}),
	reveal: call<(target: PageGiven<TaskReveal>) => void, [TaskReveal]>({
		heard: takes(["target", taskReveal]),
	}),
	/** End the process the person confirmed in the window's own dialog. */
	kill: call<(process: RunningProcess) => void>({
		heard: takes(["process", runningProcess]),
	}),
	/** The table as text, on the clipboard. */
	copy: call<() => void>({ heard: nothing }),
	close: call<() => void>({ heard: nothing }),
});

/** `window.devhubTaskManager`, as the preload builds it. */
export type TaskManagerApi = Bridge<typeof TASK_MANAGER_CALLS>;
