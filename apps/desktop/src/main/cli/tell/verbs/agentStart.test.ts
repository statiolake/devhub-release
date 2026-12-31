import type { Task } from "../../../../model/tasks.js";
import { MANAGED_OR_NOT } from "../../../../model/verbCards.js";
import { itemAt } from "../../../../model/github.testKit.js";
import {
	type AgentId,
	agentProfileId,
	type WorkspaceId,
} from "../../../../model/ids.js";
import type { Agent } from "../../../../model/agent.js";
import { workspaceRoot } from "../../../../model/location.js";
import { aWorkspaceId, anAgentId } from "../../../../model/ids.testKit.js";
import { fakeOf } from "../../../../model/fake.testKit.js";
import { bothRead, Refusal } from "../../../../model/refusal.js";
import { describe, expect, it, vi } from "vitest";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import type { WorkspaceOpener } from "../ports.js";
import { type IssueAssignRequest } from "../../../shell/issueAssignments.js";
import { type TellProfile } from "../../../shell/agentProfiles.js";
import { TellService } from "../service.js";
import {
	workspace,
	FakePorts,
	coordinator,
	readBlocked,
	setup,
	viaSocket,
	self,
	FULL_ASSIGN,
	carriedOut,
	carryOut,
	outside,
} from "../service.testKit.js";
import { machineOfHost, type MachineId } from "../../../../model/machineId.js";
import { taskWireOf } from "../../../orchestrator/boardWire.testKit.js";

const loginTask = (ports: Pick<FakePorts, "service">, issue: string) =>
	ports.service.tasks.newTask({ title: "Fix login", issue: itemAt(issue) });

/** An Agent of `profile` in `workspaceId` whose start waits on the person's trust answer. */
function heldAgent(
	workspaceId: WorkspaceId,
	profile: string,
	name: string | undefined,
) {
	return {
		agent: fakeOf<Agent>("Agent", {
			id: "held-agent" as Agent["id"],
			workspaceId: workspaceId,
			profile: fakeOf<Agent["profile"]>("AgentProfile", {
				id: profile as Agent["profile"]["id"],
			}),
			named: name !== undefined,
			name: name ?? "Agent 1",
		}),
	};
}

/** Agent aaaa1111 waits on nothing, and bbbb2222 is the leader. */
function withLeader<P extends FakePorts>(ports: P) {
	ports.conversations.get("aaaa1111-0000-4000-8000-000000000000")!.pending = [];
	ports.service.leaderTurns.assign(
		anAgentId("bbbb2222-0000-4000-8000-000000000000"),
	);
	return { ports, service: new TellService(ports, { now: () => 0 }) };
}

const refusalOf = (service: TellService, argv: readonly string[]) =>
	viaSocket(service, argv, coordinator).then(
		() => "",
		(error: unknown) => (error instanceof Error ? error.message : ""),
	);

const BARE: TellProfile = {
	id: agentProfileId("luna-bare"),
	displayName: "Luna (bare)",
	kind: "codex",
	presentation: "gui",
	bare: true,
};

