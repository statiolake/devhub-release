/**
 * An Agent is a PTY DevHub keeps running (`pty/ptyServer.ts`): its program
 * — a GUI Agent's host, a `custom` Agent's own command — started, listed and
 * ended through the PTY server of the machine its Workspace is on. This
 * file knows nothing of the server under it (`pty/boundary.test.ts`).
 *
 * - **Launch** starts one PTY whose program is the Agent. The PTY ends when
 *   its program does, so the Agent's own lifetime is the PTY's and nothing
 *   has to be told about it.
 * - **Reconcile** lists the running PTYs. An id in the list is alive; an id
 *   the model has and the list does not is an Agent that ended. That is the
 *   only signal, so there is no second answer to disagree with it.
 * - **Terminate** ends that exact PTY, by the server's exact-record rule.
 * - **Respawn** runs a command again in the Agent's own PTY, without its PTY
 *   ever ending.
 *
 * A PTY that outlives a crash of DevHub is found again by the next launch's
 * round, which is what makes an Agent outlive DevHub.
 */

import {
	agentIdWritten,
	type AgentId,
	type WorkspaceId,
} from "../../model/ids.js";
import type { MachineId } from "../../model/machineId.js";
import {
	CancellationToken,
	type AgentSessionCommand,
	type AgentTerminalTarget,
} from "../terminal/ports.js";
import type { PtyServer, PtySpec } from "../pty/ptyServer.js";
import { programPid } from "../pty/ptyServer.js";

/** One Agent, as the runtime needs to see it to start it. */
export interface AgentLaunchSpec extends AgentTerminalTarget {
	readonly command: AgentSessionCommand;
	/**
	 * What its PTY runs: a command whose own screen is the Agent's page, or a
	 * GUI Agent's host, whose protocol runs over pipes and which nothing views.
	 */
	readonly runs: "cli" | "host";
}

/** One live Agent session, as reconciliation reports it. */
export interface LiveAgentSession {
	readonly agentId: AgentId;
	readonly workspaceId: WorkspaceId | undefined;
	/** What it runs (`AgentLaunchSpec.runs`), as it was marked when started. */
	readonly runs: AgentLaunchSpec["runs"];
	/**
	 * The title its program gave its terminal, which is that program's own
	 * word for what it is doing; "" when it has given none. DevHub starts an
	 * Agent's PTY with no title (`ptySpawn`), so one that is there was put
	 * there by the program.
	 */
	readonly title: string;
}

export class AgentSessions {
	readonly #serverFor: (machine: MachineId) => Promise<PtyServer>;
	/**
	 * Agents whose launch has not finished.
	 *
	 * Between the row appearing and the session existing there is a window in
	 * which the reconciler would find nothing and correctly conclude "not
	 * running" from a snapshot that is simply early. Naming the window exactly
	 * costs one set and lets an exit be reported on the very next round, which
	 * is what the sidebar is for.
	 */
	readonly #launching = new Set<AgentId>();

	/** `serverFor`: each machine's PTY server (`pty/ptyServer.ts`). */
	constructor(serverFor: (machine: MachineId) => Promise<PtyServer>) {
		this.#serverFor = serverFor;
	}

	/**
	 * Start one Agent and do not return until its PTY runs. A launch that
	 * throws leaves nothing behind to clean up: the PTY server makes a PTY
	 * whole or not at all.
	 */
	async launch(
		spec: AgentLaunchSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.#whileLaunching(spec, (server) =>
			server.spawn(ptyOf(spec), cancel),
		);
	}

	/**
	 * Start an Agent in the PTY it has, in place of the program that runs
	 * there: an Agent whose CLI runs on its own screen is taken over by its
	 * host so (`takeOver`, `shell/terminalMoves.ts`). The PTY is kept, so the
	 * Agent stays listed throughout; it counts as launching meanwhile all the
	 * same, so a round that reads the server mid-way cannot call it ended.
	 */
	async respawn(
		spec: AgentLaunchSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.#whileLaunching(spec, (server) =>
			server.respawn(ptyOf(spec), cancel),
		);
	}

	/**
	 * Start an Agent's host again: in the PTY it has, or, once that went with
	 * its last program, in a new one. A PTY that goes in between is one that
	 * was going already, not a failure.
	 */
	async startAgain(
		spec: AgentLaunchSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.#whileLaunching(spec, async (server) => {
			const standing = async () =>
				(await server.list(cancel)).some((one) => one.id === spec.agentId);
			if (await standing()) {
				try {
					return await server.respawn(ptyOf(spec), cancel);
				} catch (failure: unknown) {
					if (await standing()) throw failure;
				}
			}
			await server.spawn(ptyOf(spec), cancel);
		});
	}

	/** `start` on the machine's server, its Agent counted as launching until it is over. */
	async #whileLaunching(
		{ agentId, machine }: AgentLaunchSpec,
		start: (server: PtyServer) => Promise<unknown>,
	): Promise<void> {
		this.#launching.add(agentId);
		try {
			await start(await this.#serverFor(machine));
		} finally {
			this.#launching.delete(agentId);
		}
	}

	/** True while this Agent's session is still being created. */
	isLaunching(agentId: AgentId): boolean {
		return this.#launching.has(agentId);
	}

	/** Every Agent running on one machine right now, from one look at the server. */
	async list(
		machine: MachineId,
		cancel = new CancellationToken(),
	): Promise<LiveAgentSession[]> {
		const ptys = await (await this.#serverFor(machine)).list(cancel);
		// An Agent's PTY goes with its program, so a PTY that is listed with
		// its program ended is not an Agent's and is not taken for a live one;
		// nor is a Workspace terminal's.
		return ptys
			.filter((one) => one.kind !== "terminal" && one.exited === undefined)
			.flatMap((one) => {
				const agentId = agentIdWritten(one.id);
				return agentId === undefined
					? []
					: [
							{
								agentId,
								workspaceId: one.workspaceId,
								runs:
									one.kind === "agent-host"
										? ("host" as const)
										: ("cli" as const),
								title: one.title,
							},
						];
			});
	}

	/** The pid of the process an Agent's PTY runs: its command, and so its CLI's. */
	async panePid(
		machine: MachineId,
		agentId: AgentId,
		cancel = new CancellationToken(),
	): Promise<number> {
		const ptys = await (await this.#serverFor(machine)).list(cancel);
		const pty = ptys.find((one) => one.id === agentId);
		const pid = pty && programPid(pty);
		if (pid === undefined)
			throw new Error(`Agent ${agentId} has no program running`);
		return pid;
	}

	/**
	 * End one Agent's PTY. One already gone is not a failure: the caller asked
	 * for it to be stopped, and it is stopped. One by that id that is not
	 * DevHub's to end throws, because it must stay intact.
	 */
	async terminate(
		machine: MachineId,
		agentId: AgentId,
		cancel = new CancellationToken(),
	): Promise<void> {
		await (await this.#serverFor(machine)).kill(agentId, cancel);
	}
}

function ptyOf(spec: AgentLaunchSpec): PtySpec {
	return {
		id: spec.agentId,
		owner: {
			kind: spec.runs === "host" ? "agent-host" : "agent",
			agentId: spec.agentId,
		},
		workspaceId: spec.workspaceId,
		root: spec.root,
		command: spec.command,
		// An Agent's row goes the moment its program does.
		keepAfterExit: false,
	};
}
