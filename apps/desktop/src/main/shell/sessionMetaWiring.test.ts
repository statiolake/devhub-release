import { anOutcome } from "./operations.testKit.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import { anAgentId, anAgentProfileId } from "../../model/ids.testKit.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { sessionId } from "../../model/ids.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import type { UserIntent } from "../../model/intents.js";
import { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { toDomainProfile } from "./domainProfile.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { wireSessionMeta, type SessionMetaParts } from "./sessionMetaWiring.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const AGENT = anAgentId("550e8400-e29b-41d4-a716-4466554400a0");

let stateFolder: string;
beforeEach(() => {
	stateFolder = makeTempDir("session-meta-wiring-");
});
function world(dispatch: SessionMetaParts["dispatch"] = async () => anOutcome) {
	const model = scratchModel();
	const profile = {
		id: anAgentProfileId("claude"),
		display_name: "Claude",
		kind: "claude",
		command: "claude",
		args: [],
		env: {},
	} as const;
	addRunningAgent(
		model,
		model.scratchWorkspaceId,
		AGENT,
		toDomainProfile(profile),
	);
	const said: BoardNotice[] = [];
	const keeper = wireSessionMeta({
		file: SessionMetaFile.load(join(stateFolder, "session-meta.json")),
		model: () => model,
		openSessions: { now: async () => sessionId("session-1") },
		profiles: { configured: () => profile },
		notices: noticesInto(said),
		dispatch,
		agentCalled: () => "Claude",
	});
	return { model, said, keeper };
}

describe("the metadata of the sessions", () => {
	it("is read again by the next DevHub, for the Agents open then", () => {
		const { model, said, keeper } = world();
		model.setAgentMeta(AGENT, "role", "reviewer");
		keeper.closed(model.agent(AGENT)!, sessionId("session-1"));
		expect(said).toEqual([]);
		const next = world();
		expect(
			next.keeper.index.of({ cli: "claude", session: sessionId("session-1") })
				?.meta,
		).toEqual({
			role: "reviewer",
		});
		expect(next.said).toEqual([]);
	});

	it("starts empty, and is said, when its file would not read", () => {
		writeFileSync(join(stateFolder, "session-meta.json"), "{");
		const { said, keeper } = world();
		expect(keeper.index.records).toEqual([]);
		expect(said).toHaveLength(1);
	});
});

describe("what a session was known by", () => {
	async function givenBack(answer: SessionMetaParts["dispatch"]) {
		const tried: UserIntent[] = [];
		const { model, said, keeper } = world((intent) => {
			tried.push(intent);
			return answer(intent);
		});
		keeper.index.remember({
			kind: "claude",
			session: sessionId("session-1"),
			meta: { role: "a" },
			name: "review",
			named: true,
			managed: true,
		});
		keeper.resumedIn(model.agent(AGENT)!, sessionId("session-1"));
		// After the save.
		expect(tried).toEqual([]);
		await nextMoment();
		return { tried, said };
	}

	it("is given back to the Agent, each after the save", async () => {
		const { tried, said } = await givenBack(async () => anOutcome);
		expect(tried).toEqual([
			{ kind: "rename_agent", agentId: AGENT, name: "review" },
			{ kind: "set_agent_managed", agentId: AGENT, managed: true },
			{ kind: "set_agent_meta", agentId: AGENT, key: "role", value: "a" },
		]);
		expect(said).toEqual([]);
	});

	it("is said where it could not be, and the rest is given back all the same", async () => {
		const { tried, said } = await givenBack(async (intent) => {
			if (intent.kind !== "set_agent_meta") throw new Error("refused");
			return anOutcome;
		});
		expect(tried).toHaveLength(3);
		expect(said.map((one) => [one.summary, one.technical])).toEqual([
			[expect.stringContaining("セッション名 review を戻す処理"), "refused"],
			[expect.stringContaining("Orchestrator の管理下に戻す処理"), "refused"],
		]);
	});
});
