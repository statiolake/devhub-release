import type { PastSession } from "../../../../model/pastSession.js";
import { aWorkspaceId, anAgentId } from "../../../../model/ids.testKit.js";
import { workspaceRoot } from "../../../../model/location.js";
import { sessionId } from "../../../../model/ids.js";
import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import {
	workspace,
	coordinator,
	setup,
	viaSocket,
	self,
	PAST,
} from "../service.testKit.js";
import { THIS_MACHINE } from "../../../../model/machineId.js";

describe("session list and agent resume", () => {
	function withSessions() {
		const made = setup();
		made.advance(10 * 3_600_000);
		made.ports.past.set("claude", PAST["claude"]!);
		made.ports.past.set("codex", PAST["codex"]!);
		return made;
	}

	it("lists the picker's earlier sessions, newest first across profiles", async () => {
		const { service, ports } = withSessions();
		const answer = await viaSocket(
			service,
			[
				"session",
				"list",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
				"--limit",
				"3",
			],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"sessions f0000000-0000-4000-8000-000000000001 claude",
			"sessions f0000000-0000-4000-8000-000000000001 codex",
		]);
		expect(answer.message.split("\n")).toEqual([
			'x1dd-0001  codex  1 時間前  "Refactor the store"',
			'c1aa-0001  claude  2 時間前  "Fix the login timeout"  branch 12-fix',
			'c2bb-0002  claude  5 時間前  ""  (API)  worktree /src/app-13-api (13-api)、なし: 再開で作り直します',
			"(ほかに 1 件: --limit)",
		]);
		expect(answer.data).toMatchObject({
			workspaceId: "f0000000-0000-4000-8000-000000000001",
			more: 1,
			sessions: [
				{ id: "x1dd-0001", profile: "codex", resumable: true },
				{ id: "c1aa-0001", branch: "12-fix", worktree: null },
				{
					id: "c2bb-0002",
					agentName: "API",
					worktree: { root: "/src/app-13-api", present: false },
					resumable: true,
				},
			],
		});
	});

	it("defaults to the caller's workspace, takes one profile, and says what could not be read", async () => {
		const { service, ports } = withSessions();
		ports.past.set("codex", new Error("codex is not installed"));
		const answer = await viaSocket(service, ["session", "list"], self);
		expect(ports.calls[0]).toBe(
			"sessions f0000000-0000-4000-8000-000000000001 claude",
		);
		expect(answer.message).toContain(
			"(codex のセッションを読めませんでした: codex is not installed)",
		);
		expect(answer.message).toContain('"Elsewhere"  in /tmp/other  not open');
		ports.calls = [];
		await viaSocket(service, ["session", "list", "--profile", "claude"], self);
		expect(ports.calls).toEqual([
			"sessions f0000000-0000-4000-8000-000000000001 claude",
		]);
		await expect(
			viaSocket(service, ["session", "list", "--profile", "nope"], self),
		).rejects.toThrow(/「nope」というエージェントプロファイルはありません/);
		await expect(
			viaSocket(service, ["session", "list"], undefined),
		).rejects.toThrow(
			/--workspace <id\|パス\|名前\|scratch> .*エージェントの中で動いていない/u,
		);
	});

	it("takes no workspace for an agent whose own it does not know, and Scratch when it is named", async () => {
		const { service, ports } = withSessions();
		const unknown = {
			machine: THIS_MACHINE,
			agentId: anAgentId("ffff9999-0000-4000-8000-000000000000"),
			workspaceId: undefined,
		};
		await expect(
			viaSocket(service, ["session", "list"], unknown),
		).rejects.toThrow(
			/--workspace <id\|パス\|名前\|scratch> .*どのワークスペースのものか分からない/u,
		);
		expect(ports.calls).toEqual([]);
		await viaSocket(
			service,
			["session", "list", "--workspace", "scratch", "--profile", "claude"],
			unknown,
		);
		expect(ports.calls).toEqual([
			"sessions f0000000-0000-4000-8000-00000000005c claude",
		]);
	});

	it("resumes one in a new GUI agent, the picker's way, by id or a prefix", async () => {
		const { service, ports } = withSessions();
		const answer = await viaSocket(
			service,
			[
				"agent",
				"resume",
				"c2bb",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
				"--name",
				"API again",
			],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"sessions f0000000-0000-4000-8000-000000000001 claude",
			"sessions f0000000-0000-4000-8000-000000000001 codex",
			"resume f0000000-0000-4000-8000-000000000001 claude c2bb-0002",
			"rename resumed-agent API again",
		]);
		expect(answer.message).toBe(
			'エージェント resumed-agent (claude) が /src/app-13-api で "API" (c2bb-0002) を続けます。',
		);
		ports.calls = [];
		await viaSocket(service, ["agent", "resume", "x1dd-0001"], self);
		expect(ports.calls.at(-1)).toBe(
			"resume f0000000-0000-4000-8000-000000000001 codex x1dd-0001",
		);
	});

	function withMeta() {
		const made = withSessions();
		const [login, api, elsewhere] = PAST["claude"]!;
		made.ports.past.set("claude", [
			{ ...login!, meta: { parent: "orch-1", issue: "12" } },
			{ ...api!, meta: { parent: "orch-1" } },
			{
				...elsewhere!,
				meta: { parent: "orch-2" },
				liveAgentId: anAgentId("aaaa1111"),
			},
		]);
		return made;
	}

	it("lists a stopped agent's metadata with its session, and filters by it", async () => {
		const { service } = withMeta();
		const all = await viaSocket(service, ["session", "list"], self);
		expect(all.message).toContain(
			'c1aa-0001  claude  2 時間前  "Fix the login timeout"  branch 12-fix  parent=orch-1 issue=12',
		);
		expect(all.message).toContain(
			"エージェント aaaa1111 で動作中  parent=orch-2",
		);
		expect(all.data).toMatchObject({
			sessions: expect.arrayContaining([
				expect.objectContaining({
					id: "x1dd-0001",
					meta: {},
					liveAgentId: null,
				}),
				expect.objectContaining({
					id: "c1aa-0001",
					meta: { parent: "orch-1", issue: "12" },
				}),
				expect.objectContaining({ id: "c3cc-0003", liveAgentId: "aaaa1111" }),
			]),
		});
		const one = await viaSocket(
			service,
			["session", "list", "--meta", "parent=orch-1", "--meta", "issue=12"],
			self,
		);
		expect(
			(one.data as { sessions: { id: string }[] }).sessions.map((s) => s.id),
		).toEqual(["c1aa-0001"]);
		const two = await viaSocket(
			service,
			["session", "list", "--meta", "parent=orch-1", "--limit", "1"],
			self,
		);
		expect(two.data).toMatchObject({
			sessions: [{ id: "c1aa-0001" }],
			more: 1,
		});
		const none = await viaSocket(
			service,
			["session", "list", "--meta", "parent=nobody"],
			self,
		);
		expect(none.message).toBe(
			"/src/app に parent=nobody を持つ以前のセッションはありません。",
		);
	});

	it("gives a resumed session's metadata and name back to the new agent", async () => {
		const { service, ports } = withMeta();
		const answer = await viaSocket(
			service,
			[
				"agent",
				"resume",
				"c2bb",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
			],
			coordinator,
		);
		expect(ports.calls.slice(2)).toEqual([
			"resume f0000000-0000-4000-8000-000000000001 claude c2bb-0002",
			"rename resumed-agent API",
			"meta resumed-agent parent orch-1",
		]);
		expect(answer.message).toBe(
			'エージェント resumed-agent (claude) が /src/app-13-api で "API" (c2bb-0002) を続けます (parent=orch-1)。',
		);
		expect(answer.data).toMatchObject({
			name: "API",
			meta: { parent: "orch-1" },
		});
	});

	it("gives an agent that goes on with a session of DevHub's own its pairs without the mark", async () => {
		const { service, ports } = withMeta();
		const [first, ...others] = ports.past.get("claude") as PastSession[];
		ports.past.set("claude", [
			{ ...first!, meta: { purpose: "delivery", parent: "orch-1" } },
			...others,
		]);
		const answer = await viaSocket(
			service,
			[
				"agent",
				"resume",
				first!.id,
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
			],
			coordinator,
		);
		expect(ports.calls.filter((call) => call.startsWith("meta "))).toEqual([
			"meta resumed-agent parent orch-1",
		]);
		expect(answer.data).toMatchObject({ meta: { parent: "orch-1" } });
		expect(answer.message).not.toContain("purpose");
	});

	it("lets nobody write or take off a pair of DevHub's own", async () => {
		const { service, ports } = withMeta();
		for (const key of ["parent", "purpose"])
			for (const words of [
				["set", key, "delivery"],
				["unset", key],
			])
				await expect(
					viaSocket(service, ["session", "meta", "c1aa", ...words], self),
				).rejects.toThrow(new RegExp(`^${key} は.*DevHub だけが付ける`, "u"));
		await expect(
			viaSocket(service, ["session", "meta", "c1aa", "unset", "purpose"], self),
		).rejects.toThrow(
			"devhub --tell agent resume c1aa-0001 --workspace f0000000-0000-4000-8000-000000000001 --profile claude で",
		);
		expect(
			ports.calls.filter((call) => call.startsWith("session-meta")),
		).toEqual([]);
	});

	it("edits a stopped session's metadata, checked as an agent's is", async () => {
		const { service, ports } = withMeta();
		const set = await viaSocket(
			service,
			["session", "meta", "c1aa", "set", "status", "needs", "review"],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"session-meta claude c1aa-0001 status needs review",
		);
		expect(set.message.split("\n")).toEqual([
			"parent=orch-1",
			"issue=12",
			"status=needs review",
		]);
		const unset = await viaSocket(
			service,
			[
				"session",
				"meta",
				"c1aa-0001",
				"--profile",
				"claude",
				"unset",
				"status",
			],
			self,
		);
		expect(unset.data).toMatchObject({
			session: "c1aa-0001",
			meta: { parent: "orch-1", issue: "12" },
		});
		await expect(
			viaSocket(
				service,
				[
					"session",
					"meta",
					"c1aa-0001",
					"--profile",
					"claude",
					"set",
					"issue",
					"12",
				],
				self,
			),
		).rejects.toThrow(/issue= にはエージェントを始めた項目の URL を/u);
		const list = await viaSocket(
			service,
			["session", "meta", "x1dd-0001"],
			self,
		);
		expect(list.message).toBe(
			"セッション x1dd-0001 にはメタデータがありません。",
		);
		await expect(
			viaSocket(service, ["session", "meta", "c3cc", "set", "a", "b"], self),
		).rejects.toThrow(
			/いま動いているエージェント aaaa1111 のものです。agent meta aaaa1111 を使ってください/,
		);
		expect(
			parseTellArguments(["session", "meta", "c1aa", "set", "1bad", "x"]),
		).toMatchObject({
			kind: "invalid",
			message: /メタデータのキーにできません/,
		});
		expect(
			parseTellArguments(["session", "meta", "c1aa", "set", "k", "a\u0007"]),
		).toMatchObject({ kind: "invalid", message: /one line of text/ });
		expect(
			parseTellArguments(["session", "list", "--meta", "nokey"]),
		).toMatchObject({
			kind: "invalid",
		});
	});

	it("refuses a session whose folder is gone for good, and one it cannot tell apart", async () => {
		const { service, ports } = withSessions();
		await expect(
			viaSocket(service, ["agent", "resume", "c3cc-0003"], self),
		).rejects.toThrow(
			/が動いた \/tmp\/other はこのマシンにもうなく、DevHub が見つけられるクローン/,
		);
		ports.past.set("codex", [
			...PAST["codex"]!,
			{ ...PAST["codex"]![0]!, id: sessionId("x1dd-0002") },
		]);
		await expect(
			viaSocket(service, ["agent", "resume", "x1dd"], self),
		).rejects.toThrow(/で始まるセッションの id が複数あります/);
		await expect(
			viaSocket(service, ["agent", "resume", "zzzz"], self),
		).rejects.toThrow(/以前のセッション "zzzz" はありません/);
		expect(ports.calls.filter((call) => call.startsWith("resume"))).toEqual([]);
	});
});

