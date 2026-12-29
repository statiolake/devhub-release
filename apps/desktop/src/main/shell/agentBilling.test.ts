/**
 * What each Claude Agent runs on (`agentBilling.ts`): that an account with
 * room comes before the API key and the next key before the plan, what a start
 * of the CLI is given, and what is kept in files. Each rule alone is
 * `agent/claudeAccounts.test.ts`'s, `agent/claudeBilling.test.ts`'s and
 * `agent/apiKeyPool.test.ts`'s.
 */

import { hushed } from "../../model/console.testKit.js";
import { entryId } from "../../model/conversation.js";
import { anAgentProfileId, aSessionId } from "../../model/ids.testKit.js";
import { anApiCredit } from "../../model/tokenUsage.testKit.js";
import {
	aClaudeRound,
	type ClaudeRoundSaid,
} from "../agent/claudeBilling.testKit.js";
import { agentAs } from "../../model/agents.testKit.js";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeConfig } from "../../model/configTables/claude.js";
import { ORCHESTRATOR_LAUNCH_ID } from "../../model/agentProfile.js";
import { agentId } from "../../model/ids.js";
import type { ClaudeRound } from "../agent/claudeBilling.js";
import { RETRY_LABEL } from "../../model/noticeWords.js";
import { SecretMissing, SecretRefused } from "../secrets/resolver.js";
import { SecretValue } from "../secrets/secretValue.js";
import type { AgentBillingPorts } from "./agentBilling.js";
import { machineId, THIS_MACHINE } from "../../model/machineId.js";
import type { Runtime } from "../runtime/runtime.js";
import { fakeOf } from "../../model/fake.testKit.js";

const placed = vi.hoisted(() => vi.fn());
vi.mock("../secrets/secretLaunch.js", async (original) => ({
	...(await original<typeof import("../secrets/secretLaunch.js")>()),
	placeSecret: placed,
}));

const { billingIn, claudeProfile, PROFILE } = await import(
	"./agentBilling.testKit.js"
);

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const WORK = "devhub://work/anthropic-api-key";
const PERSONAL = "op://Private/Anthropic/credential";
const KEYED: Partial<ClaudeConfig> = {
	api_switch: true,
	api_before_extra_usage: true,
	api_monthly_limit_usd: 10,
	api_keys: [WORK],
};
const HOUR = 3_600_000;

const seen = (more: Partial<ClaudeRoundSaid> = {}): ClaudeRound =>
	aClaudeRound({
		agent: agentAs({ id: AGENT, name: "Worker" }),
		machine: THIS_MACHINE,
		...more,
	});
const full = () => ({
	window: "7-day",
	durationMinutes: 7 * 24 * 60,
	usedPercent: 100,
	resetsAt: Date.now() + HOUR,
});

let dir: string;
let agents: Set<string>;
const here = () => ({ agentIds: () => agents });
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "devhub-billing-"));
	agents = new Set([AGENT]);
	placed.mockReset().mockResolvedValue("/home/user/.devhub/secrets/key");
	hushed("log");
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

/** One with the plan read as full, and the Agent started on the API. */
function onApi(
	claude: Partial<ClaudeConfig> = {},
	ports: Partial<AgentBillingPorts> = {},
) {
	const made = billingIn(
		dir,
		{ claude: { ...KEYED, ...claude } },
		{ ...here(), ...ports },
	);
	made.usageLimits.observe("claude", full());
	expect(
		made.billing.startsOnApi({
			agentId: AGENT,
			profile: anAgentProfileId(PROFILE),
		}),
	).toBe(true);
	made.billing.apiFallback.keyGiven(AGENT, made.billing.apiKeys.source()!.uri);
	return made;
}

