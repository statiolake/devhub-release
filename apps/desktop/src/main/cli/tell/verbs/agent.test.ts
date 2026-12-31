import type { TaskNumber } from "../../../../model/orchestrationNumbers.js";
import { aUsage } from "../../../../model/usage.testKit.js";
import { aWorkspaceId } from "../../../../model/ids.testKit.js";
import { dateTime } from "../../../../model/clockTime.js";
import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import { tellCaller } from "../caller.js";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import {
	workspace,
	coordinator,
	setup,
	viaSocket,
	withAgent,
	withWorkProfile,
	self,
} from "../service.testKit.js";
import { machineOfHost } from "../../../../model/machineId.js";

describe("agent list and agent manage", () => {
	it("lists agents with their open requests, and filters by workspace", async () => {
		const { service } = setup();
		const all = await service.run({ verb: "agent-list" }, undefined);
		expect(all.message).toContain(
			"aaaa1111-0000-4000-8000-000000000000  Claude 1  claude/gui  working for 0s  2 request(s)  2 new  in app",
		);
		expect(all.message).toContain("Shell  custom/tui  idle for 0s  in Scratch");
		const scratch = await service.run(
			{ verb: "agent-list", workspace: "scratch" },
			undefined,
		);
		expect(scratch.message).not.toContain("Claude 1");
		await expect(
			service.run({ verb: "agent-list", workspace: "nope" }, undefined),
		).rejects.toThrow(/という開いたワークスペースはありません/);
	});

	it("reads a folder as a folder on the caller's machine", async () => {
		const { service, ports } = setup();
		ports.spaces.push(
			workspace({
				id: aWorkspaceId("f0000000-0000-4000-8000-000000000002"),
				name: "app-on-box",
				machine: machineOfHost("box"),
				agents: [],
			}),
		);
		const fromBox = await service.run(
			{ verb: "agent-list", workspace: "/src/app" },
			tellCaller({ origin: undefined, machine: machineOfHost("box") }),
		);
		expect(fromBox.message).toBe("動いているエージェントはありません。");
		const fromHere = await service.run(
			{ verb: "agent-list", workspace: "/src/app" },
			parsePaneOrigin("local\tf0000000-0000-4000-8000-000000000001\tnone"),
		);
		expect(fromHere.message).toContain("Claude 1");
		// A caller that cannot say where it is gets every machine's.
		await expect(
			service.run({ verb: "agent-list", workspace: "/src/app" }, undefined),
		).rejects.toThrow(/は 2 個のワークスペースに当たります/);
		await expect(
			service.run(
				{ verb: "agent-list", workspace: "/src/app" },
				tellCaller({ origin: undefined, machine: machineOfHost("elsewhere") }),
			),
		).rejects.toThrow(
			/elsewhere で \/src\/app を開いているワークスペースはありません。これは開いているものに対して働くので、先に開くか \(devhub --tell workspace open \/src\/app\)/,
		);
	});

	it("reads a folder by another spelling of it as the Workspace whose root it resolves to, on the caller's machine", async () => {
		// A root is a realpath; on a Mac `/var/…` is `/private/var/…`.
		const { service, ports } = setup();
		ports.links.set("/linked/app", "/src/app");
		const answer = await service.run(
			{ verb: "agent-list", workspace: "/linked/app/" },
			parsePaneOrigin("local\tf0000000-0000-4000-8000-000000000001\tnone"),
		);
		expect(answer.message).toContain("Claude 1");
		expect(ports.canonicalAsked).toEqual(["local /linked/app"]);
		// A root as it is, an id or a name asks the machine nothing.
		await service.run(
			{ verb: "agent-list", workspace: "/src/app" },
			parsePaneOrigin("local\tf0000000-0000-4000-8000-000000000001\tnone"),
		);
		await service.run(
			{ verb: "agent-list", workspace: "f0000000-0000-4000-8000-000000000001" },
			parsePaneOrigin("local\tf0000000-0000-4000-8000-000000000001\tnone"),
		);
		expect(ports.canonicalAsked).toEqual(["local /linked/app"]);
	});

	it("never puts a terminal agent under the orchestrator's management, nor starts one managed or bound", async () => {
		const { service, ports } = setup();
		ports.calls.length = 0;
		await expect(
			service.run({ verb: "agent-manage", agent: "Shell" }, undefined),
		).rejects.toThrow(
			/^agent manage Shell はできません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません — .*何も変えていません。$/u,
		);
		expect(ports.calls.filter((one) => one.startsWith("managed"))).toEqual([]);
		const start = (flags: { managed: boolean; task?: TaskNumber }) =>
			service.run(
				{
					verb: "agent-new",
					workspace: "f0000000-0000-4000-8000-000000000001",
					profile: "cursor",
					name: "worker",
					...flags,
				},
				undefined,
			);
		await expect(start({ managed: true })).rejects.toThrow(
			/cursor は GUI のない custom のプロファイルでターミナルで動くので、--managed とは使えません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません/u,
		);
		const task = ports.service.tasks.newTask({ title: "移行" });
		await expect(start({ managed: false, task: task.number })).rejects.toThrow(
			/cursor は GUI のない custom のプロファイルでターミナルで動くので、--task とは使えません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません/u,
		);
		expect(ports.calls.filter((one) => one.includes("new-agent"))).toEqual([]);
		// The person's own terminal.
		await start({ managed: false });
		expect(ports.calls.filter((one) => one.startsWith("managed"))).toEqual([]);
	});
});

