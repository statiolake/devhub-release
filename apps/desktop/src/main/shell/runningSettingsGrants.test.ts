/**
 * The grants a holder starts with, through the settings DevHub runs on
 * (`docs/decisions/layout.md`, record 2, "A default that cannot be read
 * gives nothing"): a key that is in the file and cannot be read gives
 * nothing, at launch and across the question an edit made outside DevHub
 * waits on (`docs/decisions/settings-reload.md`). DevHub's default is for a
 * file without the key. A file that does not read at all at launch gives
 * nothing in any of them ("A permission that cannot be read is at its
 * strictest").
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_SCHEMA_VERSION } from "../../model/configTables/index.js";
import { ConfigStore } from "../../model/configStore.js";
import type { Config } from "../../model/config.js";
import type { ConfigDiagnostic } from "../../model/configError.js";
import type { PendingChange } from "../../model/pendingChange.js";
import { DEFAULT_PROFILE, profileLocations } from "../../model/profile.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { RunningSettings } from "./runningSettings.js";

const VERSION = `version = ${String(CONFIG_SCHEMA_VERSION)}\n`;
/** The level `[terminal] agent_access` was before: a string, not read now. */
const UNREADABLE = `${VERSION}[terminal]\nagent_access = "off"\n`;
const NONE = `${VERSION}[terminal]\nagent_access = []\n`;
const ALL = `${VERSION}[terminal]\nagent_access = ["read", "type", "run"]\n`;
/** Not TOML at all: what it asks for cannot be known. */
const NOT_TOML = `${VERSION}[terminal\nagent_access = ["read", "type", "run"]\n`;

let directory: string;
let file: string;

beforeEach(() => {
	directory = makeScratchDir("running-settings-grants");
	file = join(directory, "settings.toml");
});

afterEach(() => {
	removeScratchDir(directory);
});

function write(text: string): void {
	writeFileSync(file, text, "utf8");
}

async function opened(): Promise<RunningSettings> {
	return RunningSettings.load(
		new ConfigStore({ file }),
		profileLocations(DEFAULT_PROFILE, directory),
	);
}

function heard(settings: RunningSettings): {
	readonly accepted: Config[];
	readonly leftOut: (readonly ConfigDiagnostic[])[];
	readonly pending: (PendingChange | undefined)[];
} {
	const accepted: Config[] = [];
	const leftOut: (readonly ConfigDiagnostic[])[] = [];
	const pending: (PendingChange | undefined)[] = [];
	settings.subscribe({
		accepted: (config) => accepted.push(config),
		leftOut: (entries) => leftOut.push(entries),
		pending: (change) => pending.push(change),
	});
	return { accepted, leftOut, pending };
}

