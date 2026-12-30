import { anOperationId, aWorkspaceId } from "../../model/ids.testKit.js";
import type { EffectOf } from "../../model/coordinator.js";
import { describe, expect, it, vi } from "vitest";
import { CLEAN } from "../../model/closeInspection.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { operationToken, type ProviderEvent } from "../../model/intents.js";
import { Refusal } from "../../model/refusal.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { unreachableFailure } from "../runtime/sshFailures.js";
import { servicesWith } from "./lateServices.testKit.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import type { RecentlyClosed } from "./recentlyClosed.js";
import { WorkspaceClosing } from "./workspaceClosing.js";
import type { Containers } from "./workspaceContainers.js";
import { FORCED_STEP_TIMEOUT_MS } from "./cleanupDeadline.js";
import { fakeOf } from "../../model/fake.testKit.js";

vi.mock("../runtime/registry.js", async (original) => ({
	...(await original<typeof import("../runtime/registry.js")>()),
	runtimeById: () => ({
		id: "ssh:example.com",
		names: { host: "example.com" },
	}),
	runtimeFor: () => ({ id: "ssh:example.com", names: { host: "example.com" } }),
}));

const WS = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400c0");
const TOKEN = operationToken(
	anOperationId("550e8400-e29b-41d4-a716-000000000001"),
	1,
);

/** On a host, whose two session steps end as `agents` and `terminals` do. */
function setup({
	agents = async () => undefined,
	terminals = async () => undefined,
	save = async () => undefined,
	unsaved = () => [],
}: {
	readonly agents?: () => Promise<unknown>;
	readonly terminals?: () => Promise<unknown>;
	readonly save?: () => Promise<void>;
	readonly unsaved?: () => readonly string[];
} = {}) {
	const did: string[] = [];
	const accepted: ProviderEvent[] = [];
	const noted: BoardNotice[] = [];
	const model = scratchModel();
	model.addWorkspace(
		new Workspace(
			WS,
			workspaceLocation({ kind: "ssh", host: "example.com", path: "/srv/api" }),
		),
	);
	const gitCommand = vi.fn(() => Promise.reject(new Error("no git here")));
	const closing = new WorkspaceClosing({
		model: () => model,
		services: servicesWith({
			agents: {
				adapter: {
					closeWorkspaceAgents: () => {
						did.push("agents");
						return agents();
					},
				},
			},
			terminals: {
				adapter: {
					inspect: async () => ({ processes: CLEAN }),
					closeWorkspaceTerminals: () => {
						did.push("terminals");
						return terminals();
					},
				},
			},
			sweeper: { leftOn: (machine: string) => did.push(`sweep ${machine}`) },
		}),
		recentlyClosed: fakeOf<RecentlyClosed>("RecentlyClosed", {
			closedWorkspaceEntry: async () => {
				did.push("read what reopening needs");
				return {};
			},
			rememberClosedEntry: () => did.push("remembered"),
		}),
		containers: {} as Containers,
		notices: noticesInto(noted),
		repositories: () => ({ of: () => undefined }),
		unsaved,
		save: () => {
			did.push("files");
			return save();
		},
		gitCommand,
		worktreeRemoved: () => did.push("worktree written down"),
		accept: (event) => {
			did.push("said");
			accepted.push(event);
		},
	});
	return { closing, did, accepted, noted, gitCommand };
}

const closes = (
	worktree: EffectOf<"close_workspace">["worktree"],
	save: boolean,
	force = false,
): EffectOf<"close_workspace"> => ({
	kind: "close_workspace",
	token: TOKEN,
	workspaceId: WS,
	worktree,
	looseCommits: CLEAN,
	unsavedEditors: CLEAN,
	save,
	force,
});

