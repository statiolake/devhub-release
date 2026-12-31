import { PLAIN_ASK } from "../../model/agentLaunch.js";
import { type ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import { anAgentId, anAgentProfileId } from "../../model/ids.testKit.js";
import { claudeNamed } from "../../model/configTables/agentProfiles.testKit.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig, type Config } from "../../model/config.js";
import { sessionId, type AgentProfileId } from "../../model/ids.js";
import type { AgentRestoreRecord } from "../../model/agent.js";
import { ORCHESTRATOR_LAUNCH_ID } from "../../model/agentProfile.js";
import { workspaceLocation } from "../../model/location.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { failureText } from "../../model/failure.js";
import { codexStructuredArgs } from "../agent/conversation/codex/sessionArgs.js";
import { toDomainProfile } from "./domainProfile.js";
import type { AgentProfilesPorts } from "./agentProfiles.js";
import { basename, dirname } from "node:path";
import { agentCliMissing } from "../../model/runtimeMissing.js";
import { bothRead } from "../../model/refusal.js";
import { modelWithAgent } from "../../model/state.testKit.js";

const resolveProgram = vi.fn();
vi.mock("../runtime/registry.js", async (original) => ({
	...(await original<typeof import("../runtime/registry.js")>()),
	runtimeFor: () => ({
		id: "local",
		resolveProgram: (command: string, path: string) =>
			resolveProgram(command, path),
	}),
}));
/** The commands of the profiles whose CLI keeps the session asked for. */
const keeps = new Set<string>();
vi.mock("../agent/conversation/resume.js", async (original) => ({
	...(await original<typeof import("../agent/conversation/resume.js")>()),
	sessionPresent: async (at: { profile: { command: string } }) =>
		keeps.has(at.profile.command),
}));

const { AgentProfiles } = await import("./agentProfiles.js");

const AGENT = anAgentId("550e8400-e29b-41d4-a716-4466554400a1");
const HERE = workspaceLocation({ kind: "local", path: "/projects/app" });

const PROFILES = [
	claudeNamed(anAgentProfileId("claude"), { args: ["--model", "own"] }),
	claudeNamed(anAgentProfileId("second"), { description: "for long work" }),
	claudeNamed(anAgentProfileId("quiet"), { hidden: true }),
	claudeNamed(anAgentProfileId("bare"), { bare: true }),
	claudeNamed(anAgentProfileId("codex"), { kind: "codex" }),
];

function world(ports: Partial<AgentProfilesPorts> = {}) {
	const config: Config = { ...defaultConfig(), agent_profiles: [...PROFILES] };
	const model = modelWithAgent(AGENT, toDomainProfile(PROFILES[0]!));
	return new AgentProfiles({
		config: () => config,
		model: () => model,
		session: async () => sessionId("session-1"),
		sessionRunsOver: () => undefined,
		left: () => ({}),
		searchPath: () => "/usr/bin",
		missing: (resolved) => ({
			message: `not found: ${JSON.stringify(resolved)}`,
			shown: "見つかりません。",
		}),
		signInOf: () => undefined,
		...ports,
	});
}

const said = async (asked: Promise<unknown>): Promise<string> =>
	failureText(
		await asked.then(
			() => "not refused",
			(e: unknown) => e,
		),
	);

beforeEach(() => {
	keeps.clear();
	resolveProgram.mockReset();
	resolveProgram.mockImplementation(async (command: string) => ({
		kind: "resolved",
		value: `/opt/bin/${command}`,
	}));
});

describe("the profiles there are", () => {
	it("are listed for a new Agent with those whose command is not on this machine marked, and those of another machine as they are", async () => {
		const profiles = world({
			searchPath: () => dirname(process.execPath),
			config: () => ({
				...defaultConfig(),
				agent_profiles: [
					claudeNamed(anAgentProfileId("here"), {
						command: basename(process.execPath),
					}),
					claudeNamed(anAgentProfileId("gone"), {
						command: "no-such-command-anywhere",
					}),
					claudeNamed(anAgentProfileId("quiet"), { hidden: true }),
				],
			}),
		});
		const problems = async (at: Parameters<typeof profiles.offeredIn>[0]) =>
			(await profiles.offeredIn(at)).map(({ id, problem }) => [id, problem]);
		expect(
			await problems(
				workspaceLocation({ kind: "local", path: "/projects/app" }),
			),
		).toEqual([
			["here", undefined],
			["gone", agentCliMissing("no-such-command-anywhere")],
		]);
		expect(await problems(undefined)).toEqual([
			["here", undefined],
			["gone", undefined],
		]);
	});

	it("are offered without the hidden ones, and the same each time they are asked for", () => {
		const profiles = world();
		const offered = profiles.wire();
		expect(offered.profiles.map((one) => one.id)).toEqual([
			"claude",
			"second",
			"bare",
			"codex",
		]);
		const all = profiles.wire(true);
		expect(all.profiles.map((one) => one.id)).toContain("quiet");
		expect(profiles.wire()).toEqual(offered);
	});

	it("are all listed for the command line, each with what it is for", () => {
		const listed = world({
			left: (id) =>
				id === "second"
					? { limited: { reason: bothRead("at its limit") } }
					: {},
		}).listed();
		const of = (id: string) => listed.find((one) => one.id === id);
		expect(listed.map((one) => one.id)).toEqual(PROFILES.map((one) => one.id));
		expect(of("second")).toMatchObject({
			description: "for long work",
			limited: { reason: bothRead("at its limit") },
		});
		expect(of("quiet")).toMatchObject({ hidden: true });
		expect(of("bare")).toMatchObject({ bare: true });
		expect(of("claude")).not.toHaveProperty("purposes");
	});

	it("say why a session of one could not start, and nothing when it could", async () => {
		const profiles = world();
		expect(
			await profiles.problemAt(HERE, anAgentProfileId("claude")),
		).toBeUndefined();
		expect(await profiles.problemAt(HERE, anAgentProfileId("gone"))).toBe(
			"「gone」というエージェントプロファイルはありません。",
		);
	});

	it("include the orchestrator's own launch, which no setting lists", () => {
		const profiles = world();
		expect(profiles.configured(ORCHESTRATOR_LAUNCH_ID)).toMatchObject({
			id: ORCHESTRATOR_LAUNCH_ID,
			kind: "claude",
			command: "claude",
		});
		expect(profiles.configured("second")?.description).toBe("for long work");
		expect(profiles.configured("gone")).toBeUndefined();
	});
});

describe("what a launch is asked to run", () => {
	it("is refused in words where its arguments end in a flag that takes a value and has none", () => {
		const ending = (
			kind: ConfiguredAgentProfile["kind"],
			...args: readonly string[]
		) => {
			const id = anAgentProfileId("p");
			const asked = world({
				config: () => ({
					...defaultConfig(),
					agent_profiles: [claudeNamed(id, { kind, args })],
				}),
			}).forLaunch(id, PLAIN_ASK);
			return asked.kind === "failed" ? asked.reason.shown : asked.kind;
		};
		expect(ending("claude", "--effort", "low", "--model")).toContain(
			"引数の最後の --model に値がない",
		);
		expect(ending("codex", "-c")).toContain("引数の最後の -c に値がない");
		// One that takes none, and those of a CLI whose flags DevHub does not read.
		expect(ending("claude", "--dangerously-skip-permissions")).toBe(
			"configured",
		);
		expect(ending("custom", "-c")).toBe("configured");
	});

	it("is refused in words when nobody has the profile, or its CLI has no such session or model", () => {
		const profiles = world();
		expect(
			profiles.forLaunch(anAgentProfileId("gone"), PLAIN_ASK),
		).toMatchObject({
			kind: "failed",
			reason: bothRead("「gone」というエージェントプロファイルはありません。"),
		});
		expect(
			profiles.forLaunch(anAgentProfileId("codex"), {
				extraArgs: [],
				model: { name: "opus", chosen: true },
			}),
		).toMatchObject({ kind: "failed", code: "agent_profile_unavailable" });
	});

	it("goes on with a session on the model it was given, and says a model chosen now", () => {
		const profiles = world({
			sessionRunsOver: ({ session }) =>
				session === "session-1"
					? { model: "given", effort: "high" }
					: undefined,
		});
		const resumed = profiles.forLaunch(anAgentProfileId("claude"), {
			extraArgs: [],
			resume: sessionId("session-1"),
		});
		if (resumed.kind === "failed") throw new Error(resumed.reason.message);
		expect(resumed.profile.args.join(" ")).toContain("--model given");
		expect(resumed.profile.args.join(" ")).not.toContain("--model own");
		expect(resumed.profile.args.slice(-2)).toEqual(["--resume", "session-1"]);
		expect(resumed.profile.args.join(" ")).toContain("--effort high");
		expect(resumed.chosen).toEqual({ effort: "high" });

		const chosen = profiles.forLaunch(anAgentProfileId("claude"), {
			extraArgs: ["--extra"],
			model: { name: "chosen", chosen: true },
		});
		if (chosen.kind === "failed") throw new Error(chosen.reason.message);
		expect(chosen.profile.args).toContain("--extra");
		expect(chosen.profile.args.join(" ")).toContain("--model chosen");
		expect(chosen.chosen).toEqual({ model: "chosen" });

		const codex = profiles.forLaunch(anAgentProfileId("codex"), {
			extraArgs: [],
			model: { name: "gpt-6.3-astra", chosen: true },
			effort: { name: "low", chosen: true },
		});
		if (codex.kind === "failed") throw new Error(codex.reason.message);
		expect(codex.profile.args).toContain('model="gpt-6.3-astra"');
		expect(codex.profile.args).toContain('model_reasoning_effort="low"');
		expect(codex.chosen).toEqual({ model: "gpt-6.3-astra", effort: "low" });
	});

	it("is what an Agent an earlier run left without starting is on", () => {
		const model = scratchModel();
		const left = (
			last: number,
			profileId: AgentProfileId,
			kind: "claude" | "codex",
			ask: AgentRestoreRecord["ask"],
		) => {
			const id = anAgentId(
				`550e8400-e29b-41d4-a716-44665544010${String(last)}`,
			);
			model.restoreAgent({
				id,
				workspaceId: model.scratchWorkspaceId,
				profile: toDomainProfile(claudeNamed(profileId, { kind })),
				ordinal: last,
				ask,
			});
			return () => model.agent(id)!.profile;
		};
		const resumed = left(1, anAgentProfileId("codex"), "codex", {
			extraArgs: ["--extra"],
			resume: sessionId("session-1"),
		});
		const bare = left(2, anAgentProfileId("bare"), "claude", { extraArgs: [] });
		const chosen = left(3, anAgentProfileId("claude"), "claude", {
			extraArgs: [],
			model: { name: "chosen", chosen: true },
		});
		// Its profile is another CLI's by now, and one nobody has any more.
		const changed = left(4, anAgentProfileId("codex"), "claude", {
			extraArgs: ["--extra"],
		});
		const gone = left(5, anAgentProfileId("gone"), "claude", {
			extraArgs: ["--extra"],
		});

		const profiles = world({ model: () => model });
		profiles.profileUnstarted();

		const asked = profiles.forLaunch(anAgentProfileId("codex"), {
			extraArgs: ["--extra"],
			resume: sessionId("session-1"),
		});
		if (asked.kind === "failed") throw new Error(asked.reason.message);
		expect(resumed()).toEqual(toDomainProfile(asked.profile));
		expect(codexStructuredArgs(resumed().args).resumeThreadId).toBe(
			"session-1",
		);
		expect(bare().bare).toBe(true);
		expect(chosen().chosen).toEqual({ model: "chosen" });
		expect(changed()).toMatchObject({ kind: "claude", args: [] });
		expect(gone()).toMatchObject({ id: "gone", args: [] });
	});

	it("runs the command its machine found, or says why there is none", async () => {
		const profiles = world();
		const found = await profiles.resolvedOn(HERE, anAgentProfileId("second"));
		expect(found).toMatchObject({
			kind: "resolved",
			profile: { command: "/opt/bin/second" },
		});
		expect(resolveProgram).toHaveBeenLastCalledWith("second", "/usr/bin");

		resolveProgram.mockResolvedValue({ kind: "unavailable" });
		const place = { kind: "local", path: "/projects/app" } as const;
		const unread = await said(
			profiles.forSessions(place, anAgentProfileId("second")),
		);
		expect(unread).toContain("not found: ");
		// Nothing was started: what failed is the reading of its sessions.
		expect(unread).toContain(
			"エージェントのセッションを読み込めませんでした。",
		);
	});
});

describe("switching an Agent's profile", () => {
	it("offers its CLI's own, the one it runs from marked, with what is left", () => {
		const choices = world({
			left: (id) =>
				id === "second" ? { left: { kind: "no_plan_limits" } } : {},
		}).choicesFor(AGENT);
		expect(choices).toEqual([
			{ id: "claude", label: "claude", current: true, left: {} },
			{
				id: "second",
				label: "second",
				current: false,
				description: "for long work",
				left: { left: { kind: "no_plan_limits" } },
			},
		]);
	});

	it("is refused before anything is touched for another CLI, a bare one and no profile", async () => {
		const profiles = world();
		for (const [id, words] of [
			["gone", "「gone」というエージェントプロファイルはありません。"],
			["codex", "codex"],
			["bare", "ツールのない素のセッション"],
			[ORCHESTRATOR_LAUNCH_ID, "というエージェントプロファイルはありません。"],
		] as const)
			expect(
				await said(profiles.toSwitchTo(AGENT, anAgentProfileId(id))),
			).toContain(words);
		expect(resolveProgram).not.toHaveBeenCalled();
	});

	it("carries the session, unless only the old profile's CLI keeps it", async () => {
		const profiles = world();
		keeps.add("/opt/bin/second");
		const switched = await profiles.toSwitchTo(
			AGENT,
			anAgentProfileId("second"),
		);
		expect(switched).toMatchObject({
			conversation: "carried",
			runsOn: {
				model: defaultConfig().agents.claude.model,
				effort: defaultConfig().agents.claude.effort,
			},
			dropped: {},
			profile: { id: "second", command: "/opt/bin/second" },
		});
		expect(switched.profile.args.slice(-2)).toEqual(["--resume", "session-1"]);

		keeps.clear();
		keeps.add("claude");
		expect(
			await said(profiles.toSwitchTo(AGENT, anAgentProfileId("second"))),
		).toContain("セッションを別の場所に保存していて");
	});
});

describe("an open Agent's profile", () => {
	it("says its configured arguments and its own model", () => {
		const profiles = world();
		expect(profiles.argsOf(AGENT)).toEqual(["--model", "own"]);
		const { claude, codex } = defaultConfig().agents;
		expect(profiles.profileRunsOn(anAgentProfileId("claude"))).toEqual({
			model: "own",
			effort: claude.effort,
		});
		expect(profiles.profileRunsOn(anAgentProfileId("codex"))).toEqual({
			model: codex.model,
			effort: codex.effort,
		});
	});

	it("starts nothing new once the settings have it no longer: a page drawn asks, and that is no refusal", () => {
		const profiles = world({
			config: () => ({ ...defaultConfig(), agent_profiles: [] }),
		});
		expect(profiles.argsOf(AGENT)).toBeUndefined();
	});
});
