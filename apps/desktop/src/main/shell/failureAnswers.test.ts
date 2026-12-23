/**
 * What is done when a failure's button is pressed (`failureAnswers.ts`): only
 * what the failure the Agent has now still offers, and a Workspace's machine
 * before its folder.
 */

import { describe, expect, it, vi } from "vitest";
import type { AgentFailure } from "../../model/agentFailure.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { Workspace, type WorkspaceState } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import type { UserIntent } from "../../model/intents.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import type { CliTerminals } from "./agentCliTerminal.js";
import { FailureAnswers } from "./failureAnswers.js";
import { servicesWith } from "./lateServices.testKit.js";
import { quietNotices } from "./notices.testKit.js";
import { machineOfHost } from "../../model/machineId.js";

const pickFolder = vi.hoisted(() => vi.fn<() => Promise<string | undefined>>());
vi.mock("./workspaceOpeningCalls.js", () => ({ pickFolder }));

const WS = workspaceId("550e8400-e29b-41d4-a716-4466554400c0");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");

/** An Agent, where `agent` or `failure` says so, and a Workspace on a host in `state`. */
function world({
	failure,
	agent = failure !== undefined,
	state,
	reached = true,
}: {
	readonly failure?: AgentFailure;
	/** An Agent is open; `failure`: it has this one. */
	readonly agent?: boolean;
	readonly state?: WorkspaceState;
	readonly reached?: boolean;
} = {}) {
	const model = scratchModel();
	model.addWorkspace(
		new Workspace(
			WS,
			workspaceLocation({ kind: "ssh", host: "example.com", path: "/srv/api" }),
			state?.kind === "failed" ? { stays: true } : undefined,
		),
	);
	if (state?.kind === "failed") model.workspaceOpeningFailed(WS, state.detail);
	if (state?.kind === "unavailable")
		model.markWorkspaceUnavailable(WS, state.reason);
	if (agent)
		addRunningAgent(
			model,
			WS,
			AGENT,
			AgentProfile.create(
				agentProfileId("claude"),
				"Claude",
				"claude",
				"claude",
			),
		);
	if (failure !== undefined) model.agent(AGENT)?.fail(failure);
	const followAgain = vi.fn(() => Promise.resolve());
	const restartAgent = vi.fn(() => Promise.resolve());
	const restartUnasked = vi.fn(() => Promise.resolve({ busy: false }));
	const reach = vi.fn(() => Promise.resolve(reached));
	const again = vi.fn();
	const dispatched: UserIntent[] = [];
	const answers = new FailureAnswers({
		model: () => model,
		services: servicesWith({
			agents: {
				conversations: { of: async () => ({ followAgain }) },
				retryStart: () => undefined,
			},
		}),
		notices: quietNotices(),
		machines: { reach },
		openings: { again },
		closeQuestions: { closeAgent: vi.fn(), restartAgent },
		closes: { restartAgent: restartUnasked },
		dispatch: async (intent) => dispatched.push(intent),
		dispatchOwn: (intent) => dispatched.push(intent),
		session: async () => undefined,
		terminals: {} as CliTerminals,
	});
	return {
		answers,
		followAgain,
		restartAgent,
		restartUnasked,
		reach,
		again,
		dispatched,
	};
}

const LOST = { code: "conversation_failed", retryable: true } as const;

describe("a Workspace whose folder is looked for", () => {
	it("is where the person picked, and as it was when they picked none", async () => {
		const { answers, dispatched } = world();
		const locate = answers.commandActs["locate-workspace"];
		pickFolder.mockResolvedValueOnce(undefined);
		await locate({ kind: "locate-workspace", workspaceId: WS });
		expect(dispatched).toEqual([]);
		pickFolder.mockResolvedValueOnce("/home/user/api");
		await locate({ kind: "locate-workspace", workspaceId: WS });
		expect(dispatched).toMatchObject([
			{ type: "locate_workspace", workspaceId: WS, path: "/home/user/api" },
		]);
	});
});