describe("a new Claude Agent", () => {
	it("starts on the API only once the plan is out and no account has room", async () => {
		const { billing, usageLimits } = billingIn(
			dir,
			{
				claude: { ...KEYED, accounts: ["a", "b"] },
				profiles: [
					claudeProfile(anAgentProfileId("a"), "/a"),
					claudeProfile(anAgentProfileId("b"), "/b"),
				],
			},
			here(),
		);
		usageLimits.observe("claude", full());
		billing.claudeAccounts.reading("a", [full()]);
		expect(
			billing.startsOnApi({ agentId: AGENT, profile: anAgentProfileId("a") }),
		).toBe(false);

		billing.claudeAccounts.reading("b", [full()]);
		expect(
			billing.startsOnApi({ agentId: AGENT, profile: anAgentProfileId("a") }),
		).toBe(true);
		// Not before its start has the key.
		expect(billing.apiFallback.onApi(AGENT)).toBe(false);
		expect(
			await billing.claudeBackend({ agentId: AGENT, machine: THIS_MACHINE }),
		).toBeDefined();
		expect(billing.apiFallback.onApi(AGENT)).toBe(true);
	});

	it("is of its own account's windows: another's say nothing of it, nor of the readout", () => {
		const { billing, usageLimits } = billingIn(
			dir,
			{
				claude: { ...KEYED, api_switch_five_hour: "auto" },
				profiles: [
					claudeProfile(anAgentProfileId("a"), "/a"),
					claudeProfile(anAgentProfileId("b"), "/b"),
				],
			},
			here(),
		);
		expect(
			billing.reported({ agentId: AGENT, profile: anAgentProfileId("a") }, [
				full(),
			]),
		).toBe(true);
		expect(
			billing.reported({ agentId: AGENT, profile: anAgentProfileId("b") }, [
				full(),
			]),
		).toBe(false);
		usageLimits.observe("claude", full());
		expect(
			billing.startsOnApi({ agentId: AGENT, profile: anAgentProfileId("b") }),
		).toBe(false);
		expect(
			billing.startsOnApi({ agentId: AGENT, profile: anAgentProfileId("a") }),
		).toBe(true);
	});

	it("is of its account's windows when it is the Orchestrator's own, which no profile of the settings is", () => {
		const { billing, usageLimits } = billingIn(dir, { claude: KEYED }, here());
		expect(
			billing.reported({ agentId: AGENT, profile: ORCHESTRATOR_LAUNCH_ID }, [
				full(),
			]),
		).toBe(true);
		usageLimits.observe("claude", full());
		expect(
			billing.startsOnApi({ agentId: AGENT, profile: ORCHESTRATOR_LAUNCH_ID }),
		).toBe(true);
	});

	it("puts out the account an Agent is on by what it reports, not the profile it was started from", () => {
		const { billing } = billingIn(
			dir,
			{
				claude: { ...KEYED, accounts: ["a", "b"] },
				profiles: [
					claudeProfile(anAgentProfileId("a"), "/a"),
					claudeProfile(anAgentProfileId("b"), "/b"),
				],
			},
			here(),
		);
		billing.claudeAccounts.reading("a", [full()]);
		billing.claudeLaunchEnv(
			{ agentId: AGENT, profile: anAgentProfileId("a") },
			undefined,
		);
		expect(billing.claudeAccounts.isOut("b")).toBe(false);
		expect(
			billing.reported({ agentId: AGENT, profile: anAgentProfileId("a") }, [
				full(),
			]),
		).toBe(false);
		expect(billing.claudeAccounts.isOut("b")).toBe(true);
	});

	it("stays on a plan that has room", () => {
		const { billing } = billingIn(dir, { claude: KEYED }, here());
		expect(
			billing.startsOnApi({
				agentId: AGENT,
				profile: anAgentProfileId(PROFILE),
			}),
		).toBe(false);
		expect(billing.apiFallback.onApi(AGENT)).toBe(false);
	});

	it("starts in its account's folder, and in the next one's with room", () => {
		const { billing, said } = billingIn(
			dir,
			{
				claude: { accounts: ["a", "b"] },
				profiles: [
					claudeProfile(anAgentProfileId("a")),
					claudeProfile(anAgentProfileId("b"), "~/.claude-b"),
				],
			},
			{ ...here(), launchEnvironment: () => ({ CLAUDE_CONFIG_DIR: "/env" }) },
		);
		const start = () =>
			billing.claudeLaunchEnv(
				{ agentId: AGENT, profile: anAgentProfileId("a") },
				undefined,
			);
		expect(start()).toEqual({ CLAUDE_CONFIG_DIR: "/env" });
		expect(
			billing.claudeAccount({ agentId: AGENT, profile: anAgentProfileId("a") }),
		).toBe("a");

		billing.claudeAccounts.reading("a", [full()]);
		expect(start()).toEqual({
			CLAUDE_CONFIG_DIR: join(homedir(), ".claude-b"),
		});
		expect(
			billing.claudeAccount({ agentId: AGENT, profile: anAgentProfileId("a") }),
		).toBe("b");
		expect(JSON.stringify(said)).toContain(
			"Worker は Claude アカウント「b」で続行します",
		);
		expect(
			billing.claudeAccount({
				agentId: AGENT,
				profile: anAgentProfileId("another"),
			}),
		).toBeUndefined();
	});
});

