/**
 * What a close asks first (`closeQuestions.ts`): the folder where it would
 * lose something, then what the model has to ask, each on its one sheet.
 */

import { anAgentId, anAgentProfileId } from "../../model/ids.testKit.js";
import type { WorkspaceRepository } from "../../model/workspaceRepository.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppOutcomeWire } from "../../ipc/appShell.js";
import type { UserIntent } from "../../model/intents.js";
import type { IntentOutcome } from "../../model/intents.js";
import {
	coordinatorFor,
	localWorkspace,
	scratchModel,
	wireOf,
} from "../../model/workspaces.testKit.js";
import type { AgentProfiles } from "./agentProfiles.js";
import { CloseQuestions } from "./closeQuestions.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { confirmationRequired } from "../../ipc/appShell.testKit.js";

const modals = vi.hoisted(() => ({
	openModal: vi.fn(),
	/** The person's act, taken as each begins. */
	act: vi.fn(() => ({ theirs: () => true, answered: () => undefined })),
}));
vi.mock("./shellWindow.js", () => ({ shellWindow: () => ({ modals }) }));

beforeEach(() => {
	vi.clearAllMocks();
});

const FOLDER = "/dev/api.worktrees/fix";
const worktree = (dirty?: boolean): Partial<WorkspaceRepository> => ({
	mainWorktree: "/dev/api",
	worktree: FOLDER,
	branch: "fix",
	...(dirty === undefined ? {} : { dirty }),
});

const ASKED = confirmationRequired(
	"550e8400-e29b-41d4-a716-4466554400c0",
	anAgentId("550e8400-e29b-41d4-a716-4466554400a0"),
	wireOf(scratchModel()),
);

function world(
	repository: Partial<WorkspaceRepository> | undefined,
	outcome = { kind: "updated" } as AppOutcomeWire,
	/** What is in the folder now, where the last round said otherwise. */
	now = repository,
) {
	let looked: typeof repository;
	const coordinator = coordinatorFor(scratchModel());
	const workspace = localWorkspace(FOLDER);
	coordinator.model.addWorkspace(workspace);
	const dispatched: UserIntent[] = [];
	const questions = new CloseQuestions({
		model: () => coordinator.model,
		repositories: () => ({
			of: () => (looked ?? repository) as WorkspaceRepository | undefined,
			checkoutLooked: async () => {
				looked = now;
			},
		}),
		homeOf: () => undefined,
		dispatch: async (intent) => {
			dispatched.push(intent);
			return {} as IntentOutcome;
		},
		profiles: () =>
			fakeOf<AgentProfiles>("AgentProfiles", {
				toSwitchTo: async (_: string, id: string) => ({ profile: { id } }),
			}),
		outcomeOf: () => outcome,
	});
	return { questions, workspace, dispatched };
}

describe("closing a Workspace", () => {
	it.each([
		["a folder that is no worktree is kept", undefined, "keep"],
		["a clean worktree is deleted", worktree(false), "remove"],
	] as const)("%s, and nothing is asked", async (_, repository, said) => {
		const { questions, workspace, dispatched } = world(repository);
		await questions.closeWorkspaceOrWorktree(workspace.id);
		expect(dispatched).toEqual([
			{
				type: "request_close_workspace",
				workspaceId: workspace.id,
				worktree: said,
				byPerson: true,
			},
		]);
		expect(modals.openModal).not.toHaveBeenCalled();
	});

	it.each([
		["with changes in it", worktree(true)],
		["DevHub has not read", worktree()],
	])("asks about a worktree %s before anything else", async (_, repository) => {
		const { questions, workspace, dispatched } = world(repository);
		await questions.closeWorkspaceOrWorktree(workspace.id);
		expect(dispatched).toEqual([]);
		expect(modals.openModal).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "worktree-close",
				workspaceId: workspace.id,
				branch: "fix",
			}),
			expect.anything(),
		);
	});

	it("does not ask about changes that are committed by now", async () => {
		const { questions, workspace, dispatched } = world(
			worktree(true),
			undefined,
			worktree(false),
		);
		await questions.closeWorkspaceOrWorktree(workspace.id);
		expect(dispatched).toMatchObject([{ worktree: "remove" }]);
		expect(modals.openModal).not.toHaveBeenCalled();
	});

	it("that the orchestrator holds too only lets go of it: the folder is not asked about", async () => {
		const { questions, workspace, dispatched } = world(worktree(true));
		workspace.setManaged(true);
		await questions.closeWorkspaceOrWorktree(workspace.id);
		expect(dispatched).toMatchObject([{ worktree: "keep" }]);
		expect(modals.openModal).not.toHaveBeenCalled();
	});

	it("puts the question the close then has on the sheet, once the folder's is answered", async () => {
		const { questions, workspace, dispatched } = world(worktree(true), ASKED);
		expect(await questions.answerWorktreeClose(workspace.id, "delete")).toBe(
			ASKED,
		);
		expect(dispatched).toMatchObject([{ worktree: "remove-anyway" }]);
		expect(modals.openModal).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "close-confirmation",
				purpose: ASKED.purpose,
			}),
			expect.anything(),
		);
	});
});

describe("switching an Agent's profile", () => {
	it("is a restart with that profile, asked about on the same sheet when it interrupts something", async () => {
		const { questions, dispatched } = world(undefined, ASKED);
		const agent = anAgentId("550e8400-e29b-41d4-a716-4466554400a0");
		await questions.switchProfile(agent, anAgentProfileId("claude-b"));
		expect(dispatched).toEqual([
			{ type: "restart_agent", agentId: agent, profile: { id: "claude-b" } },
		]);
		expect(modals.openModal).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "close-confirmation", agentId: agent }),
			expect.anything(),
		);
	});

	it("asks it of the act that began it, taken before anything is waited for", async () => {
		const { questions } = world(undefined, ASKED);
		const switching = questions.switchProfile(
			anAgentId("550e8400-e29b-41d4-a716-4466554400a0"),
			anAgentProfileId("claude-b"),
		);
		expect(modals.act).toHaveBeenCalledOnce();
		await switching;
		expect(modals.act).toHaveBeenCalledOnce();
		expect(modals.openModal).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "close-confirmation" }),
			modals.act.mock.results[0]?.value,
		);
	});
});
