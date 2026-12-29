/**
 * An Issue assigned (`issueAssignments.ts`): what is refused before anything
 * is opened, and what the sheet's and the command line's ways share.
 */

import { itemAt } from "../../model/github.testKit.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import { codex } from "../../model/agents.testKit.js";
import { describe, expect, it } from "vitest";
import { defaultConfig, type Config } from "../../model/config.js";
import { agentId, workspaceId } from "../../model/ids.js";
import {
	requestedLocation,
	type IntentOutcome,
	type UserIntent,
} from "../../model/intents.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import type { AskForAgent } from "./askedAgent.js";
import { IssueAssignments, issuePromptReview } from "./issueAssignments.js";
import { DEFAULT_ACTION_ID } from "../../model/agentActions.js";

const WS = workspaceId("550e8400-e29b-41d4-a716-446655440000");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const ISSUE = "https://github.com/example/widget/issues/7";
const PLACE = { kind: "local", path: "/dev/widget" } as const;

/** Two profiles, one of the person's own command, and one Issue action. */
function config(template = "Work on {{ISSUE_URL}}"): Config {
	const config = defaultConfig();
	const [profile] = config.agent_profiles;
	const [action] = config.agent_actions;
	if (profile === undefined || action === undefined)
		throw new Error("the defaults have no profile or no action");
	return {
		...config,
		agent_profiles: [
			{
				...profile,
				id: anAgentProfileId("codex"),
				kind: "codex",
				display_name: "Codex",
			},
			{
				...profile,
				id: anAgentProfileId("mine"),
				kind: "custom",
				display_name: "Mine",
			},
		],
		agent_actions: [
			{
				...action,
				id: "start",
				trigger: "issue",
				enabled: true,
				confirm_before_send: true,
				template,
			},
		],
	};
}

function world(template?: string, opened = Promise.resolve(WS)) {
	const model = scratchModel();
	model.addWorkspace(localWorkspace("/dev/widget", WS));
	const did: string[] = [];
	const worktrees: object[] = [];
	const asked: AskForAgent[] = [];
	const dispatched: UserIntent[] = [];
	const said: { readonly review: boolean; readonly issue: string }[] = [];
	const started = Promise.resolve({} as IntentOutcome);
	const issues = new IssueAssignments({
		itemNow: (item) => item,
		config: () => config(template),
		model: () => model,
		launchEnvironment: () => ({}),
		gitCommand: () => Promise.reject(new Error("no git is asked")),
		dispatch: (intent) => {
			dispatched.push(intent);
			return started;
		},
		openFolder: ({ to, by, worktree }) => {
			did.push(`opened: ${to}`);
			if (worktree !== undefined) worktrees.push({ ...worktree, who: by });
			return Promise.resolve({ id: WS, opened });
		},
		sayEnd: () => {
			did.push("said");
		},
		worktrees: {
			expected: (place) => requestedLocation(place),
			fetchFor: () => "fetched",
		},
		askForAgent: (start) => {
			asked.push(start);
			model.addAgent(WS, AGENT, codex);
			return Promise.resolve({ id: AGENT, started });
		},
		sayToAgent: (_agent, _kind, _action, values, review) => {
			said.push({ review, issue: values["ISSUE_URL"] ?? "" });
		},
	});
	return { model, issues, did, worktrees, asked, dispatched, said };
}