describe("a key of default grants the file has and DevHub cannot read", () => {
	it("gives nothing at launch, and the notice says so and how to write it", async () => {
		write(UNREADABLE);
		const settings = await opened();
		expect(settings.config.terminal.agent_access).toEqual([]);
		expect(settings.launchRefusal).toBeUndefined();
		expect(settings.leftOut().map((one) => one.path)).toEqual([
			["terminal", "agent_access"],
		]);
		const { hint } = settings.leftOut()[0]!;
		expect(hint).toContain('"off" は `[]`');
		expect(hint).toContain("既定として何も許可しません");
	});

	it("gives the default only when the file does not have the key", async () => {
		write(VERSION);
		const settings = await opened();
		expect(settings.config.terminal.agent_access).toEqual(["read", "type"]);
		expect(settings.launchRefusal).toBeUndefined();
		expect(settings.leftOut()).toEqual([]);
	});

	it("is asked about when an edit outside DevHub makes it so, as the grants going, and gives nothing once accepted", async () => {
		write(ALL);
		const settings = await opened();
		const { accepted, leftOut, pending } = heard(settings);
		write(UNREADABLE);
		await settings.check();
		// Not applied yet, as no edit made outside DevHub is.
		expect(settings.config.terminal.agent_access).toEqual([
			"read",
			"type",
			"run",
		]);
		expect(accepted).toEqual([]);
		expect(pending).toHaveLength(1);
		expect(pending[0]?.lines).toEqual([
			'terminal.agent_access: [ "read", "type", "run" ] → []',
		]);
		expect(await settings.acceptPending(pending[0]?.revision ?? "")).toBe(true);
		expect(settings.config.terminal.agent_access).toEqual([]);
		expect(leftOut).toHaveLength(1);
		expect(leftOut[0]?.[0]?.hint).toContain("既定として何も許可しません");
	});

	it("is asked about from the default too: a file that had no key never keeps the default by adding one that cannot be read", async () => {
		write(VERSION);
		const settings = await opened();
		const { pending } = heard(settings);
		write(UNREADABLE);
		await settings.check();
		expect(settings.config.terminal.agent_access).toEqual(["read", "type"]);
		expect(pending[0]?.lines).toEqual([
			'terminal.agent_access: [ "read", "type" ] → []',
		]);
		expect(await settings.acceptPending(pending[0]?.revision ?? "")).toBe(true);
		expect(settings.config.terminal.agent_access).toEqual([]);
	});

	it("is taken unasked when the settings stay none, and still said", async () => {
		write(NONE);
		const settings = await opened();
		const { accepted, leftOut, pending } = heard(settings);
		write(UNREADABLE);
		await settings.check();
		expect(pending).toEqual([]);
		expect(accepted).toHaveLength(1);
		expect(settings.config.terminal.agent_access).toEqual([]);
		expect(leftOut).toHaveLength(1);
		expect(leftOut[0]?.map((one) => one.path)).toEqual([
			["terminal", "agent_access"],
		]);
	});

	it("asks before the default comes back: the key removed is a change like any other", async () => {
		write(UNREADABLE);
		const settings = await opened();
		const { pending } = heard(settings);
		write(VERSION);
		await settings.check();
		expect(settings.config.terminal.agent_access).toEqual([]);
		expect(pending[0]?.lines).toEqual([
			'terminal.agent_access: [] → [ "read", "type" ]',
		]);
	});

	it("is not written over by a save of something else, which leaves the file what the person wrote and the grants closed", async () => {
		write(UNREADABLE);
		const settings = await opened();
		await settings.change((config) => config);
		expect(readFileSync(file, "utf8")).toBe(UNREADABLE);
		expect(settings.config.terminal.agent_access).toEqual([]);
		expect(settings.leftOut().map((one) => one.path)).toEqual([
			["terminal", "agent_access"],
		]);
	});

	it("is the same rule for the browser's and the programs' grants", async () => {
		write(
			`${VERSION}[browser]\nagent_access = ["private"]\n[secrets]\nagent_access = ["secrets_for_programs"]\n`,
		);
		const settings = await opened();
		const { pending } = heard(settings);
		write(
			`${VERSION}[browser]\nagent_access = ["private", "everything"]\n[secrets]\nagent_access = "secrets_for_programs"\n`,
		);
		await settings.check();
		expect(pending[0]?.lines).toEqual([
			'browser.agent_access: [ "private" ] → []',
			'secrets.agent_access: [ "secrets_for_programs" ] → []',
		]);
		expect(await settings.acceptPending(pending[0]?.revision ?? "")).toBe(true);
		expect(settings.config.browser.agent_access).toEqual([]);
		expect(settings.config.secrets.agent_access).toEqual([]);
	});
});

describe("a settings file that cannot be read at all at launch", () => {
	it("gives no grants in any key of default grants, and the notice says so and what ends it", async () => {
		write(NOT_TOML);
		const settings = await opened();
		const { config } = settings;
		expect(config.terminal.agent_access).toEqual([]);
		expect(config.browser.agent_access).toEqual([]);
		expect(config.secrets.agent_access).toEqual([]);
		expect(config.ssh.agent_access).toEqual([]);
		expect(config.agents.agent_access).toEqual([]);
		const detail = settings.launchRefusal?.detail ?? "";
		expect(detail).toContain("ファイルを読み込めませんでした");
		expect(detail).toContain("デフォルトではなく、いちばん厳しい値にします");
		for (const table of ["terminal", "browser", "secrets", "ssh"])
			expect(detail).toContain(`${table}.agent_access = []`);
		expect(detail).toContain(
			"ファイルを直して保存すると、すぐにそのファイルの設定で動作します。",
		);
		// Not written: the file stays as the person wrote it.
		expect(readFileSync(file, "utf8")).toBe(NOT_TOML);
	});

	it("is over with the first file that reads, taken as a file is at launch: its grants, or the default of a file without the key", async () => {
		write(NOT_TOML);
		const settings = await opened();
		const { accepted, pending } = heard(settings);
		write(ALL);
		await settings.check();
		expect(pending).toEqual([]);
		expect(accepted).toHaveLength(1);
		expect(settings.config.terminal.agent_access).toEqual([
			"read",
			"type",
			"run",
		]);
	});

	it("gives the default again once the file reads and has no key", async () => {
		write(NOT_TOML);
		const settings = await opened();
		write(VERSION);
		await settings.check();
		expect(settings.config.terminal.agent_access).toEqual(["read", "type"]);
	});

	it("is not what a file that stops reading later gives: the grants last accepted stay", async () => {
		write(ALL);
		const settings = await opened();
		write(NOT_TOML);
		await settings.check();
		expect(settings.config.terminal.agent_access).toEqual([
			"read",
			"type",
			"run",
		]);
		expect(settings.refusal).toContain(
			"DevHub は最後に受け付けた設定で動作し続けています。",
		);
	});
});
