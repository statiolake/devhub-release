import { describe, expect, it, vi } from "vitest";
import { AppModel } from "../../model/appModel.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { Workspace } from "../../model/workspace.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { workspaceLocation } from "../../model/location.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import type { LiveAgentSession } from "../agent/sessions.js";
import { TerminalMoves } from "./terminalMoves.js";
import { bothRead, Refusal } from "../../model/refusal.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

const WORKSPACE = workspaceId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const AGENT = agentId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");

/** A Codex Agent an earlier DevHub ran in a terminal, whose move fails until `there`. */
function terminalAgent() {
	const model = new AppModel(
		new Workspace(
			WORKSPACE,
			workspaceLocation({ kind: "local", path: "/srv/api" }),
		),
	);
	addRunningAgent(
		model,
		WORKSPACE,
		AGENT,
		AgentProfile.create(
			agentProfileId("codex"),
			"Codex",
			"codex",
			"codex",
			[],
			new Map(),
		),
	);
	const live = [{ agentId: AGENT, runs: "cli" } as unknown as LiveAgentSession];
	const changed = vi.fn();
	const startAgain = vi.fn(() => Promise.resolve());
	/** Its host's files are there: nothing to move. */
	let there = false;
	const moves = new TerminalMoves(
		{
			model: () => model,
			machineOf: () => THIS_MACHINE,
			report: () => {},
			startChanged: changed,
		},
		{
			sessions: fakeOf("AgentSessions", {
				list: () => Promise.resolve(live),
				isLaunching: () => false,
			}),
			hosts: fakeOf("AgentHosts", {
				signInOf: () => undefined,
				machineOfAgent: () => "local",
				agentName: () => "Codex 1",
				stateDirectory: () => Promise.resolve("/state"),
				placeOf: () => ({
					agent: model.agent(AGENT),
					workspace: model.workspaceForAgent(AGENT),
					machine: THIS_MACHINE,
					runtime: {
						stat: () =>
							there
								? Promise.resolve("file")
								: Promise.reject(new Refusal("no answer")),
					},
				}),
			}),
			starts: fakeOf("AgentStarts", { startAgain }),
		},
	);
	return {
		moves,
		live,
		changed,
		startAgain,
		answer: () => {
			there = true;
		},
	};
}

describe("an Agent an earlier DevHub ran in a terminal", () => {
	it("says on its page why it could not be moved, until a Retry moves it", async () => {
		const { moves, live, changed, startAgain, answer } = terminalAgent();
		moves.takeOver(THIS_MACHINE, live);
		expect(moves.inRound(AGENT, true)).toEqual({ failure: undefined });
		await expect(moves.movedOver(THIS_MACHINE, AGENT)).rejects.toThrow(
			"no answer",
		);
		expect(moves.inRound(AGENT, true)).toMatchObject({
			failure: {
				code: "conversation_not_moved",
				reason: bothRead("no answer"),
			},
		});

		answer();
		moves.retry(AGENT);
		await moves.movedOver(THIS_MACHINE, AGENT);
		await moves.untilMoved(AGENT);
		expect(moves.inRound(AGENT, true)).toBeUndefined();
		expect(changed).toHaveBeenCalledTimes(3);
		expect(startAgain).not.toHaveBeenCalled();
	});

	it("is read as any other once its CLI ended, and nobody waits for it", async () => {
		const { moves, live } = terminalAgent();
		moves.takeOver(THIS_MACHINE, live);
		const waited = moves.untilMoved(AGENT);
		expect(moves.inRound(AGENT, false)).toBeUndefined();
		await waited;
		expect(moves.inRound(AGENT, true)).toBeUndefined();
	});

	it("is not looked for where this DevHub launched it", () => {
		const { moves, live } = terminalAgent();
		moves.launched(AGENT);
		moves.takeOver(THIS_MACHINE, live);
		expect(moves.inRound(AGENT, true)).toBeUndefined();
	});
});
