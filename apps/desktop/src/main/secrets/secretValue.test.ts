/**
 * A resolved value cannot be turned into text by mistake, and the code that
 * reads it is a short list this file holds.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { format, inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { maskOf } from "../../model/redactions.js";
import { handedOut } from "./handedOut.js";
import { SecretValue } from "./secretValue.js";
import { isTestSupport } from "../../model/testSupport.testKit.js";

const VALUE = "sk-test-DEVHUB-placed-secret";
const MASK = maskOf(VALUE.length);

describe("a secret value", () => {
	const value = new SecretValue(VALUE);

	it("masks every road to text", () => {
		expect(String(value)).toBe(MASK);
		expect(`${value}`).toBe(MASK);
		expect(value.toString()).toBe(MASK);
		expect(JSON.stringify({ key: value })).toBe(JSON.stringify({ key: MASK }));
		expect(inspect(value)).toBe(MASK);
		expect(inspect({ nested: { value } })).not.toContain(VALUE);
		expect(format("%s %o %O %j", value, value, value, value)).not.toContain(
			VALUE,
		);
		expect(new Error(`failed with ${value}`).message).not.toContain(VALUE);
		expect(Object.keys(value)).toEqual([]);
		expect(value.length).toBe(VALUE.length);
	});

	it("arrives as an empty object where it is cloned across a boundary", () => {
		expect(structuredClone(value)).toEqual({});
		expect(JSON.stringify(structuredClone(value))).not.toContain(VALUE);
	});

	it("is read only by reveal", () => {
		expect(value.reveal("program")).toBe(VALUE);
	});

	it("is masked from when it is made, wherever its text goes after", () => {
		const text = "read-for-use-once";
		expect(handedOut.masked(text)).toBe(text);
		const one = new SecretValue(text);
		expect(handedOut.masked(`got ${text}`)).toBe(`got ${maskOf(one.length)}`);
	});

	it("is compared with another without being read", () => {
		expect(value.equals(new SecretValue(VALUE))).toBe(true);
		expect(value.equals(new SecretValue(`${VALUE}-2`))).toBe(false);
	});

	it("is never empty", () => {
		expect(() => new SecretValue("")).toThrow("never empty");
	});
});

describe("the code that reveals a value", () => {
	/** Every source file under `src`, test support left out. */
	function sources(directory: string): string[] {
		return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) return sources(path);
			if (!/\.(ts|tsx)$/u.test(entry.name)) return [];
			if (isTestSupport(entry.name)) return [];
			return [path];
		});
	}

	it("is the delivery to a program (a launch's file, secrets exec's stdin), an extension's secrets.get, the browser's fill, ssh's askpass and agent, and DevHub's store", () => {
		const root = fileURLToPath(new URL("../../", import.meta.url));
		const revealing = sources(root)
			// A call with a `SecretReader`: other `reveal`s (a tree's, a page's) are not this.
			.filter((path) =>
				/\.reveal\(\s*"(?:program|extension|fill|ssh|store)"/u.test(
					readFileSync(path, "utf8"),
				),
			)
			.map((path) => relative(root, path).split(sep).join("/"))
			.sort();
		expect(revealing).toEqual([
			"main/browser/loginFill.ts",
			"main/extensions/secrets.ts",
			"main/secrets/exec.ts",
			"main/secrets/secretLaunch.ts",
			"main/secrets/secretStore.ts",
			"main/secrets/ssh/passphrases.ts",
			"main/secrets/ssh/sshSecrets.ts",
		]);
	});
});
