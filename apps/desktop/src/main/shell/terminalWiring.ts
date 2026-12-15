/**
 * Where DevHub's terminals get built, and what a surface key means to them.
 *
 * A DevHub terminal is not a process the app owns for the length of a window:
 * it is a tmux session on DevHub's own socket, with the surface being one
 * `tmux attach-session` client over a PTY. That is the whole point — a session
 * survives closing the surface, switching workspace, quitting the app and
 * restarting it, and the same shell is there when you come back.
 *
 * So two things live here. The runtime is constructed from the three places its
 * inputs come from — the config (which tmux, which shell, which socket), the
 * resolved executables (where they actually are), and the persisted state
 * (which socket is in effect) — and the surface-key grammar is translated into
 * the runtime's targets.
 */

import {
	agentTarget,
	pageTarget,
	socketName,
	type StateNames,
	type TerminalTarget,
} from "../terminal/ports.js";
import { isShellCommand } from "../terminal/paneActivity.js";
import type { TmuxTerminalRuntime } from "../terminal/tmux.js";
import {
	registerTerminalService,
	type TerminalService,
} from "../terminal/service.js";
import type { SettingsReader } from "./runningSettings.js";
import type { AppModel } from "../../model/appModel.js";
import {
	agentId as parseAgentId,
	unknownResource,
	workspaceId as parseWorkspaceId,
	type Workspace,
} from "../../model/domain.js";
import { TerminalFailure, pageOfSurface } from "../../ipc/terminal.js";
import {
	localRuntime,
	runtimeById,
	runtimeIdFor,
} from "../runtime/registry.js";
import type { Runtime, RuntimeId } from "../runtime/runtime.js";
import { TerminalRuntimes } from "../terminal/terminalRuntimes.js";
import { TmuxPtyServer } from "../pty/tmux/tmuxPtyServer.js";
import { endWorkspaceTerminals } from "../pane/terminalPages.js";
import { registerTerminalAdapter } from "./adapters.js";
import { failureText } from "../../model/wire.js";
import type { PtyHostClient } from "../ptyHost/client.js";
import type { MachinePtyEvent } from "../ptyHost/protocol.js";
import { MachineWatch } from "../terminal/machineWatch.js";

/**
 * A Workspace that is closing answers nothing, and says so.
 *
 * This is the entrance the close needed. Removing a worktree deletes the
 * folder and closes the workspace that held it, and for the length of that gap
 * a terminal operation used to be accepted and then fail somewhere inside — in
 * a directory that had just stopped existing — which reported a runtime
 * problem for a workspace that was simply on its way out. The refusal moves to
 * the front, where the state is already known: `closing` is a fact about the
 * workspace, not a race to lose.
 *
 * It is a refusal and not an absence. `undefined` from the resolver means
 * "there is no such surface", which is the wrong sentence for a surface that
 * exists and is being taken away, and it is the difference between a person
 * reading "this workspace is closing" and reading nothing at all.
 */
function refuseIfClosing(workspace: Workspace): void {
	if (workspace.close.kind === "running") {
		throw new TerminalFailure("workspace_closing");
	}
}

/**
 * The machine a Workspace's terminals and Agents run on.
 *
 * The same one its folder is on, and the same one `git` runs on: a terminal
 * whose shell started somewhere the folder is not is a shell in the wrong
 * directory on the wrong computer. There is no second rule for it, which is
 * why this is `runtimeFor` and not a predicate.
 */
function machineOf(workspace: Workspace): RuntimeId {
	return runtimeIdFor(workspace.location);
}

/**
 * The whole surface-key grammar, in one function.
 *
 * Both keys name a PTY of the machine's PTY server: an Agent's, or a pane
 * of a Workspace's layout. An Agent's
 * workspace is not part of its key — the model owns which workspace an Agent
 * belongs to, and asking it is what keeps the two from disagreeing.
 *
 * It takes the model by function rather than by value because the model is
 * rebuilt underneath the wiring and a captured reference would answer for a
 * model that is no longer the one in use.
 */