describe("a remedy pressed", () => {
	it("is carried out while the failure offers it", async () => {
		const { answers, followAgain } = world({ failure: LOST });
		await answers.answer(AGENT, "follow_again");
		expect(followAgain).toHaveBeenCalledTimes(1);
	});

	it("does nothing once the failure is over, or is another that does not offer it", async () => {
		const over = world({ agent: true });
		await over.answers.answer(AGENT, "follow_again");
		expect(over.followAgain).not.toHaveBeenCalled();
		const another = world({ failure: LOST });
		await another.answers.answer(AGENT, "restart");
		expect(another.restartAgent).not.toHaveBeenCalled();
	});

	it("on an Agent that is no longer open is refused in the person's words", async () => {
		const { answers, reach } = world();
		await expect(answers.startAgain(AGENT)).rejects.toMatchObject({
			wire: {
				code: "request_refused",
				detail: "このエージェントはもう開いていません。",
			},
		});
		expect(reach).not.toHaveBeenCalled();
	});
});

describe("a stopped member tried again", () => {
	it("whose turn failed is restarted on its session, asking nobody", async () => {
		const { answers, restartAgent, restartUnasked } = world({ agent: true });
		await answers.retryStopped(AGENT);
		expect(restartUnasked).toHaveBeenCalledWith(AGENT);
		expect(restartAgent).not.toHaveBeenCalled();
	});

	it("whose machine failed DevHub is followed again, not restarted", async () => {
		const { answers, followAgain, restartUnasked } = world({ failure: LOST });
		await answers.retryStopped(AGENT);
		expect(followAgain).toHaveBeenCalledTimes(1);
		expect(restartUnasked).not.toHaveBeenCalled();
	});

	it("is started again where its notice would", async () => {
		const { answers, dispatched, restartUnasked } = world({
			failure: { code: "conversation_not_moved" },
		});
		await answers.retryStopped(AGENT);
		expect(dispatched).toEqual([{ type: "reconcile_agent", agentId: AGENT }]);
		expect(restartUnasked).not.toHaveBeenCalled();
	});

	it("is not started where the notice offers no retry, and says why", async () => {
		for (const [failure, why] of [
			[{ code: "conversation_protocol_mismatch" }, /読み取れない行/u],
			[{ code: "conversation_failed" }, /追跡を止めたため/u],
			[
				{
					code: "machine_sign_in",
					signIn: { state: "waiting", host: "example.com" },
				},
				/サインインを待っている/u,
			],
		] as const) {
			const { answers, followAgain, restartUnasked, reach } = world({
				failure,
			});
			await expect(answers.retryStopped(AGENT)).rejects.toThrow(why);
			expect(followAgain).not.toHaveBeenCalled();
			expect(restartUnasked).not.toHaveBeenCalled();
			expect(reach).not.toHaveBeenCalled();
		}
		await expect(world().answers.retryStopped(AGENT)).rejects.toThrow(
			/もう開いていません/u,
		);
	});
});

describe("a machine that is connected again", () => {
	it("has the Agents on it followed again, and no other's", async () => {
		const { answers, followAgain } = world({ failure: LOST });
		answers.followAgainOn(machineOfHost("other.example.com"));
		await Promise.resolve();
		expect(followAgain).not.toHaveBeenCalled();
		answers.followAgainOn(machineOfHost("example.com"));
		await vi.waitFor(() => {
			expect(followAgain).toHaveBeenCalledTimes(1);
		});
	});
});

describe("a Workspace asked for again", () => {
	it("that is not open is opened again, its machine reached meanwhile", async () => {
		const { answers, again, reach } = world({
			state: { kind: "failed", detail: "" },
		});
		await answers.retryWorkspace(WS);
		expect(reach).toHaveBeenCalledWith("ssh:example.com");
		expect(again).toHaveBeenCalledWith(WS);
	});

	it.each([
		[true, 1],
		[false, 0],
	])(
		"whose folder was not there is looked for once its machine answers (%s)",
		async (reached, asked) => {
			const { answers, dispatched } = world({
				state: { kind: "unavailable", reason: "root_missing" },
				reached,
			});
			await answers.retryWorkspace(WS);
			expect(dispatched).toHaveLength(asked);
		},
	);
});
