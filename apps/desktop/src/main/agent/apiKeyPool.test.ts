import { describe, expect, it } from "vitest";
import { ApiKeyPool, REFUSED_FOR_MS } from "./apiKeyPool.js";
import type { ApiKeySource } from "./apiKeySource.js";

function setup(
	api_keys: readonly string[],
	unreadable: readonly string[] = [],
) {
	let now = 0;
	const pool = new ApiKeyPool({
		claude: () => ({
			api_keys,
			api_key_secret: "single",
			api_key_env: undefined,
		}),
		store: {
			locate: (name) => ({ kind: "keychain", service: `devhub.${name}` }),
		},
		readable: (source: ApiKeySource) =>
			!(source.kind === "keychain" && unreadable.includes(source.service)),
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
	it("without a pool, is api_key_secret as before, and never moves", () => {
		const { pool } = setup([]);
		expect(pool.source()).toEqual({
			kind: "keychain",
			service: "devhub.single",
		});
		pool.launch("x");
		expect(pool.refused("x")).toBe("none");
	});

	it("names each key's Keychain item by its label", () => {
		const { pool } = setup(["work", "personal"]);
		expect(pool.source()).toEqual({
			kind: "keychain",
			service: "devhub.anthropic-api-key.work",
		});
	});

	it("skips a key that cannot be read", () => {
		const { pool } = setup(
			["work", "personal"],
			["devhub.anthropic-api-key.work"],
		);
		expect(pool.currentLabel()).toBe("personal");
	});

	it("moves to the next key when the one an Agent runs with has no credit, and ends at none", () => {
		const { pool } = setup(["work", "personal"]);
		pool.launch("a1");
		expect(pool.labelOf("a1")).toBe("work");
		expect(pool.refused("a1")).toBe("next");
		expect(pool.currentLabel()).toBe("personal");
		pool.launch("a1");
		expect(pool.refused("a1")).toBe("none");
		expect(pool.source()).toBeUndefined();
	});

	it("does not refuse the new key for an Agent still on the old one", () => {
		const { pool } = setup(["work", "personal"]);
		pool.launch("a1");
		pool.launch("a2");
		expect(pool.refused("a1")).toBe("next");
		// a2's turn on "work" is refused too: "personal" stays in.
		expect(pool.refused("a2")).toBe("next");
		expect(pool.currentLabel()).toBe("personal");
	});

	it("tries a refused key again after a while", () => {
		const { pool, advance } = setup(["work", "personal"]);
		pool.launch("a1");
		pool.refused("a1");
		advance(REFUSED_FOR_MS);
		expect(pool.currentLabel()).toBe("work");
	});
});