describe("session list and agent resume beyond the caller's workspace", () => {
	/** f0000000-0000-4000-8000-000000000001 at /src/app, f0000000-0000-4000-8000-000000000002 at /src/api; sessions of other folders besides. */
	function withFolders() {
		const made = setup();
		made.advance(10 * 3_600_000);
		made.ports.past.set("claude", PAST["claude"]!);
		made.ports.spaces = [
			...made.ports.spaces,
			workspace({
				id: aWorkspaceId("f0000000-0000-4000-8000-000000000002"),
				name: "api",
				root: workspaceRoot("/src/api"),
				selected: false,
				branch: "main",
				agents: [],
			}),
		];
		const tools: PastSession = {
			id: sessionId("c4dd-0004"),
			title: "Tidy the tools",
			updatedAt: 7 * 3_600_000,
			cwd: "/src/tools",
			branch: "main",
			resumableHere: true,
			meta: { parent: "orch-1" },
		};
		const api: PastSession = {
			id: sessionId("c5ee-0005"),
			title: "Rate limits",
			updatedAt: 6 * 3_600_000,
			cwd: "/src/api",
			branch: "main",
			resumableHere: false,
			meta: { parent: "orch-1" },
		};
		const gone: PastSession = {
			id: sessionId("c6ff-0006"),
			title: "Old worktree",
			updatedAt: 4 * 3_600_000,
			cwd: "/src/api_14-retry",
			branch: "14-retry",
			resumableHere: false,
		};
		made.ports.pastIn.set("here /src/tools claude", [tools]);
		// Listed from another folder, the CLI resumes these only in their own.
		const everywhere = [
			PAST["claude"]![0]!,
			{ ...tools, resumableHere: false },
			api,
			gone,
		];
		made.ports.pastIn.set("everywhere /src/app claude", everywhere);
		made.ports.pastIn.set("everywhere /scratch/today claude", everywhere);
		made.ports.paths.set("/src/tools", "directory");
		made.ports.paths.set("/src/api", "directory");
		return { ...made, tools, api, gone };
	}

	it("lists an open workspace's, a closed folder's, and every folder's, each row with its folder and whether it is open", async () => {
		const { service, ports } = withFolders();
		const other = await viaSocket(
			service,
			[
				"session",
				"list",
				"--workspace",
				"f0000000-0000-4000-8000-000000000002",
			],
			self,
		);
		expect(ports.calls).toEqual([
			"sessions f0000000-0000-4000-8000-000000000002 claude",
			"sessions f0000000-0000-4000-8000-000000000002 codex",
		]);
		expect(other.data).toMatchObject({
			scope: "workspace",
			workspaceId: "f0000000-0000-4000-8000-000000000002",
		});

		ports.calls = [];
		const folder = await viaSocket(
			service,
			["session", "list", "--workspace", "/src/tools/"],
			self,
		);
		expect(ports.calls).toEqual([
			"sessions-in here local:/src/tools claude",
			"sessions-in here local:/src/tools codex",
		]);
		expect(folder.message).toBe(
			'c4dd-0004  claude  3 時間前  "Tidy the tools"  branch main  parent=orch-1',
		);
		expect(folder.data).toMatchObject({
			scope: "folder",
			workspaceId: null,
			folder: "/src/tools",
			sessions: [
				{ id: "c4dd-0004", folder: "/src/tools", openWorkspaceId: null },
			],
		});
		ports.calls = [];
		await viaSocket(
			service,
			["session", "list", "--workspace", "/src/api"],
			self,
		);
		expect(ports.calls[0]).toBe(
			"sessions f0000000-0000-4000-8000-000000000002 claude",
		);

		ports.calls = [];
		const all = await viaSocket(service, ["session", "list", "--all"], self);
		expect(ports.calls).toEqual([
			"sessions-in everywhere local:/src/app claude",
			"sessions-in everywhere local:/src/app codex",
		]);
		expect(all.message.split("\n")).toEqual([
			'c1aa-0001  claude  2 時間前  "Fix the login timeout"  branch 12-fix  in /src/app  open as f0000000-0000-4000-8000-000000000001',
			'c4dd-0004  claude  3 時間前  "Tidy the tools"  branch main  in /src/tools  not open  parent=orch-1',
			'c5ee-0005  claude  4 時間前  "Rate limits"  branch main  in /src/api  open as f0000000-0000-4000-8000-000000000002  parent=orch-1',
			'c6ff-0006  claude  6 時間前  "Old worktree"  branch 14-retry  in /src/api_14-retry  not open',
		]);
		expect(all.data).toMatchObject({
			scope: "all",
			workspaceId: null,
			sessions: [
				{
					id: "c1aa-0001",
					openWorkspaceId: "f0000000-0000-4000-8000-000000000001",
				},
				{ id: "c4dd-0004", openWorkspaceId: null },
				{
					id: "c5ee-0005",
					folder: "/src/api",
					openWorkspaceId: "f0000000-0000-4000-8000-000000000002",
				},
				{ id: "c6ff-0006", folder: "/src/api_14-retry" },
			],
		});
		const tagged = await viaSocket(
			service,
			["session", "list", "--all", "--meta", "parent=orch-1", "--limit", "1"],
			self,
		);
		expect(tagged.data).toMatchObject({
			sessions: [{ id: "c4dd-0004" }],
			more: 1,
		});
		const none = await viaSocket(
			service,
			["session", "list", "--workspace", "/src/tools", "--meta", "parent=x"],
			self,
		);
		expect(none.message).toBe(
			"/src/tools (開いていない) に parent=x を持つ以前のセッションはありません。",
		);
		await expect(
			viaSocket(
				service,
				["session", "list", "--workspace", "/src/nowhere"],
				self,
			),
		).rejects.toThrow(/\/src\/nowhere はこのマシンにありません/);
		expect(
			parseTellArguments([
				"session",
				"list",
				"--all",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
			]),
		).toMatchObject({ kind: "invalid", message: /give one/ });
		expect(parseTellArguments(["session", "list", "--all"])).toMatchObject({
			kind: "tell",
			command: { verb: "session-list", all: true, limit: 20 },
		});
		expect(
			parseTellArguments([
				"agent",
				"resume",
				"c4dd",
				"--workspace",
				"/src/tools",
			]),
		).toMatchObject({
			command: { verb: "agent-resume", workspace: "/src/tools" },
		});
	});

	it("resumes a session of another open workspace there, focusing nothing", async () => {
		const { service, ports } = withFolders();
		const answer = await viaSocket(
			service,
			["agent", "resume", "c5ee", "--profile", "claude"],
			self,
		);
		expect(ports.calls).toEqual([
			"sessions f0000000-0000-4000-8000-000000000001 claude",
			"sessions-in everywhere local:/src/app claude",
			"resume f0000000-0000-4000-8000-000000000002 claude c5ee-0005",
			"meta resumed-agent parent orch-1",
		]);
		expect(answer.message).toContain(
			'/src/api で "Rate limits" (c5ee-0005) を続けます',
		);
		expect(ports.calls.some((call) => call.startsWith("focus"))).toBe(false);
	});

	it("opens a closed folder unfocused and resumes in it, its meta and name given back", async () => {
		const { service, ports } = withFolders();
		const before = ports.spaces.map((one) => [one.id, one.selected]);
		const answer = await viaSocket(
			service,
			["agent", "resume", "c4dd-0004", "--name", "tools"],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"sessions f0000000-0000-4000-8000-00000000005c claude",
			"sessions f0000000-0000-4000-8000-00000000005c codex",
			"sessions-in everywhere local:/scratch/today claude",
			"sessions-in everywhere local:/scratch/today codex",
			"resume-in local:/src/tools claude c4dd-0004",
			"rename resumed-agent tools",
			"meta resumed-agent parent orch-1",
		]);
		expect(answer.data).toMatchObject({
			agentId: "resumed-agent",
			root: "/src/tools",
			name: "tools",
			meta: { parent: "orch-1" },
		});
		expect(ports.spaces.map((one) => [one.id, one.selected])).toEqual([
			...before,
			["opened-3", false],
		]);
		expect(ports.calls.some((call) => call.startsWith("focus"))).toBe(false);
		ports.calls = [];
		ports.spaces = ports.spaces.filter((one) => one.id !== "opened-3");
		await viaSocket(
			service,
			["agent", "resume", "c4dd", "--workspace", "/src/tools"],
			self,
		);
		expect(ports.calls.slice(0, 3)).toEqual([
			"sessions-in here local:/src/tools claude",
			"sessions-in here local:/src/tools codex",
			"resume-in local:/src/tools claude c4dd-0004",
		]);
	});

	it("checks a gone worktree out again from its clone, then opens and resumes it", async () => {
		const { service, ports } = withFolders();
		const answer = await viaSocket(
			service,
			["agent", "resume", "c6ff", "--profile", "claude"],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"resume-in local:/src/api claude c6ff-0006 worktree /src/api_14-retry (gone)",
		);
		expect(answer.message).toContain("/src/api_14-retry で");
		// A listing told about the clone places it itself.
		ports.calls = [];
		ports.pastIn.set("here /src/tools claude", [
			{
				id: sessionId("c7aa-0007"),
				title: "Tools worktree",
				updatedAt: 1,
				cwd: "/src/tools_15-x",
				branch: "15-x",
				resumableHere: false,
				worktree: { path: "/src/tools_15-x", branch: "15-x", present: false },
			},
		]);
		await viaSocket(
			service,
			["agent", "resume", "c7aa", "--workspace", "/src/tools"],
			self,
		);
		expect(ports.calls).toContain(
			"resume-in local:/src/tools claude c7aa-0007 worktree /src/tools_15-x (gone)",
		);
		// No branch recorded (`sessionWorktree.ts`).
		ports.pastIn.set("everywhere /src/app claude", [
			{
				...PAST["claude"]![0]!,
				id: sessionId("c8bb-0008"),
				cwd: "/src/api_16-y",
				branch: undefined,
				resumableHere: false,
			},
		]);
		await viaSocket(
			service,
			["agent", "resume", "c8bb", "--profile", "claude"],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"resume-in local:/src/api claude c8bb-0008 worktree /src/api_16-y (gone)",
		);
	});

	const GONE_WORKTREES = {
		id: sessionId("c9cc-0009"),
		title: "Which clone",
		updatedAt: 1,
		cwd: "/src/my_app_17-z",
		branch: "17-z",
		resumableHere: false,
	};
	const RESUME_IT = ["agent", "resume", "c9cc", "--profile", "claude"];

	it("refuses a target more than one clone could take, naming them, and resumes with --workspace", async () => {
		const { service, ports } = withFolders();
		// /src/my and /src/my_app both name /src/my_app_17-z as a worktree of theirs.
		ports.paths.set("/src/my", "directory");
		ports.paths.set("/src/my_app", "directory");
		ports.pastIn.set("everywhere /src/app claude", [GONE_WORKTREES]);
		const refused = viaSocket(service, RESUME_IT, self);
		await expect(refused).rejects.toThrow(
			"--workspace を付けてください: セッション c9cc-0009 が動いた /src/my_app_17-z はもうなく、チェックアウトし直せるクローンが複数あります:\n  --workspace /src/my\n  --workspace /src/my_app",
		);
		expect(ports.calls.filter((call) => call.startsWith("resume"))).toEqual([]);
		ports.pastIn.set("here /src/my_app claude", [
			{
				...GONE_WORKTREES,
				worktree: { path: "/src/my_app_17-z", branch: "17-z", present: false },
			},
		]);
		await viaSocket(
			service,
			[...RESUME_IT, "--workspace", "/src/my_app"],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"resume-in local:/src/my_app claude c9cc-0009 worktree /src/my_app_17-z (gone)",
		);
	});

	it("follows its own guidance: --workspace <clone> resumes a gone worktree's session the clone's listing does not have", async () => {
		const { service, ports } = withFolders();
		ports.paths.set("/src/my", "directory");
		ports.paths.set("/src/my_app", "directory");
		// Removed outside DevHub: only the listing of every folder has it.
		ports.pastIn.set("everywhere /src/app claude", [GONE_WORKTREES]);
		await expect(viaSocket(service, RESUME_IT, self)).rejects.toThrow(
			/--workspace を付けてください/,
		);
		await viaSocket(
			service,
			[...RESUME_IT, "--workspace", "/src/my_app"],
			self,
		);
		expect(ports.calls.at(-1)).toBe(
			"resume-in local:/src/my_app claude c9cc-0009 worktree /src/my_app_17-z (gone)",
		);
	});
});
