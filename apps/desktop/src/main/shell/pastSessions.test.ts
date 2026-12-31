import {
	anAgentId,
	anAgentProfileId,
	aWorkspaceId,
} from "../../model/ids.testKit.js";
import { codex } from "../../model/agents.testKit.js";
import type { PastSession } from "../../model/pastSession.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type SessionId, sessionId } from "../../model/ids.js";
import type { RequestedLocation } from "../../model/location.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { Refusal } from "../../model/refusal.js";
import type { PastSessionsPorts } from "./pastSessions.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { machineOfHost } from "../../model/machineId.js";

const list = vi.fn();
const present = vi.fn();
const look = vi.fn();
vi.mock("../agent/conversation/resume.js", async (original) => ({
	...(await original<typeof import("../agent/conversation/resume.js")>()),
	listPastSessions: (...asked: unknown[]): unknown => list(...asked),
	sessionPresent: (...asked: unknown[]): unknown => present(...asked),
	previewPastSession: (...asked: unknown[]): unknown => look(...asked),
}));

const { PastSessions } = await import("./pastSessions.js");

beforeEach(() => {
	vi.resetAllMocks();
});

const session = (
	id: SessionId,
	more: Partial<PastSession> = {},
): PastSession => ({
	id,
	title: `about ${id}`,
	updatedAt: 1,
	cwd: "/projects/app",
	branch: undefined,
	resumableHere: true,
	...more,
});

const RUNTIME = { id: "local" };
const CONTEXT = { repository: undefined };

function world() {
	const model = scratchModel();
	const workspace = localWorkspace("/projects/app");
	model.addWorkspace(workspace);
	const asked: { place: RequestedLocation; profileId: string }[] = [];
	const listed = [
		{ id: "claude", kind: "claude", displayName: "Claude" },
		{ id: "codex", kind: "codex", displayName: "Codex" },
		{ id: "shell", kind: "custom", displayName: "Shell" },
	];
	const past = new PastSessions({
		model: () => model,
		profiles: fakeOf<PastSessionsPorts["profiles"]>("AgentProfiles", {
			wire: () => ({ profiles: listed }),
			forSessions: async (place: RequestedLocation, profileId: string) => {
				asked.push({ place, profileId });
				return { runtime: RUNTIME, profile: { kind: profileId } };
			},
		}),
		listing: async () => CONTEXT,
	});
	return { past, workspace, asked, model, listed };
}

describe("the sessions of a folder", () => {
	it("are asked of the profile's CLI on the folder's machine, with what DevHub knows of them", async () => {
		const { past, asked } = world();
		const place = {
			kind: "ssh",
			host: "example.com",
			path: "/srv/app",
		} as const;
		list.mockResolvedValue([session(sessionId("s1"))]);
		expect(await past.listed(place, anAgentProfileId("claude"))).toEqual([
			session(sessionId("s1")),
		]);
		expect(asked).toEqual([{ place, profileId: "claude" }]);
		expect(list).toHaveBeenCalledExactlyOnceWith(
			{ runtime: RUNTIME, profile: { kind: "claude" } },
			"/srv/app",
			"here",
			CONTEXT,
		);
		await past.listed(place, anAgentProfileId("claude"), "everywhere");
		expect(list.mock.lastCall?.[2]).toBe("everywhere");
	});

	it("say whether one is kept, and what was last said in it", async () => {
		const { past, asked } = world();
		present.mockResolvedValue(true);
		expect(
			await past.kept(
				{ machine: machineOfHost("example.com"), root: "/srv/app" },
				anAgentProfileId("codex"),
				sessionId("s1"),
			),
		).toBe(true);
		expect(asked).toEqual([
			{
				place: { kind: "ssh", host: "example.com", path: "/srv/app" },
				profileId: "codex",
			},
		]);
		look.mockResolvedValue([]);
		await past.preview(
			{ kind: "local", path: "/projects/app" },
			anAgentProfileId("claude"),
			sessionId("s1"),
			"/projects/app/deep",
		);
		expect(look).toHaveBeenCalledExactlyOnceWith(
			{ runtime: RUNTIME, profile: { kind: "claude" } },
			"s1",
			"/projects/app/deep",
		);
	});
});