it("starts no Agent whose program ended to move it, before somebody has a word for it", async () => {
	const { billing, did, usageLimits } = billingIn(
		dir,
		{ claude: { ...KEYED, api_switch_five_hour: "auto" } },
		here(),
	);
	usageLimits.observe("claude", full());
	const stopped = {
		kind: "limit",
		entry: entryId("t1"),
		resetsAt: Date.now() + HOUR,
		over: false,
	} as const;
	billing.observeBilling(seen({ stopped, unasked: true }));
	await Promise.resolve();
	expect(did.filter((one) => one.startsWith("restart"))).toEqual([]);
	billing.observeBilling(seen({ stopped }));
	await Promise.resolve();
	expect(did.filter((one) => one.startsWith("restart"))).toHaveLength(1);
});

describe("whether one of the listed accounts has room again", () => {
	const two = () =>
		billingIn(
			dir,
			{
				claude: { ...KEYED, accounts: ["a", "b"] },
				profiles: [
					claudeProfile(anAgentProfileId("a"), "/a"),
					claudeProfile(anAgentProfileId("b"), "/b"),
				],
			},
			here(),
		);
	const low = () => ({ ...full(), usedPercent: 10 });

	it("is not told by what an Agent on it reports, which may be from before it was out", async () => {
		const { billing } = two();
		billing.claudeAccounts.reading("a", [low()]);
		billing.observeBilling(
			seen({
				agent: agentAs({ id: AGENT, name: "Worker", profileId: "a" }),
				status: "working",
				stopped: {
					kind: "limit",
					entry: entryId("t1"),
					resetsAt: Date.now() + HOUR,
					over: false,
				},
			}),
		);
		expect(billing.claudeAccounts.isOut("a")).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 5));
		billing.reported({ agentId: AGENT, profile: anAgentProfileId("a") }, [
			low(),
		]);
		expect(billing.claudeAccounts.isOut("a")).toBe(true);
		billing.claudeAccounts.reading("a", [low()]);
		expect(billing.claudeAccounts.isOut("a")).toBe(false);
	});

	it("is not known before one is read: an Agent on the API stays there as DevHub starts again", async () => {
		const first = two();
		const both = () =>
			["a", "b"].forEach((id) =>
				first.billing.claudeAccounts.reading(id, [full()]),
			);
		both();
		expect(
			first.billing.startsOnApi({
				agentId: AGENT,
				profile: anAgentProfileId("a"),
			}),
		).toBe(true);
		await first.billing.claudeBackend({
			agentId: AGENT,
			machine: THIS_MACHINE,
		});
		first.billing.claudeStarted(AGENT);

		const { billing, did } = two();
		expect(billing.apiFallback.onApi(AGENT)).toBe(true);
		const round = () =>
			billing.observeBilling(
				seen({ agent: agentAs({ id: AGENT, name: "Worker", profileId: "a" }) }),
			);
		round();
		await Promise.resolve();
		expect(did.filter((one) => one.startsWith("restart"))).toEqual([]);
		await new Promise((resolve) => setTimeout(resolve, 5));
		billing.claudeAccounts.reading("b", [low()]);
		round();
		await Promise.resolve();
		expect(did.filter((one) => one.startsWith("restart"))).toHaveLength(1);
	});
});

