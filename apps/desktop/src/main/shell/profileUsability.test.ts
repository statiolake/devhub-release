/**
 * Whether a profile can start a session now (`profileUsability.ts`): the facts
 * put together from the profile, the plan's windows and the Agents that stand
 * stopped, the pick of a purpose, and the notice of a profile the settings
 * make unusable. The rules themselves are `model/purposeUsability.test.ts`'s
 * and `model/orchestratorSettings.test.ts`'s.
 */

import { hushed } from "../../model/console.testKit.js";
import type { AgentProfileKind } from "../../model/agentProfile.js";
import { limitOverAt } from "../../model/conversationReadings.js";
import { entryId } from "../../model/conversation.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import { codex } from "../../model/agents.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliLimits } from "../../model/usageClis.js";
import { defaultConfig, type Config } from "../../model/config.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import { agentId, type AgentProfileId } from "../../model/ids.js";
import type { OrchestratorPurposes } from "../../model/orchestratorPurposes.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { quietNotices } from "./notices.testKit.js";
import {
	ProfileUsability,
	type ProfileUsabilityPorts,
} from "./profileUsability.js";
import { bothRead } from "../../model/refusal.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a1");

const profile = (
	id: AgentProfileId,
	kind: "claude" | "codex",
	more: Partial<ConfiguredAgentProfile> = {},
): ConfiguredAgentProfile =>
	aConfiguredAgentProfile({
		id,
		display_name: id,
		kind,
		command: kind,
		...more,
	});

/** Settings with these profiles and purposes, over the defaults. */
function settings(
	profiles: readonly ConfiguredAgentProfile[],
	purposes: OrchestratorPurposes = {},
): Config {
	const config = defaultConfig();
	return {
		...config,
		agent_profiles: [...profiles],
		orchestrator: { ...config.orchestrator, purposes },
	};
}

function world(config: Config, ports: Partial<ProfileUsabilityPorts> = {}) {
	const model = scratchModel();
	const notices = quietNotices();
	const usage: { clis: readonly CliLimits[] } = { clis: [] };
	const usability = new ProfileUsability({
		config: () => config,
		setAside: () => undefined,
		configuredProfile: (id) =>
			config.agent_profiles.find((one) => one.id === id),
		resolveHere: async () => ({ kind: "resolved" }),
		model: () => model,
		notices,
		usage: () => usage.clis,
		usageWaits: () => [],
		apiUsable: () => false,
		...ports,
	});
	const said = () => notices.board.toasts().map((toast) => toast.summary);
	return { model, notices, usage, usability, said };
}

