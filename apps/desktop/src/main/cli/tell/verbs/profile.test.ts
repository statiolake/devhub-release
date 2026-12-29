/**
 * `devhub --tell profile list`.
 */

import { agentProfileId } from "../../../../model/ids.js";
import { describe, expect, it } from "vitest";
import { coordinator, setup, viaSocket } from "../service.testKit.js";

describe("profile list", () => {
	it("shows each profile's description, purposes, hidden flag and whether a member may run on it to the orchestrator", async () => {
		const { service, ports } = setup();
		const profiles = ports.profiles.bind(ports);
		ports.profiles = () => [
			...profiles().slice(0, 1),
			{
				id: agentProfileId("luna"),
				displayName: "Luna",
				kind: "codex",
				presentation: "gui",
				description: "cheap text work: summaries, classification",
				hidden: true,
				purposes: ["quick_text"],
			},
		];
		const answer = await viaSocket(service, ["profile", "list"], coordinator);
		expect(answer.message).toContain(
			"luna  Luna  codex  GUI  purpose quick_text  hidden  available\n  left: 不明\n  member: yes\n  cheap text work: summaries, classification",
		);
	});

	it("says what each profile's plan has left, and why one cannot start now, beside its strengths", async () => {
		const { service, ports } = setup();
		const profiles = ports.profiles.bind(ports);
		// The service's clock (`setup`): a reset 2 hours on is said as a time.
		const now = 0;
		const reset = now + 2 * 60 * 60_000;
		ports.profiles = () => [
			{
				...profiles()[0]!,
				description: "careful design and review; slow and costly",
				left: {
					kind: "windows",
					windows: [
						{
							window: "5-hour",
							durationMinutes: 300,
							usedPercent: 96,
							resetsAt: reset,
						},
						{
							window: "7-day",
							durationMinutes: 10080,
							usedPercent: 39,
						},
					],
				},
				limited: {
					reason: { message: "5-hour 96%", shown: "5 時間枠 96%" },
					until: reset,
				},
			},
			{
				...profiles()[1]!,
				description: "fast implementation",
				left: { kind: "no_plan_limits" },
			},
		];
		const answer = await viaSocket(service, ["profile", "list"], coordinator);
		const lines = answer.message.split("\n");
		expect(lines[1]).toMatch(
			/^ {2}left: 5-hour 4% \(\d\d:\d\d にリセット\), 7-day 61%。いまは使えません: 5-hour 96% \(\d\d:\d\d まで\)$/u,
		);
		// At its limit now: no member may start on it until the reset.
		expect(lines[2]).toMatch(
			/^ {2}member: no — 上限です: 5-hour 96% \(\d\d:\d\d まで\)$/u,
		);
		expect(lines[3]).toBe("  careful design and review; slow and costly");
		expect(lines[5]).toBe("  left: 使用上限なし");
		expect(lines[6]).toBe("  member: yes");
		expect(lines[7]).toBe("  fast implementation");
		expect(answer.data).toMatchObject({
			profiles: [
				{
					id: "claude",
					name: "Claude",
					left: {
						kind: "windows",
						windows: [
							{
								window: "5-hour",
								durationMinutes: 300,
								percent: 4,
								resetsAt: reset,
							},
							{
								window: "7-day",
								durationMinutes: 10080,
								percent: 61,
								resetsAt: null,
							},
						],
					},
					limited: { why: "5-hour 96%" },
					member: expect.stringContaining("上限です"),
				},
				{ left: { kind: "none" }, member: null },
			],
		});
		const [first] = (
			answer.data as { profiles: readonly { limited?: object }[] }
		).profiles;
		expect(Object.keys(first!.limited!).sort()).toEqual(["until", "why"]);
	});

	it("lists the profiles the agent picker offers, with how each starts (its kind's) and why one cannot start", async () => {
		const { service, ports } = setup();
		const answer = await viaSocket(service, ["profile", "list"], coordinator);
		expect(answer.message.split("\n")).toEqual([
			"claude  Claude  claude  GUI  available",
			"  left: 不明",
			"  member: yes",
			"codex  Codex  codex  GUI  available",
			"  left: 不明",
			"  member: yes",
			"cursor  Cursor  custom  TUI  unavailable: DevHub could not find cursor-agent on this Mac.",
			"  left: 不明",
			"  member: no — GUI のない custom のプロファイルです (ターミナルでしか動きません。リーダーの側から始めるのは GUI エージェントだけです)",
		]);
		expect(answer.data).toEqual({
			profiles: [
				{
					id: "claude",
					name: "Claude",
					kind: "claude",
					presentation: "gui",
					available: true,
					unavailable: null,
					member: null,
				},
				{
					id: "codex",
					name: "Codex",
					kind: "codex",
					presentation: "gui",
					available: true,
					unavailable: null,
					member: null,
				},
				{
					id: "cursor",
					name: "Cursor",
					kind: "custom",
					presentation: "tui",
					available: false,
					unavailable: "DevHub could not find cursor-agent on this Mac.",
					member:
						"GUI のない custom のプロファイルです (ターミナルでしか動きません。リーダーの側から始めるのは GUI エージェントだけです)",
				},
			],
		});
		// Asked on the machine of the caller's workspace.
		expect(ports.calls).toContain("profile-problem claude scratch-id");
	});
});