describe("agent stop and agent restart", () => {
	it("stop the agent the window's way, and say what happened", async () => {
		const { service, ports } = setup();
		ports.stopped = { busy: true, retried: false };
		const answer = await viaSocket(
			service,
			["agent", "stop", "Claude 1"],
			coordinator,
		);
		expect(ports.calls).toEqual(["stop aaaa1111-0000-4000-8000-000000000000"]);
		expect(answer.message).toBe(
			"Claude 1 (aaaa1111-0000-4000-8000-000000000000) を止めました。working だったので、していたことも止まりました。",
		);
		expect(answer.data).toEqual({
			agentId: "aaaa1111-0000-4000-8000-000000000000",
			stopped: true,
			busy: true,
			retried: false,
		});
		ports.stopped = { busy: false, retried: true };
		expect(
			(await viaSocket(service, ["agent", "stop", "aaaa"], undefined)).message,
		).toBe(
			"Claude 1 (aaaa1111-0000-4000-8000-000000000000) を止めました (失敗した停止のやり直し)。",
		);
	});

	it("restart its session the window's way", async () => {
		const { service, ports } = setup();
		ports.restarted = { busy: true };
		const answer = await viaSocket(
			service,
			["agent", "restart", "aaaa"],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"restart aaaa1111-0000-4000-8000-000000000000",
		]);
		expect(answer.message).toBe(
			"Claude 1 のセッション (aaaa1111-0000-4000-8000-000000000000) を再起動しました。working だったので、その番も止まりました。",
		);
	});

	it("switch its profile the window's way: the same restart, from the profile", async () => {
		const { service, ports } = setup();
		withWorkProfile(ports);
		ports.restarted = { busy: true };
		ports.switched = {
			conversation: "carried",
			runsOn: { model: "sonnet", effort: "medium" },
			dropped: { model: "opus" },
		};
		const answer = await viaSocket(
			service,
			["agent", "restart", "aaaa", "--profile", "claude-work"],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"switch aaaa1111-0000-4000-8000-000000000000 claude-work",
		]);
		expect(answer.message).toBe(
			"Claude 1 (aaaa1111) をプロファイル claude-work で起動し直した。同じ会話を新しいプロファイルで続けている。プロファイルのモデル sonnet と effort medium で動く (前に選んだモデル opus は引き継がない)。working だったので、そのターンはここで止まった。",
		);
		expect(answer.data).toEqual({
			agentId: "aaaa1111-0000-4000-8000-000000000000",
			restarted: true,
			profile: "claude-work",
			busy: true,
			conversation: "carried",
			model: "sonnet",
			effort: "medium",
			dropped: { model: "opus" },
		});
		ports.calls.length = 0;
		ports.restarted = { busy: false };
		ports.switched = { conversation: "unfollowed", runsOn: {}, dropped: {} };
		expect(
			(
				await viaSocket(
					service,
					["agent", "restart", "aaaa", "--profile", "claude-work"],
					coordinator,
				)
			).message,
		).toBe(
			"Claude 1 (aaaa1111) をプロファイル claude-work で起動し直した。自分で指定したコマンドには引き継ぐ会話がないので、続きからではなく始めから動いている。",
		);
		ports.calls.length = 0;
		ports.restarted = new Error(
			"この会話は claude のものですが、プロファイル「Codex」は codex を起動します。会話は別の CLI では続けられないため、codex で始めるには新しいエージェントが必要です。claude のプロファイルなら切り替えられます。",
		);
		await expect(
			viaSocket(
				service,
				["agent", "restart", "aaaa", "--profile", "codex"],
				coordinator,
			),
		).rejects.toThrow(/新しいエージェントが必要です/u);
		await expect(
			viaSocket(
				service,
				["agent", "restart", "Claude 1", "--profile", "claude-work"],
				self,
			),
		).rejects.toThrow(/自分自身を restart できません/);
	});

	it("refuse an agent stopping or restarting itself, before asking the window", async () => {
		const { service, ports } = setup();
		await expect(
			viaSocket(service, ["agent", "stop", "aaaa"], self),
		).rejects.toThrow(/自分自身を stop できません/);
		await expect(
			viaSocket(service, ["agent", "restart", "Claude 1"], self),
		).rejects.toThrow(/自分自身を restart できません/);
		expect(ports.calls).toEqual([]);
	});

	it("refuse what the window refuses, in its words", async () => {
		const { service, ports } = setup();
		ports.stopped = new Error("Claude 1 is already stopping.");
		await expect(
			viaSocket(service, ["agent", "stop", "aaaa"], coordinator),
		).rejects.toThrow("Claude 1 is already stopping.");
		ports.restarted = new Error(
			"“Shell” runs a shell CLI, which has no session DevHub can resume, so there is no session to restart.",
		);
		await expect(
			viaSocket(service, ["agent", "restart", "Shell"], coordinator),
		).rejects.toThrow(/no session to restart/);
		await expect(
			viaSocket(service, ["agent", "stop", "nobody"], coordinator),
		).rejects.toThrow(/というエージェントはいません/);
	});
});

