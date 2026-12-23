/**
 * One Task Manager reading, taken from the running app.
 *
 * The join is `buildTaskTree`'s (`diagnostics/taskTree.ts`), a pure function;
 * this is only where each of its inputs is read, once per refresh:
 *
 * - two `ps` runs for every process's parent, resident set, CPU, executable,
 *   start and command line (`processTable.ts`);
 * - each process's footprint and what of it is in RAM: on macOS one
 *   `devhub-footprint` (`main/native/footprint.c`: `ri_phys_footprint` and
 *   `ri_resident_size`), on Linux each DevHub process's `/proc/<pid>/status`
 *   (`VmRSS + VmSwap`, `VmRSS`); `ps`'s resident set for both where neither
 *   can be read;
 * - `app.getAppMetrics()` for which processes are Electron's own, named by
 *   the `serviceName` each utility process was started with;
 * - one look at the PTY server for its pid, its clients' and every PTY's
 *   (`PtyServer.processes`);
 * - the system's memory (`systemMemory.ts`).
 *
 * Every process those commands are while they run is left out
 * (`TaskTreeInput.ignore`): a reading is not DevHub's cost. They are
 * the process host's children, or main's where that was given up on, and are
 * known by what they were asked (`runBy`).
 *
 * Only this Mac's processes: what a Workspace on an ssh host runs there is
 * not shown.
 */

import { FailureOnce } from "./failureOnce.js";
import { access, readFile } from "node:fs/promises";
import { failureText } from "../../model/failure.js";
import { electron } from "../electron.js";
import type { RunningProcess } from "../../ipc/taskManager.js";
import {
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
} from "../diagnostics/taskTree.js";
import { SERVER_LOOK_RECORD, type PtyProcesses } from "../pty/ptyServer.js";
import { programOutput, runToEnd } from "../terminal/programRun.js";
import { nativeHelperPath } from "./appRoot.js";
import { childEnvironmentMade } from "./loginEnvironment.js";

const FOOTPRINT_HELPER = nativeHelperPath("devhub-footprint");

/** How long one command of a reading may take. */
const READING_TIMEOUT_MS = 10_000;

type Output = (file: string, args: readonly string[]) => Promise<string>;

const output: Output = async (file, args) =>
	programOutput({
		file,
		args,
		env: psEnvironment(await childEnvironmentMade()),
		timeoutMs: READING_TIMEOUT_MS,
	});

/** A reading is taken every two seconds: its failures are not said as often. */
const failures = new FailureOnce();

/** The footprints on macOS; nothing elsewhere, or when the helper fails. */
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
 * Linux: each DevHub process's `/proc/<pid>/status` (`VmRSS`, `VmSwap`) —
 * only those under main and the tmux server, a few dozen small reads.
 */
async function readProcStatuses(
	processes: readonly ProcessRow[],
	roots: readonly number[],
): Promise<Map<number, ProcessMemory>> {
	const childrenOf = new Map<number, number[]>();
	for (const row of processes) {
		if (row.ppid === row.pid) continue;
		childrenOf.set(row.ppid, [...(childrenOf.get(row.ppid) ?? []), row.pid]);
	}
	const pids = new Set<number>();
	const walk = (pid: number) => {
		if (pids.has(pid)) return;
		pids.add(pid);
		for (const child of childrenOf.get(pid) ?? []) walk(child);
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
	/** The model's Workspaces, in the Sidebar's order. */
	workspaces(): readonly WorkspaceView[];
	/** DevHub's own pages, by renderer pid. */
	pages(): readonly { readonly pid: number; readonly name: string }[];
	/** This Mac's PTY server, or nothing to say when it is not up. */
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
	/** The commands of this reading, as `ps` prints them. */
	const asked: string[] = [SERVER_LOOK_RECORD];
	const ask: Output = (file, args) => {
		asked.push([file, ...args].join(" "));
		return output(file, args);
	};
	const [stat, running, footprints, system, pty] = await Promise.all([
		ask("/bin/ps", PS_STAT_ARGUMENTS),
		ask("/bin/ps", PS_RUNNING_ARGUMENTS),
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
				// Every PTY is then shown under nobody, so the reason is said.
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

/** The process a pid is now, or nothing when it is none's (`processRead`). */
export async function processAt(
	pid: number,
): Promise<RunningProcess | undefined> {
	const { code, signal, stdout, stderr } = await runToEnd({
		file: "/bin/ps",
		args: runningArguments(pid),
		env: psEnvironment(await childEnvironmentMade()),
		timeoutMs: READING_TIMEOUT_MS,
	});
	return processRead(pid, {
		code,
		signal,
		stdout: stdout.toString("utf8"),
		stderr: stderr.toString("utf8"),
	});
}