export function createSurfaceResolver(
	model: () => AppModel,
): (surfaceKey: string) => TerminalTarget | undefined {
	return (surfaceKey) => {
		const agentPrefix = "agent:";
		if (surfaceKey.startsWith(agentPrefix)) {
			const raw = surfaceKey.slice(agentPrefix.length);
			let agent;
			try {
				agent = parseAgentId(raw);
			} catch {
				return undefined;
			}
			const workspace = model().workspaceForAgent(agent);
			if (!workspace) return undefined;
			// An Agent closes with its Workspace, so it is refused for the same
			// reason and in the same words.
			refuseIfClosing(workspace);
			return agentTarget(
				machineOf(workspace),
				agent,
				workspace.id,
				workspace.root,
			);
		}
		const page = pageOfSurface(surfaceKey);
		if (page === undefined) return undefined;
		let workspace;
		try {
			workspace = model().workspace(parseWorkspaceId(page.workspaceId));
		} catch {
			// A key that is not a canonical identity names no workspace, which is
			// the same answer as one that names a workspace that is gone.
			return undefined;
		}
		if (!workspace) return undefined;
		refuseIfClosing(workspace);
		return pageTarget(
			machineOf(workspace),
			workspace.id,
			page.id,
			workspace.root,
		);
	};
}

export interface TerminalWiringOptions {
	/**
	 * The settings DevHub runs on, asked when a machine's adapter is built
	 * (`TerminalRuntimes`): which tmux, which shell and its arguments.
	 */
	readonly settings: SettingsReader;
	readonly effectiveSocketName: string;
	/** This DevHub's control socket, which tags what it owns on other machines. */
	readonly controlSocketPath: string;
	/** `TerminalRuntimesOptions.owner`. */
	readonly owner: string;
	/** `TerminalRuntimesOptions.named`. */
	readonly named: () => StateNames;
	/** `TerminalRuntimesOptions.installDevhubCommand`. */
	readonly installDevhubCommand: (host: Runtime) => Promise<void>;
	/** Where an anomaly nobody is waiting for goes: the app's notices. */
	readonly reportAnomaly?: (failure: unknown, what: string) => void;
	/** The live model, for turning a workspace id into its canonical root. */
	readonly model: () => AppModel;
	/**
	 * A terminal surface's client ended on its own: its session ended, or the
	 * person detached from it (`AttachmentManagerOptions.onEndedByItself`).
	 */
	readonly onSurfaceEnded?: (surfaceKey: string) => void;
	/** Where the surfaces' clients run (`ptyHost/`). */
	readonly ptyHost: PtyHostClient;
	/** `TerminalSurfacesOptions.made`. */
	readonly made?: (target: TerminalTarget) => Promise<boolean>;
	/** A PTY's program ended, its title changed or it rang (`machineWatch.ts`). */
	readonly onPtyEvent: (machine: RuntimeId, event: MachinePtyEvent) => void;
	/** The machine's tmux server died under its PTY stream (`MachineWatch`). */
	readonly onServerLost: (machine: RuntimeId, reason: string) => void;
}

export interface TerminalWiring {
	/** One tmux adapter per machine, built on first use. */
	readonly runtimes: TerminalRuntimes;
	/** This machine's, for the flows that are about this machine. */
	local(): Promise<TmuxTerminalRuntime>;
	readonly service: TerminalService;
	/** Main's ear on each machine's PTYs. */
	readonly machines: MachineWatch;
}

/**
 * Build the per-machine terminal adapters and put them behind the surface keys
 * the App Shell already uses.
 *
 * A workspace's terminal — Scratch's included, Scratch being a Workspace — is
 * named from its canonical root on its own machine, which is what makes the
 * session findable again after a restart — and what keeps two hosts with the
 * same path from being one terminal.
 */
