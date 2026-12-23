/** Stop, restart and close with every answer given with the request. */

import { describe, expect, it } from "vitest";
import {
	busy,
	CLEAN_INSPECTION,
	type CloseInspectionInputs,
} from "../../model/closeInspection.js";
import { defaultConfig } from "../../model/config.js";
import { agentId } from "../../model/ids.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import { confirmationId, type UserIntent } from "../../model/intents.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import {
	drawn,
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import type { WorkspaceRepositoryWire } from "../../ipc/repositoryStatus.js";
import type { TellCaller } from "../cli/tell/caller.js";
import {
	answeredCloses,
	openQuestionWords,
	type CloseAnswers,
} from "./answeredCloses.js";
import { toDomainProfile } from "./domainProfile.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a1");
const CONFIRM = confirmationId("550e8400-e29b-41d4-a716-4466554400c1");
const ROOT = "/src/app-12";

const BUSY: CloseInspectionInputs = {
	agents: { kind: "busy", count: 2 },
	terminalProcesses: { kind: "busy", count: 1 },
	unsavedEditors: { kind: "unsaved", tabs: ["main.ts", "README.md"] },
	looseCommits: { kind: "clean" },
	idle: { agents: 1, terminals: 1 },
};

const LOOSE: CloseInspectionInputs = {
	...CLEAN_INSPECTION,
	looseCommits: { kind: "busy", count: 2 },
};

/** A worktree as the watcher says it is. */
const worktree = (dirty: boolean | undefined) =>
	({
		mainWorktree: "/src/app",
		worktree: ROOT,
		branch: "12-fix",
		dirty,
	}) as WorkspaceRepositoryWire;

function answers(given: {
	folder?: CloseAnswers["folder"];
	ends?: Partial<CloseAnswers["ends"]>;
	by?: CloseAnswers["by"];
}): CloseAnswers {
	return {
		folder: given.folder,
		ends: {
			agents: false,
			terminalProcesses: false,
			unsavedEditors: false,
			...given.ends,
		},
		by: given.by ?? "devhub",
	};
}

const ALL = { agents: true, terminalProcesses: true, unsavedEditors: true };

/**
 * A Scratch, a Workspace with an Agent, and a coordinator that asks where
 * what it reads is not clean, then closes.
 */
function world(
	options: {
		readonly reads?: CloseInspectionInputs;
		/** What the coordinator reads, where something came up in between. */
		readonly later?: CloseInspectionInputs;
		readonly repository?: WorkspaceRepositoryWire;
		readonly status?: AgentStatus;
		readonly stops?: "worktree";
	} = {},
) {
	const model = scratchModel();
	const workspace = localWorkspace(ROOT);
	model.addWorkspace(workspace);
	addRunningAgent(
		model,
		workspace.id,
		AGENT,
		toDomainProfile(defaultConfig().agent_profiles[0]!),
	);
	model.setAgentStatus(AGENT, options.status ?? "idle");
	const reads = options.reads ?? CLEAN_INSPECTION;
	const later = options.later ?? reads;
	const sent: UserIntent[] = [];
	const did: string[] = [];
	const close = () => {
		if (options.stops !== undefined) {
			model.markWorkspaceCloseFailed(workspace.id, {
				step: options.stops,
				diagnostic: "cleanup_failed",
				detail: "変更が残っています。",
			});
			return;
		}
		model.agentExited(AGENT);
		model.closeWorkspace(workspace.id, drawn(model));
	};
	const closes = answeredCloses({
		model: () => model,
		repositoryStatus: () => ({
			of: () => options.repository,
			checkoutLooked: () => Promise.resolve(),
		}),
		closing: () => ({
			inspection: () => {
				did.push("read");
				return Promise.resolve(reads);
			},
		}),
		dispatch: (intent) => {
			sent.push(intent);
			const asks = {
				kind: "confirmation_required" as const,
				confirmationId: CONFIRM,
				snapshot: model.snapshot(),
			};
			if (intent.type === "request_close_agent" && options.status === "working")
				return Promise.resolve({
					...asks,
					purpose: { kind: "agent_close", agentId: AGENT },
				});
			if (intent.type === "restart_agent" && options.status === "working")
				return Promise.resolve({
					...asks,
					purpose: { kind: "agent_restart", agentId: AGENT },
				});
			if (
				intent.type === "request_close_workspace" &&
				later !== CLEAN_INSPECTION
			)
				return Promise.resolve({
					...asks,
					purpose: {
						kind: "workspace_close",
						inspection: {
							...later,
							workspaceId: workspace.id,
							workspaceLabel: "app-12",
						},
						worktree: intent.worktree,
					},
				});
			if (intent.type.endsWith("close_workspace")) close();
			return Promise.resolve({ kind: "updated", snapshot: model.snapshot() });
		},
	});
	return { closes, model, workspace, sent, did };
}

