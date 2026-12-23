/**
 * `devhub --tell secrets migrate`: the store's and the settings file's
 * forms of before references moved to them, comments kept, and a second
 * run that changes nothing.
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig, parseConfigText } from "../../model/config.js";
import { readConfig } from "../../model/configReading.js";
import {
	devhubRef,
	parseDevhubRef,
	type DevhubRef,
} from "../../model/secretRef.js";
import { migrateSecrets, migrationWords } from "./migrate.js";
import { FileSecretStore } from "./secretStore.js";
import { Refusal } from "../../model/refusal.js";
import { VERSION, MINIMAL } from "../../model/config.testKit.js";

const KEY = "sk-ant-api03-not-a-real-key";

function secretRefOf(uri: string): DevhubRef {
	const parsed = parseDevhubRef(uri);
	if ("problem" in parsed) throw new Error(parsed.problem);
	return parsed;
}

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
		delete: (ref: DevhubRef) => Promise.resolve(current.delete(ref.uri)),
		list: () => Promise.resolve([...current.keys()].map(secretRefOf)),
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

/** The item the extension's slot of `BEFORE` names. */
const SLOT = { "docker-hub-token": "a-token" };

const BEFORE = [
	VERSION,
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

	it("moves the file store's item named as its new folder with its value in a place at every moment, and goes on where a run was cut off", async () => {
		const where = mkdtempSync(join(tmpdir(), "devhub-migrate-"));
		try {
			writeFileSync(join(where, "local"), KEY, { mode: 0o600 });
			writeFileSync(join(where, "github-token"), "one-value", { mode: 0o600 });
			chmodSync(where, 0o700);
			const keys = new FileSecretStore(where);
			const ref = devhubRef("local", "local");
			const set = keys.set.bind(keys);
			// Cut off after the old file went: the value is where a run finds it.
			keys.set = (at, value) =>
				at.uri === ref.uri
					? Promise.reject(new Refusal("no space left"))
					: set(at, value);
			const cut = await migrateSecrets(keys, file(undefined));
			expect(cut.moved).not.toContain("devhub.local → devhub://local/local");
			expect(cut.left[0]).toContain("devhub://local.moving/local");
			expect(await keys.get(devhubRef("local.moving", "local"))).toBe(KEY);
			expect(JSON.stringify(cut)).not.toContain(KEY);

			keys.set = set;
			const report = await migrateSecrets(keys, file(undefined));
			expect(report.left).toEqual([]);
			expect(report.moved).toContain("devhub.local → devhub://local/local");
			expect(await keys.get(ref)).toBe(KEY);
			expect(await keys.get(devhubRef("local", "github-token"))).toBe(
				"one-value",
			);
			expect(await keys.has(devhubRef("local.moving", "local"))).toBe(false);
			// And again: nothing to move, nothing said.
			const again = await migrateSecrets(keys, file(undefined));
			expect([again.moved, again.left]).toEqual([[], []]);
		} finally {
			rmSync(where, { recursive: true, force: true });
		}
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

	it("leaves an item whose new place is there and cannot be read, saying why, and writes nothing there", async () => {
		const keys = store("file", { "github-token": "one-value" });
		const report = await migrateSecrets(
			{
				...keys,
				get: () => Promise.reject(new Refusal("ほかの人も読み書きできます")),
			},
			file(undefined),
		);
		expect(report.moved).toEqual([]);
		expect(report.left[0]).toContain("ほかの人も読み書きできます");
		expect(keys.legacyItems.get("github-token")).toBe("one-value");
		expect(keys.current.size).toBe(0);
	});

	it("rewrites the settings to references, keeping the comments, into a file DevHub accepts", async () => {
		const settings = file(BEFORE);
		const report = await migrateSecrets(store("file", SLOT), settings);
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
		expect(config.agent_profiles[0]?.secret_env).toEqual({
			CURSOR_API_KEY: "devhub://local/cursor-api-key",
		});
		expect(config.extensions["o/r"]?.secrets).toEqual({
			token: "devhub://local/docker-hub-token",
		});
		expect(report.rewritten).toHaveLength(5);
		// The key the environment held is the person's to store: said.
		expect(report.left.join("\n")).toContain("api_key_env（DEVHUB_KEY）");
	});

	it("leaves every entry DevHub does not use as it is written, and is stopped by none", async () => {
		const mine = [
			"nonsense = 1 # ?",
			"",
			"[appearance]",
			'sidebar_density = "compact" # was nicer',
			'mode = "dusk"',
			"",
		].join("\n");
		const alone = file(BEFORE);
		await migrateSecrets(store("Keychain", SLOT), alone);
		const settings = file(BEFORE.replace(MINIMAL, `${MINIMAL}${mine}`));
		const report = await migrateSecrets(store("Keychain", SLOT), settings);
		expect(report.rewritten.length).toBeGreaterThan(0);
		expect(settings.held.text).toBe(
			alone.held.text!.replace(MINIMAL, `${MINIMAL}${mine}`),
		);
		expect(
			readConfig(parseConfigText(settings.held.text!)).problems.map(
				(one) => one.path,
			),
		).toEqual([
			["appearance", "sidebar_density"],
			["nonsense"],
			["appearance", "mode"],
		]);
	});

	it("changes nothing on a second run, and says so", async () => {
		const settings = file(BEFORE);
		const keys = store("file", { ...SLOT, "cursor-api-key": KEY });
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
				VERSION,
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
			parseConfig(settings.held.text!).agent_profiles[0]?.secret_env,
		).toEqual({
			GITHUB_TOKEN: "devhub://work/github-token",
			OPENAI_API_KEY: "devhub://local/openai-key",
		});
	});

	it("writes over no secret_env, and leaves what is no name, each said", async () => {
		const settings = file(
			[
				VERSION,
				"[[agent_profiles]]",
				'id = "codex"',
				'display_name = "Codex"',
				'kind = "codex"',
				'secret_env = { OPENAI_API_KEY = "devhub://work/openai-key" }',
				'secrets = { OPENAI_API_KEY = "old-key", GITHUB_TOKEN = "gh", PORT = 5 }',
				"",
			].join("\n"),
		);
		const report = await migrateSecrets(store("file", {}), settings);
		const text = settings.held.text!;
		expect(text).toContain('OPENAI_API_KEY = "devhub://work/openai-key"');
		expect(text).toContain('GITHUB_TOKEN = "devhub://local/gh"');
		expect(text).toContain(
			'secrets = { OPENAI_API_KEY = "old-key", PORT = 5 }',
		);
		expect(report.rewritten).toHaveLength(1);
		expect(report.left).toHaveLength(2);
		expect(report.left.join("\n")).toContain(
			'secret_env.OPENAI_API_KEY にはすでに "devhub://work/openai-key" があります',
		);
		expect(report.left.join("\n")).toContain("secrets.PORT は移しませんでした");
	});

	it("moves a name of the store wherever a reference is taken, and leaves anything else, not saying what it is", async () => {
		const settings = file(
			[
				VERSION,
				"[secrets]",
				'for_agents = ["github-token", "sk-canary"]',
				"[orchestrator]",
				'secret_env = { GH_TOKEN = "github-token" }',
				"",
			].join("\n"),
		);
		const report = await migrateSecrets(
			store("file", { "github-token": "a-token" }),
			settings,
		);
		expect(settings.held.text).toContain(
			'for_agents = ["devhub://local/github-token", "sk-canary"]',
		);
		expect(settings.held.text).toContain(
			'secret_env = { GH_TOKEN = "devhub://local/github-token" }',
		);
		expect(report.left).toHaveLength(1);
		expect(report.left[0]).toContain(
			"secrets.for_agents[1] は移しませんでした",
		);
		expect(migrationWords(report)).not.toContain("canary");
	});

	it("does not touch a file it cannot read as TOML, and says what to do", async () => {
		const settings = file(`${MINIMAL}[claude\n`);
		const report = await migrateSecrets(store("file", {}), settings);
		expect(settings.held.text).toBe(`${MINIMAL}[claude\n`);
		expect(report.left[0]).toContain("TOML として読めない");
	});
});
