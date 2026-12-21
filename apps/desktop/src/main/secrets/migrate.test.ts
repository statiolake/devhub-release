/**
 * `devhub --tell secrets migrate`: the store's and the settings file's
 * forms of before references moved to them, comments kept, and a second
 * run that changes nothing.
 */

import { describe, expect, it } from "vitest";
import { parseConfig } from "../../model/config.js";
import type { DevhubRef } from "../../model/secretRef.js";
import { migrateSecrets, migrationWords } from "./migrate.js";

const KEY = "sk-ant-api03-not-a-real-key";

/** A store of references beside its items of before, as a fake Keychain. */
function store(label: "Keychain" | "file", old: Record<string, string>) {
	const legacy = new Map(Object.entries(old));
	const current = new Map<string, string>();
	return {
		legacyItems: legacy,
		current,
		label,
		set: (ref: DevhubRef, value: string) => {
			current.set(ref.uri, value);
			return Promise.resolve();
		},
		get: (ref: DevhubRef) => Promise.resolve(current.get(ref.uri)),
		legacy: {
			list: () => Promise.resolve([...legacy.keys()].sort()),
			has: (name: string) => Promise.resolve(legacy.has(name)),
			get: (name: string) => Promise.resolve(legacy.get(name)),
			delete: (name: string) => Promise.resolve(legacy.delete(name)),
		},
	};
}

function file(text: string | undefined) {
	const held = { text };
	return {
		held,
		read: () => Promise.resolve(held.text),
		write: (next: string) => {
			held.text = next;
			return Promise.resolve();
		},
	};
}

const BEFORE = [
	"version = 1",
	"",
	"# The key for the API backend.",
	"[claude]",
	"api_switch = true",
	'api_key_secret = "anthropic-api-key"',
	'api_keys = ["work"]',
	'api_key_env = "DEVHUB_KEY"',
	"",
	"[[agent_profiles]]",
	'id = "cursor"',
	'display_name = "Cursor"',
	'kind = "cursor"',
	'secrets = { CURSOR_API_KEY = "cursor-api-key" }',
	"",
	'[extensions."o/r"]',
	'version = "v1"',
	'secrets = { token = "docker-hub-token" }',
	"",
].join("\n");

describe("secrets migrate", () => {
	it("moves each item of the store to devhub://local/, writing the new one before deleting the old", async () => {
		const keys = store("Keychain", {
			"anthropic-api-key": KEY,
			"anthropic-api-key.work": "sk-ant-api03-TEST-never-shown",
		});
		const report = await migrateSecrets(keys, file(undefined));
		expect(report.moved).toEqual([
			"devhub.anthropic-api-key → devhub://local/anthropic-api-key",
			"devhub.anthropic-api-key.work → devhub://local/anthropic-api-key.work",
		]);
		expect([...keys.current]).toEqual([
			["devhub://local/anthropic-api-key", KEY],
			[
				"devhub://local/anthropic-api-key.work",
				"sk-ant-api03-TEST-never-shown",
			],
		]);
		expect(keys.legacyItems.size).toBe(0);
		expect(JSON.stringify(report)).not.toContain(KEY);
		expect(migrationWords(report)).not.toContain(KEY);
	});

	it("leaves an item whose new place holds another value, saying so", async () => {
		const keys = store("Keychain", { "github-token": "one-value" });
		keys.current.set("devhub://local/github-token", "another-value");
		const report = await migrateSecrets(keys, file(undefined));
		expect(report.moved).toEqual([]);
		expect(report.left[0]).toContain("すでに別の値があります");
		expect(keys.legacyItems.get("github-token")).toBe("one-value");
		expect(JSON.stringify(report)).not.toContain("one-value");
		expect(JSON.stringify(report)).not.toContain("another-value");
	});

	it("rewrites the settings to references, keeping the comments, into a file DevHub accepts", async () => {
		const settings = file(BEFORE);
		const report = await migrateSecrets(store("file", {}), settings);
		const after = settings.held.text!;
		expect(after).toContain("# The key for the API backend.");
		expect(after).not.toContain("api_key_secret");
		expect(after).not.toContain("api_key_env");
		const config = parseConfig(after);
		expect(config.claude.api_keys).toEqual([
			"devhub://local/anthropic-api-key",
			"devhub://local/anthropic-api-key.work",
		]);
		expect(config.claude.api_switch).toBe(true);
		expect(config.agentProfiles[0]?.secret_env).toEqual({
			CURSOR_API_KEY: "devhub://local/cursor-api-key",
		});
		expect(config.extensions["o/r"]?.secrets).toEqual({
			token: "devhub://local/docker-hub-token",
		});
		expect(report.rewritten).toHaveLength(5);
		// The key the environment held is the person's to store: said.
		expect(report.left.join("\n")).toContain("api_key_env (DEVHUB_KEY)");
	});

	it("changes nothing on a second run, and says so", async () => {
		const settings = file(BEFORE);
		const keys = store("file", { "cursor-api-key": KEY });
		await migrateSecrets(keys, settings);
		const once = settings.held.text;
		const again = await migrateSecrets(keys, settings);
		expect(settings.held.text).toBe(once);
		expect(again).toEqual({ moved: [], rewritten: [], left: [] });
		expect(migrationWords(again)).toMatch(/^移すものはありませんでした/u);
	});

	it("keeps a profile's secret_env it already has, adding the moved variables", async () => {
		const settings = file(
			[
				"version = 1",
				"[[agent_profiles]]",
				'id = "codex"',
				'display_name = "Codex"',
				'kind = "codex"',
				'secret_env = { GITHUB_TOKEN = "devhub://work/github-token" }',
				'secrets = { OPENAI_API_KEY = "openai-key" }',
				"",
			].join("\n"),
		);
		await migrateSecrets(store("file", {}), settings);
		expect(
			parseConfig(settings.held.text!).agentProfiles[0]?.secret_env,
		).toEqual({
			GITHUB_TOKEN: "devhub://work/github-token",
			OPENAI_API_KEY: "devhub://local/openai-key",
		});
	});

	it("does not touch a file it cannot read as TOML, and says what to do", async () => {
		const settings = file("version = 1\n[claude\n");
		const report = await migrateSecrets(store("file", {}), settings);
		expect(settings.held.text).toBe("version = 1\n[claude\n");
		expect(report.left[0]).toContain("TOML として読めない");
	});
});