const types = (sent: readonly UserIntent[]) => sent.map(({ type }) => type);

describe("stopping an Agent", () => {
	it("asks nothing of an idle one, and answers the question of a busy one", async () => {
		const idle = world();
		expect(await idle.closes.closeAgent(AGENT)).toEqual({
			busy: false,
			retried: false,
		});
		expect(types(idle.sent)).toEqual(["request_close_agent"]);
		const busy = world({ status: "working" });
		expect(await busy.closes.closeAgent(AGENT)).toEqual({
			busy: true,
			retried: false,
		});
		expect(types(busy.sent)).toEqual([
			"request_close_agent",
			"confirm_close_agent",
		]);
	});

	it("says which loop and goal ended with it, and that a failed close was tried again", async () => {
		const { closes, model } = world();
		const agent = model.agent(AGENT)!;
		agent.observe({
			...agent.reading,
			loop: "CI を見る",
			goal: "テストを通す",
		});
		model.markAgentCloseFailed(AGENT, {
			step: "agents",
			diagnostic: "cleanup_failed",
		});
		expect(await closes.closeAgent(AGENT)).toEqual({
			busy: false,
			retried: true,
			standing: expect.stringMatching(
				/^繰り返し「CI を見る」と目標「テストを通す」も終わりました。/u,
			) as string,
		});
	});
});

it("restarts an Agent, its question answered", async () => {
	const { closes, sent } = world({ status: "working" });
	expect(await closes.restartAgent(AGENT)).toEqual({ busy: true });
	expect(types(sent)).toEqual(["restart_agent", "confirm_restart_agent"]);
});

