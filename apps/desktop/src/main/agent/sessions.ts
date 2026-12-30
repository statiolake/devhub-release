/**
 * An Agent is a PTY DevHub keeps running: its program — a GUI Agent's host, a
 * `custom` Agent's own command — started, listed and ended through the PTY
 * server of the machine its Workspace is on (`pty/ptyServer.ts`). This file
 * knows nothing of the server under it (`pty/boundary.test.ts`).
 *
 * The PTY ends when its program does. So an Agent whose PTY is listed is alive
 * and one whose is not has ended: the only signal, so there is no second answer
 * to disagree with it.
 */

import {
	type AgentId,
	mintId,
	type PtyId,
	type WorkspaceId,
} from "../../model/ids.js";
import type { MachineId, AgentOnMachine } from "../../model/machineId.js";
import {
	CancellationToken,
	type AgentSessionCommand,
	type AgentTerminalTarget,
} from "../terminal/ports.js";
import {
	agentOfPty,
	hasEnded,
	type PtyInfo,
	type PtyServer,
	type PtySpec,
} from "../pty/ptyServer.js";

export interface AgentLaunchSpec extends AgentTerminalTarget {
	readonly command: AgentSessionCommand;
	/**
	 * What its PTY runs: a command whose own screen is the Agent's page, or a
	 * GUI Agent's host, whose protocol runs over pipes and which nothing views.
	 */
	readonly runs: "cli" | "host";
}

export interface LiveAgentSession {
	readonly ptyId: PtyId;
	readonly agentId: AgentId;
	readonly workspaceId: WorkspaceId | undefined;
	readonly runs: AgentLaunchSpec["runs"];
	/**
	 * The title its program gave its terminal; "" when it has given none. DevHub
	 * starts an Agent's PTY with no title (`ptySpawn`), so one that is there was
	 * put there by the program.
	 */
	readonly title: string;
}

export class AgentSessions {
	readonly #serverFor: (machine: MachineId) => Promise<PtyServer>;
	/**
	 * Agents whose launch has not finished: between the row appearing and the
	 * session existing, a round would find nothing and conclude "not running" from
	 * a snapshot that is simply early.
	 */
	readonly #launching = new Set<AgentId>();

	constructor(serverFor: (machine: MachineId) => Promise<PtyServer>) {
		this.#serverFor = serverFor;
	}

	async launch(
		spec: AgentLaunchSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.#whileLaunching(spec, (server) =>
			server.spawn(ptyOf(spec, mintId()), cancel),
		);
	}

	/**
	 * Start an Agent in the PTY it has: one whose CLI runs on its own screen is
	 * taken over by its host so (`takeOver`, `shell/terminalMoves.ts`). It counts
	 * as launching although the PTY is kept, so a round that reads the server
	 * mid-way cannot call it ended.
	 */
	async respawn(
		spec: AgentLaunchSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		await this.#whileLaunching(spec, (server) =>
			this.#respawn(server, spec, cancel),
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
			const standing = () => ptyOfAgent(server, spec.agentId, cancel);
			if ((await standing()) !== undefined) {
				try {
					return await this.#respawn(server, spec, cancel);
				} catch (failure: unknown) {
					if ((await standing()) !== undefined) throw failure;
				}
			}
			await server.spawn(ptyOf(spec, mintId()), cancel);
		});
	}

	async #respawn(
		server: PtyServer,
		spec: AgentLaunchSpec,
		cancel: CancellationToken,
	): Promise<void> {
		const pty = await ptyOfAgent(server, spec.agentId, cancel);
		if (pty === undefined)
			throw new Error(`Agent ${spec.agentId} has no PTY to run in`);
		await server.respawn(ptyOf(spec, pty.id), cancel);
	}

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

	isLaunching(agentId: AgentId): boolean {
		return this.#launching.has(agentId);
	}

	async list(
		machine: MachineId,
		cancel = new CancellationToken(),
	): Promise<LiveAgentSession[]> {
		const ptys = await (await this.#serverFor(machine)).list(cancel);
		// An Agent's PTY goes with its program, so a PTY that is listed with
		// its program ended is not an Agent's and is not taken for a live one;
		// nor is a Workspace terminal's.
		return ptys
			.filter((one) => !hasEnded(one))
			.flatMap((one) => {
				const agentId = agentOfPty(one);
				return agentId === undefined
					? []
					: [
							{
								ptyId: one.id,
								agentId,
								workspaceId: one.workspaceId,
								runs:
									one.owner.kind === "agent-host"
										? ("host" as const)
										: ("cli" as const),
								title: one.title,
							},
						];
			});
	}

	async panePid(
		at: AgentOnMachine,
		cancel = new CancellationToken(),
	): Promise<number> {
		const server = await this.#serverFor(at.machine);
		const pid = (await ptyOfAgent(server, at.agentId, cancel))?.pid;
		if (pid === undefined)
			throw new Error(`Agent ${at.agentId} has no program running`);
		return pid;
	}

	async terminate(
		at: AgentOnMachine,
		cancel = new CancellationToken(),
	): Promise<void> {
		const server = await this.#serverFor(at.machine);
		const pty = await ptyOfAgent(server, at.agentId, cancel);
		if (pty !== undefined) await server.kill(pty.id, cancel);
	}
}

const ptyOfAgent = async (
	server: PtyServer,
	agentId: AgentId,
	cancel: CancellationToken,
): Promise<PtyInfo | undefined> =>
	(await server.list(cancel)).find((one) => agentOfPty(one) === agentId);

function ptyOf(spec: AgentLaunchSpec, id: PtyId): PtySpec {
	return {
		id,
		owner: {
			kind: spec.runs === "host" ? "agent-host" : "agent",
			agentId: spec.agentId,
		},
		workspaceId: spec.workspaceId,
		root: spec.root,
		command: spec.command,
		keepAfterExit: false,
	};
}
