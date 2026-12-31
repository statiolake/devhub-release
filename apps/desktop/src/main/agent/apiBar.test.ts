import { describe, expect, it } from "vitest";
import { DEFAULT_API_KEY } from "../../model/secretRef.js";
import { Refusal } from "../../model/refusal.js";
import { apiBar, apiLeave, type ApiFacts } from "./apiBar.js";
import { apiKeySource } from "./apiKeySource.js";
import type { ApiAllowance } from "./apiSpend.js";

const OPEN: ApiFacts = {
	enabled: true,
	source: apiKeySource([DEFAULT_API_KEY]),
	key: { kind: "registered" },
	allowance: { allowed: true },
};
type Why = Exclude<ApiAllowance, { readonly allowed: true }>["why"];
const limited = (why: Why): ApiAllowance => ({
	allowed: false,
	why,
	blocked: new Refusal(why),
});

describe("why the API cannot be used now", () => {
	it("is nothing where it is on, with a key and below the limit", () => {
		expect(apiBar(OPEN)).toBeUndefined();
	});

	// What keeps an Agent from starting on it, and whether it takes one off it.
	it.each<[string, Partial<ApiFacts>, string, boolean]>([
		["turned off", { enabled: false }, "off", true],
		["no key left", { source: undefined, key: undefined }, "no-key", true],
		["not known yet", { key: undefined }, "key-unknown", false],
		["registered nowhere", { key: { kind: "missing" } }, "key-missing", true],
		[
			"not readable",
			{ key: { kind: "unread", why: "錠" } },
			"key-unread",
			false,
		],
		["a limit of 0", { allowance: limited("limit-zero") }, "limit", true],
		["the limit reached", { allowance: limited("reached") }, "limit", true],
		["no credit", { allowance: limited("credit") }, "limit", true],
		["an unread spend", { allowance: limited("unread") }, "limit", false],
		[
			"an unreadable spend",
			{ allowance: limited("unreadable") },
			"limit",
			true,
		],
		["an unknown limit", { allowance: limited("unknown") }, "limit", true],
	])("%s", (_name, facts, kind, off) => {
		const bar = apiBar({ ...OPEN, ...facts });
		expect(bar?.kind).toBe(kind);
		expect(apiLeave({ ...OPEN, ...facts })).toEqual(off ? bar : undefined);
	});

	it("takes an Agent off at the limit though its key cannot be read just now", () => {
		const both = {
			...OPEN,
			key: { kind: "unread", why: "錠" },
			allowance: limited("reached"),
		} as const;
		expect(apiBar(both)?.kind).toBe("key-unread");
		expect(apiLeave(both)?.kind).toBe("limit");
	});

	it("says the key before the limit, and the switch before both", () => {
		const both = {
			key: { kind: "missing" },
			allowance: limited("reached"),
		} as const;
		expect(apiBar({ ...OPEN, ...both })?.kind).toBe("key-missing");
		expect(apiBar({ ...OPEN, ...both, enabled: false })?.kind).toBe("off");
	});
});
