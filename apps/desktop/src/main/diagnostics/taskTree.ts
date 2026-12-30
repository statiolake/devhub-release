/**
 * Every process DevHub has, attributed to the thing a person thinks in
 * (`docs/task-manager.md`, "What is attributed to what"): `ps` knows each
 * process's parent and memory, Electron which are its own and what each is for,
 * the PTY server which PTY is whose.
 */

import { TASK_MANAGER } from "../../model/windowTitles.js";
import {
	isTerminalOf,
	type PtyInfo,
	type PtyProcesses,
	agentOfPty,
} from "../pty/ptyServer.js";
import { HELPERS } from "../process/helpers.js";
import type { WorkspaceWire, AgentWire } from "../../ipc/appShell.js";
import {
	type MemoryMetricWire,
	type RunningProcess,
	type TaskActionWire,
	type TaskRowKind,
	type TaskRowWire,
	type TaskSnapshotWire,
	detailBeside,
} from "../../ipc/taskManager.js";
import { formatBytes } from "../../model/amounts.js";
import { HOST_NAME, STREAM_NAME } from "../agent/conversation/hostScript.js";
import {
	childrenByParent,
	processName,
	type ProcessMemory,
	type ProcessRow,
} from "./processTable.js";

export interface ElectronProcess {
	readonly pid: number;
	/** `Browser`, `GPU`, `Utility`, `Tab`, … */
	readonly type: string;
	/** A utility's service name. */
	readonly name?: string;
}

export interface AgentView extends Pick<AgentWire, "id" | "name"> {
	readonly detail: string;
}

export interface WorkspaceView
	extends Pick<WorkspaceWire, "id" | "label">,
		Partial<Pick<WorkspaceWire, "displayRoot">> {
	readonly agents: readonly AgentView[];
}

/** By its renderer. */
export interface DevHubPage {
	readonly pid: number;
	readonly name: string;
}

/** `memoryMetric` is where `memory` came from; `rss` when it is absent. */
export interface TaskTreeInput
	extends Pick<TaskSnapshotWire, "takenAt">,
		Partial<Pick<TaskSnapshotWire, "memoryMetric">> {
	readonly processes: readonly ProcessRow[];
	readonly electron: readonly ElectronProcess[];
	readonly pages: readonly DevHubPage[];
	/** In the Sidebar's order. */
	readonly workspaces: readonly WorkspaceView[];
	/** This Mac's PTY server (`PtyServer.processes`). */
	readonly pty: PtyProcesses;
	/**
	 * Where they were read; both are the resident set `ps` reports for a pid it
	 * lacks.
	 */
	readonly memory?: ReadonlyMap<number, ProcessMemory>;
	/** What this reading started itself, which is not DevHub's cost. */
	readonly ignore?: ReadonlySet<number>;
}

export type TaskTree = Omit<TaskSnapshotWire, "system">;

export interface TaskReading<T = TaskSnapshotWire> {
	readonly table: T;
	/** The processes 終了 is offered on, by pid. */
	readonly endable: ReadonlyMap<number, RunningProcess>;
}

function totalsOf(rows: readonly TaskRowWire[]): TaskSnapshotWire["total"] {
	return rows.reduce<TaskSnapshotWire["total"]>(
		(sum, row) => ({
			memoryBytes: sum.memoryBytes + row.memoryBytes,
			residentBytes: sum.residentBytes + row.residentBytes,
			cpuPercent: sum.cpuPercent + row.cpuPercent,
			processCount: sum.processCount + row.processCount,
		}),
		{ memoryBytes: 0, residentBytes: 0, cpuPercent: 0, processCount: 0 },
	);
}

function group(
	id: string,
	kind: TaskRowKind,
	label: string,
	children: readonly TaskRowWire[],
	extra: Partial<TaskRowWire> = {},
): TaskRowWire {
	return {
		id,
		kind,
		label,
		actions: [],
		...extra,
		...totalsOf(children),
		children,
	};
}

/** DevHub's own utility by its label, Electron's by its name. */
export function utilityLabel(name: string): string {
	return (
		Object.values(HELPERS).find(({ serviceName }) => serviceName === name)
			?.label ?? name
	);
}

function electronLabel(
	process: ElectronProcess,
	pages: ReadonlyMap<number, string>,
): string {
	switch (process.type) {
		case "Browser":
			return "メイン";
		case "GPU":
			return "GPU";
		case "Tab":
			return pages.get(process.pid) ?? "レンダラー";
		default:
			return process.name === undefined
				? process.type
				: utilityLabel(process.name);
	}
}

