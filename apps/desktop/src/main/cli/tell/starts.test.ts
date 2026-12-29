/**
 * A start for a task: the agent is the task's from the first reading of it.
 */

import { itemAt } from "../../../model/github.testKit.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import type { TaskId } from "../../../model/orchestrationIds.js";
import { bothRead } from "../../../model/refusal.js";
import { parsePaneOrigin } from "../../../model/paneOrigin.js";
import { INJECTED_TEXTS } from "../../../model/injectedTexts.js";
import { describe, expect, it } from "vitest";
import {
	coordinator,
	liveWorld,
	bound,
	carriedOut,
	carryOut,
	self,
	withAgent,
	FakePorts,
} from "./service.testKit.js";

describe("a start with a task is never untasked, not for an instant", () => {
	it("(the detector sees a managed agent with no task)", async () => {
		const { ports } = liveWorld();
		await ports.manageAgent(anAgentId("aaaa1111-0000"));
		expect(ports.fired).toEqual(["agent aaaa1111-0000"]);
	});

	it("agent new --task, from the orchestrator's side, named and tagged", async () => {
		const { ports, service, task } = liveWorld();
		await carriedOut(
			ports,
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--name",
				"login",
				"--meta",
				"k=v",
				"--task",
				String(task.id),
			],
			coordinator,
		);
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		expect(ports.fired).toEqual([]);
	});

	it("agent new --task on an ephemeral task: told to have no background work on a CLI that does not say when it ends", async () => {
		for (const [kind, note] of [
			["claude", ""],
			["codex", `\n\n${INJECTED_TEXTS.ephemeral_no_background.text}`],
		] as const) {
			const { ports, service } = liveWorld();
			ports.bornKind = kind;
			const task = ports.service.tasks.newTask({
				title: "定時の確認",
				ephemeral: true,
			});
			await carriedOut(
				ports,
				service,
				[
					"agent",
					"new",
					"--workspace",
					"w1",
					"--profile",
					kind,
					"--managed",
					"--name",
					"check",
					"--task",
					String(task.id),
					"--prompt",
					"ログを調べて",
				],
				coordinator,
			);
			expect(ports.queued).toEqual([
				["new-agent", `リーダーより: ログを調べて${note}`],
			]);
		}
	});

	it("agent new --task says what the agent is for, as it is made: its task (the sim's F5: members started together had none)", async () => {
		const { ports, service, task } = liveWorld();
		await carriedOut(
			ports,
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--name",
				"login",
				"--task",
				String(task.id),
			],
			coordinator,
		);
		expect(ports.contexts).toEqual([{ role: "worker", task: task.id }]);
	});

	it("closes again the agent whose task was closed, or got its member, while it started", async () => {
		const line = (id: TaskId) => [
			"agent",
			"new",
			"--workspace",
			"w1",
			"--profile",
			"claude",
			"--managed",
			"--name",
			"login",
			"--task",
			String(id),
		];
		for (const meanwhile of ["closed", "taken"] as const) {
			const { ports, service, task } = liveWorld();
			const create = ports.createAgent.bind(ports);
			ports.createAgent = async (...of) => {
				const id = await create(...of);
				if (meanwhile === "closed")
					ports.store.close(task.id, { what: "外す" }, 0);
				else ports.service.tasks.bindTask(task.id, anAgentId("aaaa1111-0000"));
				return id;
			};
			await expect(
				carriedOut(ports, service, line(task.id), coordinator),
			).rejects.toThrow("始めたエージェントは閉じました");
			expect(ports.calls).toContain("stop new-agent");
			if (meanwhile === "taken")
				expect(bound(ports, task.id)).toEqual(["aaaa1111-0000"]);
			else expect(ports.store.task(task.id)).toBeUndefined();
		}
	});

	it("never starts a second agent for a task, whatever its name (the sim's F2: two member-1 on one task)", async () => {
		const { ports, service, task } = liveWorld();
		const start = (name: string) =>
			carriedOut(
				ports,
				service,
				[
					"agent",
					"new",
					"--workspace",
					"w1",
					"--profile",
					"claude",
					"--managed",
					"--name",
					name,
					"--task",
					String(task.id),
				],
				coordinator,
			);
		await start("login");
		for (const name of ["login", "review"])
			await expect(start(name)).rejects.toThrow(
				/にはもうエージェントがいます \(login、new-agen\).*agent send new-agen --text "…".*agent child.*agent stop new-agen/u,
			);
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		expect(ports.contexts).toHaveLength(1);
	});

	it("agent new --task, born under management", async () => {
		const { ports, service, task } = liveWorld();
		ports.bornManaged = true;
		await carriedOut(
			ports,
			service,
			[
				"agent",
				"new",
				"--workspace",
				"w1",
				"--profile",
				"claude",
				"--managed",
				"--name",
				"login",
				"--task",
				String(task.id),
			],
			coordinator,
		);
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		expect(ports.fired).toEqual([]);
	});

	it("the person's own agent new --task --managed", async () => {
		const { ports, service, task } = liveWorld();
		await carriedOut(
			ports,
			service,
			{
				verb: "agent-new",
				workspace: "w1",
				profile: "claude",
				managed: true,
				name: "login",
				task: task.id,
			},
			undefined,
		);
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		expect(ports.fired).toEqual([]);
	});

	it("issue assign --task", async () => {
		const { ports, service } = liveWorld();
		const task = ports.service.tasks.newTask({
			title: "Fix",
			issue: itemAt("https://github.com/o/r/issues/123"),
		});
		await carriedOut(
			ports,
			service,
			{
				verb: "issue-assign",
				url: "https://github.com/o/r/issues/123",
				repo: "https://github.com/o/r",
				branch: "123-fix",
				worktreeName: "r_123-fix",
				name: "123 fix",
				place: "worktree",
				editorOnly: false,
				profile: "claude",
				action: "issue_assignment",
				managed: true,
				meta: [{ key: "k", value: "v" }],
				task: task.id,
			},
			coordinator,
		);
		expect(bound(ports, task.id)).toEqual(["issue-agent"]);
		expect(ports.fired).toEqual([]);
	});

	it("a queued start, carried out by DevHub, binds the agent it launched", async () => {
		const { ports, service, task } = liveWorld();
		await service.runStart({
			command: {
				verb: "agent-new",
				workspace: "w1",
				profile: "claude",
				managed: true,
				name: "login",
				task: task.id,
			},
			caller: coordinator,
			asker: "leader",
		});
		expect(bound(ports, task.id)).toEqual(["new-agent"]);
		expect(ports.fired).toEqual([]);
	});
});

