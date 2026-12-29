/**
 * `devhub --tell issue assign|actions`.
 */

import { itemId } from "../../../../model/github.js";
import {
	anAgentId,
	aWorkspaceId,
	aNode,
} from "../../../../model/ids.testKit.js";
import { machineOfHost } from "../../../../model/machineId.js";
import { workspaceRoot } from "../../../../model/location.js";
import { itemAt, knownItem } from "../../../../model/github.testKit.js";
import { taskId, type TaskId } from "../../../../model/orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { type IssueAssignRequest } from "../../../shell/issueAssignments.js";
import {
	issue,
	laneWorkflows,
} from "../../../orchestrator/orchestratorWorld.testKit.js";
import {
	agent,
	workspace,
	coordinator,
	setup,
	viaSocket,
	ASSIGNED_ISSUE,
	FULL_ASSIGN,
	carriedOut,
	carryOut,
} from "../service.testKit.js";

function assignTo(task: TaskId): string[] {
	return [...FULL_ASSIGN, "--task", String(task)];
}

describe("issue assign", () => {
	it("hands an Issue on with the branch it was given, and the extra prompt", async () => {
		const { service, ports } = setup();
		const answer = await service.run(
			{
				verb: "issue-assign",
				url: "https://github.com/o/r/issues/123",
				branch: "123-fix-login-timeout",
				place: "worktree",
				editorOnly: false,
				profile: "claude",
				action: "issue_assignment",
				prompt: "only the backend",
				managed: false,
			},
			coordinator,
		);
		expect(ports.calls[0]).toContain('"branch":"123-fix-login-timeout"');
		expect(ports.calls[0]).toContain('"profile":"claude"');
		// No --repo: the Issue's own repository, its clone the app's to find.
		expect(ports.calls[0]).toContain(
			'"repository":{"owner":"o","repository":"r"}',
		);
		expect(ports.queued).toEqual([["issue-agent", "only the backend"]]);
		expect(answer.message).toContain("エージェント issue-agent が");
	});
});

