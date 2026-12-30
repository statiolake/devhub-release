import { anAgentId, aWorkspaceId, aPtyId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { AppModel } from "../../model/appModel.js";
import { codex, addRunningAgent } from "../../model/agents.testKit.js";
import { TerminalMoves } from "./terminalMoves.js";
import { bothRead, Refusal } from "../../model/refusal.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { localWorkspace } from "../../model/workspaces.testKit.js";

const WORKSPACE = aWorkspaceId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const AGENT = anAgentId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");

/**
 * A Codex Agent an earlier DevHub ran in a terminal, whose move fails until its
 * host's files are there (`answer`).
 */
function terminalAgent() {
	const model = new AppModel(localWorkspace("/srv/api", WORKSPACE));
	addRunningAgent(model, WORKSPACE, AGENT, codex);
	const live = [
		{
			ptyId: aPtyId("pty-agent"),
			agentId: AGENT,
			workspaceId: WORKSPACE,
			runs: "cli" as const,
			title: "",
		},
	];
	const changed = vi.fn();
	const startAgain = vi.fn(() => Promise.resolve());
	let there = false;
	const moves = new TerminalMoves(
		{
			model: () => model,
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
		await expect(
			moves.movedOver({ machine: THIS_MACHINE, agentId: AGENT }),
		).rejects.toThrow("no answer");
		expect(moves.inRound(AGENT, true)).toMatchObject({
			failure: {
				code: "conversation_not_moved",
				reason: bothRead("no answer"),
			},
		});

		answer();
		moves.retry(AGENT);
		await moves.movedOver({ machine: THIS_MACHINE, agentId: AGENT });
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
