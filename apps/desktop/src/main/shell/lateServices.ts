/**
 * What does DevHub's work: the terminals, the Agents, the Orchestrator and
 * what goes with them. Each is made on the controller's other parts, and those
 * ask it in turn, so they are handed this first and it is filled once, in the
 * controller's constructor (`AppController.makeServices`): nobody outside it
 * ever meets a DevHub without them, and nobody asks whether they are there.
 *
 * Made is not started. What works by itself starts at its own step of the
 * start (`bootstrapShell.ts`); asked for meanwhile, a program waits for its
 * environment (`childEnvironmentMade`).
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
	/**
	 * Where the terminal surfaces' tmux control clients run (`ptyHost/`): a
	 * utility process the pages reach over ports of their own. The only
	 * place they run; "Restart Terminals" starts it afresh (`restart`).
	 */
	readonly ptyHost: PtyHostClient;
	readonly agents: AgentWiring;
	/** What each Claude Agent runs on. */
	readonly billing: AgentBilling;
	/**
	 * Where the GUI Agents' conversations run (`agentEngine/`): a utility
	 * process, and main once it is given up on.
	 */
	readonly engine: EngineClient;
	/** The board, the escalations and the events. */
	readonly orchestrator: OrchestratorService;
	/** The Orchestrator's tasks. */
	readonly tasks: TaskStore;
	/** The Workspaces' group chats. */
	readonly groups: GroupService;
	/** Who used how many tokens. */
	readonly tokenUsage: TokenUsage;
	/** Voice input: on or off, and its model. */
	readonly voice: VoiceSetup;
	/** The sweep of DevHub's own stray sessions, and the machines it owes. */
	readonly sweeper: SessionSweeper;
}

export class LateServices implements StartedServices {
	#made: StartedServices | undefined;

	/** They are all here: said once, by the controller's constructor. */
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
