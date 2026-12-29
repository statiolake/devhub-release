import { sessionId } from "../../model/ids.js";
import { describe, expect, it } from "vitest";
import { agentAs } from "../../model/agents.testKit.js";
import type { Agent } from "../../model/agent.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { LeaderRoom, roomLine } from "./leaderRoom.js";
import { DEFAULT_ORCHESTRATOR } from "../../model/config.testKit.js";

const LEADER = anAgentId("orch-0000");

function leader(tokens: number, status: "idle" | "working" = "idle"): Agent {
	return agentAs({
		id: LEADER,
		status,
		modelContext: { session: sessionId("s"), compactions: 0 },
		context: { tokens, window: 1_000_000 },
	});
}

function room(env: Readonly<Record<string, string>> = {}) {
	const sent: string[] = [];
	const look = new LeaderRoom({
		host: {
			deliver: (_id, { text }) => {
				sent.push(text);
				return { kind: "written", written: 0 };
			},
			log: () => undefined,
			settings: () => ({ ...DEFAULT_ORCHESTRATOR, env }),
		},
		network: { away: false },
		mode: { mode: "full" },
		directTalk: () => ({ isDirectTalk: () => false }),
		leader: () => LEADER,
	});
	return { look, sent };
}

describe("the main leader's room for its forks", () => {
	it("is measured against the smaller of the window and the CLI's own setting", () => {
		expect(roomLine(200_000, {})).toBe(120_000);
		expect(
			roomLine(1_000_000, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "256000" }),
		).toBe(153_600);
		expect(roomLine(undefined, {})).toBeUndefined();
	});

	it("compacts it idle past the line, once for a context that did not change", () => {
		const { look, sent } = room({
			CLAUDE_CODE_AUTO_COMPACT_WINDOW: "256000",
		});
		look.look([leader(150_000)]);
		look.look([leader(160_000, "working")]);
		expect(sent).toEqual([]);
		look.look([leader(160_000)]);
		look.look([leader(160_000)]);
		expect(sent).toEqual(["/compact"]);
		look.look([leader(170_000)]);
		expect(sent).toHaveLength(2);
	});
});