describe("closing a Workspace", () => {
	it("with nothing to ask about is the window's one intent", async () => {
		const { closes, workspace, sent } = world();
		expect(await closes.closeWorkspace(workspace.id, answers({}))).toEqual({
			kind: "closed",
			worktree: "none",
			busyTerminalProcesses: 0,
			discarded: [],
		});
		expect(sent).toEqual([
			{
				type: "request_close_workspace",
				workspaceId: workspace.id,
				worktree: "keep",
			},
		]);
	});

	it("says every question left open, the folder first, and sends nothing", async () => {
		const { closes, workspace, sent } = world({
			reads: BUSY,
			repository: worktree(true),
		});
		const result = await closes.closeWorkspace(workspace.id, answers({}));
		if (result.kind !== "questions") throw new Error("closed");
		expect(result.questions.map(({ of }) => of)).toEqual([
			"folder",
			"agents",
			"terminalProcesses",
			"unsavedEditors",
		]);
		const said = result.questions.map(openQuestionWords);
		expect(said[0]).toMatch(
			/\/src\/app-12 \(12-fix\) を残すか消すか.*コミットしていない変更があり/u,
		);
		expect(said[3]).toMatch(/「main\.ts」.*「README\.md」/u);
		expect(sent).toEqual([]);
	});

	it("asks about what could not be read, and of nothing else", async () => {
		const { closes, workspace } = world({
			reads: {
				...CLEAN_INSPECTION,
				terminalProcesses: {
					kind: "unknown",
					diagnostic: "close_terminal_unknown",
				},
			},
		});
		expect(
			await closes.closeWorkspace(workspace.id, answers({})),
		).toMatchObject({
			kind: "questions",
			questions: [{ of: "terminalProcesses" }],
		});
	});

	it("gives the sheet's confirmation once every question is answered", async () => {
		const { closes, workspace, sent } = world({ reads: BUSY });
		expect(
			await closes.closeWorkspace(workspace.id, answers({ ends: ALL })),
		).toMatchObject({
			busyTerminalProcesses: 1,
			discarded: ["main.ts", "README.md"],
		});
		expect(types(sent)).toEqual([
			"request_close_workspace",
			"confirm_close_workspace",
		]);
	});

	it("leaves the confirmation unanswered when a question came up after it looked", async () => {
		const { closes, workspace, sent } = world({
			later: { ...CLEAN_INSPECTION, agents: { kind: "busy", count: 1 } },
		});
		expect(
			await closes.closeWorkspace(workspace.id, answers({})),
		).toMatchObject({ kind: "questions", questions: [{ of: "agents" }] });
		expect(types(sent)).toEqual(["request_close_workspace"]);
	});

	it.each([
		[true, "remove", "remove-anyway", "removed"],
		[undefined, "remove", "remove-anyway", "removed"],
		[false, "remove", "remove", "removed"],
		[true, "keep", "keep", "kept"],
	] as const)(
		"a worktree (dirty: %s) said to be %s'd goes as %s",
		async (dirty, folder, sentAs, said) => {
			const { closes, workspace, sent } = world({
				repository: worktree(dirty),
			});
			expect(
				await closes.closeWorkspace(workspace.id, answers({ folder })),
			).toMatchObject({ worktree: said });
			expect(sent).toMatchObject([{ worktree: sentAs }]);
		},
	);

	it("is checked to be the asker's once every question is answered, and sends nothing on a no", async () => {
		const asked: string[] = [];
		const by = {
			caller: undefined,
			permitted: () => {
				asked.push("asked");
				return Promise.reject(new Error("no"));
			},
		};
		const busy = world({ reads: BUSY });
		await busy.closes.closeWorkspace(busy.workspace.id, answers({ by }));
		expect(asked).toEqual([]);
		const clean = world();
		await expect(
			clean.closes.closeWorkspace(clean.workspace.id, answers({ by })),
		).rejects.toThrow("no");
		expect(asked).toEqual(["asked"]);
		expect(clean.sent).toEqual([]);
	});

	it("refuses Scratch, the Orchestrator row's, one that is closing and the asker's own, and reads nothing first", async () => {
		const { closes, model, workspace, sent, did } = world();
		const permitted = () => Promise.resolve();
		const own = (agent: string | undefined) => ({
			caller: {
				machine: "local",
				agentId: agent,
				workspaceId: String(workspace.id),
			} as TellCaller,
			permitted,
		});
		for (const agent of [String(AGENT), undefined])
			await expect(
				closes.closeWorkspace(workspace.id, answers({ by: own(agent) })),
			).rejects.toThrow(/の中で動いているので、閉じると自分も止まります/u);
		await expect(
			closes.closeWorkspace(model.scratchWorkspaceId, answers({})),
		).rejects.toThrow(/Scratch は今日のフォルダで、閉じられません/u);
		model.setOrchestratorRoot(ROOT);
		await expect(
			closes.closeWorkspace(workspace.id, answers({})),
		).rejects.toThrow(/Orchestrator の行そのもので、閉じられません/u);
		model.setOrchestratorRoot("/elsewhere");
		model.beginWorkspaceClose(workspace.id);
		await expect(
			closes.closeWorkspace(workspace.id, answers({})),
		).rejects.toThrow(/閉じている途中です/u);
		expect(did).toEqual([]);
		expect(sent).toEqual([]);
	});

	it("refuses to remove a folder that is no worktree", async () => {
		const { closes, workspace, sent } = world();
		await expect(
			closes.closeWorkspace(workspace.id, answers({ folder: "remove" })),
		).rejects.toThrow(/消すフォルダがありません/u);
		expect(sent).toEqual([]);
	});

	it("never takes commits no branch has, but those the person was told of", async () => {
		const remove = answers({ folder: "remove" });
		const seen = world({ reads: LOOSE, repository: worktree(true) });
		await expect(
			seen.closes.closeWorkspace(seen.workspace.id, remove),
		).rejects.toThrow(/コミットが 2 件.*git -C \/src\/app-12 branch/u);
		expect(seen.sent).toEqual([]);
		// One that came after the look: its confirmation is not given.
		const late = world({ later: LOOSE, repository: worktree(true) });
		await expect(
			late.closes.closeWorkspace(late.workspace.id, remove),
		).rejects.toThrow(/コミットが 2 件/u);
		expect(types(late.sent)).toEqual(["request_close_workspace"]);
		// Not known is not none.
		const unread = world({
			reads: {
				...CLEAN_INSPECTION,
				looseCommits: { kind: "unknown", diagnostic: "close_commits_unknown" },
			},
			repository: worktree(true),
		});
		await expect(
			unread.closes.closeWorkspace(unread.workspace.id, remove),
		).rejects.toThrow(/確かめられなかった/u);
		// Nor is it what the person was told of, however many that was.
		await expect(
			unread.closes.closeWorkspace(unread.workspace.id, remove, {
				told: busy(9),
			}),
		).rejects.toThrow(/確かめられなかった/u);
		expect(unread.sent).toEqual([]);
		const told = world({ reads: LOOSE, repository: worktree(true) });
		await expect(
			told.closes.closeWorkspace(told.workspace.id, remove, { told: busy(1) }),
		).rejects.toThrow(/コミットが 2 件/u);
		expect(
			await told.closes.closeWorkspace(told.workspace.id, remove, {
				told: busy(2),
			}),
		).toMatchObject({ worktree: "removed" });
	});

	it("says why it is still open when the close stopped at a step", async () => {
		const { closes, workspace } = world({ stops: "worktree" });
		await expect(
			closes.closeWorkspace(workspace.id, answers({})),
		).rejects.toThrow(
			/フォルダを削除する途中で閉じる処理が止まりました。変更が残っています。 ワークスペースは開いたまま/u,
		);
	});
});
