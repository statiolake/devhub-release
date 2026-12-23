/**
 * A session gone on with in the worktree it ran in (`worktreeResume.ts`):
 * from the New Agent sheet's row and `/resume`, the folder opened, the
 * worktree made again when it was removed, and a session its CLI no longer
 * keeps refused before anything is made. Over real folders and a real git;
 * the opening of the folder is `folderOpens.test.ts`'s.
 */

import { fakeOf } from "../../model/fake.testKit.js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppOutcomeWire } from "../../ipc/appShell.js";

import type { Workspace } from "../../model/workspace.js";
import { AgentProfile } from "../../model/agentProfile.js";
import {
	agentId,
	agentProfileId,
	workspaceId,
	sessionId,
} from "../../model/ids.js";
import type { IntentOutcome } from "../../model/intents.js";
import type { AskedAgent, AskForAgent } from "./askedAgent.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { claudeProjectName } from "../agent/conversation/claude/sessionFiles.js";
import type { PastSession } from "../agent/conversation/sessionReading.js";
import { localRuntime } from "../runtime/registry.js";
import { wantedWorktree } from "./gitCheckouts.js";
import type { GitCommand } from "./git.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { WorktreeResume, type WorktreeResumePorts } from "./worktreeResume.js";

const WS = workspaceId("550e8400-e29b-41d4-a716-4466554400c0");

const GIT_ENV = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_SYSTEM: "/dev/null",
	GIT_AUTHOR_NAME: "DevHub Test",
	GIT_AUTHOR_EMAIL: "test@example.com",
	GIT_COMMITTER_NAME: "DevHub Test",
	GIT_COMMITTER_EMAIL: "test@example.com",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, {
		cwd,
		env: { ...process.env, ...GIT_ENV },
		stdio: "pipe",
	});

const codex = AgentProfile.create(
	agentProfileId("codex"),
	"Codex",
	"codex",
	"codex",
	[],
	new Map(),
);

/** What asking answers here: nothing reads it but the caller's `toBe`. */
const OUTCOME = {} as AppOutcomeWire;
const ASKED: AskedAgent = {
	id: agentId(randomUUID()),
	started: Promise.resolve({} as IntentOutcome),
};

const command: GitCommand = {
	runtime: localRuntime(),
	git: "git",
	addedEnvironment: GIT_ENV,
};

function world(ports: Partial<WorktreeResumePorts> = {}) {
	const model = scratchModel();
	const said: BoardNotice[] = [];
	const opened: { path: string; unfocused?: true }[] = [];
	const asked: AskForAgent[] = [];
	const resume = new WorktreeResume({
		model: () => model,
		notices: noticesInto(said),
		sessionsProfile: async () => ({ runtime: localRuntime(), profile: codex }),
		openWorktree: async (_location, worktree, to) => {
			const { path } = await wantedWorktree(command, worktree);
			opened.push({ path, ...(to === "nowhere" ? { unfocused: true } : {}) });
			return fakeOf<Workspace>("Workspace", { id: WS, root: path });
		},
		askForAgent: async (start) => {
			asked.push(start);
			return ASKED;
		},
		held: () => undefined,
		outcomeOf: () => OUTCOME,
		...ports,
	});
	return { model, said, opened, asked, resume };
}

let dir: string;
let repository: string;
let config: string;
beforeEach(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "devhub-elsewhere-")));
	repository = join(dir, "widget");
	config = join(dir, "claude");
	mkdirSync(repository);
	git(repository, "init", "-q", "-b", "main");
	git(repository, "commit", "-q", "--allow-empty", "-m", "first");
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

/** A Claude profile keeping its sessions under `config`. */
const claude: WorktreeResumePorts["sessionsProfile"] = async () => ({
	runtime: localRuntime(),
	profile: AgentProfile.create(
		agentProfileId("claude"),
		"Claude",
		"claude",
		"claude",
		[],
		new Map([["CLAUDE_CONFIG_DIR", config]]),
	),
});
const keep = (cwd: string, session: string) => {
	const project = join(config, "projects", claudeProjectName(cwd));
	mkdirSync(project, { recursive: true });
	writeFileSync(join(project, `${session}.jsonl`), "{}\n");
};
const branchOf = (folder: string) =>
	git(folder, "branch", "--show-current").toString().trim();
const headOf = (folder: string, ref = "HEAD") =>
	git(folder, "rev-parse", ref).toString().trim();
const start = (profileId: string, resume: string) => ({
	workspaceId: WS,
	profileId,
	resume,
});