describe("agent new", () => {
	it("needs --workspace, --profile and --managed|--unmanaged, and starts nothing without them", async () => {
		const { service, ports } = setup();
		// From inside a workspace.
		await expect(
			service.run(
				{ verb: "agent-new" },
				parsePaneOrigin(
					"local\tf0000000-0000-4000-8000-000000000001\taaaa1111-0000-4000-8000-000000000000",
				),
			),
		).rejects.toThrow(
			[
				"--workspace を付けてください: app (f0000000-0000-4000-8000-000000000001), scratch (f0000000-0000-4000-8000-00000000005c) (devhub --tell workspace list で確かめられます)",
				"--profile を付けてください: claude, codex, cursor (devhub --tell profile list で確かめられます)",
				`--managed か --unmanaged を付けてください: ${MANAGED_OR_NOT}`,
			].join("\n"),
		);
		expect(ports.calls).toEqual([]);
		expect(ports.queued).toEqual([]);
	});

	it("starts every agent as its profile's kind has it: a GUI where there is one, a terminal for custom", async () => {
		const { service, ports } = setup();
		const start = (profile: string) =>
			service.run(
				{
					verb: "agent-new",
					workspace: "f0000000-0000-4000-8000-000000000001",
					profile,
					managed: false,
				},
				undefined,
			);
		const gui = await start("claude");
		expect(gui.message).toMatch(/^エージェント new-agent \(claude、GUI\) を /u);
		const terminal = await start("cursor");
		expect(terminal.message).toMatch(
			/^エージェント new-agent \(cursor、TUI\) を /u,
		);
		expect(ports.calls.filter((one) => one.startsWith("create "))).toEqual([
			"create f0000000-0000-4000-8000-000000000001 claude gui",
			"create f0000000-0000-4000-8000-000000000001 cursor tui",
		]);
	});

	it("refuses words for an agent it can never tell any, before anything is made", async () => {
		const { service, ports } = setup();
		await expect(
			service.run(
				{
					verb: "agent-new",
					workspace: "f0000000-0000-4000-8000-000000000001",
					profile: "cursor",
					managed: false,
					prompt: "始めて",
				},
				undefined,
			),
		).rejects.toThrow(
			/^cursor のエージェントには --prompt を伝えられません: .*ターミナルに直接入力します/u,
		);
		const assign = (...told: string[]) =>
			viaSocket(
				service,
				[
					"issue",
					"assign",
					"https://github.com/o/r/issues/12",
					"--branch",
					"12-fix",
					"--profile",
					"cursor",
					"--unmanaged",
					...told,
				],
				undefined,
			);
		await expect(assign("--action", "review")).rejects.toThrow(
			/cursor のエージェントには --action を伝えられません: /u,
		);
		await expect(
			assign("--action", "none", "--prompt", "始めて"),
		).rejects.toThrow(/cursor のエージェントには --prompt を伝えられません: /u);
		expect(ports.calls).toEqual([]);
		expect(ports.prepares).toEqual([]);
		expect(ports.queued).toEqual([]);
	});

	it("makes every agent the orchestrator's side starts the orchestrator's, and the person's own theirs", async () => {
		const { service, ports } = setup();
		// A managed agent's caller.
		await ports.manageAgent(anAgentId("bbbb2222-0000-4000-8000-000000000000"));
		const side = parsePaneOrigin(
			"local\tf0000000-0000-4000-8000-00000000005c\tbbbb2222-0000-4000-8000-000000000000",
		);
		const task = ports.service.tasks.newTask({ title: "作業" });
		const start = (managed: boolean, caller: typeof side | null = side) =>
			service.run(
				{
					verb: "agent-new",
					workspace: "f0000000-0000-4000-8000-000000000001",
					profile: "claude",
					managed,
					name: "worker",
					...(managed ? { task: task.number } : {}),
				},
				caller ?? undefined,
			);
		await expect(start(false)).rejects.toThrow(
			/マスター自身のものを始めるのはマスターだけなので、--managed を付けてください/u,
		);
		ports.calls.length = 0;
		await start(true);
		await carryOut(ports, service);
		expect(ports.calls).toContain("managed new-agent true");
		// The person's own terminal.
		ports.calls.length = 0;
		await start(false, null);
		expect(ports.calls.filter((one) => one.startsWith("managed"))).toEqual([]);
	});

	it("does not start again what waits on the person's trust answer: a retry is refused, naming the agent it will be", async () => {
		const { service, ports } = setup();
		ports.awaitingTrust = [
			heldAgent(
				aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
				"codex",
				"API",
			),
		];
		const task = ports.service.tasks.newTask({ title: "API" });
		const again = {
			verb: "agent-new" as const,
			workspace: "/src/app/",
			profile: "codex",
			name: "API",
			presentation: "gui" as const,
			managed: true,
			task: task.number,
		};
		await expect(service.run(again, coordinator)).rejects.toThrow(
			/DevHub でマスターの信頼の答えを待っています \(エージェント held-agent\)/u,
		);
		expect(ports.calls).toEqual([]);
		// Another agent in the same folder.
		await carriedOut(ports, service, { ...again, name: "Docs" }, coordinator);
		expect(ports.calls).toEqual([
			"create f0000000-0000-4000-8000-000000000001 codex gui name Docs",
			"managed new-agent true",
			"meta new-agent parent bbbb2222-0000-4000-8000-000000000000",
		]);
		// Both unnamed, of one profile.
		ports.awaitingTrust = [
			heldAgent(
				aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
				"codex",
				undefined,
			),
		];
		const { name: _name, ...unnamed } = again;
		await expect(service.run(unnamed, coordinator)).rejects.toThrow(
			/\/src\/app での codex エージェントの開始が、DevHub でマスターの信頼の答えを待っています/u,
		);
	});

	it("waits for the panes another Agent's start has, telling the command so, and makes nothing when it is given up", async () => {
		const { service, ports } = setup();
		const asker = {
			gone: new AbortController().signal,
			held: () => undefined,
		};
		const line = {
			verb: "agent-new" as const,
			workspace: "/src/app/",
			profile: "codex",
			managed: false,
		};
		const person = { ...outside, asker };
		ports.waitRefused = new Refusal("取りやめられました。");
		await expect(service.run(line, person)).rejects.toThrow("取りやめられ");
		expect(ports.panesWaited).toEqual([
			["f0000000-0000-4000-8000-000000000001", "エージェントを始める", asker],
		]);
		expect(ports.calls).toEqual([]);
		// The start that waits itself, tried again.
		ports.awaitingTrust = [
			heldAgent(
				aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
				"codex",
				undefined,
			),
		];
		await expect(service.run(line, person)).rejects.toThrow(
			/マスターの信頼の答えを待っています/u,
		);
		expect(ports.panesWaited).toHaveLength(1);
	});

	it("has the command told what the start of the Agent it made waits for", async () => {
		const { service, ports } = setup();
		const asker = { gone: new AbortController().signal, held: () => undefined };
		const create = vi.spyOn(ports, "createAgent");
		await service.run(
			{
				verb: "agent-new",
				workspace: "/src/app/",
				profile: "codex",
				managed: false,
			},
			{ ...outside, asker },
		);
		expect((create.mock.lastCall as readonly unknown[]).at(-1)).toBe(
			asker.held,
		);
	});

	it("a task's start is not given up because the command that asked has its answer and is gone", async () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({ title: "API" });
		const command = new AbortController();
		const asker = { gone: command.signal, held: () => undefined };
		await service.run(
			{
				verb: "agent-new",
				workspace: "/src/app/",
				profile: "codex",
				name: "API",
				managed: true,
				task: task.number,
			},
			{ ...coordinator!, asker },
		);
		command.abort();
		ports.waitRefused = new Refusal("取りやめられました。");
		await carryOut(ports, service);
		expect(ports.panesWaited).toEqual([]);
		expect(ports.calls).toContain(
			"create f0000000-0000-4000-8000-000000000001 codex gui name API",
		);
	});

	it("starts an agent, names it and queues its prompt", async () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({ title: "API" });
		const answer = await carriedOut(
			ports,
			service,
			{
				verb: "agent-new",
				workspace: "/src/app/",
				profile: "codex",
				name: "API",
				prompt: "fix the API",
				managed: true,
				task: task.number,
			},
			coordinator,
		);
		expect(ports.calls).toEqual([
			"create f0000000-0000-4000-8000-000000000001 codex gui name API",
			"managed new-agent true",
			"meta new-agent parent bbbb2222-0000-4000-8000-000000000000",
		]);
		expect(ports.queued).toEqual([["new-agent", "fix the API"]]);
		expect(answer.data).toEqual({
			agentId: "new-agent",
			workspaceId: "f0000000-0000-4000-8000-000000000001",
			profile: "codex",
			model: null,
			effort: null,
			managed: true,
			task: task.id,
		});
	});

	it("refuses a profile that is not configured, naming the ones there are", async () => {
		const { service, ports } = setup();
		await expect(
			service.run(
				{
					verb: "agent-new",
					workspace: "f0000000-0000-4000-8000-000000000001",
					profile: "gpt",
				},
				undefined,
			),
		).rejects.toThrow(
			"「gpt」というエージェントプロファイルはありません。設定にあるプロファイルは claude, codex, cursor です。devhub --tell profile list で確かめてください。",
		);
		expect(ports.calls).toEqual([]);
	});
});

