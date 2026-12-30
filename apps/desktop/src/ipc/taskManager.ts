/**
 * The Task Manager window's contract with the main process
 * (`docs/task-manager.md`).
 *
 * The page asks for a snapshot while it is visible, and draws it; everything it
 * can do to what it shows is one request here, carried out by main through the
 * same path the rest of DevHub uses (Stop is an Agent's stop).
 */

import type { AgentId, WorkspaceId } from "../model/ids.js";
import { type Bridge, call, family, nothing } from "./calls.js";
import {
	agent,
	kinds,
	optional,
	record,
	type Taken,
	takes,
	text,
	whole,
	workspace,
} from "./takes.js";

/** `unknown` where the OS cannot say. */
export type MemoryPressureWire = "normal" | "warning" | "critical" | "unknown";

export type TaskRowKind =
	| "workspace"
	| "agent"
	| "group"
	| "process"
	| "devhub"
	| "pty-server"
	| "other";

/** Main decides; the page only draws what it is given. */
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

export interface ResourceUseWire {
	/** Their footprint (`main/diagnostics/taskTree.ts`). */
	readonly memoryBytes: number;
	/** What of `memoryBytes` is in RAM now. */
	readonly residentBytes: number;
	readonly cpuPercent: number;
	readonly processCount: number;
}

export interface TaskRowWire extends ResourceUseWire {
	/** Stable across refreshes, so a collapsed row stays collapsed. */
	readonly id: string;
	readonly kind: TaskRowKind;
	readonly label: string;
	/** Said more exactly: a folder, a session. */
	readonly detail?: string;
	readonly process?: RunningProcess;
	readonly actions: readonly TaskActionWire[];
	readonly workspaceId?: WorkspaceId;
	readonly agentId?: AgentId;
	readonly children: readonly TaskRowWire[];
}

/** A process's is told where it is explained, not here. */
export function detailBeside(row: TaskRowWire): string | undefined {
	return row.kind === "process" ? undefined : row.detail;
}

/**
 * Where the machine's memory is (`docs/task-manager.md`): the five parts add up
 * to the total.
 */
export interface MemoryBreakdownWire {
	readonly appBytes: number;
	readonly wiredBytes: number;
	readonly compressedBytes: number;
	/** What the compressor holds, uncompressed: what `compressedBytes` stores. */
	readonly compressorStoredBytes: number;
	readonly cachedBytes: number;
	readonly freeBytes: number;
}

export interface SystemMemoryWire {
	readonly totalBytes: number;
	/** "Used" (`main/diagnostics/systemMemory.ts`). */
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
 * VmSwap` with `VmRSS`; or `ps`'s where neither could be read.
 */
export type MemoryMetricWire = "footprint" | "rss-swap" | "rss";

export interface TaskSnapshotWire {
	readonly takenAt: number;
	readonly memoryMetric: MemoryMetricWire;
	readonly system: SystemMemoryWire;
	/** Every row added up: what DevHub costs this machine. */
	readonly total: ResourceUseWire;
	readonly rows: readonly TaskRowWire[];
}

const taskReveal = kinds("kind", {
	workspace: { workspaceId: workspace },
	agent: { agentId: agent },
});
export type TaskReveal = Taken<typeof taskReveal>;

export const TASK_MANAGER_CALLS = family("taskManager", {
	snapshot: call<() => TaskSnapshotWire>({ heard: nothing }),
	stopAgent: call<(agentId: AgentId) => void>({
		heard: takes(["agentId", agent]),
	}),
	reveal: call<(target: TaskReveal) => void>({
		heard: takes(["target", taskReveal]),
	}),
	/** Confirmed by the person in the window's own dialog. */
	kill: call<(process: RunningProcess) => void>({
		heard: takes(["process", runningProcess]),
	}),
	/** The table as text, on the clipboard. */
	copy: call<() => void>({ heard: nothing }),
	close: call<() => void>({ heard: nothing }),
});

export type TaskManagerApi = Bridge<typeof TASK_MANAGER_CALLS>;
