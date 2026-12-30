import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import {
	BRIEF,
	coordinator,
	viaSocket,
	orchestrated,
} from "../service.testKit.js";

describe("devhub: links from the command line", () => {
	it("prints the canonical link to each kind of place, checked", async () => {
		const { service, ports } = orchestrated();
		ports.service.tasks.newTask({ title: "t" });
		await viaSocket(
			service,
			["escalation", "new", "--task", "1", "--title", "t", "--body", BRIEF],
			undefined,
		);
		const link = async (...argv: string[]) =>
			(await viaSocket(service, ["link", ...argv], coordinator)).message;
		expect(await link("agent", "Claude 1")).toBe(
			"devhub:agent/aaaa1111-0000-4000-8000-000000000000",
		);
		expect(await link("agent", "aaaa")).toBe(
			"devhub:agent/aaaa1111-0000-4000-8000-000000000000",
		);
		expect(await link("workspace", "app")).toBe(
			"devhub:workspace/f0000000-0000-4000-8000-000000000001",
		);
		expect(await link("file", "/src/app/src/main.ts:12:3")).toBe(
			"devhub:file/src/app/src/main.ts:12:3",
		);
		expect(await link("escalation", "#1")).toBe("devhub:escalation/1");
		expect(await link("task", "1")).toBe("devhub:task/1");
		expect(await link("orchestrator")).toBe("devhub:orchestrator");
		expect(await link("session", "sess-1234")).toBe("devhub:session/sess-1234");
		await expect(link("agent", "nobody")).rejects.toThrow(
			/というエージェントはいません/u,
		);
		await expect(link("escalation", "9")).rejects.toThrow(/!9 はありません/u);
		await expect(link("file", "/etc/hosts")).rejects.toThrow(
			/\/etc\/hosts を含む開いているワークスペースはありません/u,
		);
		await expect(link("file", "/src/app/src/gone.ts")).rejects.toThrow(
			/ファイル .* はありません/u,
		);
		await expect(link("file", "/src/app/src")).rejects.toThrow(
			/はフォルダです。devhub:file リンクにはファイルを渡してください/u,
		);
		await expect(link("session", "other")).rejects.toThrow(
			/を動かしているエージェントはいません/u,
		);
		expect(parseTellArguments(["link", "robot", "x"])).toMatchObject({
			kind: "invalid",
			message: expect.stringMatching(/agent, workspace, file/u),
		});
	});

	it("checks an escalation's devhub: links, in --link and in the body, and stores them canonically", async () => {
		const { service, ports } = orchestrated();
		ports.service.tasks.newTask({ title: "t" });
		ports.service.tasks.newTask({ title: "u" });
		const made = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"1",
				"--title",
				"t",
				"--body",
				`${BRIEF}\nSee [the file](devhub:file/src/app/src/main.ts:4).`,
				"--link",
				"devhub:agent/aaaa",
				"--link",
				"https://github.com/acme/app/pull/7",
			],
			undefined,
		);
		expect(made.data).toMatchObject({
			links: [
				"devhub:agent/aaaa1111-0000-4000-8000-000000000000",
				"https://github.com/acme/app/pull/7",
			],
		});
		await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"2",
				"--title",
				"follow-up",
				"--body",
				BRIEF,
				"--link",
				"devhub:workspace/app",
			],
			undefined,
		);
		expect(ports.service.escalations.all()[1]!.links).toContain(
			"devhub:workspace/f0000000-0000-4000-8000-000000000001",
		);
		const refused = (argv: string[]) =>
			viaSocket(
				service,
				[
					"escalation",
					"new",
					"--task",
					"1",
					"--title",
					"x",
					"--body",
					BRIEF,
					...argv,
				],
				undefined,
			);
		await expect(refused(["--link", "devhub:robot/1"])).rejects.toThrow(
			/は devhub: リンクとして読めません[\s\S]*devhub:agent\/[\s\S]*devhub:orchestrator/u,
		);
		expect(ports.service.escalations.all()).toHaveLength(2);
		// A target that is not open.
		const dead = await refused(["--link", "devhub:agent/ffff9999"]);
		expect(dead.message).toMatch(
			/次の点に気づきました[\s\S]*--link devhub:agent\/ffff9999 は行き先がない \(.*というエージェントはいません.*\) ので、リンクから外しました/u,
		);
		const raised = ports.service.escalations.all().at(-1)!;
		expect(raised.links).not.toContain("devhub:agent/ffff9999");
		expect(raised.checks).toEqual([
			expect.stringMatching(/devhub:agent\/ffff9999/u),
		]);
		ports.service.escalations.withdraw(raised.id, "リンクを直す", {
			who: "leader",
		});
		const inBody = await viaSocket(
			service,
			[
				"escalation",
				"new",
				"--task",
				"1",
				"--title",
				"x",
				"--body",
				`${BRIEF}\n[gone](devhub:escalation/42)`,
			],
			undefined,
		);
		expect(inBody.message).toMatch(
			/本文のリンク devhub:escalation\/42 は行き先がありません/u,
		);
	});
});