export function wireTerminals(options: TerminalWiringOptions): TerminalWiring {
	const runtimes = new TerminalRuntimes({
		settings: options.settings,
		effectiveSocketName: options.effectiveSocketName,
		controlSocketPath: options.controlSocketPath,
		owner: options.owner,
		named: options.named,
		installDevhubCommand: options.installDevhubCommand,
		...(options.reportAnomaly === undefined
			? {}
			: { reportAnomaly: options.reportAnomaly }),
	});
	const runtimeFromId = async (
		machine: RuntimeId,
	): Promise<TmuxTerminalRuntime> => runtimes.for(runtimeById(machine));

	const resolveSurface = createSurfaceResolver(options.model);

	const service = registerTerminalService({
		runtimeFor: runtimeFromId,
		resolveSurface,
		onEndedByItself: ({ surfaceKey }) => options.onSurfaceEnded?.(surfaceKey),
		ptyHost: options.ptyHost,
		...(options.made === undefined ? {} : { made: options.made }),
	});

	// What a close confirmation says about this workspace's terminals, and what
	// closing it actually does, both come from the machine the workspace is
	// on: its terminal panes are PTYs of that machine's PTY server.
	const terminalPtys = async (workspace: Workspace) => {
		const runtime = await runtimeFromId(machineOf(workspace));
		const server = new TmuxPtyServer(runtime);
		return {
			runtime,
			server,
			ptys: (await server.list()).ptys.filter(
				(pty) => pty.kind === "terminal" && pty.workspaceId === workspace.id,
			),
		};
	};
	registerTerminalAdapter({
		async closeWorkspaceTerminals(id) {
			const workspace = options.model().workspace(id);
			if (!workspace) return;
			const runtime = await runtimeFromId(machineOf(workspace));
			if (!runtime.adapterAvailable) return;
			await endWorkspaceTerminals(new TmuxPtyServer(runtime), workspace.id);
		},
		async inspect(id) {
			const workspace = options.model().workspace(id);
			const clean = { kind: "clean" } as const;
			if (!workspace) return { processes: clean };
			const machine = machineOf(workspace);
			// A machine DevHub cannot reach is no answer from that machine,
			// which is not the same as there being nothing there: said, with
			// the host in it, and the close is not waved through.
			const unreachable = (reason: string) => {
				const unknown = unknownResource("runtime_unavailable", reason);
				return { processes: unknown };
			};
			let reading;
			try {
				reading = await terminalPtys(workspace);
			} catch (failure: unknown) {
				return unreachable(
					`DevHub could not reach ${machine}: ${failureText(failure)}`,
				);
			}
			const missing = reading.runtime.unavailableReason;
			if (missing !== undefined) return unreachable(missing);
			// A terminal running something other than its shell is work the
			// close would end, and the only thing of a terminal it would: a
			// split or a second tab at its prompt loses nothing, and a pane
			// that is not a terminal is not this adapter's to count (#D5: the
			// layout's panes and tabs of every kind were counted as terminals
			// "in progress").
			const busy = reading.ptys.filter(
				(pty) =>
					pty.exited === undefined &&
					!isShellCommand(pty.command, reading.runtime.configuredShell),
			).length;
			return {
				processes: busy > 0 ? { kind: "busy" as const, count: busy } : clean,
			};
		},
	});

	return {
		runtimes,
		local: () => runtimes.for(localRuntime()),
		service,
		machines: new MachineWatch({
			ptyHost: options.ptyHost,
			runtimeFor: runtimeFromId,
			onEvent: options.onPtyEvent,
			onServerLost: options.onServerLost,
			failed: (failure) => {
				const what = "Reading how a machine's terminals ended";
				if (options.reportAnomaly !== undefined)
					options.reportAnomaly(failure, what);
				else console.error(`[devhub] ${what}:`, failure);
			},
		}),
	};
}

export { socketName };
