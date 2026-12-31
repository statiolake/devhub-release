/**
 * Where DevHub's terminals get built, and what a surface key means to them.
 *
 * A terminal is a PTY of its machine's tmux server, the surface one client of
 * it: it survives closing the surface, switching Workspace, and quitting the
 * app.
 */

import {
	isTerminalOf,
	type PtyInfo,
	type PtyProcesses,
} from "../pty/ptyServer.js";
import { THIS_MACHINE, type MachineId } from "../../model/machineId.js";
import type { TmuxTerminalRuntime } from "../terminal/tmux.js";
import { type Reason, reasonIn, Refusal } from "../../model/refusal.js";
import {
	agentTarget,
	pageTarget,
	type TerminalTarget,
} from "../terminal/ports.js";
import {
	registerTerminalService,
	type TerminalService,
	type TerminalServiceOptions,
} from "../terminal/service.js";
import type { AppModel } from "../../model/appModel.js";
import { isPageOf } from "../../model/page.js";
import { pageOf } from "../../model/workspacePages.js";
import type { Workspace } from "../../model/workspace.js";
import { isClosing } from "../../model/close.js";
import { busyEnds, unknownResource } from "../../model/closeInspection.js";
import { pageLabel } from "../../model/pageLabel.js";
import {
	agentOfSurface,
	TerminalFailure,
	pageOfSurface,
} from "../../ipc/terminal.js";
import { runtimeById } from "../runtime/registry.js";
import {
	TerminalRuntimes,
	type TerminalRuntimesOptions,
} from "../terminal/terminalRuntimes.js";
import { TmuxPtyServer } from "../pty/tmux/tmuxPtyServer.js";
import {
	endWorkspaceTerminals,
	ptyProgram,
	programStops,
} from "../pane/terminalPages.js";
import type { TerminalAdapter } from "./adapters.js";
import { failureStack, failureText, reasonOf } from "../../model/failure.js";
import {
	MachineWatch,
	type MachineWatchOptions,
} from "../terminal/machineWatch.js";
import { machineCalled } from "../../model/machineName.js";

/**
 * A Workspace that is closing answers nothing, and says so.
 *
 * Removing a worktree deletes the folder and closes the Workspace that held it.
 * A terminal operation accepted in that gap would fail somewhere inside, in a
 * directory that had just stopped existing, as a runtime problem of a Workspace
 * that is simply on its way out.
 *
 * It is a refusal and not an absence: `undefined` from the resolver means
 * "there is no such surface".
 */
function refuseIfClosing(workspace: Workspace): void {
	if (isClosing(workspace)) {
		throw new TerminalFailure("workspace_closing");
	}
}

/**
 * What a surface key names. An Agent's Workspace is not part of its key: the
 * model owns which Workspace an Agent belongs to.
 *
 * The model is taken by function: it is rebuilt underneath the wiring.
 */
export function createSurfaceResolver(
	model: () => AppModel,
): (surfaceKey: string) => TerminalTarget | undefined {
	return (surfaceKey) => {
		const agentId = agentOfSurface(surfaceKey);
		if (agentId !== undefined) {
			const workspace = model().workspaceForAgent(agentId);
			if (!workspace) return undefined;
			refuseIfClosing(workspace);
			return agentTarget(
				workspace.machine,
				agentId,
				workspace.id,
				workspace.root,
			);
		}
		const pageId = pageOfSurface(surfaceKey);
		if (pageId === undefined) return undefined;
		const workspace = model().workspaceWithPage(pageId);
		if (workspace === undefined) return undefined;
		const page = pageOf(model().pages(workspace.id), pageId);
		if (!isPageOf(page, "terminal")) return undefined;
		refuseIfClosing(workspace);
		return pageTarget(workspace.machine, workspace.id, page, workspace.root);
	};
}

export interface TerminalWiringOptions
	extends Omit<TerminalRuntimesOptions, "runtime">,
		Pick<TerminalServiceOptions, "made" | "ptyHost">,
		Pick<MachineWatchOptions, "onServerLost"> {
	readonly model: () => AppModel;
	readonly onSurfaceEnded?: (surfaceKey: string) => void;
	readonly onPtyEvent: MachineWatchOptions["onEvent"];
}