beforeEach(() => {
	hushed("info");
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe("a profile", () => {
	it("nobody has is said so, and one whose CLI was not found keeps why until a check finds it", async () => {
		const found = new Set<string>();
		const { usability } = world(
			settings([profile(anAgentProfileId("codex"), "codex")]),
			{
				resolveHere: async (id) =>
					found.has(id)
						? { kind: "resolved" }
						: { kind: "failed", reason: bothRead("codex がありません") },
			},
		);
		expect(usability.profileUnusable("gone", "paid")).toEqual({
			provider: undefined,
			reason: { message: "no profile gone", shown: "プロファイル gone がない" },
		});
		expect(usability.profileUnusable("codex", "paid")).toBeUndefined();
		await usability.refreshProfileUsability();
		expect(usability.profileUnusable("codex", "paid")).toEqual({
			provider: "codex",
			reason: {
				message: "not usable: codex がありません",
				shown: "codex がありません",
			},
		});
		found.add("codex");
		await usability.refreshProfileUsability();
		expect(usability.profileUnusable("codex", "paid")).toBeUndefined();
	});

	it("whose check throws is unusable for what was thrown", async () => {
		const { usability } = world(
			settings([profile(anAgentProfileId("codex"), "codex")]),
			{
				resolveHere: async () => {
					throw new Error("the lookup ended");
				},
			},
		);
		await usability.refreshProfileUsability();
		expect(usability.profileUnusable("codex", "paid")).toMatchObject({
			reason: { message: "not usable: the lookup ended" },
		});
	});

	it("is unusable while an Agent of its CLI, or a member of the orchestrator's, stands at a usage limit", () => {
		const until = Date.now() + 3_600_000;
		const waits: { cli: AgentProfileKind; until: number }[] = [];
		const { model, usability } = world(
			settings([
				profile(anAgentProfileId("codex"), "codex"),
				profile(anAgentProfileId("claude"), "claude"),
			]),
			{
				usageWaits: () => waits,
			},
		);
		model.addAgent(model.scratchWorkspaceId, AGENT, codex);
		const agent = model.agents.find((one) => one.id === AGENT)!;
		expect(usability.profileUnusable("codex", "paid")).toBeUndefined();
		// Whether DevHub goes on with it by itself is another matter.
		agent.observe({
			...agent.reading,
			lastTurn: {
				outcome: "failed",
				stopped: {
					kind: "limit",
					entry: entryId("t1"),
					resetsAt: until,
					over: false,
				},
			},
		});
		expect(usability.profileUnusable("codex", "paid")).toMatchObject({
			provider: "codex",
			until: limitOverAt(until),
		});
		expect(usability.profileUnusable("claude", "paid")).toBeUndefined();
		waits.push({ cli: "claude", until });
		expect(usability.profileUnusable("claude", "paid")).toMatchObject({
			provider: "claude",
			until: limitOverAt(until),
		});
	});

	it("says what its CLI's plan has left, and why it cannot start past the threshold", () => {
		const { usage, usability } = world(
			settings([
				profile(anAgentProfileId("codex"), "codex"),
				profile(anAgentProfileId("key"), "claude"),
			]),
		);
		expect(usability.profileLeft(anAgentProfileId("codex"), "codex")).toEqual(
			{},
		);
		const resetsAt = Date.now() + 3_600_000;
		usage.clis = [
			{
				cli: "codex",
				windows: [
					{ window: "5-hour", durationMinutes: 300, usedPercent: 97, resetsAt },
				],
			},
			{ cli: "claude", note: "no_plan_limits" },
		];
		expect(usability.profileLeft(anAgentProfileId("codex"), "codex")).toEqual({
			left: {
				kind: "windows",
				windows: [
					{ window: "5-hour", durationMinutes: 300, usedPercent: 97, resetsAt },
				],
			},
			limited: {
				reason: { message: "5-hour 97%", shown: "5 時間枠 97%" },
				until: resetsAt,
			},
		});
		expect(usability.profileLeft(anAgentProfileId("key"), "claude")).toEqual({
			left: { kind: "no_plan_limits" },
		});
	});
});

describe("a purpose", () => {
	it("starts on its first usable profile, a switch logged once", async () => {
		let down = false;
		const config = settings(
			[
				profile(anAgentProfileId("codex"), "codex"),
				profile(anAgentProfileId("claude"), "claude"),
			],
			{ gate_checker: ["codex", "claude"] },
		);
		const { usability } = world(config, {
			resolveHere: async (id) =>
				down && id === "codex"
					? { kind: "failed", reason: bothRead("gone") }
					: { kind: "resolved" },
		});
		const pick = () => usability.pickPurpose("gate_checker");
		expect(pick()).toMatchObject({ kind: "profile", profile: "codex" });
		pick();
		expect(console.info).toHaveBeenCalledTimes(1);
		down = true;
		await usability.refreshProfileUsability();
		expect(pick()).toMatchObject({ kind: "profile", profile: "claude" });
		pick();
		expect(console.info).toHaveBeenCalledTimes(2);
		expect(usability.purposesActive()).toEqual([
			{ purpose: "gate_checker", profile: "claude" },
		]);
	});

	it("goes on with the API key only once no plan is left, which is said", () => {
		const { usage, usability } = world(
			settings([profile(anAgentProfileId("claude"), "claude")], {
				gate_checker: ["claude"],
			}),
			{ apiUsable: () => true },
		);
		usage.clis = [
			{
				cli: "claude",
				windows: [
					{ window: "5-hour", durationMinutes: 300, usedPercent: 100 },
					{ window: "7-day", durationMinutes: 10_080, usedPercent: 100 },
				],
			},
		];
		expect(usability.pickPurpose("gate_checker")).toMatchObject({
			profile: "claude",
			route: "api",
		});
		expect(usability.purposesActive()).toEqual([
			{ purpose: "gate_checker", profile: "claude (API 経由)" },
		]);
	});

	it("that works is not given a bare profile, nor said to be; a quick step is", () => {
		const { usability } = world(
			settings(
				[
					profile(anAgentProfileId("haiku"), "claude", { bare: true }),
					profile(anAgentProfileId("codex"), "codex"),
				],
				{ gate_checker: ["haiku"], quick_text: ["haiku", "codex"] },
			),
		);
		expect(usability.pickPurpose("gate_checker")).toEqual({ kind: "unset" });
		expect(usability.pickPurpose("quick_text")).toMatchObject({
			profile: "haiku",
		});
		expect(usability.purposesActive()).toEqual([
			{ purpose: "quick_text", profile: "haiku" },
			{ purpose: "screener", profile: "haiku (quick_text)" },
		]);
	});
});

describe("a profile the settings make unusable", () => {
	it("is said for as long as they give its key as plain text", () => {
		const plain = settings([
			profile(anAgentProfileId("codex"), "codex", {
				env: { OPENAI_API_KEY: "s3cret-api-key" },
			}),
		]);
		const { usability, said } = world(plain);
		usability.publishUnusableProfiles(plain);
		usability.publishUnusableProfiles(plain);
		expect(said()).toEqual([
			"プロファイル codex は、API キーが設定に平文で書かれているため起動できません。",
		]);
		usability.publishUnusableProfiles(
			settings([profile(anAgentProfileId("codex"), "codex")]),
		);
		expect(said()).toEqual([]);
	});

	it("is said while the file gives one the orchestrator's own id", () => {
		let aside = true;
		const config = settings([]);
		const { usability, said } = world(config, {
			setAside: () =>
				aside
					? {
							profile: profile(anAgentProfileId("mine"), "claude"),
							purposes: [],
							account: false,
						}
					: undefined,
		});
		usability.publishUnusableProfiles(config);
		expect(said()).toEqual([
			"プロファイル mine は、DevHub が予約している ID のため使われていません。",
		]);
		aside = false;
		usability.publishUnusableProfiles(config);
		expect(said()).toEqual([]);
	});
});