describe("agent show", () => {
	it("gives one agent's state in one call, with a stable --json shape", async () => {
		const { service, ports, conversation, advance } = setup();
		conversation.reported = aUsage({
			contextTokens: 50_000,
			contextWindow: 200_000,
		});
		withAgent(ports, "aaaa1111-0000-4000-8000-000000000000", {
			activity: "Running tests",
			promptCache: {
				ttlSeconds: 300,
				ttlKnown: true,
				expiresAt: 400_000,
				hitRatio: 0.9,
				requests: 3,
				misses: 1,
				recacheTokens: 1000,
			},
		});
		await viaSocket(service, ["agent", "list"], coordinator);
		advance(90_000);
		withAgent(ports, "aaaa1111-0000-4000-8000-000000000000", {
			status: "waiting",
		});
		await viaSocket(service, ["agent", "list"], coordinator);
		advance(30_000);
		const answer = await viaSocket(
			service,
			["--json", "agent", "show", "aaaa"],
			coordinator,
		);
		expect(answer.data).toEqual({
			id: "aaaa1111-0000-4000-8000-000000000000",
			name: "Claude 1",
			kind: "claude",
			profile: "claude",
			presentation: "gui",
			meta: {},
			managed: false,
			model: null,
			chosenModel: null,
			profileModel: null,
			effort: null,
			chosenEffort: null,
			profileEffort: null,
			workspace: {
				id: "f0000000-0000-4000-8000-000000000001",
				name: "app",
				root: "/src/app",
			},
			status: "waiting",
			unreadReason: null,
			statusSince: "1970-01-01T00:01:30.000Z",
			lastActivityAt: "1970-01-01T00:01:30.000Z",
			task: null,
			activity: "Running tests",
			asleep: false,
			turn: "running",
			control: "running",
			failure: null,
			requests: {
				questions: 1,
				permissions: 1,
				open: [
					expect.objectContaining({ id: "req-1", answerable: true }),
					expect.objectContaining({
						id: "req-2",
						kind: "tool",
						answerable: false,
						text: expect.stringContaining(
							"(マスターが答えるもの: そのエスカレーションに答えがあれば、リーダーが --option <n> で渡します)",
						),
					}),
				],
			},
			unread: { entries: 2, since: null, cursor: "e3" },
			context: { tokens: 50_000, window: 200_000, percent: 25 },
			promptCache: {
				ttlSeconds: 300,
				expiresAt: "1970-01-01T00:06:40.000Z",
				cold: false,
				hitRatio: 0.9,
				misses: 1,
				autoCompactAt: null,
			},
			invariant: null,
		});
		expect(answer.message.split("\n")).toEqual([
			"Claude 1 (aaaa1111-0000-4000-8000-000000000000)  claude/gui, profile claude, in app (/src/app)",
			`status    waiting for 30s (since ${dateTime(90_000)}), turn running`,
			"activity  Running tests (最後の変化は たった今)",
			"requests  質問 req-1, 許可の確認 req-2 (DevHub で答えるもの)",
			"unread    まだ読んでいない項目 2 件。cursor e3",
			"context   50000 / 200000 tokens (25%)",
			`cache     ${dateTime(400_000)} まで warm (TTL 300s)、ヒット 90%、ミス 1 回`,
		]);
	});

	it("says why it broke, and has nothing to say of a terminal agent's transcript", async () => {
		const { service, conversation } = setup();
		conversation.state = "broken";
		conversation.broken = "protocol_mismatch: line 3";
		const broken = await viaSocket(
			service,
			["agent", "show", "aaaa"],
			undefined,
		);
		expect(broken.data).toMatchObject({
			turn: "broken",
			failure: "broken: protocol_mismatch: line 3",
		});
		expect(broken.message).toContain("failure   broken: protocol_mismatch");
		const shell = await viaSocket(
			service,
			["agent", "show", "Shell"],
			undefined,
		);
		expect(shell.data).toMatchObject({
			presentation: "tui",
			turn: null,
			requests: null,
			unread: null,
			context: null,
			promptCache: null,
		});
	});

	it("is each row of agent list --json", async () => {
		const { service } = setup();
		const answer = await viaSocket(
			service,
			["--json", "agent", "list"],
			undefined,
		);
		const rows = (answer.data as { agents: { id: string }[] }).agents;
		expect(rows.map((row) => row.id)).toEqual([
			"aaaa1111-0000-4000-8000-000000000000",
			"bbbb2222-0000-4000-8000-000000000000",
			"cccc3333-0000-4000-8000-000000000000",
		]);
		expect(rows[0]).toEqual(
			(await viaSocket(service, ["agent", "show", "aaaa"], undefined)).data,
		);
	});
});

