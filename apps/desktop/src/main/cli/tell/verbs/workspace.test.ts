import { aWorkspaceId, anAgentId } from "../../../../model/ids.testKit.js";
import { machineOfHost } from "../../../../model/machineId.js";
import { workspaceRoot } from "../../../../model/location.js";
import { knownItem, pullState } from "../../../../model/github.testKit.js";
import { dateTime } from "../../../../model/clockTime.js";
import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import { tellReview } from "../words/workspace.js";
import {
	workspace,
	type FakePorts,
	coordinator,
	setup,
	viaSocket,
} from "../service.testKit.js";

describe("workspace list, open and manage", () => {
	it("lists workspaces as text and as data", async () => {
		const { service } = setup();
		const answer = await service.run({ verb: "workspace-list" }, undefined);
		expect(answer.message).toContain(
			"* f0000000-0000-4000-8000-000000000001  app  /src/app  (branch 12-fix, 1 agent)",
		);
		expect(answer.message).toContain("Scratch");
		expect(answer.data).toMatchObject({
			workspaces: [
				{
					id: "f0000000-0000-4000-8000-000000000001",
					agents: ["aaaa1111-0000-4000-8000-000000000000"],
				},
				{ scratch: true },
			],
		});
	});

	it("says another machine by its name, and its id in the data", async () => {
		const { service, ports } = setup();
		ports.spaces = [workspace({ machine: machineOfHost("box") })];
		const listed = await service.run({ verb: "workspace-list" }, undefined);
		expect(listed.message).toContain(
			"* f0000000-0000-4000-8000-000000000001  app  /src/app  (on box, branch 12-fix, 1 agent)",
		);
		expect(listed.data).toMatchObject({ workspaces: [{ machine: "ssh:box" }] });
		const shown = await service.run(
			{
				verb: "workspace-show",
				workspace: "f0000000-0000-4000-8000-000000000001",
			},
			undefined,
		);
		expect(shown.message).toContain(
			"app (f0000000-0000-4000-8000-000000000001)  /src/app on box  [selected]",
		);
	});

	it("opens a workspace on the caller's machine", async () => {
		const { service, ports } = setup();
		const answer = await service.run(
			{ verb: "workspace-open", path: "/src/app", worktree: "12-fix" },
			parsePaneOrigin("ssh:box\tf0000000-0000-4000-8000-000000000001\tnone"),
		);
		expect(ports.calls).toEqual(["open /src/app ssh:box 12-fix person's"]);
		expect(answer.data).toEqual({
			workspaceId: "f0000000-0000-4000-8000-000000000001",
			root: "/src/app",
		});
	});

	it("opens a workspace managed when the orchestrator's side asks, the person's otherwise (listed among their rows)", async () => {
		const { service, ports } = setup();
		const helper =
			"local\tf0000000-0000-4000-8000-00000000005c\tbbbb2222-0000-4000-8000-000000000000";
		await service.run(
			{ verb: "workspace-open", path: "/src/a" },
			parsePaneOrigin(helper),
		);
		await ports.manageAgent(anAgentId("bbbb2222-0000-4000-8000-000000000000"));
		await service.run(
			{ verb: "workspace-open", path: "/src/b" },
			parsePaneOrigin(helper),
		);
		await service.run({ verb: "workspace-open", path: "/src/c" }, undefined);
		expect(ports.calls).toEqual([
			"open /src/a local - person's",
			"managed bbbb2222-0000-4000-8000-000000000000 true",
			"open /src/b local - managed",
			"open /src/c local - person's",
		]);
	});

	it("puts a workspace under the orchestrator's management, never Scratch", async () => {
		const { service, ports } = setup();
		const managed = await service.run(
			{
				verb: "workspace-manage",
				workspace: "f0000000-0000-4000-8000-000000000001",
			},
			undefined,
		);
		expect(managed.message).toBe(
			"app (f0000000-0000-4000-8000-000000000001) を Orchestrator の管理下に置きました。",
		);
		expect(managed.data).toEqual({
			workspaceId: "f0000000-0000-4000-8000-000000000001",
			managed: true,
		});
		const listed = await service.run({ verb: "workspace-list" }, undefined);
		expect(listed.message).toContain("managed");
		await expect(
			service.run(
				{
					verb: "workspace-manage",
					workspace: "f0000000-0000-4000-8000-00000000005c",
				},
				undefined,
			),
		).rejects.toThrow("Scratch は独立した行で");
		expect(ports.calls).toEqual([
			"workspace-managed f0000000-0000-4000-8000-000000000001 true",
		]);
	});
});

