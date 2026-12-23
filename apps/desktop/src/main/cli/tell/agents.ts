/**
 * The open Agents, whichever Workspace each is in.
 */

import type { Agent } from "../../../model/agent.js";
import type { TellPorts, TellClock } from "./ports.js";
import type { TellMemory } from "./memory.js";

type Ports = Pick<TellPorts, "workspaces" | "drawn">;

/** Every Agent DevHub has, by id, as it is now. */
export function liveAgents(
	ports: Pick<TellPorts, "workspaces">,
): Map<string, Agent> {
	return new Map(
		ports
			.workspaces()
			.flatMap((workspace) => workspace.agents)
			.map((agent) => [agent.id, agent]),
	);
}

export function observe(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
): void {
	memory.observe(
		[...liveAgents(ports).values()].map((agent) => ({
			id: agent.id,
			status: ports.drawn(agent).status,
			activity: agent.reading.activity,
		})),
		clock.now(),
	);
}
