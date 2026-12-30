/**
 * What does DevHub's work: the terminals, the Agents, the Orchestrator and what
 * goes with them. Each is made on the controller's other parts, and those ask
 * it in turn, so they are handed this first and it is filled once, in the
 * controller's constructor (`AppController.makeServices`): nobody outside it
 * ever meets a DevHub without them, and nobody asks whether they are there.
 * Made is not started (`docs/window-and-pages.md`, "What starts a program waits
 * for the login shell").
 */

import { InvariantViolation } from "../../model/invariant.js";
import type { EngineClient } from "../agentEngine/client.js";
import type { GroupService } from "../group/groupService.js";
import type { OrchestratorService } from "../orchestrator/orchestratorService.js";
import type { TaskStore } from "../orchestrator/taskStore.js";
import type { PtyHostClient } from "../ptyHost/client.js";
import type { TokenUsage } from "../tokenUsage/tokenUsageWiring.js";
import type { VoiceSetup } from "../voice/voiceSetup.js";
import type { AgentBilling } from "./agentBilling.js";
import type { AgentWiring } from "./agentWiring.js";
import type { SessionSweeper } from "./sessionSweep.js";
import type { TerminalWiring } from "./terminalWiring.js";

export interface StartedServices {
	readonly terminals: TerminalWiring;
	/** "Restart Terminals" starts it afresh (`restart`). */
	readonly ptyHost: PtyHostClient;
	readonly agents: AgentWiring;
	readonly billing: AgentBilling;
	/** A utility process, and main once it is given up on. */
	readonly engine: EngineClient;
	readonly orchestrator: OrchestratorService;
	readonly tasks: TaskStore;
	readonly groups: GroupService;
	readonly tokenUsage: TokenUsage;
	readonly voice: VoiceSetup;
	readonly sweeper: SessionSweeper;
}

export class LateServices implements StartedServices {
	#made: StartedServices | undefined;

	make(services: StartedServices): void {
		if (this.#made !== undefined)
			throw new InvariantViolation("DevHub's services were made twice");
		this.#made = services;
	}

	#the<Name extends keyof StartedServices>(name: Name): StartedServices[Name] {
		if (this.#made === undefined)
			throw new InvariantViolation(
				`the controller asked for ${name} before it had made it`,
			);
		return this.#made[name];
	}

	get terminals(): TerminalWiring {
		return this.#the("terminals");
	}
	get ptyHost(): PtyHostClient {
		return this.#the("ptyHost");
	}
	get agents(): AgentWiring {
		return this.#the("agents");
	}
	get billing(): AgentBilling {
		return this.#the("billing");
	}
	get engine(): EngineClient {
		return this.#the("engine");
	}
	get orchestrator(): OrchestratorService {
		return this.#the("orchestrator");
	}
	get tasks(): TaskStore {
		return this.#the("tasks");
	}
	get groups(): GroupService {
		return this.#the("groups");
	}
	get tokenUsage(): TokenUsage {
		return this.#the("tokenUsage");
	}
	get voice(): VoiceSetup {
		return this.#the("voice");
	}
	get sweeper(): SessionSweeper {
		return this.#the("sweeper");
	}
}