describe("workspace close", () => {
	const answered = () =>
		JSON.stringify({
			ends: { agents: false, terminalProcesses: false, unsavedEditors: false },
		});

	it("closes through the window's close with every flag passed, and says what happened", async () => {
		const { service, ports } = setup();
		ports.closed = {
			kind: "closed",
			worktree: "removed",
			busyTerminalProcesses: 2,
			discarded: ["main.ts"],
		};
		const answer = await viaSocket(
			service,
			[
				"workspace",
				"close",
				"app",
				"--worktree",
				"remove",
				"--agents",
				"stop",
				"--terminals",
				"close",
				"--discard-unsaved",
			],
			coordinator,
		);
		expect(ports.calls).toEqual([
			`close f0000000-0000-4000-8000-000000000001 ${JSON.stringify({ folder: "remove", ends: { agents: true, terminalProcesses: true, unsavedEditors: true } })}`,
		]);
		expect(ports.closedBy).toMatchObject({ caller: coordinator });
		expect(answer.message).toBe(
			"app (f0000000-0000-4000-8000-000000000001) を閉じました: エージェント 1 体を止めました (Claude 1)、ターミナルの実行中のプロセス 2 個を終えました、main.ts の保存していない変更を捨てました、worktree /src/app を消しました。選択中だったので、手で閉じたときと同じく次の行を選びました: Scratch (f0000000-0000-4000-8000-00000000005c)。",
		);
		expect(answer.data).toEqual({
			workspaceId: "f0000000-0000-4000-8000-000000000001",
			closed: true,
			worktree: "removed",
			stoppedAgents: ["aaaa1111-0000-4000-8000-000000000000"],
			busyTerminalProcesses: 2,
			discarded: ["main.ts"],
			wasSelected: true,
			selected: "f0000000-0000-4000-8000-00000000005c",
		});
		// Focus, selection and the window are the close's own business.
		expect(ports.calls.some((call) => call.startsWith("focus"))).toBe(false);
	});

	it("says nothing about the selection when the closed one was not selected", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			...ports.spaces,
			workspace({
				id: aWorkspaceId("f0000000-0000-4000-8000-000000000002"),
				name: "other",
				root: workspaceRoot("/src/other"),
				selected: false,
				agents: [],
			}),
		];
		const answer = await viaSocket(
			service,
			["workspace", "close", "f0000000-0000-4000-8000-000000000002"],
			coordinator,
		);
		expect(answer.message).toBe(
			"other (f0000000-0000-4000-8000-000000000002) を閉じました。",
		);
		expect(answer.data).toMatchObject({ wasSelected: false, selected: null });
		expect(
			ports.spaces.find(
				(one) => one.id === "f0000000-0000-4000-8000-000000000001",
			)?.selected,
		).toBe(true);
	});

	it("refuses with every open question and its values, having closed nothing", async () => {
		const { service, ports } = setup();
		ports.closed = {
			kind: "questions",
			questions: [
				{
					of: "folder",
					folder: { root: "/src/app", branch: "12-fix", dirty: false },
				},
				{ of: "agents", lines: ["「Claude 1」: 進行中のターン"] },
				{ of: "terminalProcesses", lines: ["ターミナル 1 件"] },
				{ of: "unsavedEditors", lines: ["「a.ts」: 保存していない変更"] },
			],
		};
		const before = ports.spaces;
		await expect(
			viaSocket(
				service,
				["workspace", "close", "f0000000-0000-4000-8000-000000000001"],
				coordinator,
			),
		).rejects.toThrow(
			[
				"app (f0000000-0000-4000-8000-000000000001) は閉じていません。ウインドウなら次を聞くので、答えをフラグで渡してください:",
				"  --worktree keep|remove  - ワークツリーなので、フォルダ /src/app (12-fix) を残すか消すかを決めてください。最後に見たときは、コミットしていない変更はありませんでした",
				"  --agents stop  - 「Claude 1」: 進行中のターン (閉じると止まります)",
				"  --terminals close  - ターミナル 1 件 (閉じると終わります)",
				"  --discard-unsaved  - 「a.ts」: 保存していない変更 (閉じると捨てられます)",
			].join("\n"),
		);
		expect(ports.spaces).toBe(before);
		expect(ports.calls).toEqual([
			`close f0000000-0000-4000-8000-000000000001 ${answered()}`,
		]);
	});

	it("passes the window's refusal on in its words", async () => {
		const { service, ports } = setup();
		ports.closed = new Error(
			"the close stopped at its worktree step (cleanup_failed: fatal: contains modified files); the workspace is still open",
		);
		await expect(
			viaSocket(
				service,
				[
					"workspace",
					"close",
					"f0000000-0000-4000-8000-000000000001",
					"--worktree",
					"keep",
				],
				coordinator,
			),
		).rejects.toThrow(/stopped at its worktree step/);
	});

	it("takes only the values the window's answers have", () => {
		for (const [argv, refusal] of [
			[
				[
					"workspace",
					"close",
					"f0000000-0000-4000-8000-000000000001",
					"--worktree",
					"stash",
				],
				"--worktree には keep、remove のどれかを渡してください。",
			],
			[
				[
					"workspace",
					"close",
					"f0000000-0000-4000-8000-000000000001",
					"--agents",
					"keep",
				],
				"--agents には stop のどれかを渡してください。",
			],
			[
				[
					"workspace",
					"close",
					"f0000000-0000-4000-8000-000000000001",
					"--terminals",
					"detach",
				],
				"--terminals には close のどれかを渡してください。",
			],
			[["workspace", "close"], "<w> を付けてください。"],
			[
				[
					"workspace",
					"close",
					"f0000000-0000-4000-8000-000000000001",
					"--force",
				],
				"--force はここでは使えないオプションです。",
			],
		] as const)
			expect(parseTellArguments(argv)).toEqual({
				kind: "invalid",
				message: refusal,
			});
	});
});

