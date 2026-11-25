import { describe, expect, it } from "vitest";
import {
	KEY_PROBE_TTL_MS,
	KeyProbe,
	type ApiKeySource,
} from "./apiKeySource.js";
import { ApiSpend } from "./apiSpend.js";
import { apiUsageLine } from "./apiUsageLine.js";

const NOW = Date.UTC(2026, 10, 21, 12);
const SOURCE: ApiKeySource = { kind: "keychain", service: "anthropic-api-key" };

/** A store whose key comes and goes, as `secrets set|delete` makes it. */
function store() {
	const state = { key: undefined as string | undefined, now: NOW };
	const changed = { count: 0 };
	const probe = new KeyProbe(
		{
			keychainHas: () => state.key !== undefined,
			fileStat: () => undefined,
			environment: {},
		},
		() => state.now,
		() => {
			changed.count += 1;
		},
	);
	const spend = new ApiSpend({
		limit: () => 100,
		spend: () => 4.1,
		now: () => state.now,
	});
	const line = () =>
		apiUsageLine({
			apiSwitch: true,
			keyRegistered: probe.readable(SOURCE),
			apiKeySecret: "anthropic-api-key",
			limitUsd: 100,
			credit: spend.current(),
			platform: "darwin",
		});
	return { state, probe, changed, line };
}

describe("a key stored or deleted is seen at once", () => {
	it("secrets set of the API key turns the line from unavailable to available without waiting", () => {
		const { state, probe, line } = store();
		expect(line()).toMatchObject({ kind: "no-api-key" });
		state.key = "sk-ant-api03-x";
		// Within the probe's window the cached "no" would stand…
		expect(line()).toMatchObject({ kind: "no-api-key" });
		// …what `secretsChanged` does: forget it.
		probe.invalidate();
		expect(line()).toMatchObject({ kind: "spend", spendUsd: 4.1 });
	});

	it("secrets delete makes the reverse change", () => {
		const { state, probe, line } = store();
		state.key = "sk-ant-api03-x";
		expect(line()).toMatchObject({ kind: "spend" });
		state.key = undefined;
		probe.invalidate();
		expect(line()).toMatchObject({ kind: "no-api-key" });
	});

	it("the probe tells a changed answer, so a key added by hand redraws", () => {
		const { state, probe, changed } = store();
		expect(probe.readable(SOURCE)).toBe(false);
		state.key = "sk-ant-api03-x";
		expect(probe.readable(SOURCE)).toBe(false);
		state.now += KEY_PROBE_TTL_MS;
		expect(probe.readable(SOURCE)).toBe(true);
		expect(changed.count).toBe(1);
		expect(probe.readable(SOURCE)).toBe(true);
		expect(changed.count).toBe(1);
	});
});

describe("a Keychain answer that comes later never holds main up", () => {
	it("says the previous answer until it comes, asks once at a time, and says when it changed", async () => {
		let asked = 0;
		let answer = (_: boolean) => undefined as void;
		let changed = 0;
		const probe = new KeyProbe(
			{
				keychainHas: () => {
					asked += 1;
					return new Promise<boolean>((resolve) => {
						answer = resolve;
					});
				},
				fileStat: () => undefined,
				environment: {},
			},
			() => NOW,
			() => {
				changed += 1;
			},
		);
		expect(probe.readable(SOURCE)).toBe(false);
		expect(probe.readable(SOURCE)).toBe(false);
		expect(asked).toBe(1);
		answer(true);
		await new Promise((resolve) => setImmediate(resolve));
		expect(changed).toBe(1);
		expect(probe.readable(SOURCE)).toBe(true);
		expect(asked).toBe(1);
	});
});