describe("a start's task and its model", () => {
	const ISSUE = "https://github.com/acme/app/issues/128";

	it("binds a new agent to its task, and tells it the prompt", async () => {
		const { service, ports } = setup();
		ports.service.tasks.newTask({ title: "A" });
		const made = await carriedOut(
			ports,
			service,
			[
				"agent",
				"new",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
				"--profile",
				"claude",
				"--managed",
				"--task",
				"1",
				"--prompt",
				"始めて",
			],
			self,
		);
		expect(made.message).toContain("%1 に付けました");
		expect(ports.queued.at(-1)![1]).toContain("始めて");
		const id = (made.data as { agentId: AgentId }).agentId;
		expect(ports.service.members.taskOf(id)?.number).toBe(1);
	});

	it("starts a Claude agent on the model asked for, and says it", async () => {
		const { service, ports } = setup();
		const work = ports.service.tasks.newTask({ title: "W" });
		const made = await carriedOut(
			ports,
			service,
			[
				"--json",
				"agent",
				"new",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
				"--profile",
				"claude",
				"--managed",
				"--task",
				String(work.number),
				"--model",
				"haiku",
			],
			self,
		);
		expect(ports.calls).toContain(
			"create f0000000-0000-4000-8000-000000000001 claude gui model haiku (chosen)",
		);
		expect(made.message).toContain("(claude、GUI、モデル haiku)");
		expect(made.data).toMatchObject({ model: "haiku" });
		const task = ports.service.tasks.newTask({
			title: "T",
			issue: itemAt(ISSUE),
		});
		const assigned = await carriedOut(
			ports,
			service,
			[
				"issue",
				"assign",
				ISSUE,
				"--repo",
				"https://github.com/o/r",
				"--root",
				"--profile",
				"claude",
				"--action",
				"none",
				"--branch",
				"acme/app#128-work",
				"--name",
				"work",
				"--task",
				String(task.number),
				"--managed",
				"--model",
				"claude-sonnet-4-5",
			],
			self,
		);
		expect(assigned.message).toContain("に取りかかります");
		expect(ports.calls.find((call) => call.startsWith("assign "))).toContain(
			'"model":"claude-sonnet-4-5"',
		);
	});

	it("refuses a model that is another CLI's, starting nothing", async () => {
		const { service, ports } = setup();
		for (const argv of [
			[
				"agent",
				"new",
				"--workspace",
				"f0000000-0000-4000-8000-000000000001",
				"--profile",
				"codex",
				"--managed",
				"--model",
				"sonnet",
			],
			[
				"issue",
				"assign",
				ISSUE,
				"--repo",
				"https://github.com/o/r",
				"--root",
				"--profile",
				"codex",
				"--action",
				"none",
				"--managed",
				"--model",
				"opus",
			],
		])
			await expect(viaSocket(service, argv, self)).rejects.toThrow(
				/モデル (sonnet|opus) は Claude Code のものなので、Codex のプロファイル「codex」では使えません/u,
			);
		await expect(
			viaSocket(
				service,
				[
					"issue",
					"assign",
					ISSUE,
					"--repo",
					"https://github.com/o/r",
					"--root",
					"--editor-only",
					"--model",
					"opus",
				],
				self,
			),
		).rejects.toThrow(/--model はエージェントについてのもので/u);
		expect(
			ports.calls.filter(
				(call) => call.startsWith("create") || call.startsWith("assign"),
			),
		).toEqual([]);
	});
});

describe("a member's profile: the leader's choice at every start", () => {
	function world() {
		const built = withLeader(new FakePorts());
		built.ports.service.tasks.newTask({ title: "作業" });
		return built;
	}

	const start = (profile?: string) => [
		"agent",
		"new",
		"--workspace",
		"f0000000-0000-4000-8000-000000000001",
		"--managed",
		"--task",
		"1",
		"--name",
		"worker",
		...(profile === undefined ? [] : ["--profile", profile]),
	];

	const described = (
		ports: FakePorts,
		more: readonly TellProfile[] = [],
	): void => {
		const own = ports.profiles();
		ports.profiles = () => [
			...own.map((one) => ({
				...one,
				description: `${one.id}: good at its own things`,
			})),
			...more,
		];
	};

	it("starts on the profile the leader names", async () => {
		const { ports, service } = world();
		await carriedOut(ports, service, start("codex"), coordinator);
		expect(ports.calls).toContain(
			"create f0000000-0000-4000-8000-000000000001 codex gui name worker",
		);
	});

	it("refuses a start from the orchestrator's side that names none, listing the profiles a member may run on now with what each is good at and has left", async () => {
		const { ports, service } = world();
		described(ports, [BARE]);
		const refused = await refusalOf(service, start());
		expect(refused).toMatch(
			/--profile を付けてください: それぞれの得手不得手とプランの残りを見て、メンバーのプロファイルを自分で選んでください。いまメンバーを動かせるプロファイル:/u,
		);
		expect(refused).toContain("claude: good at its own things");
		expect(refused).toContain("codex: good at its own things");
		expect(refused).toContain("left: 不明");
		// No GUI, and bare.
		expect(refused).not.toMatch(/^cursor /mu);
		expect(refused).not.toMatch(/^luna-bare /mu);
		expect(ports.calls.filter((one) => one.startsWith("create"))).toEqual([]);
	});

	it("never picks one for the person either: their start still names its profile", async () => {
		const { ports, service } = world();
		await expect(
			service.run(
				{
					verb: "agent-new",
					workspace: "f0000000-0000-4000-8000-000000000001",
					managed: true,
				},
				undefined,
			),
		).rejects.toThrow(/--profile を付けてください: claude, codex, cursor/u);
		expect(ports.calls).toEqual([]);
	});

	it("refuses a profile at its limit now from the orchestrator's side, saying until when and what else there is; the person's own start is theirs to judge", async () => {
		const { ports, service } = world();
		const own = ports.profiles();
		ports.profiles = () =>
			own.map((one) =>
				one.id === "codex"
					? {
							...one,
							limited: { reason: bothRead("primary 96%"), until: 3_600_000 },
						}
					: one,
			);
		const refused = await refusalOf(service, start("codex"));
		expect(refused).toMatch(
			/codex ではいまメンバーを動かせません: 上限です: primary 96% \(\d\d:\d\d まで\)。得手不得手とプランの残りを見て、別のものを選んでください/u,
		);
		expect(refused).toMatch(/いまメンバーを動かせるプロファイル:\nclaude /u);
		expect(ports.calls.filter((one) => one.startsWith("create"))).toEqual([]);
		await service.run(
			{
				verb: "agent-new",
				workspace: "f0000000-0000-4000-8000-000000000001",
				profile: "codex",
				managed: false,
			},
			undefined,
		);
		expect(
			ports.calls.some((one) =>
				one.startsWith("create f0000000-0000-4000-8000-000000000001 codex gui"),
			),
		).toBe(true);
	});

	it("refuses --purpose and --tier, naming --profile and profile list", async () => {
		const { service } = world();
		for (const [flag, value] of [
			["--purpose", "research"],
			["--tier", "deep"],
		] as const)
			await expect(
				Promise.resolve().then(() =>
					viaSocket(service, [...start(), flag, value], coordinator),
				),
			).rejects.toThrow(
				`${flag} はなくなりました。プロファイルは、得手不得手とプランの残りで選んで --profile で指定してください (devhub --tell profile list)。`,
			);
	});

	it("never starts an agent that works on a bare profile: --profile naming one is refused, the person's own start is not", async () => {
		const { ports, service } = world();
		const own = ports.profiles();
		ports.profiles = () => [...own, BARE];
		await expect(
			viaSocket(service, start("luna-bare"), coordinator),
		).rejects.toThrow(
			/luna-bare ではいまメンバーを動かせません: bare です \(ツールがなく devhub CLI も使えないので、メンバーが報告できません\)/u,
		);
		expect(ports.calls.filter((one) => one.startsWith("create"))).toEqual([]);
		await service.run(
			{
				verb: "agent-new",
				workspace: "f0000000-0000-4000-8000-000000000001",
				profile: "luna-bare",
				managed: false,
			},
			undefined,
		);
		expect(
			ports.calls.some((one) =>
				one.startsWith(
					"create f0000000-0000-4000-8000-000000000001 luna-bare gui",
				),
			),
		).toBe(true);
		const listed = await service.run({ verb: "profile-list" }, undefined);
		expect(listed.message).toMatch(/^luna-bare .* bare {2}/mu);
		expect(listed.message).toMatch(
			/^luna-bare [^\n]*\n {2}left: 不明\n {2}member: no — bare です/mu,
		);
	});
});

