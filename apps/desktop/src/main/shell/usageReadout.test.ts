/**
 * The usage readout as a whole (`usageReadout.ts`): Claude's API part, who
 * follows a change, and the background readers it starts and stops. What is
 * left of a plan is `usageLimits.test.ts`'s, a reader `usageReaders.test.ts`'s.
 */

import { anAgentProfileId } from "../../model/ids.testKit.js";
import { PollCadence } from "./pollCadence.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USAGE_LIMIT_CALLS } from "../../ipc/usageLimits.js";
import { defaultConfig, type Config } from "../../model/config.js";
import { servicesWith } from "./lateServices.testKit.js";
import { quietNotices } from "./notices.testKit.js";
import type { UsageReadersDeps } from "./usageReaders.js";
import type { UsageReadoutPorts } from "./usageReadout.js";
import { heardOf } from "../pageStates.testKit.js";

/** The readers started, each with what became of it. */
const started: { deps: UsageReadersDeps; did: string[] }[] = [];
vi.mock("./usageReaders.js", async (original) => ({
	...(await original<typeof import("./usageReaders.js")>()),
	startUsageReaders: (deps: UsageReadersDeps) => {
		const did: string[] = [];
		started.push({ deps, did });
		return { stop: () => did.push("stop"), wake: () => did.push("wake") };
	},
}));

const { UsageReadout } = await import("./usageReadout.js");

const KEY = "devhub://work/anthropic-api-key";

function settings(claude: Partial<Config["claude"]> = {}): Config {
	const config = defaultConfig();
	return { ...config, claude: { ...config.claude, ...claude } };
}

function world(config: Config, ports: Partial<UsageReadoutPorts> = {}) {
	const redrawSettings = vi.fn();
	const presence = new PollCadence();
	const usage = new UsageReadout({
		config: () => config,
		services: servicesWith({
			orchestrator: { modes: { observeUsage: () => undefined } },
			tokenUsage: {
				apiBilledCost: () => ({ cost: 0, countedCost: 0, unpricedModels: [] }),
				refresh: async () => undefined,
				spendRead: async () => undefined,
			},
			billing: { claudeAccounts: { enabled: false } },
		}),
		notices: quietNotices(),
		readable: async () => true,
		searchPath: () => "/usr/bin",
		clientVersion: () => "1.2.3",
		presence,
		redrawSettings,
		...ports,
	});
	const claude = () => usage.wire().clis.find((one) => one.cli === "claude");
	const published = heardOf(USAGE_LIMIT_CALLS.onUsageLimits, () =>
		usage.wire(),
	);
	return { usage, published, redrawSettings, presence, claude };
}

describe("Claude's API part", () => {
	it("is there only while the API switch is on", () => {
		expect(world(settings({ api_switch: false })).claude()).not.toHaveProperty(
			"api",
		);
		expect(
			world(settings({ api_switch: true, api_keys: [] })).claude(),
		).toMatchObject({ api: { kind: "no-api-key" } });
	});

	it("says what the key spent once the key is known to be there, and is drawn again then", async () => {
		const { usage, claude, published, redrawSettings } = world(
			settings({
				api_switch: true,
				api_keys: [KEY],
				api_monthly_limit_usd: 20,
			}),
		);
		expect(usage.keyState()).toBeUndefined();
		expect(claude()).not.toHaveProperty("api");
		await vi.waitFor(() => {
			expect(redrawSettings).toHaveBeenCalled();
		});
		expect(usage.keyState()).toBe("registered");
		expect(claude()).toMatchObject({
			api: { kind: "spend", spendUsd: 0, limitUsd: 20 },
		});
		expect(published().at(-1)).toEqual(usage.wire());
	});

	it("is asked again when a secret changed", async () => {
		let there = true;
		const { usage, redrawSettings } = world(
			settings({ api_switch: true, api_keys: [KEY] }),
			{ readable: async () => there },
		);
		usage.keyState();
		await vi.waitFor(() => {
			expect(usage.keyState()).toBe("registered");
		});
		there = false;
		redrawSettings.mockClear();
		usage.secretsChanged();
		await vi.waitFor(() => {
			expect(usage.keyState()).toBe("missing");
			expect(redrawSettings).toHaveBeenCalled();
		});
	});
});

describe("a change of the readout", () => {
	it("reaches the orchestrator, by CLI", () => {
		const observeUsage = vi.fn();
		const { usage } = world(settings(), {
			services: servicesWith({ orchestrator: { modes: { observeUsage } } }),
		});
		usage.changed({ clis: [] });
		expect(observeUsage).toHaveBeenCalledWith([]);
	});
});

describe("the background readers", () => {
	// The key is asked about on a timer from their start on.
	beforeEach(() => {
		started.length = 0;
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	const PROFILE = {
		kind: "claude",
		command: "claude",
		args: [],
		env: {},
	} as const;
	const CONFIG: Config = {
		...settings({ accounts: ["work", "home"] }),
		agent_profiles: [
			{ ...PROFILE, id: anAgentProfileId("work"), display_name: "Work" },
			{ ...PROFILE, id: anAgentProfileId("home"), display_name: "Home" },
		],
	};

	it("read the profiles, and each listed account on its own, until DevHub quits", () => {
		const reading = vi.fn();
		const { usage, presence } = world(CONFIG, {
			services: servicesWith({
				billing: { claudeAccounts: { enabled: true, reading } },
			}),
		});
		usage.start();
		expect(
			started.map((one) => one.deps.profiles.map((profile) => profile.id)),
		).toEqual([["work", "home"], ["work"], ["home"]]);
		expect(started[0]?.deps).toMatchObject({
			searchPath: "/usr/bin",
			clientVersion: "1.2.3",
		});
		// An account's reading is the accounts' to weigh, not the readout's.
		started[2]?.deps.deliver("claude", { kind: "windows", windows: [] });
		expect(reading).toHaveBeenCalledWith("home", []);

		// Nobody looks, then somebody does.
		presence.set({ visible: false, focused: false });
		presence.set({ visible: true });
		usage.stop();
		expect(started.map((one) => one.did)).toEqual([
			["wake", "stop"],
			["wake", "stop"],
			["wake", "stop"],
		]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("are the profiles' alone without a list of accounts", () => {
		const { usage } = world(CONFIG, {
			services: servicesWith({
				billing: { claudeAccounts: { enabled: false } },
			}),
		});
		usage.start();
		expect(started).toHaveLength(1);
		usage.stop();
		expect(started[0]?.did).toEqual(["stop"]);
	});
});
