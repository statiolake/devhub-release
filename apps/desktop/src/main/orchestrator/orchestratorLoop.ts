import type { AgentId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";

/**
 * The Orchestrator's one loop as each of its parts has it: the moment, a
 * pass asked for, the board sent, who leads. `OrchestratorService` makes it
 * once and hands it to every part, whose ports name what of it they use.
 */
export interface OrchestratorLoop {
	readonly now: () => number;
	/** Everything read again, in another pass. */
	readonly observe: () => void;
	/** The board, sent when it changed. */
	readonly publish: () => void;
	/** The next pass's moment set again, counted from `now`. */
	readonly schedule: (now: number) => void;
	/** The main leader, while it is on the roster. */
	readonly leader: () => AgentId | undefined;
	/** The agents the invariant was last read with. */
	readonly agents: () => readonly Agent[];
}