describe("workspace PR and review facts", () => {
	const repository = {
		workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
		branch: "fix/12-login",
		issueRepository: { owner: "o", repository: "r" },
		issue: knownItem("https://github.com/o/r/issues/12", {
			title: "Fix login",
			boards: [{ ref: "Team", lane: "In Review" }],
		}),
		pullRequest: knownItem("https://github.com/o/r/pull/34", {
			title: "Fix the login",
			state: "draft" as const,
			pull: {
				review: "changes_requested" as const,
				conversations: { unresolved: 3, uncounted: 0 },
				checks: {
					state: "failing" as const,
					total: 10,
					failing: 2,
					pending: 1,
				},
			},
		}),
	};

	const github = {
		issue: {
			number: 12,
			title: "Fix login",
			url: "https://github.com/o/r/issues/12",
			state: "open",
			projects: [{ project: "Team", lane: "In Review" }],
		},
		pullRequest: {
			number: 34,
			title: "Fix the login",
			url: "https://github.com/o/r/pull/34",
			state: "open",
			draft: true,
			review: "changes_requested",
		},
		conversations: { unresolved: 3, uncounted: 0 },
		checks: {
			state: "failing",
			total: 10,
			failing: 2,
			pending: 1,
			passedOrSkipped: 7,
		},
		pendingIssue: null,
		pullRequestUnknown: false,
		unavailable: null,
		fetchedAt: "2026-11-04T10:00:00.000Z",
		stale: null,
	};

	function withFacts() {
		const fresh = setup();
		fresh.ports.spaces = fresh.ports.spaces.map((space) =>
			space.id === "f0000000-0000-4000-8000-000000000001"
				? {
						...space,
						github: repository,
						repositoryAge: {
							readAt: Date.parse("2026-11-04T10:00:00.000Z"),
						},
					}
				: space,
		);
		return fresh;
	}

	it("are null where nothing is known, in a stable shape", () => {
		expect(tellReview({ repository: undefined, repositoryAge: {} })).toEqual({
			issue: null,
			pullRequest: null,
			conversations: null,
			checks: null,
			pendingIssue: null,
			pullRequestUnknown: false,
			unavailable: null,
			fetchedAt: null,
			stale: null,
		});
		expect(
			tellReview({
				repository: {
					workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
					branch: "fix/12-login",
					pending: { number: 12 },
					pullRequestUnknown: true,
				},
				repositoryAge: {
					incomplete: {
						message: "gh is not installed",
						shown: "gh がありません。",
					},
				},
			}),
		).toMatchObject({
			pendingIssue: 12,
			pullRequestUnknown: true,
			stale: "gh is not installed",
		});
		expect(
			tellReview({
				repository: {
					workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
					pullRequest: {
						...repository.pullRequest,
						state: "merged",
						pull: pullState(),
					},
				},
				repositoryAge: {},
			}),
		).toMatchObject({
			pullRequest: { state: "merged", draft: false },
			checks: null,
		});
	});

	it("are in workspaces --json under github, and in its text", async () => {
		const { service } = withFacts();
		const answer = await viaSocket(
			service,
			["--json", "workspace", "list"],
			undefined,
		);
		expect(answer.data).toMatchObject({
			workspaces: [
				{
					id: "f0000000-0000-4000-8000-000000000001",
					branch: "fix/12-login",
					issue: "https://github.com/o/r/issues/12",
					github,
				},
				{ scratch: true, github: { issue: null, pullRequest: null } },
			],
		});
		expect(answer.message).toContain(
			"* f0000000-0000-4000-8000-000000000001  app  /src/app  (branch fix/12-login, Issue #12 open, PR #34 draft, 未解決の会話 3 件, CI failing (2 of 10), 1 agent)",
		);
	});

	it("are read again for workspace show: its answer is what they are now", async () => {
		const { service, ports } = withFacts();
		ports.found["f0000000-0000-4000-8000-000000000001"] = {
			github: {
				...repository,
				pullRequest: { ...repository.pullRequest, state: "merged" },
			},
			repositoryAge: { readAt: Date.parse("2026-11-04T10:05:00.000Z") },
		};
		const answer = await viaSocket(
			service,
			["workspace", "show", "app"],
			undefined,
		);
		expect(answer.message).toContain("pull request #34 (merged)");
		expect(answer.message).toContain(
			`as of: ${dateTime(Date.parse("2026-11-04T10:05:00.000Z"))}`,
		);
	});

	it("say that GitHub has not answered rather than that there is no pull request", async () => {
		const { service, ports } = withFacts();
		ports.found["f0000000-0000-4000-8000-000000000001"] = {
			github: {
				workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
				branch: "fix/12-login",
				pullRequestUnknown: true,
			},
			repositoryAge: {},
		};
		const answer = await viaSocket(
			service,
			["workspace", "show", "app"],
			undefined,
		);
		expect(answer.message).toContain(
			"pull request: GitHub からまだ返事がありません",
		);
	});

	it("are in workspace show, in detail and as the same row", async () => {
		const { service } = withFacts();
		const answer = await viaSocket(
			service,
			["workspace", "show", "app"],
			undefined,
		);
		expect(answer.message).toBe(
			[
				"app (f0000000-0000-4000-8000-000000000001)  /src/app  [selected]",
				"branch: fix/12-login",
				"Issue #12 (open): Fix login  https://github.com/o/r/issues/12",
				"lane: In Review (Team)",
				"pull request #34 (draft): Fix the login  https://github.com/o/r/pull/34",
				"review decision: changes_requested",
				"review: 未解決の会話 3 件",
				"CI: failing - 10 件中 失敗 2、待ち 1、成功・スキップ 7",
				`as of: ${dateTime(Date.parse("2026-11-04T10:00:00.000Z"))}`,
			].join("\n"),
		);
		expect(answer.data).toMatchObject({
			id: "f0000000-0000-4000-8000-000000000001",
			agents: ["aaaa1111-0000-4000-8000-000000000000"],
			github,
		});
		const list = await viaSocket(service, ["workspace", "list"], undefined);
		expect((list.data as { workspaces: unknown[] }).workspaces[0]).toEqual(
			answer.data,
		);
	});
});