describe("the start of an Agent on the API", () => {
	it("is given its key in a file, never the key", async () => {
		const { billing } = onApi();
		expect(
			await billing.claudeBackend({ agentId: AGENT, machine: THIS_MACHINE }),
		).toEqual({
			keyFile: "/home/user/.devhub/secrets/key",
		});
		expect(placed.mock.calls[0]?.[1]).toBe(`${AGENT}.ANTHROPIC_API_KEY`);
	});

	it("is given its key on the machine it runs on", async () => {
		const far = machineId("ssh:example-host");
		const there = fakeOf<Runtime>("Runtime", { exec: vi.fn() });
		const { billing } = onApi(
			{},
			{ machineRuntime: (machine) => (machine === far ? there : undefined!) },
		);
		expect(
			await billing.claudeBackend({ agentId: AGENT, machine: far }),
		).toBeDefined();
		expect(placed.mock.calls[0]?.[0]).toBe(there);
		expect(billing.apiFallback.onApi(AGENT)).toBe(true);
	});

	it("asks for no key for an Agent on the plan", async () => {
		const { billing } = billingIn(dir, { claude: KEYED }, here());
		expect(
			await billing.claudeBackend({ agentId: AGENT, machine: THIS_MACHINE }),
		).toBeUndefined();
		expect(placed).not.toHaveBeenCalled();
	});

	it("is the CLI's when there is no key, and says how to register it", async () => {
		const { billing, did, said } = onApi(
			{},
			{
				secretResolver: () => ({
					resolve: () => Promise.reject(new SecretMissing(WORK, "none there")),
				}),
			},
		);
		expect(
			await billing.claudeBackend({ agentId: AGENT, machine: THIS_MACHINE }),
		).toBeUndefined();
		billing.claudeStarted(AGENT);
		expect(billing.apiFallback.onApi(AGENT)).toBe(false);
		expect(did).toEqual([`register ${WORK}`]);
		expect(said).toEqual([]);
	});

	it("is the CLI's when 1Password does not give the key, and says 1Password's reason", async () => {
		const { billing, did, said } = onApi(
			{ api_keys: [PERSONAL] },
			{
				secretResolver: () => ({
					resolve: () =>
						Promise.reject(
							new SecretRefused("Worker の API キー: … Agent …", undefined, {
								cause: new Error("1Password is locked: unlock it"),
							}),
						),
				}),
			},
		);
		expect(
			await billing.claudeBackend({ agentId: AGENT, machine: THIS_MACHINE }),
		).toBeUndefined();
		expect(did).toEqual([]);
		expect(said).toHaveLength(1);
		expect(JSON.stringify(said)).toContain("1Password is locked: unlock it");
	});

	it("is the CLI's when the key cannot be read, and says the store's reason, never to register it", async () => {
		const { billing, did, said } = onApi(
			{},
			{
				secretResolver: () => ({
					resolve: () =>
						Promise.reject(
							new SecretRefused("Worker の API キー: … Agent …", undefined, {
								cause: new Error("the Keychain is locked"),
							}),
						),
				}),
			},
		);
		expect(
			await billing.claudeBackend({ agentId: AGENT, machine: THIS_MACHINE }),
		).toBeUndefined();
		billing.claudeStarted(AGENT);
		expect(billing.apiFallback.onApi(AGENT)).toBe(false);
		expect(did).toEqual([]);
		expect(said).toHaveLength(1);
		expect(JSON.stringify(said)).toContain("the Keychain is locked");
		expect(JSON.stringify(said)).not.toContain("… Agent …");
	});
});