describe("the orchestrator's side starts GUI agents only", () => {
	const world = () => withLeader(new FakePorts());

	const start = (...more: string[]) => [
		"agent",
		"new",
		"--workspace",
		"f0000000-0000-4000-8000-000000000001",
		"--managed",
		"--name",
		"worker",
		...more,
	];

	it("refuses a profile with no GUI from the orchestrator", async () => {
		const { ports, service } = world();
		await expect(
			viaSocket(service, start("--profile", "cursor"), coordinator),
		).rejects.toThrow(
			/^cursor ではいまメンバーを動かせません: GUI のない custom のプロファイルです \(ターミナルでしか動きません。リーダーの側から始めるのは GUI エージェントだけです\)。[\s\S]*いまメンバーを動かせるプロファイル:\nclaude/u,
		);
		expect(ports.calls).toEqual([]);
	});

	it("refuses an issue assign with a profile with no GUI from the orchestrator", async () => {
		const { ports, service } = world();
		await expect(
			viaSocket(
				service,
				FULL_ASSIGN.map((one) => (one === "claude" ? "cursor" : one)),
				coordinator,
			),
		).rejects.toThrow(
			/cursor ではいまメンバーを動かせません: GUI のない custom のプロファイルです/u,
		);
		expect(ports.calls).toEqual([]);
	});

	it("refuses a queued start whose profile has no GUI", async () => {
		const { ports, service } = world();
		await expect(
			service.runStart({
				command: {
					verb: "agent-new",
					workspace: "f0000000-0000-4000-8000-000000000001",
					profile: "cursor",
					managed: true,
				},
				asker: "leader",
			}),
		).rejects.toThrow(/リーダーの側から始めるのは GUI エージェントだけです/u);
		expect(ports.calls).toEqual([]);
	});

	it("refuses a profile with no GUI from a managed agent too", async () => {
		const { ports, service } = world();
		await ports.manageAgent(anAgentId("aaaa1111-0000-4000-8000-000000000000"));
		ports.calls.length = 0;
		await expect(
			viaSocket(service, start("--profile", "cursor"), self),
		).rejects.toThrow(/リーダーの側から始めるのは GUI エージェントだけです/u);
	});

	it("accepts a GUI start", async () => {
		const { ports, service } = world();
		const task = ports.service.tasks.newTask({ title: "作業" });
		await carriedOut(
			ports,
			service,
			start("--profile", "claude", "--task", String(task.number)),
			coordinator,
		);
		expect(ports.calls).toContain(
			"create f0000000-0000-4000-8000-000000000001 claude gui name worker",
		);
	});

	it("starts the person's own start as its profile's kind has it", async () => {
		const { ports, service } = world();
		await service.run(
			{
				verb: "agent-new",
				workspace: "f0000000-0000-4000-8000-000000000001",
				profile: "claude",
				managed: false,
			},
			undefined,
		);
		await service.run(
			{
				verb: "agent-new",
				workspace: "f0000000-0000-4000-8000-000000000001",
				profile: "cursor",
				managed: false,
			},
			undefined,
		);
		expect(ports.calls).toContain(
			"create f0000000-0000-4000-8000-000000000001 claude gui",
		);
		expect(ports.calls).toContain(
			"create f0000000-0000-4000-8000-000000000001 cursor tui",
		);
	});
});