describe("the orchestrator's workspace, by name", () => {
	const withOrchestrator = (ports: FakePorts) => {
		ports.spaces = [
			...ports.spaces,
			workspace({
				id: aWorkspaceId("orch-ws"),
				name: "Orchestrator",
				root: workspaceRoot("/Users/me/orchestrator"),
				orchestrator: true,
				selected: false,
				agents: [],
			}),
		];
	};

	it('is addressed as "orchestrator" by workspaces, workspace show and agent new', async () => {
		const { service, ports } = setup();
		withOrchestrator(ports);
		const listed = await service.run({ verb: "workspace-list" }, undefined);
		expect(listed.message).toContain(
			"orch-ws  Orchestrator  /Users/me/orchestrator",
		);
		expect(listed.data).toMatchObject({
			workspaces: [{}, {}, { id: "orch-ws", orchestrator: true }],
		});
		const status = await viaSocket(
			service,
			["workspace", "show", "orchestrator"],
			undefined,
		);
		expect(status.message).toMatch(/^Orchestrator \(orch-ws\)/u);
		const created = await viaSocket(
			service,
			[
				"agent",
				"new",
				"--workspace",
				"orchestrator",
				"--profile",
				"codex",
				"--unmanaged",
			],
			coordinator,
		);
		expect(ports.calls).toContain("create orch-ws codex gui");
		expect(created.data).toMatchObject({ workspaceId: "orch-ws" });
	});
});