describe("a key that could not be read", () => {
	/** One whose key 1Password gives at the `opens`th time it is asked. */
	async function unread(opens: number) {
		let asked = 0;
		const made = onApi(
			{ api_keys: [PERSONAL] },
			{
				secretResolver: () => ({
					resolve: () => {
						asked += 1;
						return asked < opens
							? Promise.reject(
									new SecretRefused("… Agent …", undefined, {
										cause: new Error(`1Password is locked (${String(asked)})`),
									}),
								)
							: Promise.resolve(new SecretValue("s3cret-api-key"));
					},
				}),
			},
		);
		expect(
			await made.billing.claudeBackend({
				agentId: AGENT,
				machine: THIS_MACHINE,
			}),
		).toBeUndefined();
		made.billing.claudeStarted(AGENT);
		return { ...made, asked: () => asked };
	}

	it("is read once more on the person's word alone, and moves nobody by itself", async () => {
		const { billing, asked, did, said } = await unread(2);
		expect(said).toHaveLength(1);
		expect(said[0]!.detail).toContain(RETRY_LABEL);
		expect(said[0]!.actions?.map((one) => one.label)).toEqual([RETRY_LABEL]);
		expect(billing.apiFallback.apiUsable()).toBe(false);
		expect(asked()).toBe(1);

		await said[0]!.actions![0]!.run();
		expect(asked()).toBe(2);
		expect(billing.apiFallback.apiUsable()).toBe(true);
		expect(billing.apiFallback.onApi(AGENT)).toBe(false);
		expect(did).toEqual([]);
		expect(said).toHaveLength(1);
		// It can be read: there is nothing to read again.
		await billing.readKeyAgain();
		expect(asked()).toBe(2);
	});

	it("is said again, with why and the same button, while it still cannot be", async () => {
		const { said } = await unread(3);
		await said[0]!.actions![0]!.run();
		expect(said).toHaveLength(2);
		expect(said[1]!.detail).toContain("1Password is locked (2)");
		await said[1]!.actions![0]!.run();
		expect(said).toHaveLength(2);
	});

	it("refuses with why where the act is not a notice's, and asks once for two presses", async () => {
		const { asked, billing } = await unread(3);
		const presses = [billing.readKeyAgain(), billing.readKeyAgain()];
		for (const press of presses)
			await expect(press).rejects.toThrow("1Password is locked (2)");
		expect(asked()).toBe(2);
	});
});

describe("a key an Agent stopped at the 5-hour limit waited for", () => {
	it("is looked for anew once it is registered, and the Agent goes on with it", async () => {
		let there = false;
		const state = () => (there ? "registered" : "missing");
		const changed = vi.fn();
		const { billing, did } = billingIn(
			dir,
			{ claude: { ...KEYED, api_switch_five_hour: "ask" } },
			{
				...here(),
				changed,
				keyProbe: {
					state,
					readable: () => there,
					known: async () => state(),
					learned: () => undefined,
					// Registered since it was last looked for.
					settled: async () => {
						there = true;
						return state();
					},
				},
			},
		);
		billing.observeBilling(
			seen({
				stopped: {
					kind: "limit",
					entry: entryId("t1"),
					resetsAt: Date.now() + HOUR,
					over: false,
				},
			}),
		);
		expect(billing.apiFallback.askOf(AGENT)).toMatchObject({ noKey: {} });
		changed.mockClear();

		await billing.continueOnApi(AGENT);
		expect(billing.apiFallback.askOf(AGENT)).toBeUndefined();
		expect(changed).toHaveBeenCalled();
		await vi.waitFor(() => {
			expect(did.at(-1)).toBe(`restart ${AGENT}, its limit lifted`);
		});
	});
});

describe("a round's reading of an Agent on the API", () => {
	it("moves one whose key has no credit to the next key, once", async () => {
		let restarted: () => void = () => undefined;
		const did: string[] = [];
		const { billing, said } = onApi(
			{ api_keys: [WORK, PERSONAL] },
			{
				conversation: async () => ({
					restart: async () => {
						did.push("restart");
						await new Promise<void>((resolve) => {
							restarted = resolve;
						});
						await billing.claudeBackend({
							agentId: AGENT,
							machine: THIS_MACHINE,
						});
					},
				}),
			},
		);
		await billing.claudeBackend({ agentId: AGENT, machine: THIS_MACHINE });

		billing.observeBilling(
			seen({ stopped: { kind: "credit", entry: entryId("t1") } }),
		);
		await vi.waitFor(() => {
			expect(did).toEqual(["restart"]);
		});
		// The next round comes before its CLI is back.
		billing.observeBilling(
			seen({ stopped: { kind: "credit", entry: entryId("t1") } }),
		);
		restarted();

		await vi.waitFor(() => {
			expect(said).toHaveLength(1);
		});
		expect(did).toEqual(["restart"]);
		expect(JSON.stringify(said)).toContain(
			`Worker は次の API キー（「${PERSONAL}」）で続行します`,
		);
		expect(billing.apiFallback.onApi(AGENT)).toBe(true);
	});

	it("puts the API out for every Agent when there is no other key", () => {
		const { billing, did } = onApi();
		billing.observeBilling(
			seen({
				status: "working",
				stopped: { kind: "credit", entry: entryId("t1") },
			}),
		);
		billing.observeBilling(
			seen({
				status: "working",
				stopped: { kind: "credit", entry: entryId("t1") },
			}),
		);
		expect(did).toEqual(["readout"]);
		expect(billing.apiFallback.apiUsable()).toBe(false);
	});
});