describe("a worker from the orchestrator's side: its Issue linked, in its own worktree", () => {
	const ISSUE = "https://github.com/o/app/issues/123";

	/** An Issue in the tracker repository, worked on in o/app. */
	const TRACKER = "https://github.com/o/kanban/issues/9";

	/** A clone (`/src/app`, o/app) and the worktrees opened of it. */
	class ClonePorts extends FakePorts {
		override openWorkspace(
			path: string,
			machine: MachineId,
			worktree: string | undefined,
			opener: WorkspaceOpener,
			folderName?: string,
		) {
			void super.openWorkspace(path, machine, worktree, opener, folderName);
			if (worktree === undefined)
				return Promise.resolve(
					aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
				);
			this.spaces = [
				...this.spaces.filter((one) => one.id !== "wt"),
				workspace({
					id: aWorkspaceId("wt"),
					name: `app_${worktree}`,
					root: workspaceRoot(`/src/app_${worktree}`),
					branch: worktree,
					worktreeOf: "/src/app",
					repositoryUrl: "https://github.com/o/app",
					selected: false,
					agents: [],
				}),
			];
			return Promise.resolve(aWorkspaceId("wt"));
		}
		override assignIssue(request: IssueAssignRequest) {
			void super.assignIssue(request);
			return Promise.resolve({
				workspaceId: aWorkspaceId("f0000000-0000-4000-8000-000000000001"),
				agentId: anAgentId("issue-agent"),
			});
		}
	}

	function world() {
		const ports = new ClonePorts();
		ports.spaces = ports.spaces.map((one) =>
			one.id === "f0000000-0000-4000-8000-000000000001"
				? { ...one, repositoryUrl: "https://github.com/o/app" }
				: one,
		);
		return withLeader(ports);
	}

	const agentNew = (
		task: Pick<Task, "number">,
		where = "f0000000-0000-4000-8000-000000000001",
	) => [
		"agent",
		"new",
		"--workspace",
		where,
		"--profile",
		"claude",
		"--managed",
		"--task",
		String(task.number),
		"--name",
		"worker",
		...(where === "f0000000-0000-4000-8000-000000000001"
			? ["--branch", "investigate", "--worktree-name", "app_investigate"]
			: []),
	];

	const assign = (
		url: string,
		repo: string,
		{ number: task }: Pick<Task, "number">,
		branch: string,
	) =>
		({
			verb: "issue-assign",
			url,
			repo,
			branch,
			worktreeName: "app_123",
			name: "worker",
			place: "worktree",
			editorOnly: false,
			profile: "claude",
			action: "issue_assignment",
			managed: true,
			task,
		}) as const;

	const assigned = (ports: ClonePorts) => {
		const call = ports.calls.find((one) => one.startsWith("assign "))!;
		return JSON.parse(call.slice("assign ".length)) as Record<string, unknown>;
	};

	it("agent new --task for a task with an Issue is refused, pointing to issue assign in the task's clone", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, ISSUE);
		await expect(
			viaSocket(service, agentNew(task), coordinator),
		).rejects.toThrow(
			/は Issue https:\/\/github\.com\/o\/app\/issues\/123 をリンクしています。メンバーは issue assign で始めてください.*--task 1 --repo https:\/\/github\.com\/o\/app --workspace f0000000-0000-4000-8000-000000000001 --branch <branch> --worktree-name <folder> --name <name> /u,
		);
		expect(ports.calls.filter((one) => one.startsWith("create"))).toEqual([]);
	});

	it("a tracker's Issue: the refusal names the task's code repository, and leaves every name to the caller", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, TRACKER);
		await expect(
			viaSocket(service, agentNew(task), coordinator),
		).rejects.toThrow(
			/--repo https:\/\/github\.com\/o\/app --workspace f0000000-0000-4000-8000-000000000001 --branch <branch> --worktree-name <folder> --name <name> /u,
		);
	});

	it("a tracker's Issue: the refusal knows the Workspace by its folder as every command does, a slash after it too", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, TRACKER);
		const { root } = ports.spaces.find(
			(one) => one.id === "f0000000-0000-4000-8000-000000000001",
		)!;
		await expect(
			viaSocket(service, agentNew(task, `${root}/`), coordinator),
		).rejects.toThrow(
			/--repo https:\/\/github\.com\/o\/app --workspace f0000000-0000-4000-8000-000000000001 /u,
		);
	});

	it("no code repository (the Scratch as --workspace): refused, saying one is needed", async () => {
		const { ports, service } = world();
		ports.spaces = ports.spaces.map((one) =>
			one.id === "f0000000-0000-4000-8000-000000000001"
				? { ...one, repositoryUrl: undefined }
				: one,
		);
		const task = loginTask(ports, TRACKER);
		await expect(
			viaSocket(service, agentNew(task), coordinator),
		).rejects.toThrow(
			/はそのクローンではないので、コードのリポジトリを指定してください/u,
		);
	});

	it("agent new --task makes its worktree when typed; only the agent's start is handed over", async () => {
		const { ports, service } = world();
		const task = ports.service.tasks.newTask({ title: "Fix login" });
		await viaSocket(service, agentNew(task), coordinator);
		expect(ports.calls.some((one) => one.startsWith("open /src/app"))).toBe(
			true,
		);
		expect(ports.calls.some((one) => one.startsWith("create"))).toBe(false);
		expect(ports.accepted[0]!.prepared).toEqual({ workspaceId: "wt" });
		ports.calls = [];
		await carryOut(ports, service);
		expect(ports.calls.some((one) => one.startsWith("open "))).toBe(false);
		expect(ports.calls.some((one) => one.startsWith("create wt"))).toBe(true);
	});

	it("an accepted agent new for such a task is refused too when carried out", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, ISSUE);
		await expect(
			service.runStart({
				command: {
					verb: "agent-new",
					workspace: "f0000000-0000-4000-8000-000000000001",
					profile: "claude",
					managed: true,
					task: task.number,
				},
				caller: coordinator,
				asker: "leader",
			}),
		).rejects.toThrow(/メンバーは issue assign で始めてください/u);
	});

	it("issue assign --task links the Issue and starts in a worktree", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, ISSUE);
		const answer = await carriedOut(
			ports,
			service,
			assign(ISSUE, "https://github.com/o/app", task, "feature/123-fix-login"),
			coordinator,
		);
		expect(assigned(ports)).toMatchObject({
			item: itemAt(ISSUE),
			repository: { owner: "o", repository: "app" },
			branch: "feature/123-fix-login",
			place: "worktree",
		});
		expect(answer.data).toMatchObject({ task: task.id });
		expect(ports.store.tasks()[0]!.issue).toEqual(itemAt(ISSUE));
		// Nothing said about a tracker.
		expect(ports.queued).toEqual([]);
	});

	it("a tracker's Issue with the code repository as --repo: accepted, worktree in the code clone, the worker told where the PR goes", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, TRACKER);
		await carriedOut(
			ports,
			service,
			{
				...assign(
					TRACKER,
					"https://github.com/o/app",
					task,
					"feature/o/kanban#9-fix-login",
				),
				prompt: "go",
			},
			coordinator,
		);
		expect(assigned(ports)).toMatchObject({
			item: itemAt(TRACKER),
			repository: { owner: "o", repository: "app" },
			place: "worktree",
		});
		expect(ports.store.tasks()[0]!.issue).toEqual(itemAt(TRACKER));
		const told = ports.queued[0]!;
		expect(told[0]).toBe("issue-agent");
		expect(told[1]).toMatch(
			/はトラッカーのリポジトリ o\/kanban にあります。コードの変更と pull request はコードのリポジトリ o\/app .*o\/kanban#9 \(または URL\) と完全な形で参照.*ブランチ名も完全な形 \(o\/kanban#9\).*9 だけだと o\/app#9 と読まれます/u,
		);
		expect(told[1]).toContain("go");
	});

	it("refuses a tracker's Issue on a branch that does not name it in full, and starts nothing", async () => {
		// In o/app, `feature/9-kanban-…` reads as o/app#9.
		const { ports, service } = world();
		const task = loginTask(ports, TRACKER);
		for (const branch of ["feature/9-kanban-fix-login", "feature/o/app#9-x"])
			await expect(
				service.run(
					assign(TRACKER, "https://github.com/o/app", task, branch),
					coordinator,
				),
			).rejects.toThrow(
				`--branch ${branch} に o/kanban#9 が入っていません。別のリポジトリの Issue のための o/app のブランチは、DevHub が worktree の Issue を読めるよう完全な形で指します`,
			);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(false);
		// In the Issue's own repository.
		const own = ports.service.tasks.newTask({
			title: "Own",
			issue: itemAt(ISSUE),
		});
		await carriedOut(
			ports,
			service,
			assign(ISSUE, "https://github.com/o/app", own, "feature/123-x"),
			coordinator,
		);
		expect(assigned(ports)).toMatchObject({ branch: "feature/123-x" });
	});

	it("starts issue assign --task on a task whose card is in a blocked lane", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, ISSUE);
		readBlocked(ports, ISSUE);
		expect(taskWireOf(ports, task.id).cardsHold).toBe("ブロック中");
		await carriedOut(
			ports,
			service,
			assign(ISSUE, "https://github.com/o/app", task, "feature/123-fix-login"),
			coordinator,
		);
		expect(ports.calls.filter((call) => call.startsWith("assign")).length).toBe(
			1,
		);
	});

	it("a queued issue assign keeps the Issue, the clone and the branch", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, ISSUE);
		await service.runStart({
			command: assign(
				ISSUE,
				"https://github.com/o/app",
				task,
				"feature/123-fix-login",
			),
			caller: coordinator,
			asker: "leader",
		});
		expect(assigned(ports)).toMatchObject({
			item: itemAt(ISSUE),
			repository: { owner: "o", repository: "app" },
			branch: "feature/123-fix-login",
			place: "worktree",
		});
	});

	it("a repo task without an Issue gets a worktree of its own, not the main checkout", async () => {
		const { ports, service } = world();
		const task = ports.service.tasks.newTask({ title: "Investigate 500s" });
		await carriedOut(ports, service, agentNew(task), coordinator);
		expect(ports.calls).toContain(
			"open /src/app local investigate managed in app_investigate",
		);
		expect(ports.calls).toContain("create wt claude gui name worker");
		expect(ports.calls).not.toContain(
			"create f0000000-0000-4000-8000-000000000001 claude gui name worker",
		);
	});

	it("a queued start of a repo task without an Issue gets the worktree too", async () => {
		const { ports, service } = world();
		const task = ports.service.tasks.newTask({ title: "Investigate 500s" });
		await service.runStart({
			command: {
				verb: "agent-new",
				workspace: "f0000000-0000-4000-8000-000000000001",
				profile: "claude",
				managed: true,
				task: task.number,
				name: "worker",
				branch: "investigate",
				worktreeName: "app_investigate",
			},
			caller: coordinator,
			asker: "leader",
		});
		expect(ports.calls).toContain("create wt claude gui name worker");
	});

	it("the person's own agent new stays where they asked", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, ISSUE);
		await carriedOut(
			ports,
			service,
			{
				verb: "agent-new",
				workspace: "f0000000-0000-4000-8000-000000000001",
				profile: "claude",
				managed: true,
				task: task.number,
			},
			undefined,
		);
		expect(ports.calls).toContain(
			"create f0000000-0000-4000-8000-000000000001 claude gui",
		);
	});

	it("the orchestrator's side names every name: an agent new without them is refused, naming each, and nothing starts", async () => {
		const { ports, service } = world();
		const task = ports.service.tasks.newTask({ title: "Investigate 500s" });
		const bare = agentNew(task).filter(
			(one, at, all) =>
				![one, all[at - 1]].some(
					(word) =>
						word === "--name" ||
						word === "--branch" ||
						word === "--worktree-name",
				),
		);
		await expect(viaSocket(service, bare, coordinator)).rejects.toThrow(
			/リーダーの側からは --name <name> を付けてください[\s\S]*\/src\/app はクローンのメインのチェックアウトなので、リーダーの側からは --branch <branch> を付けてください[\s\S]*\/src\/app はクローンのメインのチェックアウトなので、リーダーの側からは --worktree-name <folder> を付けてください/u,
		);
		// Not one segment beside the clone.
		await expect(
			viaSocket(
				service,
				agentNew(task).map((one) =>
					one === "app_investigate" ? "../elsewhere" : one,
				),
				coordinator,
			),
		).rejects.toThrow(/--worktree-name "..\/elsewhere" is one folder name/u);
		expect(
			ports.calls.filter(
				(one) => one.startsWith("open") || one.startsWith("create"),
			),
		).toEqual([]);
	});

	it("refuses --branch and --worktree-name for an agent new in a Workspace that is no main checkout", async () => {
		const { ports, service } = world();
		const task = ports.service.tasks.newTask({ title: "Investigate 500s" });
		await expect(
			viaSocket(
				service,
				[
					...agentNew(task, "scratch"),
					"--branch",
					"x",
					"--worktree-name",
					"app_x",
				],
				coordinator,
			),
		).rejects.toThrow(
			/--branch と --worktree-name はクローンのメインのチェックアウトの worktree を指します/u,
		);
	});

	it("an issue assign from the orchestrator's side without its folder or the agent's name is refused, naming each; the person's own still derives them", async () => {
		const { ports, service } = world();
		const task = loginTask(ports, ISSUE);
		const {
			worktreeName: _folder,
			name: _name,
			...unnamed
		} = assign(ISSUE, "https://github.com/o/app", task, "fix-login");
		await expect(service.run(unnamed, coordinator)).rejects.toThrow(
			/リーダーの側からは --worktree-name <folder> を付けてください.*\nリーダーの側からは --name <name> を付けてください/u,
		);
		await expect(
			service.run(
				{ ...unnamed, place: "root", branch: undefined, name: "w" },
				coordinator,
			),
		).rejects.toThrow(/リーダーの側からは --branch <branch> を付けてください/u);
		await expect(
			service.run(
				{ ...unnamed, place: "root", worktreeName: "app_x", name: "w" },
				coordinator,
			),
		).rejects.toThrow(
			/--worktree-name は worktree の名前で、--root はクローンそのもので作業します/u,
		);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(false);
		await carriedOut(
			ports,
			service,
			assign(ISSUE, "https://github.com/o/app", task, "fix-login"),
			coordinator,
		);
		expect(assigned(ports)).toMatchObject({
			branch: "fix-login",
			worktreeName: "app_123",
			name: "worker",
		});
		// The person's own: no names needed.
		ports.calls = [];
		await carriedOut(ports, service, { ...unnamed, managed: false }, undefined);
		expect(assigned(ports)).not.toHaveProperty("worktreeName");
		// Theirs still when they put it under management: who asks decides.
		ports.calls = [];
		await carriedOut(ports, service, { ...unnamed, managed: true }, undefined);
		expect(assigned(ports)).not.toHaveProperty("worktreeName");
	});

	it("workspace open --worktree from the orchestrator's side needs --worktree-name and passes it on; the person's does not", async () => {
		const { ports, service } = world();
		await expect(
			viaSocket(
				service,
				["workspace", "open", "/src/app", "--worktree", "investigate"],
				coordinator,
			),
		).rejects.toThrow(
			/リーダーの側からは --worktree-name <folder> を付けてください/u,
		);
		expect(ports.calls.some((one) => one.startsWith("open"))).toBe(false);
		await viaSocket(
			service,
			[
				"workspace",
				"open",
				"/src/app",
				"--worktree",
				"investigate",
				"--worktree-name",
				"app_investigate",
			],
			coordinator,
		);
		expect(ports.calls).toContain(
			"open /src/app local investigate managed in app_investigate",
		);
		ports.calls = [];
		await viaSocket(
			service,
			["workspace", "open", "/src/app", "--worktree", "investigate"],
			undefined,
		);
		expect(ports.calls).toContain("open /src/app local investigate person's");
	});

	describe("--workspace given as the path of a folder no Workspace has open", () => {
		const start = (
			task: Pick<Task, "number">,
			where: string,
			...more: string[]
		) => [
			"agent",
			"new",
			"--workspace",
			where,
			"--profile",
			"claude",
			"--managed",
			"--task",
			String(task.number),
			"--name",
			"worker",
			...more,
		];
		/** A world where a folder opened by its path becomes the Workspace `w9`. */
		function pathWorld() {
			const built = world();
			const { ports } = built;
			const open = ports.openWorkspace.bind(ports);
			ports.openWorkspace = (path, machine, worktree, opener, folderName) => {
				if (worktree !== undefined)
					return open(path, machine, worktree, opener, folderName);
				ports.calls.push(
					`open ${path} ${machine} -${opener === "orchestrator" ? " managed" : " person's"}`,
				);
				ports.spaces = [
					...ports.spaces,
					workspace({
						id: aWorkspaceId("w9"),
						name: "notes",
						root: workspaceRoot(path),
						selected: false,
						agents: [],
					}),
				];
				return Promise.resolve(aWorkspaceId("w9"));
			};
			return built;
		}

		it("a clone's path with --branch and --worktree-name makes the worktree and starts there, the clone itself never opened", async () => {
			const { ports, service } = pathWorld();
			ports.paths.set("/src/lib", "directory");
			ports.folderCheckouts.set("/src/lib", { kind: "main" });
			const task = ports.service.tasks.newTask({ title: "Investigate" });
			const answer = await viaSocket(
				service,
				start(
					task,
					"/src/lib/",
					"--branch",
					"feat",
					"--worktree-name",
					"lib_feat",
				),
				coordinator,
			);
			await carryOut(ports, service);
			expect(ports.checkoutAsked).toContain("/src/lib");
			expect(ports.calls.filter((one) => one.startsWith("open"))).toEqual([
				"open /src/lib local feat managed in lib_feat",
			]);
			expect(ports.calls.some((one) => one.startsWith("create wt"))).toBe(true);
			expect(ports.spaces.some((one) => one.root === "/src/lib")).toBe(false);
			expect(JSON.stringify(answer)).toContain(
				"このためにワークスペース wt として開きました。表示もフォーカスもしていません",
			);
		});

		it("a clone's path from the orchestrator's side still needs --branch and --worktree-name, and nothing is opened without them", async () => {
			const { ports, service } = pathWorld();
			ports.paths.set("/src/lib", "directory");
			ports.folderCheckouts.set("/src/lib", { kind: "main" });
			const task = ports.service.tasks.newTask({ title: "Investigate" });
			await expect(
				viaSocket(service, start(task, "/src/lib"), coordinator),
			).rejects.toThrow(
				/\/src\/lib はクローンのメインのチェックアウトなので、リーダーの側からは --branch <branch> を付けてください/u,
			);
			expect(ports.calls.some((one) => one.startsWith("open"))).toBe(false);
		});

		it("a plain folder's path is opened, not shown or focused, and the agent starts there, the answer saying so", async () => {
			const { ports, service } = pathWorld();
			ports.paths.set("/home/u/notes", "directory");
			const task = ports.service.tasks.newTask({ title: "Investigate" });
			const answer = await viaSocket(
				service,
				start(task, "/home/u/notes"),
				coordinator,
			);
			await carryOut(ports, service);
			expect(ports.calls.filter((one) => one.startsWith("open"))).toEqual([
				"open /home/u/notes local - managed",
			]);
			expect(ports.calls.some((one) => one.startsWith("create w9"))).toBe(true);
			expect(JSON.stringify(answer)).toContain(
				" (このためにワークスペース w9 として開きました。表示もフォーカスもしていません)",
			);
			// --branch names a worktree of a clone, and this is no clone.
			await expect(
				viaSocket(
					service,
					start(
						task,
						"/home/u/other",
						"--branch",
						"x",
						"--worktree-name",
						"other_x",
					),
					coordinator,
				),
			).rejects.toThrow(/\/home\/u\/other はこのマシンにありません/u);
		});

		it("a folder the person has not trusted is still asked about by the start: one waiting on their answer is not started twice", async () => {
			const { ports, service } = pathWorld();
			ports.paths.set("/home/u/notes", "directory");
			const task = ports.service.tasks.newTask({ title: "Investigate" });
			// The first start opened it and waits on the person's trust answer.
			ports.awaitingTrust = [heldAgent(aWorkspaceId("w9"), "claude", "worker")];
			await expect(
				viaSocket(service, start(task, "/home/u/notes"), coordinator),
			).rejects.toThrow(
				/\/home\/u\/notes での “worker”の開始が、DevHub でマスターの信頼の答えを待っています \(エージェント held-agent\)/u,
			);
			expect(ports.calls.some((one) => one.startsWith("create"))).toBe(false);
		});

		it("refuses a name that names nothing saying what was looked for and that a path is accepted, and a path that is no folder", async () => {
			const { ports, service } = pathWorld();
			const task = ports.service.tasks.newTask({ title: "Investigate" });
			await expect(
				viaSocket(service, start(task, "nosuch"), coordinator),
			).rejects.toThrow(
				/"nosuch" という開いたワークスペースはありません。ワークスペースの id \(か、その先頭 4 文字以上\) でも名前でもなく、scratch でも orchestrator でもありません。'devhub --tell workspace list' で確かめてください。フォルダのパス \(絶対パス、\.\/x、\.\.\/x、~\/x\) も使えます/u,
			);
			await expect(
				viaSocket(service, start(task, "/src/gone"), coordinator),
			).rejects.toThrow(/\/src\/gone はこのマシンにありません/u);
			ports.paths.set("/src/file", "file");
			await expect(
				viaSocket(service, start(task, "/src/file"), coordinator),
			).rejects.toThrow(/\/src\/file はフォルダではなくファイルです/u);
			// A command that acts on an open Workspace says how to open it.
			await expect(
				service.run(
					{ verb: "workspace-show", workspace: "/src/lib" },
					undefined,
				),
			).rejects.toThrow(
				/\/src\/lib を開いているワークスペースはありません.*devhub --tell workspace open \/src\/lib/u,
			);
			expect(
				ports.calls.some(
					(one) => one.startsWith("open") || one.startsWith("create"),
				),
			).toBe(false);
		});
	});

	describe("a clone on an SSH host", () => {
		/**
		 * f0000000-0000-4000-8000-000000000001 is the clone on build-host, and the Sidebar's last status round
		 * failed there (a loaded host's timeout): it left no repository facts.
		 */
		function onHost() {
			const { ports, service } = world();
			ports.spaces = ports.spaces.map((one) =>
				one.id === "f0000000-0000-4000-8000-000000000001"
					? {
							...one,
							root: workspaceRoot("/home/u/src/app"),
							machine: machineOfHost("build-host"),
							repositoryUrl: undefined,
							worktreeOf: undefined,
						}
					: one,
			);
			return { ports, service };
		}

		it("its main checkout takes --branch and --worktree-name, as git on the host says, whatever the last status round left", async () => {
			const { ports, service } = onHost();
			ports.checkouts.set("f0000000-0000-4000-8000-000000000001", {
				kind: "main",
			});
			const task = ports.service.tasks.newTask({ title: "Investigate" });
			await carriedOut(ports, service, agentNew(task), coordinator);
			expect(ports.checkoutAsked).toContain(
				"f0000000-0000-4000-8000-000000000001",
			);
			expect(ports.calls).toContain(
				"open /home/u/src/app ssh:build-host investigate managed in app_investigate",
			);
			expect(ports.calls.some((one) => one.startsWith("create wt"))).toBe(true);
		});

		it("git that did not answer is the refusal, with git's reason, never 'not one'", async () => {
			for (const reason of [
				"git rev-parse did not answer in 30s. (ssh:build-host: git rev-parse --is-bare-repository in /home/u/src/app)",
				"ssh: connect to host build-host port 22: Connection timed out (ssh:build-host: git rev-parse in /home/u/src/app)",
			]) {
				const { ports, service } = onHost();
				ports.checkouts.set("f0000000-0000-4000-8000-000000000001", {
					kind: "unknown",
					reason,
				});
				const task = ports.service.tasks.newTask({ title: "Investigate" });
				const refused = await refusalOf(service, agentNew(task));
				expect(refused).toContain(
					"/home/u/src/app（build-host）がクローンのメインのチェックアウトか分からなかったので、何も始めていません: ",
				);
				expect(refused).toContain(reason);
				expect(refused).not.toMatch(/is not one/u);
				expect(
					ports.calls.filter(
						(one) => one.startsWith("open") || one.startsWith("create"),
					),
				).toEqual([]);
			}
		});

		it("the worktree itself is refused as before, saying which it is", async () => {
			const { ports, service } = onHost();
			ports.checkouts.set("f0000000-0000-4000-8000-000000000001", {
				kind: "not",
				why: "worktree",
			});
			const task = ports.service.tasks.newTask({ title: "Investigate" });
			await expect(
				viaSocket(service, agentNew(task), coordinator),
			).rejects.toThrow(
				/--branch と --worktree-name はクローンのメインのチェックアウトの worktree を指しますが、\/home\/u\/src\/app はそうではありません \(それ自体が worktree です\)。外してください/u,
			);
		});

		it("the person's agent new with neither flag asks git nothing", async () => {
			const { ports, service } = onHost();
			ports.checkouts.set("f0000000-0000-4000-8000-000000000001", {
				kind: "unknown",
				reason: "down",
			});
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
				],
				undefined,
			);
			expect(ports.checkoutAsked).toEqual([]);
			expect(
				ports.calls.some((one) =>
					one.startsWith("create f0000000-0000-4000-8000-000000000001"),
				),
			).toBe(true);
		});

		it("workspace open <its id> --worktree opens the worktree on the host, not a folder named for the id here", async () => {
			const { ports, service } = onHost();
			await viaSocket(
				service,
				[
					"workspace",
					"open",
					"f0000000-0000-4000-8000-000000000001",
					"--worktree",
					"investigate",
					"--worktree-name",
					"app_investigate",
				],
				coordinator,
			);
			expect(ports.calls).toContain(
				"open /home/u/src/app ssh:build-host investigate managed in app_investigate",
			);
			ports.calls = [];
			// A path is still a path where devhub was typed.
			await viaSocket(service, ["workspace", "open", "w2"], undefined);
			expect(ports.calls).toContain("open /w2 local - person's");
		});
	});
});
