/**
 * `devhub --tell` at the app's end of the control socket: who runs the
 * command, and the service that answers it (`cli/tell/service.ts`).
 */

import { type MachineId, isThisMachine } from "../../../model/machineId.js";
import type { TellMemory } from "../../cli/tell/memory.js";
import { TellService } from "../../cli/tell/service.js";
import { callerDecides } from "../../cli/tell/mayRun.js";
import type { TellCommand } from "../../cli/tell/command.js";
import type { Socket } from "node:net";
import type { TellAnswer, TellPorts } from "../../cli/tell/ports.js";
import { type TellCaller, tellCaller } from "../../cli/tell/caller.js";
import { whoConnected, settledCaller } from "../../cli/whoConnected.js";
import { OWN_SSH } from "../../terminal/ownSsh.js";
import { cliBinaryPath } from "../appRoot.js";
import { checkOrigin } from "../../cli/originOnRoad.js";
import { agentId as parseAgentId, type AgentId } from "../../../model/ids.js";
import type { ControlHandlers } from "../../cli/controlServer.js";
import type { StartCommand } from "../../cli/tell/call.js";
import type { MemberResume } from "../../orchestrator/memberWords.js";
import type { AppModel } from "../../../model/appModel.js";
import type { Panes } from "../panes.js";
import type { LateServices } from "../lateServices.js";

export interface CliTellPorts {
	readonly model: () => AppModel;
	/** Which PTY of the panes is whose. */
	readonly panes: Pick<Panes, "service">;
	/** This machine's PTYs (`terminals.localPtys`). */
	readonly services: Pick<LateServices, "terminals">;
	/** What `--tell` keeps between calls: who has read what, since when. */
	readonly memory: TellMemory;
	/** What it asks of the rest of DevHub. */
	readonly asks: TellPorts;
}

/** Answers `devhub --tell` for whoever runs it. */
export class CliTell implements Pick<ControlHandlers, "tell"> {
	readonly #ports: CliTellPorts;
	readonly #service: TellService;

	constructor(ports: CliTellPorts) {
		this.#ports = ports;
		this.#service = new TellService(ports.asks, undefined, ports.memory);
	}

	/**
	 * `devhub --tell`: `command`, for whoever asks: as the line says it, and
	 * where who it is decides what is allowed, as its process shows
	 * (`provenCaller`).
	 */
	async tell(
		command: TellCommand,
		origin: string | undefined,
		machine: MachineId,
		as?: string | undefined,
		context?: string | undefined,
		/** The asking command went away (`ControlHandlers.tell`). */
		gone?: AbortSignal,
		/** The command's connection; none for a line DevHub runs itself. */
		connection?: Socket,
	): Promise<TellAnswer> {
		return this.#service.run(
			command,
			await this.caller({
				origin,
				machine,
				as,
				context,
				gone,
				connection: callerDecides(command) ? connection : undefined,
			}),
		);
	}

	/** `command` for a caller settled already (`caller`). */
	run(command: TellCommand, caller: TellCaller): Promise<TellAnswer> {
		return this.#service.run(command, caller);
	}

	/** A task's stopped Agent, gone on with by the person from the board. */
	resumeTaskAgent(agentId: AgentId): Promise<AgentId> {
		return this.#service.resumeTaskAgent(agentId);
	}

	/** A member that stopped, gone on with by the loop to be told something. */
	resumeMember(resume: MemberResume): Promise<AgentId> {
		return this.#service.resumeMember(resume);
	}

	/**
	 * Who asks: what the request says, held to the road it came by, and with
	 * `connection` as its process shows (`#provenCaller`).
	 */
	async caller(asked: {
		readonly origin: string | undefined;
		readonly machine: MachineId;
		readonly as?: string | undefined;
		readonly context: string | undefined;
		readonly gone: AbortSignal | undefined;
		readonly connection: Socket | undefined;
	}): Promise<TellCaller> {
		const { origin, machine, as, context, gone, connection } = asked;
		checkOrigin(origin, machine, this.#ports.model());
		const claimed: TellCaller = {
			...tellCaller(origin, machine, as, context),
			...(gone === undefined ? {} : { gone }),
		};
		return connection === undefined
			? claimed
			: this.#provenCaller(claimed, connection);
	}

	/** Who runs the `devhub` at the other end of `connection` (`cli/whoConnected.ts`). */
	async #provenCaller(
		claimed: TellCaller,
		connection: Socket,
	): Promise<TellCaller> {
		// A host's command has no process here to read: what connected is the
		// ssh that carries it. It is of that host, by the road it came by, and
		// whose there is the host's own word.
		if (!isThisMachine(claimed.machine))
			return settledCaller(claimed, { kind: "elsewhere" }, () => undefined);
		const connected = await whoConnected(connection, {
			devhub: cliBinaryPath(),
			ptys: async () => this.#ports.services.terminals.localPtys(),
			ownSsh: () => OWN_SSH.now(),
			// An Agent that is gone holds no grant and does nothing: the
			// terminal it left is the person's.
			openedBy: (pty) => {
				const opener = this.#ports.panes.service().rights.openedBy(pty);
				return opener !== undefined &&
					this.#ports.model().agent(opener) !== undefined
					? opener
					: undefined;
			},
			usedByOthers: (pty) =>
				this.#ports.panes.service().rights.usedByOthers(pty),
		});
		if (
			connected.kind === "unknown" ||
			(connected.kind === "agent" && connected.agentId !== claimed.agentId)
		)
			console.log(
				`[devhub] tell: the caller says it is ${claimed.agentId === undefined ? "no Agent" : `Agent ${claimed.agentId}`}; ${connected.kind === "unknown" ? `its process could not be read: ${connected.reason}` : `its process is Agent ${connected.agentId}'s`}`,
			);
		return settledCaller(
			claimed,
			connected,
			(agentId) =>
				this.#ports.model().workspaceForAgent(parseAgentId(agentId))?.id,
		);
	}

	/** A start the Orchestrator accepted, carried out now its limit allows. */
	runStart(start: StartCommand): Promise<TellAnswer> {
		return this.#service.runStart(start);
	}
}