export function buildTaskTree(input: TaskTreeInput): TaskReading<TaskTree> {
	const processes = input.processes.filter(
		(row) => !row.exited && !(input.ignore?.has(row.pid) ?? false),
	);
	const byPid = new Map(processes.map((row) => [row.pid, row]));
	const childrenOf = childrenByParent(processes);
	const pages = new Map(input.pages.map((page) => [page.pid, page.name]));
	const electron = new Map(input.electron.map((one) => [one.pid, one]));
	const { pty } = input;
	const server = pty.server === undefined ? [] : [pty.server];

	/** DevHub's own core, which no row may offer to end. */
	const core = new Set<number>([...electron.keys(), ...pty.clients, ...server]);
	const anchors = new Set<number>([
		...core,
		...pty.ptys.flatMap((one) => one.pid ?? []),
	]);

	const memoryOf = (row: ProcessRow): ProcessMemory =>
		input.memory?.get(row.pid) ?? {
			footprintBytes: row.rssKb * 1024,
			residentBytes: row.rssKb * 1024,
		};
	const claimed = new Set<number>();
	const endable = new Map<number, RunningProcess>();
	const processRow = (
		pid: number,
		options: Partial<Pick<TaskRowWire, "label" | "detail">> & {
			descendants: boolean;
		},
	): TaskRowWire | undefined => {
		const row = byPid.get(pid);
		if (!row || claimed.has(pid)) return undefined;
		claimed.add(pid);
		const children = options.descendants
			? (childrenOf.get(pid) ?? [])
					.filter((child) => !anchors.has(child.pid))
					.flatMap((child) => {
						const node = processRow(child.pid, { descendants: true });
						return node ? [node] : [];
					})
			: [];
		const below = totalsOf(children);
		const process: RunningProcess = {
			pid,
			...(row.started === undefined ? {} : { started: row.started }),
			args: row.args,
		};
		if (!core.has(pid)) endable.set(pid, process);
		const actions: TaskActionWire[] = endable.has(pid) ? ["kill"] : [];
		return {
			id: `pid:${String(pid)}`,
			kind: "process",
			label: options.label ?? processName(row),
			...(options.detail === undefined ? {} : { detail: options.detail }),
			process,
			memoryBytes: memoryOf(row).footprintBytes + below.memoryBytes,
			residentBytes: memoryOf(row).residentBytes + below.residentBytes,
			cpuPercent: row.cpuPercent + below.cpuPercent,
			processCount: 1 + below.processCount,
			actions,
			children,
		};
	};
	const rowsOf = (
		pids: Iterable<number>,
		options: Partial<Pick<TaskRowWire, "label" | "detail">> = {},
	): TaskRowWire[] =>
		[...pids].flatMap((pid) => {
			const node = processRow(pid, { ...options, descendants: true });
			return node ? [node] : [];
		});

	const ptyRows = (ptys: readonly PtyInfo[]): TaskRowWire[] =>
		ptys.flatMap((one) =>
			one.pid === undefined
				? []
				: rowsOf([one.pid], {
						detail: one.id,
					}),
		);

	// A GUI Agent's journal is followed by a shell main starts
	// (`hostLink.ts`: `sh -c … devhub-agent-stream <dir> <offset>`, with its
	// `tail -f`, its watchdog's `cat` and its `sleep 1`). It is that Agent's:
	// the one whose host (`devhub-agent-host <dir> …`) runs in its pane.
	// `ps` prints the script's newlines as `\n` or `?`, so the name is found
	// by what follows it: the directory (the script's own messages say
	// `devhub-agent-stream: …`).
	const streamDirectory = new RegExp(`${STREAM_NAME} ([^:].*) \\d+$`, "u");
	const streams = processes.filter(
		(row) => electron.has(row.ppid) && streamDirectory.test(row.args),
	);
	const pidsUnder = (rows: readonly TaskRowWire[]): number[] =>
		rows.flatMap((row) => [
			...(row.process === undefined ? [] : [row.process.pid]),
			...pidsUnder(row.children),
		]);
	const journalStreamRows = (agentRows: readonly TaskRowWire[]) => {
		const hosts = pidsUnder(agentRows).flatMap((pid) => {
			const args = byPid.get(pid)?.args ?? "";
			return args.includes(`${HOST_NAME} `) ? [args] : [];
		});
		return streams
			.filter((stream) => {
				const dir = streamDirectory.exec(stream.args)?.[1];
				return (
					dir !== undefined &&
					hosts.some((host) => host.includes(`${HOST_NAME} ${dir} `))
				);
			})
			.flatMap((stream) =>
				rowsOf([stream.pid], { label: "ジャーナルストリーム" }),
			);
	};

	const workspaceRows = input.workspaces.map((workspace) => {
		const children: TaskRowWire[] = [];
		const terminal = ptyRows(
			pty.ptys.filter((one) => isTerminalOf(one, workspace.id)),
		);
		if (terminal.length > 0) {
			children.push(
				group(`terminal:${workspace.id}`, "group", "ターミナル", terminal),
			);
		}
		for (const agent of workspace.agents) {
			const agentChildren = ptyRows(
				pty.ptys.filter((one) => agentOfPty(one) === agent.id),
			);
			agentChildren.push(...journalStreamRows(agentChildren));

			children.push(
				group(`agent:${agent.id}`, "agent", agent.name, agentChildren, {
					detail: agent.detail,
					agentId: agent.id,
					workspaceId: workspace.id,
					actions: ["stop", "reveal"],
				}),
			);
		}
		return group(
			`workspace:${workspace.id}`,
			"workspace",
			workspace.label,
			children,
			{
				...(workspace.displayRoot === undefined
					? {}
					: { detail: workspace.displayRoot }),
				workspaceId: workspace.id,
				actions: ["reveal"],
			},
		);
	});

	// A PTY nobody above has is one whose Workspace or Agent has gone.
	const serverChildren = [
		...rowsOf(server, { label: "PTY サーバー（tmux）" }),
		...ptyRows(pty.ptys),
		...rowsOf(pty.clients, { label: "PTY サーバーのクライアント" }),
	];

	const devhubChildren: TaskRowWire[] = [];
	const unattributedRenderers: TaskRowWire[] = [];
	for (const process of input.electron) {
		const named = process.type !== "Tab" || pages.has(process.pid);
		const node = processRow(process.pid, {
			label: electronLabel(process, pages),
			descendants: false,
		});
		if (node) (named ? devhubChildren : unattributedRenderers).push(node);
	}
	// A journal stream no Agent here owns: a far Agent's (`ssh`, `docker`),
	// or one whose Agent is going. Still DevHub's own work.
	devhubChildren.push(
		...streams.flatMap((stream) =>
			rowsOf([stream.pid], { label: "エージェントのジャーナルストリーム" }),
		),
	);

	const other: TaskRowWire[] = [...unattributedRenderers];
	for (const process of input.electron) {
		const parent = electronLabel(process, pages);
		for (const child of childrenOf.get(process.pid) ?? []) {
			if (anchors.has(child.pid)) continue;
			const node = processRow(child.pid, { descendants: true });
			if (node) other.push({ ...node, detail: `from ${parent}` });
		}
	}

	const rows = [
		...workspaceRows,
		group("devhub", "devhub", "DevHub", devhubChildren),
		...(serverChildren.length > 0
			? [group("pty-server", "pty-server", "PTY サーバー", serverChildren)]
			: []),
		...(other.length > 0 ? [group("other", "other", "その他", other)] : []),
	];
	return {
		table: {
			takenAt: input.takenAt,
			memoryMetric:
				input.memory === undefined ? "rss" : (input.memoryMetric ?? "rss"),
			total: totalsOf(rows),
			rows,
		},
		endable,
	};
}