describe("a side question of an Agent", () => {
	const used = {
		model: "claude-opus-5",
		counts: {
			input: 1_000_000,
			output: 0,
			cacheRead: 0,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
		},
	};
	/** Everything of the Agent's that a side question must leave as it is. */
	const kept = () =>
		["claude-backend.json", "claude-accounts.json", "api-periods.json"].map(
			(file) =>
				existsSync(join(dir, file))
					? readFileSync(join(dir, file), "utf8")
					: undefined,
		);

	beforeEach(() => {
		// Its key's file goes when it ends.
		placed.mockResolvedValue(join(dir, "key"));
	});

	it("is the CLI's on the account the Agent is on, though that is out", async () => {
		const asideUsed = vi.fn();
		const { billing, said } = billingIn(
			dir,
			{
				claude: { accounts: ["a", "b"] },
				profiles: [
					claudeProfile(anAgentProfileId("a"), "~/.claude-a"),
					claudeProfile(anAgentProfileId("b")),
				],
			},
			{ ...here(), asideUsed },
		);
		billing.claudeAccounts.reading("a", [full()]);
		const beside = await billing.claudeBeside({
			agentId: AGENT,
			profile: anAgentProfileId("a"),
			machine: THIS_MACHINE,
		});
		expect(beside.env).toEqual({
			CLAUDE_CONFIG_DIR: join(homedir(), ".claude-a"),
		});
		expect(beside.apiKey).toBeUndefined();
		await beside.ended({ used, creditRefused: false });
		expect(asideUsed.mock.calls).toEqual([[AGENT, used, false]]);
		expect(
			billing.claudeAccount({ agentId: AGENT, profile: anAgentProfileId("a") }),
		).toBe("a");
		expect(said).toEqual([]);
	});

	it("is given a key of its own on the API, and counts what it used", async () => {
		const asideUsed = vi.fn();
		const { billing } = onApi({}, { asideUsed });
		const before = kept();
		const beside = await billing.claudeBeside({
			agentId: AGENT,
			profile: anAgentProfileId("claude"),
			machine: THIS_MACHINE,
		});
		expect(placed.mock.calls[0]?.[1]).toBe(`${AGENT}-aside.ANTHROPIC_API_KEY`);
		expect(beside.apiKey).toEqual({ keyFile: join(dir, "key") });
		await beside.ended({ used, creditRefused: false });
		expect(asideUsed.mock.calls).toEqual([[AGENT, used, true]]);
		expect(kept()).toEqual(before);
	});

	it("counts nothing that says nothing, and takes its key's file away however it ended", async () => {
		const { billing, ran, did } = onApi();
		const beside = await billing.claudeBeside({
			agentId: AGENT,
			profile: anAgentProfileId("claude"),
			machine: THIS_MACHINE,
		});
		await beside.ended({ used: undefined, creditRefused: false });
		expect(did).toEqual([]);
		expect(ran).toEqual([["rm", "-f", "--", join(dir, "key")]]);
	});

	it("refused for want of credit puts the API out for every Agent, as a stopped turn does, and moves nothing", async () => {
		const { billing, did } = onApi();
		const before = kept();
		const beside = await billing.claudeBeside({
			agentId: AGENT,
			profile: anAgentProfileId("claude"),
			machine: THIS_MACHINE,
		});
		await beside.ended({ used: undefined, creditRefused: true });
		expect(did).toEqual(["readout"]);
		expect(billing.apiFallback.apiUsable()).toBe(false);
		expect(billing.apiFallback.onApi(AGENT)).toBe(true);
		expect(kept()).toEqual(before);
	});

	it("refused for want of credit puts its key out, and the next one asked is on the next key", async () => {
		const { billing, did } = onApi({ api_keys: [WORK, PERSONAL] });
		await billing.claudeBackend({ agentId: AGENT, machine: THIS_MACHINE });
		const beside = await billing.claudeBeside({
			agentId: AGENT,
			profile: anAgentProfileId("claude"),
			machine: THIS_MACHINE,
		});
		await beside.ended({ used: undefined, creditRefused: true });
		expect(billing.apiKeys.currentLabel()).toBe(PERSONAL);
		expect(billing.apiFallback.apiUsable()).toBe(true);
		// The Agent's own CLI is not started again: its turn was not refused.
		expect(billing.apiFallback.keyOf(AGENT)).toBe(WORK);
		expect(did).toEqual([]);
	});

	it("is refused past the monthly limit, and the Agent's turn stays on the API", async () => {
		let countedUsd = 0;
		const { billing, said } = onApi(
			{},
			{
				apiSpend: {
					current: () =>
						anApiCredit({
							spendUsd: countedUsd,
							countedUsd,
							limitUsd: 10,
							remainingUsd: 10 - countedUsd,
						}),
					read: async () => undefined,
					exhausted: false,
					creditExhausted: () => undefined,
				},
			},
		);
		const before = kept();
		countedUsd = 10;
		await expect(
			billing.claudeBeside({
				agentId: AGENT,
				profile: anAgentProfileId("claude"),
				machine: THIS_MACHINE,
			}),
		).rejects.toThrow(
			/月間の上限 \$10\.00 に達しました.*「月間の API 上限」を上げるか.*もう一度聞いてください/u,
		);
		expect(placed).not.toHaveBeenCalled();
		expect(billing.apiFallback.onApi(AGENT)).toBe(true);
		expect(kept()).toEqual(before);
		expect(said).toEqual([]);
	});

	it("is refused when its key cannot be read, and the Agent's turn stays on the API", async () => {
		const { billing } = onApi(
			{},
			{
				secretResolver: () => ({
					resolve: () =>
						Promise.reject(
							new SecretRefused("Worker の API キー: …", undefined, {
								cause: new Error("the Keychain is locked"),
							}),
						),
				}),
			},
		);
		await expect(
			billing.claudeBeside({
				agentId: AGENT,
				profile: anAgentProfileId("claude"),
				machine: THIS_MACHINE,
			}),
		).rejects.toThrow("the Keychain is locked");
		expect(billing.apiFallback.onApi(AGENT)).toBe(true);
	});
});

