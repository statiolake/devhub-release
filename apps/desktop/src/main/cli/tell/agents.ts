import type { AgentId } from "../../../model/ids.js";
import type { Agent } from "../../../model/agent.js";
import type { TellPorts, TellClock } from "./ports.js";
import type { TellMemory } from "./memory.js";

type Ports = Pick<TellPorts, "workspaces" | "drawn">;

export function openAgents(
	ports: Pick<TellPorts, "workspaces">,
): readonly Agent[] {
	return ports.workspaces().flatMap((workspace) => workspace.agents);
}

export function openAgent(
	ports: Pick<TellPorts, "workspaces">,
	id: AgentId | undefined,
): Agent | undefined {
	return openAgents(ports).find((agent) => agent.id === id);
}

export function observe(
	ports: Ports,
	clock: TellClock,
	memory: TellMemory,
): void {
	memory.observe(
		openAgents(ports).map((agent) => ({
			id: agent.id,
			status: ports.drawn(agent).status,
			activity: agent.reading.activity,
		})),
		clock.now(),
	);
}
