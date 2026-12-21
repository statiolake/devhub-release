/**
 * The settings DevHub runs on, from a file that may be wrong.
 *
 * A file DevHub cannot use is one notice — naming the file, the key and the
 * reason, and what DevHub runs on instead — and nothing else: `config` is
 * always a `Config`, the defaults until a file has been accepted and the last
 * accepted settings after.
 */

import {
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppErrorWire } from "../../ipc/appShell.js";
import {
	CONFIG_SCHEMA_VERSION,
	ConfigError,
	ConfigStore,
	defaultConfig,
	type Config,
} from "../../model/config.js";
import { ORCHESTRATOR_LAUNCH_ID } from "../../model/domain.js";
import { DEFAULT_PROFILE, profileLocations } from "../../model/profile.js";
import { makeScratchDir, removeScratchDir } from "../../model/testScratch.js";
import { failureText, NamedFailure } from "../../model/wire.js";
import { RunningSettings, settingsPaths } from "./runningSettings.js";

const VERSION = `version = ${String(CONFIG_SCHEMA_VERSION)}`;
const GOOD = `${VERSION}\n[appearance]\nterminal_font_size = 15\n`;
/** One entry DevHub does not take (`mode`), beside one it does. */
const PARTLY = `${VERSION}\n[appearance]\nterminal_font_size = 14\nmode = "dusk"\n`;
/** Not TOML at all. */
const BROKEN = `${VERSION}\n[appearance\nterminal_font_size = 14\n`;
const RULES =
	"DevHub はこれらだけを使わず、ファイルのほかの設定で動作しています。ファイルは書き換えません。規則は設定ウィンドウで確かめられます。";