describe("closing a Workspace", () => {
	it("reads what goes with its worktree before anything stops: unread, nothing has", async () => {
		const { closing, did, accepted, gitCommand } = setup();
		expect((await closing.inspection(WS, "keep")).looseCommits).toEqual(CLEAN);
		expect(gitCommand).not.toHaveBeenCalled();
		expect((await closing.inspection(WS, "remove")).looseCommits).toMatchObject(
			{ kind: "unknown", diagnostic: "close_commits_unknown" },
		);
		await closing.close(closes("remove", false));
		expect(accepted).toMatchObject([
			{ result: { kind: "failed", step: "worktree" } },
		]);
		expect(did).not.toContain("agents");
		expect(did).not.toContain("terminals");
	});

	it("reads what reopening needs before anything stops, and remembers it before the close is said", async () => {
		const { closing, did, accepted, noted, gitCommand } = setup();
		await closing.close(closes("keep", false));
		expect(did).toEqual([
			"read what reopening needs",
			"agents",
			"terminals",
			"remembered",
			"said",
		]);
		expect(accepted).toEqual([
			{
				kind: "workspace_close_completed",
				token: TOKEN,
				workspaceId: WS,
				result: { kind: "closed" },
			},
		]);
		expect(noted).toEqual([]);
		expect(gitCommand).not.toHaveBeenCalled();
	});

	it("goes on past a machine that does not answer, and says once what is left running there", async () => {
		const gone = async () => {
			throw unreachableFailure("example.com", "");
		};
		const { closing, accepted, noted } = setup({
			agents: gone,
			terminals: gone,
		});
		await closing.close(closes("keep", false));
		expect(accepted).toMatchObject([{ result: { kind: "closed" } }]);
		expect(noted).toHaveLength(1);
		expect(noted[0]?.detail).toContain("example.com のエージェント");
		expect(noted[0]?.detail).toContain("example.com のターミナル");
	});

	it("by force ends as closed whatever failed, keeps the folder, and says what is left", async () => {
		const refuses = async () => {
			throw new Error("tmux refused");
		};
		const { closing, did, accepted, noted } = setup({
			agents: refuses,
			terminals: refuses,
			unsaved: () => ["a.md"],
		});
		await closing.close(closes("remove-anyway", false, true));
		expect(accepted).toMatchObject([{ result: { kind: "closed" } }]);
		expect(did).not.toContain("worktree written down");
		expect(did.at(-1)).toBe("sweep ssh:example.com");
		expect(noted).toHaveLength(1);
		expect(noted[0]?.detail).toContain("example.com のエージェント");
		expect(noted[0]?.detail).toContain("/srv/api は削除していません");
	});

	it("by force waits a moment only for what does not answer", async () => {
		vi.useFakeTimers();
		try {
			const { closing, accepted } = setup({
				agents: () => new Promise(() => undefined),
				terminals: () => new Promise(() => undefined),
			});
			const closed = closing.close(closes("keep", false, true));
			await vi.advanceTimersByTimeAsync(2 * FORCED_STEP_TIMEOUT_MS);
			await closed;
			expect(accepted).toMatchObject([{ result: { kind: "closed" } }]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("writes the unsaved files first, and closes nothing when one was not written", async () => {
		const saved = setup();
		await saved.closing.close(closes("keep", true));
		expect(saved.did.slice(0, 3)).toEqual([
			"files",
			"read what reopening needs",
			"agents",
		]);
		const refused = setup({
			save: () => Promise.reject(new Refusal("「a.md」を保存できませんでした")),
		});
		await refused.closing.close(closes("keep", true));
		expect(refused.did).toEqual(["files", "said"]);
		expect(refused.accepted).toMatchObject([
			{
				result: {
					kind: "failed",
					step: "editor",
					detail: "「a.md」を保存できませんでした",
				},
			},
		]);
	});

	it("stops at the end for what was typed while it closed, and for nothing the person was told of", async () => {
		for (const save of [false, true]) {
			const { closing, did, accepted } = setup({ unsaved: () => ["a.md"] });
			await closing.close(closes("keep", save));
			expect(did).not.toContain("remembered");
			expect(accepted).toMatchObject([
				{ result: { kind: "failed", step: "editor" } },
			]);
		}
		const { closing, accepted } = setup({ unsaved: () => ["a.md"] });
		await closing.close({
			...closes("keep", false),
			unsavedEditors: { kind: "unsaved", tabs: ["a.md"] },
		});
		expect(accepted).toMatchObject([{ result: { kind: "closed" } }]);
	});

	it("stops at a step that failed, names it, and remembers nothing", async () => {
		const { closing, did, accepted } = setup({
			terminals: async () => {
				throw new Error("tmux refused");
			},
		});
		await closing.close(closes("keep", false));
		expect(accepted).toEqual([
			{
				kind: "workspace_close_completed",
				token: TOKEN,
				workspaceId: WS,
				result: {
					kind: "failed",
					step: "terminal",
					diagnostic: "cleanup_failed",
					// What the terminals said is on the log.
					detail: "DevHub の中で問題が起きたため、処理を完了できませんでした。",
				},
			},
		]);
		expect(did).not.toContain("remembered");
	});
});
