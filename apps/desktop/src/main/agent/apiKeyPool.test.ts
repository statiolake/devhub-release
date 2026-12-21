import { describe, expect, it } from "vitest";
import { ApiKeyPool, REFUSED_FOR_MS } from "./apiKeyPool.js";
import type { ApiKeySource } from "./apiKeySource.js";

const WORK = "devhub://work/anthropic-api-key";
const PERSONAL = "op://Private/Anthropic/credential";

function setup(
	api_keys: readonly string[],
	unreadable: readonly string[] = [],
) {
	let now = 0;
	const pool = new ApiKeyPool({
		claude: () => ({ api_keys }),
		readable: (source: ApiKeySource) => !unreadable.includes(source.uri),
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
		pool.launch("x");
		expect(pool.refused("x")).toBe("none");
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

	it("moves to the next key when the one an Agent runs with has no credit, and ends at none", () => {
		const { pool } = setup([WORK, PERSONAL]);
		pool.launch("a1");
		expect(pool.labelOf("a1")).toBe(WORK);
		expect(pool.refused("a1")).toBe("next");
		expect(pool.currentLabel()).toBe(PERSONAL);
		pool.launch("a1");
		expect(pool.refused("a1")).toBe("none");
		expect(pool.source()).toBeUndefined();
	});

	it("does not refuse the new key for an Agent still on the old one", () => {
		const { pool } = setup([WORK, PERSONAL]);
		pool.launch("a1");
		pool.launch("a2");
		expect(pool.refused("a1")).toBe("next");
		// a2's turn on WORK is refused too: PERSONAL stays in.
		expect(pool.refused("a2")).toBe("next");
		expect(pool.currentLabel()).toBe(PERSONAL);
	});

	it("tries a refused key again after a while", () => {
		const { pool, advance } = setup([WORK, PERSONAL]);
		pool.launch("a1");
		pool.refused("a1");
		advance(REFUSED_FOR_MS);
		expect(pool.currentLabel()).toBe(WORK);
	});
});
