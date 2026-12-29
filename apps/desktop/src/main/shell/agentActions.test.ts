/**
 * What the person has DevHub say to an Agent (`agentActions.ts`): one of the
 * configured actions pressed, one that is due by itself, and the sheet it is
 * looked at on first.
 */

import { anAgentProfileId } from "../../model/ids.testKit.js";
import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import type { WorkspaceRepository } from "../../model/workspaceRepository.js";
import { anAct } from "../questions/questions.testKit.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentId } from "../../model/ids.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { defaultConfig } from "../../model/config.js";
import type { ConfiguredAgentAction } from "../../model/configTables/agentActions.js";
import { failureText } from "../../model/failure.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import type { InjectionRequest } from "./adapters.js";
import { toDomainProfile } from "./domainProfile.js";
import { servicesWith } from "./lateServices.testKit.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";

const modals = vi.hoisted(() => ({ openModal: vi.fn() }));
vi.mock("./shellWindow.js", () => ({ shellWindow: () => ({ modals }) }));

const { AgentActions } = await import("./agentActions.js");

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(console, "log").mockImplementation(() => undefined);
});

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");

const action = (
	id: string,
	more: Partial<ConfiguredAgentAction> = {},
): ConfiguredAgentAction => ({
	id,
	display_name: id,
	trigger: "commit",
	template: `${id} on {{BRANCH}}`,
	enabled: true,
	button: true,
	confirm_before_send: false,
	...more,
});

/** One idle Agent in the scratch Workspace, whose folder has something to commit. */
function world(
	actions: readonly ConfiguredAgentAction[],
	look: () => Promise<void> = () => Promise.resolve(),
) {
	let branch = "fix";
	const config = { ...defaultConfig(), agent_actions: [...actions] };
	const model = scratchModel();
	addRunningAgent(
		model,
		model.scratchWorkspaceId,
		AGENT,
		toDomainProfile(
			aConfiguredAgentProfile({
				id: anAgentProfileId("codex"),
				display_name: "Codex",
				kind: "codex",
				command: "codex",
			}),
		),
	);
	model.setAgentStatus(AGENT, "idle");
	const queued: InjectionRequest[] = [];
	const said: BoardNotice[] = [];
	const changed = vi.fn();
	const queueInjection = vi.fn((asked: InjectionRequest) => {
		queued.push(asked);
		return "injection-1";
	});
	const agentActions = new AgentActions({
		config: () => config,
		model: () => model,
		services: servicesWith({ agents: { adapter: { queueInjection } } }),
		notices: noticesInto(said),
		repositoryOf: () => ({ branch, dirty: true }) as WorkspaceRepository,
		look,
		agentCalled: () => "Codex 1",
		changed,
	});
	const renamed = (to: string) => {
		branch = to;
	};
	return {
		agentActions,
		model,
		queued,
		said,
		changed,
		queueInjection,
		renamed,
	};
}

describe("the actions a page offers", () => {
	it("are the ones turned on, in their order, each with its trigger", () => {
		const { agentActions } = world([
			action("tidy"),
			action("off", { enabled: false }),
			action("ship", { trigger: "push", button: false }),
		]);
		expect(agentActions.wire()).toEqual([
			{ id: "tidy", displayName: "tidy", trigger: "commit", button: true },
			{ id: "ship", displayName: "ship", trigger: "push", button: false },
		]);
	});
});

describe("an action pressed", () => {
	it("is said with what the button stood for, and no sheet", async () => {
		const { agentActions, queued } = world([action("tidy")]);
		await agentActions.run(AGENT, "tidy");
		expect(queued).toEqual([
			{
				agentId: AGENT,
				text: "tidy on fix",
				origin: "injection",
				review: false,
			},
		]);
		expect(modals.openModal).not.toHaveBeenCalled();
	});

	it("names what is so now, read again before it is said", async () => {
		const w = world([action("tidy")], async () => {
			w.renamed("fix-login");
		});
		await w.agentActions.run(AGENT, "tidy");
		expect(w.queued[0]?.text).toBe("tidy on fix-login");
	});

	it("is looked at first where it asks for that", async () => {
		const { agentActions, queued } = world([
			action("tidy", { confirm_before_send: true }),
		]);
		await agentActions.run(AGENT, "tidy");
		expect(queued[0]?.review).toBe(true);
		expect(modals.openModal).toHaveBeenCalledExactlyOnceWith(
			{
				kind: "injection-review",
				agentId: AGENT,
				injectionId: "injection-1",
				actionName: "tidy",
				text: "tidy on fix",
			},
			undefined,
		);
	});

	it("is looked at first, though it does not ask for that, where a variable has no value", async () => {
		const { agentActions, queued } = world([
			action("tidy", { template: "{{ISSUE_URL}} on {{BRANCH}}, {{MINE}}" }),
			action("own", { template: "{{MINE}} on {{BRANCH}}" }),
		]);
		await agentActions.run(AGENT, "own");
		expect(queued[0]).toMatchObject({ text: "{{MINE}} on fix", review: false });
		expect(modals.openModal).not.toHaveBeenCalled();
		await agentActions.run(AGENT, "tidy");
		expect(queued[1]?.review).toBe(true);
		expect(modals.openModal).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				kind: "injection-review",
				text: "{{ISSUE_URL}} on fix, {{MINE}}",
			}),
			undefined,
		);
	});

	it("is of the press that asked for it, though it was read again since", async () => {
		const { agentActions } = world([
			action("tidy", { confirm_before_send: true }),
		]);
		const act = anAct();
		await agentActions.run(AGENT, "tidy", act);
		expect(modals.openModal).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ kind: "injection-review" }),
			act,
		);
	});

	it.each([
		[
			"an Agent that has gone",
			agentId("550e8400-e29b-41d4-a716-4466554400ff"),
			"tidy",
			"動いていません",
		],
		["an action the settings do not name", AGENT, "other", "`other`"],
		["one turned off", AGENT, "off", "`off`"],
	])("is refused in words for %s", async (_, agent, id, words) => {
		const { agentActions, queued } = world([
			action("tidy"),
			action("off", { enabled: false }),
		]);
		const refused: unknown = await agentActions
			.run(agent, id)
			.catch((error: unknown) => error);
		expect(failureText(refused)).toContain(words);
		expect(queued).toEqual([]);
	});
});

describe("an action ticked as automatic", () => {
	it("is said once when it is due, and the pages hear that it waits", async () => {
		const { agentActions, model, queued, changed } = world([action("tidy")]);
		agentActions.runDue();
		expect(queued).toEqual([]);

		model.setAgentAutomaticAction(AGENT, "tidy", true);
		agentActions.runDue();
		await vi.waitFor(() => {
			expect(changed).toHaveBeenCalledTimes(1);
		});
		agentActions.runDue();
		expect(queued.map((one) => one.text)).toEqual(["tidy on fix"]);
	});

	it("says so when it could not be sent, naming the Agent", async () => {
		const { agentActions, model, said, changed, queueInjection } = world([
			action("tidy"),
		]);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		queueInjection.mockImplementation(() => {
			throw new Error("the queue is closed");
		});
		model.setAgentAutomaticAction(AGENT, "tidy", true);
		agentActions.runDue();
		await vi.waitFor(() => {
			expect(said).toHaveLength(1);
		});
		expect(said[0]?.summary).toBe("Codex 1 の自動アクションに失敗しました。");
		expect(changed).not.toHaveBeenCalled();
	});
});