describe("issue assign, its choices named", () => {
	it("passes every choice of issue assign through, and none it was not given", async () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({
			title: "T",
			issue: itemAt(ASSIGNED_ISSUE),
		});
		const args = assignTo(task.id);
		await carriedOut(ports, service, args, coordinator);
		const assigned = JSON.parse(
			ports.calls[0]!.slice("assign ".length),
		) as IssueAssignRequest;
		expect(assigned).toMatchObject({
			repository: { owner: "o", repository: "r" },
			branch: "7-fix",
			place: "worktree",
			profile: "claude",
			action: "issue_assignment",
		});
		expect(ports.calls.slice(1)).toEqual([
			"managed issue-agent true",
			"meta issue-agent role implementer",
			"meta issue-agent parent bbbb2222-0000",
		]);
		// --action none: no action, and so nothing to send.
		ports.calls = [];
		const none = args.map((one, at) =>
			args[at - 1] === "--action" ? "none" : one,
		);
		await carriedOut(ports, service, none, coordinator);
		const bare = JSON.parse(
			ports.calls[0]!.slice("assign ".length),
		) as IssueAssignRequest;
		expect(bare.action).toBeUndefined();
	});

	it("refuses a start by the name an Issue had, its agent known by the one it has now", async () => {
		const { service, ports } = setup();
		ports.spaces[0] = {
			...ports.spaces[0]!,
			agents: [
				agent({
					name: "Claude 7",
					meta: { issue: "https://github.com/o/renamed/issues/7" },
				}),
			],
		};
		ports.taskStore.itemsRenamed(
			new Map([
				[
					itemId(itemAt("https://github.com/o/r/issues/7")),
					itemAt("https://github.com/o/renamed/issues/7"),
				],
			]),
			0,
		);
		await expect(viaSocket(service, FULL_ASSIGN, coordinator)).rejects.toThrow(
			/o\/renamed#7 にはもうエージェント \(Claude 7\) がいます/u,
		);
	});

	it("refuses a start on an Issue an agent is already on, in every way a start is made, and does nothing", async () => {
		const { service, ports } = setup();
		ports.spaces[0] = {
			...ports.spaces[0]!,
			agents: [
				agent({
					name: "Claude 7",
					meta: { issue: "https://github.com/o/r/issues/7" },
				}),
			],
		};
		const said = /o\/r#7 にはもうエージェント \(Claude 7\) がいます/u;
		await expect(viaSocket(service, FULL_ASSIGN, coordinator)).rejects.toThrow(
			said,
		);
		await expect(
			viaSocket(
				service,
				[
					"agent",
					"new",
					"--workspace",
					"w1",
					"--profile",
					"claude",
					"--unmanaged",
					"--meta",
					"issue=https://github.com/o/r/pull/7",
				],
				coordinator,
			),
		).rejects.toThrow(said);
		// A start held for a slot is checked again when it is carried out.
		await expect(
			service.runStart({
				command: {
					verb: "issue-assign",
					url: "https://github.com/o/r/issues/7",
					repo: "https://github.com/o/r",
					branch: "7-fix",
					place: "worktree",
					profile: "claude",
					managed: true,
					action: "issue_assignment",
					editorOnly: false,
				},
				caller: coordinator,
				asker: "leader",
			}),
		).rejects.toThrow(said);
		expect(ports.calls).toEqual([]);
		// Another Issue is not in the way.
		const other = setup();
		const task = other.ports.service.tasks.newTask({
			title: "T",
			issue: itemAt("https://github.com/o/r/issues/8"),
		});
		other.ports.spaces[0] = ports.spaces[0]!;
		await carriedOut(
			other.ports,
			other.service,
			assignTo(task.id).map((word) =>
				word === "https://github.com/o/r/issues/7"
					? "https://github.com/o/r/issues/8"
					: word,
			),
			coordinator,
		);
		expect(other.ports.calls[0]).toMatch(/^assign /u);
	});

	it("refuses a wrong issue assign when it is typed, before anything is accepted", async () => {
		const { service, ports } = setup();
		ports.service.tasks.newTask({ title: "T", issue: itemAt(ASSIGNED_ISSUE) });
		ports.prepareIssue = () =>
			Promise.reject(new Error("no clone of o/r was found"));
		await expect(
			viaSocket(service, [...FULL_ASSIGN, "--task", "1"], coordinator),
		).rejects.toThrow("no clone of o/r was found");
		expect(ports.accepted).toEqual([]);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(false);
	});

	// A task waiting on a gate is assigned all
	// the same; its wait is said with the answer, never a refusal.
	it("assigns an issue to a task that waits on a gate, saying what it waits on", async () => {
		const { service, ports } = setup();
		// In a lane its workflow waits in: what a gate may stand before.
		ports.workflows = laneWorkflows(["Blocked"], []);
		ports.items = [
			issue({
				...knownItem(ASSIGNED_ISSUE),
				title: "T",
				boards: [{ ref: "acme/7", lane: "Blocked" }],
			}),
		];
		ports.service.observe();
		ports.service.tasks.newTask({ title: "T", issue: itemAt(ASSIGNED_ISSUE) });
		ports.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob の返事" }],
			by: { kind: "party", name: "Bob" },
			before: [aNode("t1")],
			expect: { kind: "within", ms: 86_400_000 },
		});
		const held = await viaSocket(service, assignTo(taskId(1)), coordinator);
		expect(held.message).toMatch(
			/^開始しました: DevHub が %1 の issue assign を実行し/u,
		);
		expect(held.message).toContain(
			"%1 は、計画でその前にある gate=1 external 'Bob の返事' が未了のまま進みます。順序がもう要らなければ計画を直してください (task gate remove <g>、task after 1 <node> --remove)。",
		);
		expect(ports.accepted).toHaveLength(1);
	});

	it("settles the folder of an issue assign when it is typed, hands it prepared to run_background, and starts the agent in it when it runs", async () => {
		const { service, ports } = setup();
		ports.service.tasks.newTask({ title: "T", issue: itemAt(ASSIGNED_ISSUE) });
		// From the orchestrator's side a start is GUI only.
		const args = [...FULL_ASSIGN, "--task", "1"];
		const held = await viaSocket(service, args, coordinator);
		expect(held.message).toMatch(
			/^開始しました: DevHub が %1 の issue assign を実行し/u,
		);
		expect(ports.prepares).toEqual(["https://github.com/o/r/issues/7"]);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(false);
		const start = ports.accepted[0]!;
		expect(start.prepared).toMatchObject({
			place: { kind: "local", path: "/work/issue" },
		});
		ports.calls = [];
		await carryOut(ports, service);
		// Prepared once: carried out, it does not prepare again.
		expect(ports.prepares).toHaveLength(1);
		expect(ports.calls.some((one) => one.startsWith("assign "))).toBe(true);
	});

	it("assigns an Issue only to its own task, before preparing", async () => {
		const { service, ports } = setup();
		ports.service.tasks.newTask({ title: "T" });
		ports.service.tasks.newTask({
			title: "U",
			issue: itemAt("https://github.com/o/r/issues/8"),
		});
		const args = FULL_ASSIGN;
		await expect(
			viaSocket(service, [...args, "--task", "1"], coordinator),
		).rejects.toThrow(
			/%1 には Issue がありません \(タスクの Issue は作るときに決めた 1 つだけ/u,
		);
		await expect(
			viaSocket(service, [...args, "--task", "2"], coordinator),
		).rejects.toThrow(
			/%2 は https:\/\/github.com\/o\/r\/issues\/8 のタスクで、.* はその Issue でもその pull request でもありません/u,
		);
		expect(ports.store.task(taskId(1))?.issue).toBeUndefined();
		expect(ports.prepares).toEqual([]);
		const own = ports.service.tasks.newTask({
			title: "V",
			issue: itemAt(ASSIGNED_ISSUE),
		});
		await viaSocket(service, [...args, "--task", String(own.id)], coordinator);
		expect(ports.store.task(own.id)!.issue).toEqual(itemAt(ASSIGNED_ISSUE));
	});

	it("refuses an issue assign that leaves any choice open, naming every flag and its values, and does nothing", async () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({
			title: "T",
			issue: itemAt(ASSIGNED_ISSUE),
		});
		const args = assignTo(task.id);
		await expect(
			viaSocket(
				service,
				["issue", "assign", "https://github.com/o/r/issues/7"],
				coordinator,
			),
		).rejects.toThrow(
			[
				"--branch <name> か --root を付けてください: --branch NAME は NAME の worktree (なければ作る) で、--root はクローンそのもので作業します (--branch があれば NAME に切り替え、なければそのまま)",
				"--profile を付けてください: claude, codex, cursor (devhub --tell profile list で確かめられます)",
				"--managed か --unmanaged を付けてください: --managed は Orchestrator の管理下に置き (不変条件で見張り、状態を報告します)、--unmanaged はマスターのものとして残します",
				"--action <id> を付けてください: 新しいエージェントに最初に伝えることです。次から選んでください: issue_assignment (Work on the Issue: このIssueを読み、実装をしてください。); review (Review it: Review {{ISSUE_URL}} and leave comments.); none (エージェントを始めて何も伝えない)",
			].join("\n"),
		);
		// Each one missing on its own is named on its own.
		const without = (flag: string, values = 1) => {
			const at = args.indexOf(flag);
			return [...args.slice(0, at), ...args.slice(at + 1 + values)];
		};
		for (const [line, said] of [
			[without("--branch"), /^--branch <name> か --root を付けてください/u],
			[
				without("--profile"),
				/^--profile を付けてください: claude, codex, cursor/u,
			],
			[
				without("--action"),
				/^--action <id> を付けてください: .*次から選んでください: issue_assignment \(Work on the Issue: .*\); review \(Review it: .*\); none \(/u,
			],
			[without("--managed", 0), /^--managed か --unmanaged を付けてください/u],
			[
				without("--task").filter((one) => one !== "--primary"),
				/^管理下で Issue を始めるには --task <id> を付けてください/u,
			],
		] as const) {
			await expect(viaSocket(service, line, coordinator)).rejects.toThrow(said);
		}
		await expect(
			viaSocket(
				service,
				[...without("--action"), "--action", "nope"],
				coordinator,
			),
		).rejects.toThrow(
			"'nope' という Issue のアクションはありません。--action は次から選んでください: issue_assignment (Work on the Issue: このIssueを読み、実装をしてください。); review (Review it: Review {{ISSUE_URL}} and leave comments.); none (エージェントを始めて何も伝えない)",
		);
		// Nothing at all was done by any of those.
		expect(ports.calls).toEqual([]);
		// --root is a choice: the clone itself, switched to --branch (which
		// the orchestrator's side names; the person may leave it out).
		await carriedOut(
			ports,
			service,
			[...without("--worktree-name"), "--root"],
			coordinator,
		);
		expect(ports.calls).toHaveLength(4);
		expect(ports.calls[0]).toContain('"place":"root"');
		expect(ports.calls[0]).toContain('"branch":"7-fix"');
		expect(ports.queued).toEqual([]);
	});

	it("takes --editor-only with only the clone and the branch, and refuses the agent's flags with it", async () => {
		const { service, ports } = setup();
		const base = [
			"issue",
			"assign",
			"https://github.com/o/r/issues/7",
			"--repo",
			"https://github.com/o/r",
			"--branch",
			"7-fix",
			"--editor-only",
		];
		await viaSocket(service, base, coordinator);
		expect(ports.calls).toHaveLength(1);
		await expect(
			viaSocket(service, [...base, "--profile", "claude"], coordinator),
		).rejects.toThrow(
			"--profile はエージェントについてのもので、--editor-only はエージェントを始めません。外してください",
		);
		expect(ports.calls).toHaveLength(1);
	});

	it("gives the agent its --name at creation, and refuses it with --editor-only", async () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({
			title: "T",
			issue: itemAt(ASSIGNED_ISSUE),
		});
		const args = assignTo(task.id);
		const answer = await carriedOut(
			ports,
			service,
			args.map((one, at) =>
				args[at - 1] === "--name" ? "  login fix  " : one,
			),
			coordinator,
		);
		const assigned = JSON.parse(
			ports.calls[0]!.slice("assign ".length),
		) as IssueAssignRequest;
		// Handed to the assignment itself, which names the agent as it starts —
		// not a rename afterwards from here.
		expect(assigned).toMatchObject({ name: "login fix", offline: false });
		expect(ports.calls.some((call) => call.startsWith("rename "))).toBe(false);
		expect(answer.message).toContain("エージェント issue-agent (login fix) が");
		// The person may leave it out: nothing is named and no default is read.
		ports.calls = [];
		await viaSocket(
			service,
			args
				.map((one) => (one === "--managed" ? "--unmanaged" : one))
				.filter(
					(one, at) =>
						one !== "--name" &&
						args[at - 1] !== "--name" &&
						one !== "--task" &&
						args[at - 1] !== "--task" &&
						one !== "--primary",
				),
			undefined,
		);
		expect(ports.calls[0]).not.toContain('"name"');
		ports.calls = [];
		expect(() =>
			viaSocket(
				service,
				args.map((one, at) => (args[at - 1] === "--name" ? "  " : one)),
				coordinator,
			),
		).toThrow("空白だけの名前は使えません");
		await expect(
			viaSocket(
				service,
				[
					"issue",
					"assign",
					"https://github.com/o/r/issues/7",
					"--repo",
					"https://github.com/o/r",
					"--root",
					"--editor-only",
					"--name",
					"x",
				],
				coordinator,
			),
		).rejects.toThrow(
			"--name はエージェントについてのもので、--editor-only はエージェントを始めません。外してください",
		);
		expect(ports.calls).toEqual([]);
	});

	it("refuses the person's start on their task's Issue left theirs: on a task, an agent is the orchestrator's", () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({
			title: "T",
			issue: itemAt(ASSIGNED_ISSUE),
		});
		expect(() =>
			viaSocket(
				service,
				[
					"issue",
					"assign",
					ASSIGNED_ISSUE,
					"--branch",
					"7-fix",
					"--profile",
					"claude",
					"--action",
					"none",
					"--unmanaged",
					"--task",
					String(task.id),
				],
				undefined,
			),
		).toThrow(
			/--unmanaged と --task は一緒に使えません。タスクに付けるなら --managed/u,
		);
		expect(ports.calls).toEqual([]);
	});

	it("goes on from the copy on disk after a failed fetch only with --offline, and says so", async () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({
			title: "T",
			issue: itemAt(ASSIGNED_ISSUE),
		});
		const args = assignTo(task.id);
		const requests: IssueAssignRequest[] = [];
		ports.assignIssue = (request) => {
			requests.push(request);
			return Promise.resolve({
				workspaceId: aWorkspaceId("w1"),
				agentId: anAgentId("issue-agent"),
				origin: request.offline ? "on-disk" : "fetched",
			});
		};
		const plain = await carriedOut(ports, service, args, coordinator);
		expect(requests[0]?.offline).toBe(false);
		expect(plain.message).not.toContain("origin was not fetched");
		const offline = await carriedOut(
			ports,
			service,
			[...args, "--offline"],
			coordinator,
		);
		expect(requests[1]?.offline).toBe(true);
		expect(offline.message).toContain(
			"origin は fetch していません。このマシンにあるブランチから始めました。",
		);
		// A failed fetch without it is the answer, in git's words.
		ports.assignIssue = () =>
			Promise.reject(
				new Error(
					"The latest changes could not be fetched: fatal: Could not read from remote repository.",
				),
			);
		await expect(carriedOut(ports, service, args, coordinator)).rejects.toThrow(
			"Could not read from remote repository.",
		);
	});

	it("refuses an issue assign whose --repo is not a GitHub repository URL, and does nothing", async () => {
		const { service, ports } = setup();
		const at = FULL_ASSIGN.indexOf("--repo") + 1;
		for (const repo of [
			"~/src/r",
			"/src/r",
			"o/r",
			"https://github.com/o/r/issues/7",
		]) {
			const line = [...FULL_ASSIGN];
			line[at] = repo;
			await expect(viaSocket(service, line, coordinator)).rejects.toThrow(
				`--repo には GitHub リポジトリの URL (https://github.com/OWNER/NAME) を渡してください (${JSON.stringify(repo)} ではなく)`,
			);
		}
		expect(ports.calls).toEqual([]);
	});

	it("passes --workspace on as the Workspace it names, on whatever machine it is", async () => {
		const { service, ports } = setup();
		const task = ports.service.tasks.newTask({
			title: "T",
			issue: itemAt(ASSIGNED_ISSUE),
		});
		const args = assignTo(task.id);
		ports.spaces = [
			workspace({
				id: aWorkspaceId("w-remote"),
				name: "r on devbox",
				root: workspaceRoot("/home/u/r"),
				machine: machineOfHost("devbox"),
				repositoryUrl: "https://github.com/o/r",
			}),
		];
		const requests: IssueAssignRequest[] = [];
		ports.assignIssue = (request) => {
			requests.push(request);
			return Promise.resolve({
				workspaceId: aWorkspaceId("w-remote"),
				agentId: anAgentId("issue-agent"),
			});
		};
		await carriedOut(
			ports,
			service,
			[...args, "--workspace", "w-remote"],
			coordinator,
		);
		expect(requests[0]).toMatchObject({
			repository: { owner: "o", repository: "r" },
			workspace: "w-remote",
		});
	});

	it("refuses a --workspace in another repository, naming both, and does nothing", async () => {
		const { service, ports } = setup();
		ports.spaces = [
			workspace({
				id: aWorkspaceId("w-other"),
				repositoryUrl: "https://github.com/o/other",
			}),
		];
		await expect(
			viaSocket(
				service,
				[...FULL_ASSIGN, "--workspace", "w-other"],
				coordinator,
			),
		).rejects.toThrow(
			"--workspace w-other は https://github.com/o/other の /src/app で、https://github.com/o/r のものではありません",
		);
		expect(ports.calls).toEqual([]);
	});
});

describe("issue actions", () => {
	it("lists the Issue actions --action takes, and none", async () => {
		const { service } = setup();
		const answer = await viaSocket(service, ["issue", "actions"], coordinator);
		expect(answer.message.split("\n")).toEqual([
			"issue_assignment  Work on the Issue  — このIssueを読み、実装をしてください。",
			"review  Review it  — Review {{ISSUE_URL}} and leave comments.",
			"none  (エージェントを始めて何も伝えない)",
		]);
		expect(
			(answer.data as { actions: { id: string }[] }).actions.map(
				(action) => action.id,
			),
		).toEqual(["issue_assignment", "review"]);
	});
});