describe("who asks for a start is settled as it is typed", () => {
	const LIMITED = { reason: bothRead("primary 96%"), until: 3_600_000 };

	/** A live world whose Codex profile is at its limit from `limit()` on. */
	function world() {
		const built = liveWorld();
		const { ports } = built;
		const own = ports.profiles();
		const limit = () => {
			ports.profiles = () =>
				own.map((one) =>
					one.id === "codex" ? { ...one, limited: LIMITED } : one,
				);
		};
		return { ...built, limit };
	}

	const onCodex = (task: TaskId) =>
		({
			verb: "agent-new",
			workspace: "w1",
			profile: "codex",
			managed: true,
			name: "worker",
			prompt: "始めて",
			task,
		}) as const;

	const REFUSED = /codex ではいまメンバーを動かせません: 上限です/u;

	it("the person's, and their own agent's, runs on a profile at its limit: theirs to judge", async () => {
		for (const caller of [undefined, self]) {
			const { ports, service, task, limit } = world();
			limit();
			await service.run(onCodex(task.id), caller);
			expect(ports.accepted[0]!.asker).toBe("person");
			await carryOut(ports, service);
			expect(ports.calls).toContain("create w1 codex gui name worker");
			expect(ports.queued).toEqual([["new-agent", "始めて"]]);
		}
	});

	it("a leader's turn over before its start is carried out: the start is the leader's still", async () => {
		const { ports, service, task, limit } = world();
		const fork = parsePaneOrigin("local\tscratch-id\tfork-0000");
		ports.forks = { isFork: (id) => id === "fork-0000" };
		await service.run(onCodex(task.id), fork);
		ports.forks = { isFork: () => false };
		const [start] = ports.accepted;
		expect(start!.asker).toBe("leader");
		await carryOut(ports, service);
		expect(ports.queued).toEqual([["new-agent", "リーダーより: 始めて"]]);
		expect(ports.calls).toContain("meta new-agent parent bbbb2222-0000");
		limit();
		await expect(service.runStart(start!)).rejects.toThrow(REFUSED);
	});

	it("a managed agent's is the Orchestrator's side's still, though it is managed no more", async () => {
		const { ports, service, task, limit } = world();
		withAgent(ports, "aaaa1111-0000", { managed: true });
		await service.run(onCodex(task.id), self);
		withAgent(ports, "aaaa1111-0000", { managed: false });
		expect(ports.accepted[0]!.asker).toBe("managed");
		limit();
		await expect(carryOut(ports, service)).rejects.toThrow(REFUSED);
	});

	it("neither passes for the person's by what it writes: who asks is read off the caller's id", async () => {
		const { ports, service, task, limit } = world();
		withAgent(ports, "aaaa1111-0000", { managed: true });
		const claiming = { ...onCodex(task.id), asker: "person" };
		for (const [caller, asker] of [
			[coordinator, "leader"],
			[self, "managed"],
		] as const) {
			await service.run(claiming, caller);
			const [start] = ports.accepted.splice(0);
			expect(start!.asker).toBe(asker);
			limit();
			await expect(service.runStart(start!)).rejects.toThrow(REFUSED);
			await expect(service.run(claiming, caller)).rejects.toThrow(REFUSED);
			ports.profiles = FakePorts.prototype.profiles;
		}
	});
});