describe("an Issue assigned", () => {
	it("opens its folder, starts the Agent chosen, links it and tells it", async () => {
		const { issues, did, asked, dispatched, said } = world();
		const done = await issues.assign({
			item: itemAt(ISSUE),
			place: PLACE,
			profileId: anAgentProfileId("codex"),
			actionId: "start",
		});
		expect(done).toMatchObject({ workspaceId: WS, agentId: AGENT });
		expect(did).toEqual(["opened: agent"]);
		expect(asked).toMatchObject([{ workspaceId: WS, profileId: "codex" }]);
		expect(dispatched).toMatchObject([
			{ type: "set_agent_meta", agentId: AGENT, value: ISSUE },
		]);
		expect(said).toEqual([{ review: true, issue: ISSUE }]);
	});

	it("from the command line moves nothing on screen and draws no sheet", async () => {
		const { issues, did, asked, said } = world();
		await issues.assign(
			{
				item: itemAt(ISSUE),
				place: PLACE,
				profileId: anAgentProfileId("codex"),
				actionId: "start",
			},
			{ review: false, focus: "none" },
		);
		expect(did).toEqual(["opened: nowhere"]);
		expect(asked).toMatchObject([{ focus: "none" }]);
		expect(said).toEqual([{ review: false, issue: ISSUE }]);
	});

	it("with the editor only starts no Agent", async () => {
		const { issues, did, asked } = world();
		const done = await issues.assign({
			item: itemAt(ISSUE),
			place: PLACE,
			editorOnly: true,
		});
		expect(done.agentId).toBeUndefined();
		expect(did).toEqual(["opened: workspace", "said"]);
		expect(asked).toEqual([]);
	});

	it("is refused, with nothing opened, for an Agent that cannot be told what to do", async () => {
		const { issues, did, asked } = world();
		await expect(
			issues.assign({
				item: itemAt(ISSUE),
				place: PLACE,
				profileId: anAgentProfileId("mine"),
				actionId: "start",
			}),
		).rejects.toThrow("「Mine」");
		expect([did, asked]).toEqual([[], []]);
	});

	it("is refused when another assignment put an Agent on it while the folder opened", async () => {
		let open: () => void = () => undefined;
		const { model, issues, asked } = world(
			undefined,
			new Promise((resolve) => {
				open = () => {
					resolve(WS);
				};
			}),
		);
		const assigning = issues.assign({
			item: itemAt(ISSUE),
			place: PLACE,
			profileId: anAgentProfileId("codex"),
		});
		model.addAgent(WS, AGENT, codex);
		model.setAgentMeta(AGENT, "issue", ISSUE);
		open();
		await expect(assigning).rejects.toThrow("にはもうエージェント");
		expect(asked).toEqual([]);
	});

	it("without a branch works in the clone as it stands", async () => {
		const { issues } = world();
		await expect(
			issues.prepareFolder({ item: itemAt(ISSUE), place: PLACE }),
		).resolves.toEqual({ place: PLACE, origin: undefined });
	});

	it("on a branch opens its worktree's Workspace, nothing selected, and answers where it is and what its fetch came to", async () => {
		const { issues, did, worktrees } = world();
		await expect(
			issues.prepareFolder({
				item: itemAt(ISSUE),
				place: PLACE,
				branch: "feature/7-wip",
			}),
		).resolves.toMatchObject({
			place: PLACE,
			origin: "fetched",
			workspaceId: WS,
		});
		expect(did).toEqual(["opened: nowhere"]);
		expect(worktrees).toMatchObject([
			{
				clone: PLACE.path,
				work: { kind: "issue", number: 7 },
				branch: "feature/7-wip",
				who: { byPerson: true },
			},
		]);
	});
});

describe("the first message of an Issue's agent", () => {
	it("with a variable that has no value is refused before anything is started, where no sheet is drawn", async () => {
		const { issues, did, asked, said } = world("Work on {{BRANCH}}");
		const request = {
			item: itemAt(ISSUE),
			place: PLACE,
			profileId: anAgentProfileId("codex"),
			actionId: "start",
		};
		await expect(
			issues.assign(request, { review: false, focus: "none" }),
		).rejects.toThrow("{{BRANCH}}");
		expect(did).toEqual([]);
		expect(asked).toEqual([]);
		// The window's own goes on: its sheet says it (`AgentActions.say`).
		await issues.assign(request);
		expect(said).toHaveLength(1);
	});

	const shipped = defaultConfig().agent_actions.find(
		(action) => action.id === DEFAULT_ACTION_ID,
	)!;

	it("is reviewed only when the action asks and the window is the caller", () => {
		expect(issuePromptReview(shipped)).toBe(shipped.confirm_before_send);
		expect(issuePromptReview({ confirm_before_send: true })).toBe(true);
		expect(issuePromptReview({ confirm_before_send: false })).toBe(false);
		// `devhub --tell`: the command is the decision.
		expect(issuePromptReview(shipped, { review: false })).toBe(false);
	});
});
