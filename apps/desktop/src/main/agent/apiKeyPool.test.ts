import type { SecretRef } from "../../model/secretRef.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { CREDIT_RECHECK_MS } from "../../model/tokenPrices.js";
import { ApiKeyPool } from "./apiKeyPool.js";

const WORK = "devhub://work/anthropic-api-key";
const PERSONAL = "op://Private/Anthropic/credential";

function setup(
	api_keys: readonly string[],
	unreadable: readonly string[] = [],
) {
	let now = 0;
	const pool = new ApiKeyPool({
		claude: () => ({ api_keys }),
		readable: (source: SecretRef) => !unreadable.includes(source.uri),
		now: () => now,
		log: () => undefined,
	});
	return {
		pool,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

describe("ApiKeyPool", () => {
	it("with one key, is that key, and never moves", () => {
		const { pool } = setup([WORK]);
		expect(pool.source()?.uri).toBe(WORK);
		expect(pool.refused(anAgentId("x"), WORK)).toBe("none");
		expect(pool.source()?.uri).toBe(WORK);
	});

	it("without a key, has none", () => {
		expect(setup([]).pool.source()).toBeUndefined();
	});

	it("names each key by its reference, as written", () => {
		const { pool } = setup([WORK, PERSONAL]);
		expect(pool.source()).toEqual({
			scheme: "devhub",
			namespace: "work",
			name: "anthropic-api-key",
			uri: WORK,
		});
	});

	it("skips a key that cannot be read", () => {
		const { pool } = setup([WORK, PERSONAL], [WORK]);
		expect(pool.currentLabel()).toBe(PERSONAL);
	});

	it("is, with none that can be read, the first that has credit, for its state to say why", () => {
		const { pool } = setup([WORK, PERSONAL], [WORK, PERSONAL]);
		expect(pool.currentLabel()).toBeUndefined();
		expect(pool.source()?.uri).toBe(WORK);
	});

	it("moves to the next key when the one an Agent ran with has no credit, and ends at none", () => {
		const { pool } = setup([WORK, PERSONAL]);
		expect(pool.refused(anAgentId("a1"), WORK)).toBe("next");
		expect(pool.currentLabel()).toBe(PERSONAL);
		expect(pool.refused(anAgentId("a1"), PERSONAL)).toBe("none");
		expect(pool.source()).toBeUndefined();
	});

	it("does not refuse the new key for an Agent still on the old one", () => {
		const { pool } = setup([WORK, PERSONAL]);
		expect(pool.refused(anAgentId("a1"), WORK)).toBe("next");
		// a2's turn on WORK is refused too: PERSONAL stays in.
		expect(pool.refused(anAgentId("a2"), WORK)).toBe("next");
		expect(pool.currentLabel()).toBe(PERSONAL);
	});

	it("tries a refused key again after a while", () => {
		const { pool, advance } = setup([WORK, PERSONAL]);
		pool.refused(anAgentId("a1"), WORK);
		advance(CREDIT_RECHECK_MS);
		expect(pool.currentLabel()).toBe(WORK);
	});
});