describe("agent rename and agent meta", () => {
	it("renames through the window's intent, and --clear goes back to DevHub's label", async () => {
		const { service, ports } = setup();
		await viaSocket(
			service,
			["agent", "rename", "aaaa", "API", "fix"],
			coordinator,
		);
		await viaSocket(
			service,
			["agent", "rename", "aaaa", "--clear"],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"rename aaaa1111-0000-4000-8000-000000000000 API fix",
			"reset-name aaaa1111-0000-4000-8000-000000000000",
		]);
		// An agent may rename itself.
		await viaSocket(
			service,
			["agent", "rename", "bbbb2222-0000-4000-8000-000000000000", "Lead"],
			coordinator,
		);
		expect(ports.calls).toContain(
			"rename bbbb2222-0000-4000-8000-000000000000 Lead",
		);
		expect(parseTellArguments(["agent", "rename", "aaaa"])).toEqual({
			kind: "invalid",
			message: "<name> を付けてください (DevHub の表示名に戻すなら --clear)。",
		});
	});

	it("sets, lists, unsets and filters by an agent's own pairs", async () => {
		const { service, ports } = setup();
		await viaSocket(
			service,
			["agent", "meta", "aaaa", "set", "role", "code", "reviewer"],
			coordinator,
		);
		await viaSocket(
			service,
			["agent", "meta", "aaaa", "set", "ticket", "123"],
			coordinator,
		);
		const listed = await viaSocket(
			service,
			["agent", "meta", "aaaa"],
			coordinator,
		);
		expect(listed.message).toBe("role=code reviewer\nticket=123");
		expect(listed.data).toEqual({
			agentId: "aaaa1111-0000-4000-8000-000000000000",
			meta: { role: "code reviewer", ticket: "123" },
		});
		const filtered = await viaSocket(
			service,
			["--json", "agent", "list", "--meta", "ticket=123"],
			coordinator,
		);
		const rows = (filtered.data as { agents: { id: string; meta: object }[] })
			.agents;
		expect(rows.map((row) => row.id)).toEqual([
			"aaaa1111-0000-4000-8000-000000000000",
		]);
		expect(rows[0]!.meta).toEqual({
			role: "code reviewer",
			ticket: "123",
		});
		const status = await viaSocket(
			service,
			["agent", "show", "aaaa"],
			coordinator,
		);
		expect(status.message).toContain("meta      role=code reviewer ticket=123");
		await viaSocket(
			service,
			["agent", "meta", "aaaa", "unset", "ticket"],
			coordinator,
		);
		expect(
			(
				await viaSocket(
					service,
					["agent", "list", "--meta", "ticket=123"],
					coordinator,
				)
			).message,
		).toBe("ticket=123 を持つエージェントはいません。");
		expect(ports.calls).toContain(
			"meta aaaa1111-0000-4000-8000-000000000000 ticket <unset>",
		);
	});

	it("takes the item an agent was started on by hand only as an item URL", async () => {
		const { service, ports } = setup();
		await viaSocket(
			service,
			[
				"agent",
				"meta",
				"aaaa",
				"set",
				"issue",
				"https://github.com/o/r/issues/1",
			],
			coordinator,
		);
		await viaSocket(
			service,
			[
				"agent",
				"meta",
				"aaaa",
				"set",
				"issue",
				"https://github.com/o/r/pull/2",
			],
			coordinator,
		);
		await expect(
			viaSocket(
				service,
				["agent", "meta", "aaaa", "set", "issue", "pending"],
				coordinator,
			),
		).rejects.toThrow(
			/まだ Issue のない作業はリンクのないタスクにしてください/u,
		);
		await viaSocket(
			service,
			["agent", "meta", "aaaa", "unset", "issue"],
			coordinator,
		);
		expect(ports.calls.filter((call) => call.startsWith("meta "))).toHaveLength(
			3,
		);
		ports.calls.length = 0;
		for (const line of [
			["agent", "meta", "aaaa", "set", "issue", "1"],
			["agent", "meta", "aaaa", "set", "issue", "o/r#1"],
			[
				"agent",
				"new",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
				"--profile",
				"claude",
				"--managed",
				"--meta",
				"issue=1",
			],
		])
			await expect(viaSocket(service, line, coordinator)).rejects.toThrow(
				/issue= にはエージェントを始めた項目の URL を/u,
			);
		expect(ports.calls).toEqual([]);
	});

	it("puts an agent under the orchestrator's management for good, never the orchestrator", async () => {
		const { service, ports } = setup();
		const managed = await viaSocket(
			service,
			["agent", "manage", "Claude 1"],
			coordinator,
		);
		expect(managed.data).toEqual({
			agentId: "aaaa1111-0000-4000-8000-000000000000",
			managed: true,
		});
		const status = await viaSocket(
			service,
			["agent", "show", "Claude 1"],
			coordinator,
		);
		expect(status.message).toContain("managed   yes: Orchestrator の管理下");
		const listed = await viaSocket(service, ["agent", "list"], coordinator);
		expect(listed.message).toMatch(
			/aaaa1111-0000-4000-8000-000000000000 .* managed/u,
		);
		// Nothing takes it out: there is no such verb.
		expect(() =>
			viaSocket(service, ["agent", "unmanage", "Claude 1"], coordinator),
		).toThrow(/"kind":"invalid","message":"agent のあとには /u);
		expect(ports.calls).toEqual([
			"managed aaaa1111-0000-4000-8000-000000000000 true",
		]);
	});

	it("tags a new agent with --meta, and refuses a key or value it cannot keep", async () => {
		const { service, ports } = setup();
		await viaSocket(
			service,
			[
				"agent",
				"new",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
				"--profile",
				"claude",
				"--unmanaged",
				"--meta",
				"role=reviewer",
			],
			coordinator,
		);
		expect(ports.calls).toEqual([
			"create f0000000-0000-4000-8000-000000000001 claude gui",
			"meta new-agent role reviewer",
			"meta new-agent parent bbbb2222-0000-4000-8000-000000000000",
		]);
		await expect(
			viaSocket(
				service,
				[
					"agent",
					"meta",
					"aaaa",
					"set",
					"parent",
					"bbbb2222-0000-4000-8000-000000000000",
				],
				coordinator,
			),
		).rejects.toThrow(
			/parent は始めたエージェントの id で、DevHub だけが付けるものです/u,
		);
		for (const line of [
			["agent", "meta", "aaaa", "set", "purpose", "delivery"],
			[
				...[
					"agent",
					"new",
					"--workspace",
					"f0000000-0000-4000-8000-000000000001",
					"--profile",
					"claude",
				],
				...["--unmanaged", "--meta", "purpose=child"],
			],
			[
				...["issue", "assign", "https://github.com/o/r/issues/1"],
				...["--profile", "claude", "--meta", "purpose=child"],
			],
		])
			await expect(viaSocket(service, line, coordinator)).rejects.toThrow(
				/^purpose は DevHub が自分のために始めたセッションの印で/u,
			);
		for (const key of ["parent", "purpose"])
			for (const caller of [coordinator, self])
				await expect(
					viaSocket(service, ["agent", "meta", "aaaa", "unset", key], caller),
				).rejects.toThrow(
					new RegExp(`^${key} は.*外せません。何も変えていません。`, "u"),
				);
		expect(ports.calls).toHaveLength(3);
		for (const [line, message] of [
			[
				["agent", "meta", "a", "set", "9lives", "x"],
				/はメタデータのキーにできません/u,
			],
			[
				["agent", "new", "--meta", "role"],
				/--meta には KEY=VALUE を渡してください/u,
			],
			[
				["agent", "new", "--meta", "a=1", "--meta", "a=2"],
				/が 2 回以上あります/u,
			],
			[
				["agent", "meta", "a", "set", "k", "x".repeat(257)],
				/256 文字までにしてください/u,
			],
		] as const) {
			const parsed = parseTellArguments(line);
			expect(parsed.kind).toBe("invalid");
			if (parsed.kind === "invalid") expect(parsed.message).toMatch(message);
		}
	});
});