const MEMORY_SOURCE: Readonly<Record<MemoryMetricWire, string>> = {
	footprint:
		"footprint is phys_footprint (compressed and swapped included); in RAM is the resident set, at most the footprint",
	"rss-swap": "footprint is VmRSS + VmSwap; in RAM is VmRSS",
	rss: "both are ps's resident set (no footprint could be read)",
};

/** The table as text, for pasting into an issue or a conversation. */
export function taskSnapshotText(snapshot: TaskSnapshotWire): string {
	const { system, total } = snapshot;
	const parts = system.breakdown;
	const lines = [
		`DevHub ${TASK_MANAGER} — ${new Date(snapshot.takenAt).toISOString()}`,
		`System memory: ${formatBytes(system.usedBytes)} used of ${formatBytes(system.totalBytes)} · pressure ${system.pressure} (${system.pressureSource}) · swap ${formatBytes(system.swapUsedBytes)} used of ${formatBytes(system.swapTotalBytes)}`,
		`  app ${formatBytes(parts.appBytes)} · wired ${formatBytes(parts.wiredBytes)} · compressed ${formatBytes(parts.compressedBytes)} (storing ${formatBytes(parts.compressorStoredBytes)}) · cached files ${formatBytes(parts.cachedBytes)} · free ${formatBytes(parts.freeBytes)}`,
		`DevHub: ${formatBytes(total.memoryBytes)} footprint, ${formatBytes(total.residentBytes)} in RAM · ${total.cpuPercent.toFixed(1)}% CPU · ${String(total.processCount)} processes`,
		`Memory: ${MEMORY_SOURCE[snapshot.memoryMetric]}`,
		"",
		`${"Footprint".padStart(10)} ${"In RAM".padStart(10)} ${"CPU".padStart(7)} ${"Procs".padStart(5)}  Name`,
	];
	const walk = (rows: readonly TaskRowWire[], depth: number): void => {
		for (const row of [...rows].sort((a, b) => b.memoryBytes - a.memoryBytes)) {
			const name = [
				row.label,
				row.process === undefined ? undefined : `[${String(row.process.pid)}]`,
				detailBeside(row),
			]
				.filter((part) => part !== undefined && part !== "")
				.join(" ");
			lines.push(
				`${formatBytes(row.memoryBytes).padStart(10)} ${formatBytes(row.residentBytes).padStart(10)} ${`${row.cpuPercent.toFixed(1)}%`.padStart(7)} ${String(row.processCount).padStart(5)}  ${"  ".repeat(depth)}${name}`,
			);
			walk(row.children, depth + 1);
		}
	};
	walk(snapshot.rows, 0);
	return `${lines.join("\n")}\n`;
}