describe("the sessions of a Workspace", () => {
	it("are every CLI's that keeps any, newest first, the ones that go on there alone", async () => {
		const { past, workspace, asked } = world();
		list.mockImplementation(
			async ({ profile }: { profile: { kind: string } }) =>
				profile.kind === "claude"
					? [
							session(sessionId("old"), { updatedAt: 1, branch: "fix" }),
							session(sessionId("elsewhere"), { resumableHere: false }),
							session(sessionId("worktree"), {
								worktree: { path: "/projects/app.worktrees/x" },
							} as Partial<PastSession>),
						]
					: [
							session(sessionId("new"), {
								updatedAt: 2,
								agentName: "Reviewer",
							}),
						],
		);
		const { sessions, unread } = await past.ofWorkspace(workspace.id);
		expect(
			sessions.map(({ title, detail, row }) => [title, detail, row.sessionId]),
		).toEqual([
			["Reviewer", "about new · Codex", "new"],
			["about old", "Claude · fix", "old"],
		]);
		expect(unread).toEqual([]);
		expect(asked.map((one) => one.profileId)).toEqual(["claude", "codex"]);
	});

	it("are one row for an open Agent whose records two profiles share: its own profile's", async () => {
		const { past, workspace, model } = world();
		const agentId = anAgentId("550e8400-e29b-41d4-a716-4466554400b1");
		model.addAgent(workspace.id, agentId, codex);
		list.mockResolvedValue([
			session(sessionId("open"), { updatedAt: 2, liveAgentId: agentId }),
			session(sessionId("cleared"), { updatedAt: 1, liveAgentId: agentId }),
			session(sessionId("closed")),
		]);
		const { sessions } = await past.ofWorkspace(workspace.id);
		expect(
			sessions.map(({ profileId: profile, open, row }) => [
				profile,
				open,
				row.sessionId,
			]),
		).toEqual([
			["codex", true, "open"],
			["claude", false, "closed"],
			["codex", false, "closed"],
		]);
	});

	it("list a session no Agent runs once, though two profiles of one CLI have it: the first's", async () => {
		const { past, workspace, listed } = world();
		listed.splice(1, 1, {
			id: "claude-other",
			kind: "claude",
			displayName: "Claude (other)",
		});
		// Each listing is a reading of its own.
		list.mockImplementation(async () => [session(sessionId("closed"))]);
		const { sessions } = await past.ofWorkspace(workspace.id);
		expect(
			sessions.map(({ profileId: profile, row }) => [profile, row.sessionId]),
		).toEqual([["claude", "closed"]]);
	});

	it("are one row for a session every Claude account's listing has: the account's that holds it", async () => {
		const { past, workspace } = world();
		list.mockResolvedValue([session(sessionId("moved"), { account: "codex" })]);
		const { sessions } = await past.ofWorkspace(workspace.id);
		expect(
			sessions.map(({ profileId: profile, row }) => [profile, row.sessionId]),
		).toEqual([["codex", "moved"]]);
	});

	it("say of a CLI that could not be asked why, beside the others'", async () => {
		const { past, workspace } = world();
		list.mockImplementation(
			async ({ profile }: { profile: { kind: string } }) => {
				if (profile.kind === "codex")
					throw new Refusal(
						"codex is not installed",
						"codex が見つかりません。",
					);
				return [session(sessionId("s1"))];
			},
		);
		const { sessions, unread } = await past.ofWorkspace(workspace.id);
		expect(sessions).toHaveLength(1);
		expect(unread).toEqual([
			{
				profile: "codex",
				cli: "Codex",
				// The person's words alone: the row is theirs.
				reason: "codex が見つかりません。",
			},
		]);
	});

	it("are none for one that is gone", async () => {
		const { past } = world();
		expect(
			await past.ofWorkspace(
				aWorkspaceId("550e8400-e29b-41d4-a716-4466554400d9"),
			),
		).toEqual({ sessions: [], unread: [] });
		expect(list).not.toHaveBeenCalled();
	});
});