function escaped(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

let directory: string;
let file: string;

beforeEach(() => {
	directory = makeScratchDir("running-settings");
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

/** What a subscriber is told, in order. */
function heard(settings: RunningSettings): {
	readonly accepted: { config: Config; from: string }[];
	readonly refused: AppErrorWire[];
} {
	const accepted: { config: Config; from: string }[] = [];
	const refused: AppErrorWire[] = [];
	settings.subscribe({
		accepted: (config, from) => accepted.push({ config, from }),
		refused: (notice) => refused.push(notice),
	});
	return { accepted, refused };
}

describe("a settings file with an entry DevHub cannot use", () => {
	it("is every other entry, and one notice naming the key and why", async () => {
		write(PARTLY);
		const settings = await opened();
		expect(settings.config.appearance.terminalFontSize).toBe(14);
		expect(settings.config.appearance.mode).toBe(
			defaultConfig().appearance.mode,
		);
		const notice = settings.launchRefusal;
		expect(notice?.code).toBe("settings_refused");
		expect(notice?.summary).toBe(
			"DevHub の設定ファイルに使えない項目があります。",
		);
		expect(notice?.detail).toBe(
			`${file}: appearance.mode を読み取れませんでした（DevHub が受け付けない値です）。${RULES}`,
		);
		// The refusal's code is the program's word: never in the sentence.
		expect(notice?.detail).not.toContain("invalid_appearance");
		expect(notice?.actions).toEqual(["open_settings"]);
		expect(settings.refusal).toBe(notice?.detail);
		expect(settings.leftOut().map((one) => one.path)).toEqual([
			"appearance.mode",
		]);
	});

	it("leaves a profile with a wrong key out whole, and the rest of the profiles in", async () => {
		write(
			[
				VERSION,
				"[[agent_profiles]]",
				'id = "first"',
				'display_name = "First"',
				'kind = "codex"',
				"colour = 3",
				"[[agent_profiles]]",
				'id = "second"',
				'display_name = "Second"',
				'kind = "codex"',
				"[[agent_profiles]]",
				'id = "third"',
				'display_name = "Third"',
				'kind = "codex"',
				"args = [1]",
				"",
			].join("\n"),
		);
		const settings = await opened();
		expect(settings.config.agentProfiles.map((one) => one.id)).toEqual([
			"second",
		]);
		// Numbered as the file numbers them, though the first went before.
		expect(
			settings
				.leftOut()
				.map(({ code, path, entry }) => ({ code, path, entry })),
		).toEqual([
			{
				code: "unknown_key",
				path: "agent_profiles[0].colour",
				entry: "agent_profiles[0]",
			},
			{
				code: "invalid_type",
				path: "agent_profiles[2].args",
				entry: "agent_profiles[2]",
			},
		]);
		expect(settings.launchRefusal?.detail).toContain(
			"agent_profiles[0].colour を読み取れませんでした（DevHub が知らないキーです）。agent_profiles[0] ごと使いません。",
		);
	});

	it("says retired keys in Japanese, a sentence per fact, each key once, and takes the rest", async () => {
		write(
			`${VERSION}\n[extensions."me/a"]\nversion = "v1"\npage = "side"\n[extensions."me/b"]\nversion = "v1"\npage = "on_demand"\n`,
		);
		const settings = await opened();
		expect(settings.launchRefusal?.detail).toBe(
			`${file}: extensions."me/a".page、extensions."me/b".page は使われなくなりました。拡張機能のページは、残したり隠したりするタブではなく、ペーンになりました。\`show_page:<owner/repo>\` でフォーカス中のペーンの右に開き、そのペーンと一緒に閉じます。これらのキーは削除してください。${RULES}`,
		);
		expect(Object.keys(settings.config.extensions)).toEqual(["me/a", "me/b"]);
	});

	it("is said once while it stands, and is over once the file is fixed", async () => {
		write(PARTLY);
		const settings = await opened();
		const { accepted, refused } = heard(settings);
		await settings.check();
		await settings.check();
		// The launch already said it.
		expect(refused).toEqual([]);

		write(GOOD);
		await settings.check();
		expect(accepted.map(({ from }) => from)).toEqual(["file"]);
		expect(settings.config.appearance.terminalFontSize).toBe(15);
		expect(settings.refusal).toBeUndefined();
		expect(settings.leftOut()).toEqual([]);
	});

	it("is said once when an edit leaves an entry out, after the rest is accepted", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, refused } = heard(settings);
		write(PARTLY);
		await settings.check();
		await settings.check();
		expect(accepted).toHaveLength(1);
		expect(accepted[0]?.config.appearance.terminalFontSize).toBe(14);
		expect(refused).toHaveLength(1);
		expect(refused[0]?.detail).toContain(
			"appearance.mode を読み取れませんでした",
		);
		// Another edit that leaves the same entry out: not said again.
		write(PARTLY.replace("14", "16"));
		await settings.check();
		expect(accepted).toHaveLength(2);
		expect(refused).toHaveLength(1);
		expect(settings.config.appearance.terminalFontSize).toBe(16);
	});

	it("is never written over: a save is refused, naming the entry, and the file stays as written", async () => {
		write(PARTLY);
		const settings = await opened();
		const loaded = settings.editing();
		await expect(
			settings.save(loaded.revision, {
				...loaded.config,
				appearance: { ...loaded.config.appearance, terminalFontSize: 18 },
			}),
		).rejects.toThrow(ConfigError);
		expect(() => settings.checkWritable()).toThrow(ConfigError);
		expect(readFileSync(file, "utf8")).toBe(PARTLY);
	});
});

describe("a settings file DevHub cannot read at launch", () => {
	it("is the defaults and one notice naming the file, the line and what DevHub runs on", async () => {
		write(BROKEN);
		const settings = await opened();
		expect(settings.config).toEqual(defaultConfig());
		const notice = settings.launchRefusal;
		expect(notice?.code).toBe("settings_refused");
		expect(notice?.summary).toBe(
			"DevHub の設定ファイルを使用できませんでした。",
		);
		expect(notice?.detail).toMatch(
			new RegExp(
				`^${escaped(file)}: ファイルを読み取れませんでした（\\d+ 行目、\\d+ 列目）。ファイルが直るまで、DevHub はデフォルトで動作します。$`,
			),
		);
		expect(notice?.actions).toEqual(["open_settings"]);
		// Not written: the file stays as the person wrote it.
		expect(readFileSync(file, "utf8")).toBe(BROKEN);
	});

	it("is said once while it stays broken, and is over once the file is fixed", async () => {
		write(BROKEN);
		const settings = await opened();
		const { accepted, refused } = heard(settings);
		await settings.check();
		await settings.check();
		// The launch already said it.
		expect(refused).toEqual([]);

		write(GOOD);
		await settings.check();
		expect(accepted.map(({ from }) => from)).toEqual(["file"]);
		expect(settings.config.appearance.terminalFontSize).toBe(15);
		expect(settings.launchRefusal).toBeDefined();
	});

	it("is the refusal that stands, while it stands: what the language servers' views say beside them", async () => {
		write(BROKEN);
		const settings = await opened();
		expect(settings.refusal).toBe(settings.launchRefusal?.detail);
		expect(settings.refusal).toContain("ファイルを読み取れませんでした");
		write(GOOD);
		await settings.check();
		expect(settings.refusal).toBeUndefined();
		write(BROKEN);
		await settings.check();
		expect(settings.refusal).toMatch(
			/ファイルを読み取れませんでした.*DevHub は最後に受け付けた設定で動作し続けています。$/,
		);
	});

	it("leaves the Settings window the store's diagnostic rather than a second read", async () => {
		write(BROKEN);
		const settings = await opened();
		expect(() => settings.editing()).toThrow(ConfigError);
		expect(settings.diagnostic()?.code).toBe("parse");
		expect(settings.diagnostic()?.location?.line).toBeGreaterThan(0);
	});

	it("does not write the defaults through a link whose target is not there", async () => {
		const target = join(directory, "dotfiles", "settings.toml");
		symlinkSync(target, file);
		const settings = await opened();
		expect(settings.config).toEqual(defaultConfig());
		expect(settings.launchRefusal?.detail).toContain(
			"リンク先のファイルがないため読み取れませんでした",
		);
		expect(lstatSync(file).isSymbolicLink()).toBe(true);
	});

	it("names the file when the load failed for a reason the store did not name", async () => {
		// A directory where the file should be: not a ConfigError of the
		// store's own making.
		const settings = await RunningSettings.load(
			new ConfigStore({ file: directory }),
			profileLocations(DEFAULT_PROFILE, directory),
		);
		expect(settings.config).toEqual(defaultConfig());
		expect(settings.launchRefusal?.detail).toBe(
			`${directory}: ファイルを読み取れませんでした。ファイルが直るまで、DevHub はデフォルトで動作します。`,
		);
	});
});

describe("a settings file edited into one DevHub cannot read", () => {
	it("keeps the last accepted settings and is said once, as the last accepted settings", async () => {
		write(GOOD);
		const settings = await opened();
		expect(settings.launchRefusal).toBeUndefined();
		const { accepted, refused } = heard(settings);

		write(BROKEN);
		await settings.check();
		await settings.check();
		expect(accepted).toEqual([]);
		expect(refused).toHaveLength(1);
		expect(refused[0]?.detail).toMatch(
			/ファイルを読み取れませんでした.*DevHub は最後に受け付けた設定で動作し続けています。$/,
		);
		expect(settings.config.appearance.terminalFontSize).toBe(15);

		// Fixed, then broken the same way again: said again.
		write(GOOD.replace("15", "16"));
		await settings.check();
		write(BROKEN);
		await settings.check();
		expect(refused).toHaveLength(2);
		expect(settings.config.appearance.terminalFontSize).toBe(16);
	});

	it("is over once the file is put back as it was last accepted, and said again when it breaks again", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, refused } = heard(settings);
		write(BROKEN);
		await settings.check();
		expect(refused).toHaveLength(1);
		// The same bytes DevHub last accepted: nothing to apply, but the
		// refusal no longer holds.
		write(GOOD);
		await settings.check();
		expect(accepted.map(({ from }) => from)).toEqual(["file"]);
		expect(settings.diagnostic()).toBeUndefined();
		await settings.check();
		expect(accepted).toHaveLength(1);
		write(BROKEN);
		await settings.check();
		expect(refused).toHaveLength(2);
	});

	it("keeps the file and the key when it ends as text, as the devhub command prints it", async () => {
		write(BROKEN);
		const notice = (await opened()).launchRefusal!;
		expect(failureText(new NamedFailure(notice))).toBe(
			`DevHub の設定ファイルを使用できませんでした。${notice.detail ?? ""}`,
		);
	});
});