describe("a session of another worktree", () => {
	it("goes on in that worktree's folder, opened as the person's; from the command line nothing is selected", async () => {
		const { opened, asked, resume } = world();
		const root = join(dir, "worktree");
		mkdirSync(root);
		const request = {
			place: { kind: "local", path: repository },
			profileId: "codex",
			session: sessionId("session-1"),
			worktree: { root, branch: "topic", present: true },
		} as const;

		expect(await resume.resumeSessionElsewhere(request)).toBe(ASKED);
		await resume.resumeSessionElsewhere(request, "none");

		expect(opened).toEqual([{ path: root }, { path: root, unfocused: true }]);
		expect(asked).toEqual([
			start("codex", "session-1"),
			{ ...start("codex", "session-1"), focus: "none" },
		]);
	});

	it("from `devhub --tell` goes on there or, one of the place itself, in the Workspace it is given, nothing selected", async () => {
		const { opened, asked, resume } = world();
		const root = join(dir, "worktree");
		mkdirSync(root);
		const here = vi.fn(async () => WS);
		const goOn = (session: Partial<PastSession>) =>
			resume.resumeUnfocused(
				{ kind: "local", path: repository },
				here,
				"codex",
				{ id: "session-1", ...session } as PastSession,
				undefined,
				undefined,
			);

		expect(
			await goOn({ worktree: { root, branch: "topic", present: true } }),
		).toBe(ASKED.id);
		expect(opened).toEqual([{ path: root, unfocused: true }]);
		expect(here).not.toHaveBeenCalled();

		expect(await goOn({})).toBe(ASKED.id);
		expect(opened).toHaveLength(1);
		expect(here).toHaveBeenCalledTimes(1);
		const unfocused = { ...start("codex", "session-1"), focus: "none" };
		expect(asked).toEqual([unfocused, unfocused]);
	});

	it("an open Agent is on goes to that Agent, with no worktree opened or made", async () => {
		const held = { ...ASKED };
		const { opened, asked, resume } = world({
			held: (session) => (session === "session-1" ? held : undefined),
		});
		expect(
			await resume.resumeSessionElsewhere({
				place: { kind: "local", path: repository },
				profileId: "codex",
				session: sessionId("session-1"),
				worktree: { root: join(dir, "gone"), present: false },
			}),
		).toBe(held);
		expect(opened).toEqual([]);
		expect(asked).toEqual([]);
	});

	it("from `/resume` in a GUI Agent goes on from that Agent's place and profile, and is refused of an Agent that is gone", async () => {
		const { model, opened, asked, resume } = world();
		const workspace = localWorkspace(repository);
		model.addWorkspace(workspace);
		const agent = agentId(randomUUID());
		model.addAgent(workspace.id, agent, codex);
		const root = join(dir, "worktree");
		mkdirSync(root);
		const session = {
			id: sessionId("session-1"),
			worktree: { root, branch: "topic", present: true },
		};

		await resume.resumeAgentSessionElsewhere(agent, session);

		expect(opened).toEqual([{ path: root }]);
		expect(asked).toEqual([start("codex", "session-1")]);
		await expect(
			resume.resumeAgentSessionElsewhere(agentId(randomUUID()), session),
		).rejects.toThrow("いません");
	});
});

describe("a session whose worktree was removed", () => {
	it("has it made again when its branch is gone too, on that branch cut again from the default branch, and goes on there", async () => {
		// A case seen in use: the row was offered, and by the time it is
		// chosen the worktree's branch has been deleted.
		const gone = join(dir, "widget_topic");
		keep(gone, "session-1");
		const { said, opened, resume } = world({ sessionsProfile: claude });

		expect(
			await resume.resumeElsewhereAnswered({
				place: { kind: "local", path: repository },
				profileId: "claude",
				session: sessionId("session-1"),
				worktree: { root: gone, branch: "topic", present: false },
				cwd: gone,
			}),
		).toBe(OUTCOME);

		expect(said).toEqual([]);
		expect(existsSync(gone)).toBe(true);
		expect(branchOf(gone)).toBe("topic");
		expect(headOf(gone)).toBe(headOf(repository, "main"));
		expect(opened).toEqual([{ path: gone }]);
	});

	it("has it made again when the session recorded no branch, on one named for its folder", async () => {
		const gone = join(dir, "widget_x");
		const { said, opened, resume } = world();

		expect(
			await resume.resumeElsewhereAnswered({
				place: { kind: "local", path: repository },
				profileId: "codex",
				session: sessionId("thread-1"),
				worktree: { root: gone, present: false },
			}),
		).toBe(OUTCOME);

		expect(said).toEqual([]);
		expect(branchOf(gone)).toBe("widget_x");
		expect(headOf(gone)).toBe(headOf(repository, "main"));
		expect(opened).toEqual([{ path: gone }]);
	});

	it("has none made, and is said once with no answer, when Claude no longer keeps the session", async () => {
		// The worktree could be made again, but there is nothing to go on
		// with in it: asked first, so no folder is made on the way to saying so.
		git(repository, "branch", "topic");
		const gone = join(dir, "widget_topic");
		const { said, opened, asked, resume } = world({
			sessionsProfile: claude,
		});

		expect(
			await resume.resumeElsewhereAnswered({
				place: { kind: "local", path: repository },
				profileId: "claude",
				session: sessionId("session-1"),
				worktree: { root: gone, branch: "topic", present: false },
				cwd: gone,
			}),
		).toBeUndefined();

		expect(opened).toEqual([]);
		expect(asked).toEqual([]);
		expect(existsSync(gone)).toBe(false);
		expect(said).toHaveLength(1);
		expect(said[0]!.summary).toBe("このセッションを続けられません。");
		expect(said[0]!.detail).toBe(
			`Claude にこのセッションの記録が残っていないため（${gone}）、会話を続けられません。新しいエージェントで始めてください。`,
		);
		expect(said[0]!.actions).toBeUndefined();
	});

	it("leaves any other failure to whoever asked", async () => {
		const { said, resume } = world({
			sessionsProfile: async () => {
				throw new Error("the machine did not answer");
			},
		});
		await expect(
			resume.resumeElsewhereAnswered({
				place: { kind: "local", path: repository },
				profileId: "claude",
				session: sessionId("session-1"),
				worktree: { root: join(dir, "widget_y"), branch: "y", present: false },
				cwd: join(dir, "widget_y"),
			}),
		).rejects.toThrow("the machine did not answer");
		expect(said).toHaveLength(0);
	});
});
