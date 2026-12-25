import { describe, expect, it } from "vitest";
import {
	KEY_PROBE_TTL_MS,
	KeyProbe,
	type ApiKeySource,
} from "./apiKeySource.js";
import { secretRef } from "../../model/secretRef.js";
import { ApiSpend } from "./apiSpend.js";
import { apiUsageLine } from "./apiUsageLine.js";

const NOW = Date.UTC(2026, 10, 21, 12);
const SOURCE: ApiKeySource = secretRef("devhub://local/anthropic-api-key");

/** A store whose key comes and goes, as `secrets set|delete` makes it. */
function store() {
	const state = { key: undefined as string | undefined, now: NOW };
	const changed = { count: 0 };
	const probe = new KeyProbe(
		() => Promise.resolve(state.key !== undefined),
		() => state.now,
		() => {
			changed.count += 1;
		},
	);
	const spend = new ApiSpend({
		limit: () => 100,
		spend: () => ({ cost: 4.1, countedCost: 4.1, unpricedModels: [] }),
		refresh: async () => undefined,
		moved: () => undefined,
		read: async () => undefined,
		now: () => state.now,
	});
	const line = () =>
		apiUsageLine({
			apiSwitch: true,
			key: probe.state(SOURCE),
			apiKey: SOURCE,
			limitUsd: 100,
			credit: spend.current(),
		});
	return { state, probe, changed, line };
}

/** Every answer asked for has come. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("a key stored or deleted is seen at once", () => {
	it("secrets set of the API key turns the line from unavailable to available without waiting", async () => {
		const { state, probe, line } = store();
		line();
		await settle();
		expect(line()).toMatchObject({ kind: "no-api-key" });
		state.key = "sk-ant-api03-x";
		// Within the probe's window the cached "no" would stand…
		await settle();
		expect(line()).toMatchObject({ kind: "no-api-key" });
		// …what `SecretsWiring.changed` leads to: forget it.
		probe.invalidate();
		line();
		await settle();
		expect(line()).toMatchObject({ kind: "spend", spendUsd: 4.1 });
	});

	it("secrets delete makes the reverse change", async () => {
		const { state, probe, line } = store();
		state.key = "sk-ant-api03-x";
		line();
		await settle();
		expect(line()).toMatchObject({ kind: "spend" });
		state.key = undefined;
		probe.invalidate();
		line();
		await settle();
		expect(line()).toMatchObject({ kind: "no-api-key" });
	});

	it("the probe tells a changed answer, so a key added by hand redraws", async () => {
		const { state, probe, changed } = store();
		await probe.settled(SOURCE);
		expect(changed.count).toBe(1);
		state.key = "sk-ant-api03-x";
		expect(probe.readable(SOURCE)).toBe(false);
		state.now += KEY_PROBE_TTL_MS;
		probe.state(SOURCE);
		await settle();
		expect(changed.count).toBe(2);
		expect(probe.readable(SOURCE)).toBe(true);
		await settle();
		expect(changed.count).toBe(2);
	});
});

describe("a store answer that comes later never holds main up", () => {
	it("says what was known until it comes, asks once at a time, and says when it changed", async () => {
		let asked = 0;
		let answer = (_: boolean) => undefined as void;
		let changed = 0;
		const probe = new KeyProbe(
			() => {
				asked += 1;
				return new Promise<boolean>((resolve) => {
					answer = resolve;
				});
			},
			() => NOW,
			() => {
				changed += 1;
			},
		);
		expect(probe.state(SOURCE)).toBeUndefined();
		expect(probe.readable(SOURCE)).toBe(false);
		expect(asked).toBe(1);
		answer(true);
		await settle();
		expect(changed).toBe(1);
		expect(probe.readable(SOURCE)).toBe(true);
		expect(asked).toBe(1);
	});
});
