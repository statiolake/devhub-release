/**
 * One reading of what DevHub is costing, as JSON. Electron knows the CPU and
 * memory of every process but calls a renderer nothing more than "renderer";
 * DevHub knows which page each renderer is and whether the person is looking at
 * it. Whether the page nobody sees is still burning a core takes both.
 */

import type { MachineId } from "../../model/machineId.js";
import type { CountersReading } from "./counters.js";
import type { TitleBarMode } from "../../model/configTables/appearance.js";
import type { RuntimeReading } from "../runtime/runtime.js";
import type { NoticesReading } from "./notices.js";
import type { WorkspaceRepositoryRound, ReconcileRounds } from "./rounds.js";
import type { ClientInfo } from "../terminal/ports.js";
import type { ElectronProcess } from "./taskTree.js";

/**
 * One of DevHub's own pages: the window is a tree of child views, one per
 * region.
 */
export interface ViewIdentity {
	readonly pid: number;
	/** The `webContents` id. */
	readonly id: number;
	/** `chrome:<name>` for one of DevHub's pages. */
	readonly surfaceKey: string;
	/**
	 * Whether it is in the window's child list. For `toasts` and `picker` that
	 * follows what they have to draw: a layer that is present with nothing on it
	 * is a rectangle taking clicks for no reason.
	 */
	readonly onScreen: boolean;
}

export interface ProcessMetricInput extends ElectronProcess {
	readonly cpu: { readonly percentCPUUsage: number };
	readonly memory: { readonly workingSetSize: number };
}

export interface ProcessReading extends Pick<ElectronProcess, "pid" | "type"> {
	readonly name: string | undefined;
	readonly cpuPercent: number;
	readonly memoryKb: number;
	/**
	 * The page it draws. Of several pages in one process, the one on screen: it
	 * is the one whose cost anybody is asking about.
	 */
	readonly view: ViewIdentity | undefined;
}

export interface CpuTime {
	readonly userMs: number;
	readonly systemMs: number;
}

export interface MetricsReport {
	readonly takenAt: string;
	readonly uptimeMs: number;
	/**
	 * `appearance.title_bar` as the window took it at launch, not as the file
	 * says it now. It changes the geometry of everything else DevHub draws, so
	 * only readings of the same one compare.
	 */
	readonly titleBar: TitleBarMode;
	/**
	 * What the OS has charged the main process since it started. Electron's own
	 * figure misses much of it: starting a child process is mostly _system_ time,
	 * and DevHub starts hundreds of tmux clients a minute. Measured,
	 * `getAppMetrics` said a third of a percent while the OS was charging two and
	 * a half.
	 */
	readonly mainProcessCpu: CpuTime;
	/** Heaviest first. */
	readonly processes: readonly ProcessReading[];
	/**
	 * Every page, named: `processes` names one page a process, and several can
	 * share one.
	 */
	readonly views: readonly ViewIdentity[];
	readonly totalCpuPercent: number;
	readonly counters: CountersReading;
	/**
	 * The tmux clients attached to DevHub's socket on this machine: its one
	 * control client, and any of an older DevHub or of a person. A count that
	 * climbs is clients being left behind, which shows in no other reading: one
	 * owns no window, and its session looks the same with or without it.
	 */
	readonly terminalClients: readonly ClientInfo[];
	/**
	 * The machines DevHub is running things on. This one reads as no latency and
	 * no failures.
	 */
	readonly runtimes: readonly RuntimeCostReading[];
	/**
	 * Whether each machine has DevHub's `devhub` command on it
	 * (`docs/remote-ssh.md`, "Whether it got there is in `devhub --metrics`").
	 */
	readonly terminalLauncher: readonly TerminalLauncherStatus[];
	/**
	 * Machines that did not answer when their stray sessions were to be closed.
	 * DevHub asks one again the moment a runtime for it connects, so a name that
	 * stays is a host DevHub cannot reach with sessions of its own still running
	 * there. Empty is the normal reading.
	 */
	readonly pendingSweeps: readonly MachineId[];
	/**
	 * When each open Workspace's git, pull request and Issue were last read, and
	 * what made that happen: the four triggers have wildly different latencies,
	 * so which last fired is why the Sidebar feels slow. Always `poll` on a
	 * machine somebody has been switching branches on is a `HEAD` watch that is
	 * not firing; a `focus` stamp minutes old on a window in front of you is the
	 * focus trigger not arriving.
	 *
	 * A Workspace no round has finished for yet is absent.
	 */
	readonly repositoryRounds: readonly WorkspaceRepositoryRound[];
	/**
	 * A code with far more raises than retractions in a minute is a source
	 * re-raising into an occupied slot. An empty `flickering` is the normal
	 * reading; a name in it is a bug with a stack waiting in the main log.
	 */
	readonly notices: NoticesReading;
}

export interface TerminalLauncherStatus {
	readonly machine: MachineId;
	readonly installed: boolean;
	/**
	 * Why it is not there, or with `installed` why it cannot reach DevHub's
	 * control socket.
	 */
	readonly reason: string | undefined;
}

/**
 * One machine's reading, with what a round of it costs worked out: a hundred
 * execs a minute is a different fact at two rounds a minute than at two
 * hundred.
 */
export interface RuntimeCostReading extends RuntimeReading {
	readonly roundsPerMin: number;
	/**
	 * Commands per round. One means a round is one invocation; over a network it
	 * is the number of round trips a person waits for. Zero when no round ran in
	 * the last minute: the machine has no Agents.
	 */
	readonly execPerRound: number;
}

export interface MetricsInput
	extends Pick<
		MetricsReport,
		| "uptimeMs"
		| "titleBar"
		| "mainProcessCpu"
		| "views"
		| "counters"
		| "terminalClients"
		| "terminalLauncher"
		| "pendingSweeps"
		| "repositoryRounds"
		| "notices"
	> {
	readonly takenAt: number;
	readonly processMetrics: readonly ProcessMetricInput[];
	readonly runtimes: readonly RuntimeReading[];
	readonly roundsLastMinute: ReconcileRounds["lastMinute"];
}

export function metricsReport(input: MetricsInput): MetricsReport {
	const byPid = new Map<number, ViewIdentity>();
	for (const view of input.views) {
		const existing = byPid.get(view.pid);
		if (existing === undefined || (view.onScreen && !existing.onScreen)) {
			byPid.set(view.pid, view);
		}
	}
	const processes = input.processMetrics
		.map((metric) => ({
			pid: metric.pid,
			type: metric.type,
			name: metric.name,
			cpuPercent: metric.cpu.percentCPUUsage,
			memoryKb: metric.memory.workingSetSize,
			view: byPid.get(metric.pid),
		}))
		.sort((left, right) => right.cpuPercent - left.cpuPercent);
	return {
		takenAt: new Date(input.takenAt).toISOString(),
		uptimeMs: input.uptimeMs,
		titleBar: input.titleBar,
		mainProcessCpu: input.mainProcessCpu,
		processes,
		views: input.views,
		totalCpuPercent: processes.reduce(
			(sum, process) => sum + process.cpuPercent,
			0,
		),
		counters: input.counters,
		terminalClients: input.terminalClients,
		terminalLauncher: input.terminalLauncher,
		pendingSweeps: input.pendingSweeps,
		repositoryRounds: input.repositoryRounds,
		notices: input.notices,
		runtimes: input.runtimes.map((runtime) => {
			const roundsPerMin = input.roundsLastMinute(runtime.id);
			return {
				...runtime,
				roundsPerMin,
				execPerRound:
					roundsPerMin === 0 ? 0 : runtime.execsLastMinute / roundsPerMin,
			};
		}),
	};
}