describe("settings the Settings window writes", () => {
	it("are what DevHub runs on from then on, and every subscriber is told", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted } = heard(settings);
		const loaded = settings.editing();
		await settings.save(loaded.revision, {
			...loaded.config,
			appearance: { ...loaded.config.appearance, terminalFontSize: 18 },
		});
		expect(accepted.map(({ from }) => from)).toEqual(["settings"]);
		expect(settings.config.appearance.terminalFontSize).toBe(18);
		// The watcher's next read is the file it just wrote: nothing new.
		await settings.check();
		expect(accepted).toHaveLength(1);
	});

	it("tells every subscriber even when one of them throws", async () => {
		write(GOOD);
		const settings = await opened();
		settings.subscribe({
			accepted: () => {
				throw new Error("a subscriber's own bug");
			},
		});
		const { accepted } = heard(settings);
		write(GOOD.replace("15", "17"));
		await expect(settings.check()).rejects.toThrow("a subscriber's own bug");
		expect(accepted).toHaveLength(1);
		expect(settings.config.appearance.terminalFontSize).toBe(17);
	});
});

describe("a profile the file gives the orchestrator's own id", () => {
	it("is set aside, and the rest of the file is what DevHub runs on", async () => {
		write(
			[
				VERSION,
				"[appearance]",
				"terminal_font_size = 15",
				"[[agent_profiles]]",
				`id = "${ORCHESTRATOR_LAUNCH_ID}"`,
				'display_name = "Mine"',
				'kind = "codex"',
				"[[agent_profiles]]",
				'id = "other"',
				'display_name = "Other"',
				'kind = "codex"',
				"",
			].join("\n"),
		);
		const settings = await opened();
		expect(settings.launchRefusal).toBeUndefined();
		expect(settings.config.appearance.terminalFontSize).toBe(15);
		expect(settings.config.agentProfiles.map((one) => one.id)).toEqual([
			"other",
		]);
		expect(settings.setAside?.profile.display_name).toBe("Mine");
		expect(settings.setAside?.purposes).toEqual([]);
		expect(settings.setAside?.account).toBe(false);
		// The Settings window edits the file, which keeps it.
		expect(
			settings.editing().config.agentProfiles.map((one) => one.id),
		).toEqual([ORCHESTRATOR_LAUNCH_ID, "other"]);
		// Renamed, it is a profile like any other, and nothing is set aside.
		const loaded = settings.editing();
		await settings.save(loaded.revision, {
			...loaded.config,
			agentProfiles: loaded.config.agentProfiles.map((one) =>
				one.id === ORCHESTRATOR_LAUNCH_ID ? { ...one, id: "mine" } : one,
			),
		});
		expect(settings.setAside).toBeUndefined();
		expect(settings.config.agentProfiles.map((one) => one.id).sort()).toEqual([
			"mine",
			"other",
		]);
	});
});