describe("what is kept", () => {
	it("is there after a restart of DevHub, and goes with its Agent", () => {
		onApi();
		const again = () => billingIn(dir, { claude: KEYED }, here()).billing;
		const { apiFallback } = again();
		expect(apiFallback.onApi(AGENT)).toBe(true);

		const billing = again();
		agents.clear();
		billing.agentsChanged();
		expect(billing.apiFallback.onApi(AGENT)).toBe(false);
		agents.add(AGENT);
		expect(again().apiFallback.onApi(AGENT)).toBe(false);
	});

	it("goes on with the API periods that read, keeps the file as it was, and says once what is left out", () => {
		const path = join(dir, "api-periods.json");
		const good = {
			agentId: AGENT,
			session: { machine: THIS_MACHINE, id: "s1" },
			from: 1_000,
			to: 2_000,
		};
		const text = JSON.stringify([good, { ...good, from: "soon" }]);
		writeFileSync(path, text);
		const { billing, said } = billingIn(dir, { claude: KEYED }, here());
		expect(
			billing.apiFallback.billedAt(THIS_MACHINE, aSessionId("s1"), 1_500),
		).toBe(true);
		expect(said).toHaveLength(1);
		expect(JSON.stringify(said[0])).toContain("2 番目の API の期間");
		expect(JSON.stringify(said[0])).toContain("実際より少なく数える");
		expect(readFileSync(`${path}.corrupt`, "utf8")).toBe(text);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual([good]);
		expect(billingIn(dir, { claude: KEYED }, here()).said).toEqual([]);
	});

	it("starts empty from files that do not read, and says each", () => {
		const files = [
			"claude-backend.json",
			"claude-accounts.json",
			"api-periods.json",
		];
		for (const file of files) writeFileSync(join(dir, file), "not JSON");
		const { billing, said } = billingIn(dir, { claude: KEYED }, here());
		expect(billing.apiFallback.onApi(AGENT)).toBe(false);
		expect(said).toHaveLength(files.length);
		for (const [index, file] of files.entries())
			expect(JSON.stringify(said[index])).toContain(file);
	});
});
