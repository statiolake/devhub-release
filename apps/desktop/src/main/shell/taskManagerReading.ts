/**
 * One Task Manager reading, taken from the running app
 * (`docs/task-manager.md`): where each input of `buildTaskTree` is read, once
 * per refresh.
 *
 * Every process those commands are while they run is left out: they are the
 * process host's children, or main's where that was given up on, and are known
 * by what they were asked (`runBy`).
 */

import { ranAsText } from "../runtime/runtime.js";
import { FailureOnce } from "./failureOnce.js";
import { access, readFile } from "node:fs/promises";
import { failureText } from "../../model/failure.js";
import { electron } from "../electron.js";
import type { RunningProcess } from "../../ipc/taskManager.js";
import {
	PS,
	childrenByParent,
	parseFootprints,
	parseProcessTables,
	parseProcStatus,
	type ProcessMemory,
	type ProcessRow,
	PS_RUNNING_ARGUMENTS,
	PS_STAT_ARGUMENTS,
	processRead,
	psEnvironment,
	runBy,
	runningArguments,
} from "../diagnostics/processTable.js";
import { readSystemMemory } from "../diagnostics/systemMemory.js";
import {
	buildTaskTree,
	type ElectronProcess,
	type TaskReading,
	type WorkspaceView,
	type DevHubPage,
} from "../diagnostics/taskTree.js";
import { SERVER_LOOK_RECORD, type PtyProcesses } from "../pty/ptyServer.js";
import { programOutput, runToEnd } from "../terminal/programRun.js";
import { nativeHelperPath } from "./appRoot.js";
import { childEnvironmentMade } from "./loginEnvironment.js";

const FOOTPRINT_HELPER = nativeHelperPath("footprint");

const READING_TIMEOUT_MS = 10_000;

type Output = (file: string, args: readonly string[]) => Promise<string>;

const output: Output = async (file, args) =>
	programOutput({
		file,
		args,
		env: psEnvironment(await childEnvironmentMade()),
		timeoutMs: READING_TIMEOUT_MS,
	});

const failures = new FailureOnce();

/** Only on macOS; nothing when the helper fails. */
async function readFootprints(
	run: Output,
): Promise<Map<number, ProcessMemory> | undefined> {
	if (process.platform !== "darwin") return undefined;
	try {
		await access(FOOTPRINT_HELPER);
		const read = parseFootprints(await run(FOOTPRINT_HELPER, []));
		failures.succeeded("footprints");
		return read;
	} catch (error: unknown) {
		const reason = failureText(error);
		if (failures.failed("footprints", reason)) {
			console.warn(
				`[devhub] task manager: no footprints, showing the resident set: ${reason}`,
			);
		}
		return undefined;
	}
}

/**
 * Linux: only the processes under main and the tmux server, a few dozen small
 * reads.
 */
async function readProcStatuses(
	processes: readonly ProcessRow[],
	roots: readonly number[],
): Promise<Map<number, ProcessMemory>> {
	const childrenOf = childrenByParent(processes);
	const pids = new Set<number>();
	const walk = (pid: number) => {
		if (pids.has(pid)) return;
		pids.add(pid);
		for (const child of childrenOf.get(pid) ?? []) walk(child.pid);
	};
	for (const root of roots) walk(root);
	const memory = new Map<number, ProcessMemory>();
	await Promise.all(
		[...pids].map(async (pid) => {
			const text = await readFile(`/proc/${String(pid)}/status`, "utf8").catch(
				() => undefined,
			);
			const one = text === undefined ? undefined : parseProcStatus(text);
			if (one) memory.set(pid, one);
		}),
	);
	return memory;
}

export interface TaskReadingSources {
	workspaces(): readonly WorkspaceView[];
	pages(): readonly DevHubPage[];
	pty(): Promise<PtyProcesses>;
}

const NO_PTY_SERVER: PtyProcesses = {
	server: undefined,
	clients: [],
	ptys: [],
};

export async function takeTaskReading(
	sources: TaskReadingSources,
): Promise<TaskReading> {
	const asked: string[] = [SERVER_LOOK_RECORD];
	const ask: Output = (file, args) => {
		asked.push([file, ...args].join(" "));
		return output(file, args);
	};
	const [stat, running, footprints, system, pty] = await Promise.all([
		ask(PS, PS_STAT_ARGUMENTS),
		ask(PS, PS_RUNNING_ARGUMENTS),
		readFootprints(ask),
		readSystemMemory({
			platform: process.platform,
			run: ask,
			read: (path) => readFile(path, "utf8").catch(() => undefined),
		}),
		sources.pty().then(
			(read) => {
				failures.succeeded("ptys");
				return read;
			},
			(error: unknown) => {
				// Every PTY is then shown under nobody.
				const reason = failureText(error);
				if (failures.failed("ptys", reason)) {
					console.warn(
						`[devhub] task manager: the PTY server could not be read: ${reason}`,
					);
				}
				return NO_PTY_SERVER;
			},
		),
	]);
	const electronProcesses: ElectronProcess[] = electron.app
		.getAppMetrics()
		.map((metric) => ({
			pid: metric.pid,
			type: metric.type,
			name: metric.name ?? metric.serviceName,
		}));
	const processes = parseProcessTables(stat, running);
	const memory =
		footprints ??
		(process.platform === "linux"
			? await readProcStatuses(processes, [
					process.pid,
					...(pty.server === undefined ? [] : [pty.server]),
				])
			: undefined);
	const { table, endable } = buildTaskTree({
		takenAt: Date.now(),
		processes,
		...(memory === undefined
			? {}
			: {
					memory,
					memoryMetric:
						footprints === undefined
							? ("rss-swap" as const)
							: ("footprint" as const),
				}),
		ignore: runBy(
			processes,
			new Set([process.pid, ...electronProcesses.map((one) => one.pid)]),
			asked,
		),
		electron: electronProcesses,
		pages: sources.pages(),
		workspaces: sources.workspaces(),
		pty,
	});
	return { table: { ...table, system }, endable };
}

export async function processAt(
	pid: number,
): Promise<RunningProcess | undefined> {
	const ran = await runToEnd({
		file: PS,
		args: runningArguments(pid),
		env: psEnvironment(await childEnvironmentMade()),
		timeoutMs: READING_TIMEOUT_MS,
	});
	return processRead(pid, ranAsText(ran));
}