export interface TerminalWiring {
	readonly adapter: TerminalAdapter;
	readonly runtimes: TerminalRuntimes;
	local(): Promise<TmuxTerminalRuntime>;
	/** A read-only listing: no session is taken in. */
	localProcesses(): Promise<PtyProcesses>;
	localPtys(): Promise<readonly PtyInfo[]>;
	readonly service: TerminalService;
	readonly machines: MachineWatch;
}

export function wireTerminals(options: TerminalWiringOptions): TerminalWiring {
	const runtimes = new TerminalRuntimes({ ...options, runtime: runtimeById });
	const runtimeFromId = (machine: MachineId): Promise<TmuxTerminalRuntime> =>
		runtimes.for(machine);

	const resolveSurface = createSurfaceResolver(options.model);

	const service = registerTerminalService({
		runtimeFor: runtimeFromId,
		resolveSurface,
		onEndedByItself: ({ surfaceKey }) => options.onSurfaceEnded?.(surfaceKey),
		ptyHost: options.ptyHost,
		...(options.made === undefined ? {} : { made: options.made }),
	});

	const terminalPtys = async (workspace: Workspace) => {
		const runtime = await runtimeFromId(workspace.machine);
		const server = new TmuxPtyServer(runtime);
		return {
			runtime,
			server,
			ptys: (await server.list(undefined, true)).filter((pty) =>
				isTerminalOf(pty, workspace.id),
			),
		};
	};
	const adapter: TerminalAdapter = {
		async closeWorkspaceTerminals(id) {
			const workspace = options.model().workspace(id);
			if (!workspace) return;
			const runtime = await runtimeFromId(workspace.machine);
			if (!runtime.adapterAvailable) return;
			await endWorkspaceTerminals(new TmuxPtyServer(runtime), workspace.id);
		},
		async inspect(id) {
			const workspace = options.model().workspace(id);
			const clean = { kind: "clean" } as const;
			if (!workspace) return { processes: clean, idle: 0 };
			const machine = workspace.machine;
			// No answer from a machine is not the same as there being nothing there: the
			// close is not waved through.
			const unreachable = (reason: Reason) => {
				const unknown = unknownResource("runtime_unavailable", reason);
				return { processes: unknown, idle: 0 };
			};
			let reading;
			try {
				reading = await terminalPtys(workspace);
			} catch (failure: unknown) {
				return unreachable(
					reasonIn(
						reasonOf(failure),
						(why) => `DevHub could not reach ${machine}: ${why}`,
						(why) =>
							`${machineCalled(runtimeById(machine).names, "の")}ターミナルを調べられませんでした: ${why}`,
					),
				);
			}
			const missing = reading.runtime.unavailableReason;
			if (missing !== undefined) return unreachable(missing);
			// Work the close would end: a terminal running something other than its
			// shell. One at its prompt loses nothing.
			const busy = reading.ptys.flatMap((pty) => {
				const stops = programStops(ptyProgram(pty));
				return stops === undefined
					? []
					: [{ label: pageLabel(pty), shown: stops.shown }];
			});
			return {
				processes: busyEnds(busy),
				idle: reading.ptys.length - busy.length,
			};
		},
	};

	const localProcesses = async () =>
		new TmuxPtyServer(await runtimes.for(THIS_MACHINE)).processes();

	return {
		adapter,
		runtimes,
		localProcesses,
		local: () => runtimes.for(THIS_MACHINE),
		localPtys: async () => {
			try {
				return (await localProcesses()).ptys;
			} catch (failure: unknown) {
				throw new Refusal(
					`PTY を tmux から読めなかった（${failureText(failure)}）`,
					"ターミナルの一覧を読めませんでした。",
				);
			}
		},
		service,
		machines: new MachineWatch({
			ptyHost: options.ptyHost,
			runtimeFor: runtimeFromId,
			built: (machine) => runtimes.built(machine),
			onEvent: options.onPtyEvent,
			onServerLost: options.onServerLost,
			failed: (failure) => {
				const what = "ターミナルの終了の確認";
				if (options.reportAnomaly !== undefined)
					options.reportAnomaly(failure, what);
				else console.error(`[devhub] ${what}:`, failureStack(failure));
			},
		}),
	};
}