describe("an edit made outside the app", () => {
	/** Until `accepted` has `count` entries, or fail after a while. */
	async function until(
		accepted: readonly unknown[],
		count: number,
	): Promise<void> {
		for (let waited = 0; accepted.length < count; waited += 20) {
			if (waited > 5_000)
				throw new Error(`heard ${String(accepted.length)} of ${String(count)}`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}

	it("is heard from the folder, saved in place or renamed over the file", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted } = heard(settings);
		const stop = settings.watch();
		try {
			write(GOOD.replace("15", "16"));
			await until(accepted, 1);
			expect(settings.config.appearance.terminalFontSize).toBe(16);
			// An editor's save: a new file renamed over the old one.
			writeFileSync(`${file}.tmp`, GOOD.replace("15", "17"), "utf8");
			renameSync(`${file}.tmp`, file);
			await until(accepted, 2);
			expect(settings.config.appearance.terminalFontSize).toBe(17);
			expect(accepted.map(({ from }) => from)).toEqual(["file", "file"]);
		} finally {
			stop();
		}
	});

	it("is heard at a link's target, in a folder of its own", async () => {
		const dotfiles = join(directory, "dotfiles");
		mkdirSync(dotfiles);
		const target = join(dotfiles, "devhub.toml");
		writeFileSync(target, GOOD, "utf8");
		symlinkSync(target, file);
		expect(settingsPaths(file)).toEqual([file, realpathSync(target)]);
		const settings = await opened();
		const { accepted } = heard(settings);
		const stop = settings.watch();
		try {
			writeFileSync(`${target}.tmp`, GOOD.replace("15", "19"), "utf8");
			renameSync(`${target}.tmp`, target);
			await until(accepted, 1);
			expect(settings.config.appearance.terminalFontSize).toBe(19);
		} finally {
			stop();
		}
	});

	it("is a file not there yet, watched at its folder", () => {
		expect(settingsPaths(join(directory, "none.toml"))).toEqual([
			join(directory, "none.toml"),
		]);
	});
});

describe("a settings file left at a retired name", () => {
	it("is not read, and is said once at start, naming the file", async () => {
		write(GOOD);
		writeFileSync(
			join(directory, "config.toml"),
			`${VERSION}\n[appearance]\nterminal_font_size = 9\n`,
		);
		writeFileSync(join(directory, "settings.local.toml"), "[appearance]\n");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const settings = await opened();
			// Not read: the file's own value is what DevHub runs on.
			expect(settings.config.appearance.terminalFontSize).toBe(15);
			const said = warn.mock.calls.map((one) => String(one[0]));
			expect(said).toEqual([
				expect.stringContaining(`${join(directory, "config.toml")}: not read:`),
				expect.stringContaining(
					`${join(directory, "settings.local.toml")}: not read:`,
				),
			]);
		} finally {
			warn.mockRestore();
		}
	});

	it("says nothing when there is none", async () => {
		write(GOOD);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			await opened();
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});
});
