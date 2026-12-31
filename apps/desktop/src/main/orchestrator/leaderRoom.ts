/**
 * The room left in the main leader's conversation (`docs/orchestrator.md`, "The
 * main leader keeps room for its forks").
 */

import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { contextText } from "../../model/modelContext.js";
import { betweenTurns } from "../../model/agentStatus.js";
import type { Agent } from "../../model/agent.js";
import type { AgentId } from "../../model/ids.js";
import type { DirectTalk } from "./directTalk.js";
import { failureText } from "../../model/failure.js";
import type { OrchestratorModeControl } from "./mode.js";
import type { NetworkWatch } from "./networkWatch.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { COMPACT_COMMAND } from "../../model/conversationReadings.js";

/** The most of its compaction line the main leader's context fills before DevHub compacts it. */
export const ROOM_SHARE = 0.6;

/** Claude Code's variable for the context at which it compacts by itself. */
const COMPACT_WINDOW = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";

/** The context past which the main leader is compacted; undefined: its window is not known. */
export function roomLine(
	window: number | undefined,
	env: Readonly<Record<string, string>>,
): number | undefined {
	const set = Number(env[COMPACT_WINDOW]);
	const lines = [window, set].filter(
		(one): one is number => one !== undefined && one > 0,
	);
	return lines.length === 0 ? undefined : Math.min(...lines) * ROOM_SHARE;
}

export interface LeaderRoomPorts extends Pick<OrchestratorLoop, "leader"> {
	readonly host: Pick<OrchestratorServicePorts, "deliver" | "log" | "settings">;
	readonly network: Pick<NetworkWatch, "away">;
	readonly mode: Pick<OrchestratorModeControl, "mode">;
	readonly directTalk: () => Pick<DirectTalk, "isDirectTalk">;
}

/**
 * Whether what DevHub says to the main leader of itself waits: no network,
 * the orchestrator off, or the person in direct talk with it.
 */
export function leaderLeftAlone(
	ports: Pick<LeaderRoomPorts, "network" | "mode" | "directTalk">,
	leaderId: AgentId,
): boolean {
	return (
		ports.network.away ||
		ports.mode.mode === "off" ||
		ports.directTalk().isDirectTalk(leaderId)
	);
}

export class LeaderRoom {
	constructor(private readonly ports: LeaderRoomPorts) {}

	/** The context (`modelContext`) and size it was last asked to compact at. */
	#asked: string | undefined;

	look(agents: readonly Agent[]): void {
		const leaderId = this.ports.leader();
		const agent = agents.find((one) => one.id === leaderId);
		if (
			agent === undefined ||
			agent.profile.kind !== "claude" ||
			!betweenTurns(agent) ||
			leaderLeftAlone(this.ports, agent.id)
		)
			return;
		const { context, modelContext } = agent.reading;
		if (context === undefined) return;
		const line = roomLine(context.window, this.ports.host.settings().env);
		if (line === undefined || context.tokens < line) return;
		const at = `${modelContext === undefined ? "-" : contextText(modelContext)} ${String(context.tokens)}`;
		if (this.#asked === at) return;
		this.#asked = at;
		this.ports.host.log(
			`[devhub] the main leader's context (${String(context.tokens)} tokens) is past ${String(Math.round(line))}: compacted, so its forks have room`,
		);
		void Promise.resolve(
			this.ports.host.deliver(agent.id, { text: COMPACT_COMMAND }),
		).catch((error: unknown) => {
			this.ports.host.log(
				`[devhub] the main leader could not be compacted: ${failureText(error)}`,
			);
		});
	}
}