describe("an agent's model", () => {
	it("shows an agent's model and effort, and whether they are the profile's, in agents and agent show", async () => {
		const { service, ports } = setup();
		withAgent(ports, "aaaa1111-0000-4000-8000-000000000000", {
			kind: "codex",
			args: ["-c", 'model="gpt-b"', "-c", 'model_reasoning_effort="low"'],
			chosen: { model: "gpt-b" },
		});
		ports.profileRunsOn = () => ({ model: "gpt-a", effort: "low" });
		const list = await viaSocket(service, ["agent", "list"], self);
		expect(list.message).toMatch(/model gpt-b.*effort low/u);
		const status = await viaSocket(
			service,
			["--json", "agent", "show", "aaaa"],
			self,
		);
		expect(status.message).toContain(
			"\nmodel     gpt-b (開始時に --model で、プロファイルの gpt-a に代えて選んだもの)\neffort    low (プロファイルのもの)",
		);
		expect(status.data).toMatchObject({
			model: "gpt-b",
			chosenModel: "gpt-b",
			profileModel: "gpt-a",
			effort: "low",
			chosenEffort: null,
			profileEffort: "low",
		});
	});

	it("never says --model chose a model no start chose: DevHub's default on a profile that names none", async () => {
		const { service, ports } = setup();
		// [agents.claude] model = "opus" put it on the command line; the
		// profile names none and no --model was given.
		withAgent(ports, "aaaa1111-0000-4000-8000-000000000000", {
			args: ["--model", "opus"],
		});
		const status = await viaSocket(service, ["agent", "show", "aaaa"], self);
		expect(status.message).not.toContain("chosen");
		expect(status.message).toContain(
			"\nmodel     opus (開始時の指定: 当時のプロファイル、DevHub の既定 (settings.toml の [agents]) か再開したセッションのもの。いまのプロファイルは なし、--model の指定なし)",
		);
	});
});
