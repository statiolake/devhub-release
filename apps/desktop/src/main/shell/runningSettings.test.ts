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
import { setTo } from "../../model/settingsChange.js";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppErrorWire } from "../../ipc/failure.js";
import { CONFIG_SCHEMA_VERSION } from "../../model/configTables/index.js";
import { ConfigError } from "../../model/configError.js";
import { ConfigStore } from "../../model/configStore.js";
import {
	closedConfig,
	closedConfigSaid,
} from "../../model/configPermissions.js";
import { defaultConfig, type Config } from "../../model/config.js";
import { ORCHESTRATOR_LAUNCH_ID } from "../../model/agentProfile.js";
import { DEFAULT_PROFILE, profileLocations } from "../../model/profile.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import type { PendingChange } from "../../model/pendingChange.js";
import { unknownKeyText } from "../../model/diagnosticReason.js";
import { failureText, NamedFailure } from "../../model/failure.js";
import { UNSHOWN_CHANGE } from "../../model/settingsDiff.js";
import {
	pendingLines,
	RunningSettings,
	settingsPaths,
} from "./runningSettings.js";
import { spelled } from "../../model/tomlPath.js";

const VERSION = `version = ${String(CONFIG_SCHEMA_VERSION)}`;
const GOOD = `${VERSION}\n[appearance]\nterminal_font_size = 15\n`;
/** `GOOD`, and an Agent let at the secrets since. */
const GRANTED = `${GOOD}[secrets]\nagent_access = ["secrets_for_programs"]\n`;
/** One entry DevHub does not take (`mode`), beside one it does. */
const PARTLY = `${VERSION}\n[appearance]\nterminal_font_size = 14\nmode = "dusk"\n`;
/** Not TOML at all. */
const BROKEN = `${VERSION}\n[appearance\nterminal_font_size = 14\n`;
/** What stands while an entry of the file is left out, whichever it is. */
const LEFT_OUT =
	'settings.toml の appearance.mode を使っていません。書けるのは "auto"、"light"、"dark" のいずれかです。ほかの設定は使っています。一覧は設定の「詳細」にあります。';

/** What `number_formats` takes, as its refusal says it. */
const FORMATS = '書けるのは "bin"、"hex"、"alpha" のカンマ区切りです。';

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
	readonly accepted: Config[];
	readonly refused: AppErrorWire[];
	/** The paths of the entries said to be left out, each time they are said. */
	readonly leftOut: (string | undefined)[][];
	readonly pending: (PendingChange | undefined)[];
} {
	const accepted: Config[] = [];
	const refused: AppErrorWire[] = [];
	const leftOut: string[][] = [];
	const pending: (PendingChange | undefined)[] = [];
	settings.subscribe({
		accepted: (config) => accepted.push(config),
		refused: (notice) => refused.push(notice),
		leftOut: (entries) =>
			leftOut.push(entries.map(({ path }) => spelled(path ?? []))),
		pending: (change) => pending.push(change),
	});
	return { accepted, refused, leftOut, pending };
}

/** The file read again and, as the person's answer to its diff, reloaded. */
async function reloaded(settings: RunningSettings): Promise<void> {
	await settings.check();
	const pending = settings.pending;
	if (pending === undefined) throw new Error("no change waits");
	expect(await settings.acceptPending(pending.revision)).toBe(true);
}

describe("a settings file with an entry DevHub cannot use", () => {
	it("is every other entry, and the entry with its key and why", async () => {
		write(PARTLY);
		const settings = await opened();
		expect(settings.config.appearance.terminal_font_size).toBe(14);
		expect(settings.config.appearance.mode).toBe(
			defaultConfig().appearance.mode,
		);
		// The file reads: nothing of it is refused.
		expect(settings.launchRefusal).toBeUndefined();
		expect(
			settings.leftOut().map(({ code, path }) => [code, spelled(path ?? [])]),
		).toEqual([["invalid_appearance", "appearance.mode"]]);
		// What stands names it and why, and where what is left out is listed.
		expect(settings.refusal).toBe(LEFT_OUT);
	});

	it("is a flag number_formats or which_wrap does not take, that row alone, with the ones it takes", async () => {
		write(
			`${VERSION}\n[editor]\ntab_width = 2\nwhich_wrap = "bs"\nnumber_formats = "bin,octal"\n[language.go.editor]\ntab_width = 8\nnumber_formats = "octal"\n`,
		);
		const settings = await opened();
		expect(settings.launchRefusal).toBeUndefined();
		expect(settings.config.editor.settings).toEqual({ "editor.tab_width": 2 });
		expect(settings.config.editor.languages).toEqual({
			go: { "editor.tab_width": 8 },
		});
		expect(
			settings
				.leftOut()
				.map(({ path, hint }) => [spelled(path ?? []), hint])
				.sort(),
		).toEqual([
			["editor.number_formats", FORMATS],
			["editor.which_wrap", expect.stringContaining('"b"、"s"')],
			["language.go.editor.number_formats", FORMATS],
		]);
	});

	it("is on the log by its code and key, once while it stands", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			write(PARTLY);
			const settings = await opened();
			await settings.change((config) => ({
				...config,
				appearance: { ...config.appearance, terminal_font_size: 18 },
			}));
			expect(log.mock.calls).toEqual([
				[
					`[devhub] settings left out: ${file}: invalid_appearance at appearance.mode`,
				],
			]);
		} finally {
			log.mockRestore();
		}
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
		expect(settings.config.agent_profiles.map((one) => one.id)).toEqual([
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
				path: ["agent_profiles", 0, "colour"],
				entry: ["agent_profiles", 0],
			},
			{
				code: "invalid_type",
				path: ["agent_profiles", 2, "args"],
				entry: ["agent_profiles", 2],
			},
		]);
		expect(unknownKeyText(settings.leftOut()[0]!)).toBe(
			"agent_profiles[0].colour は、このバージョンの DevHub にない項目です。これがあるあいだ agent_profiles[0] は使われません。綴り間違いでなければ、agent_profiles[0].colour を削除すると agent_profiles[0] を使えます。",
		);
	});

	it("says retired keys in Japanese, a sentence per fact, each key once, and takes the rest", async () => {
		write(
			`${VERSION}\n[extensions."me/a"]\nversion = "v1"\npage = "side"\n[extensions."me/b"]\nversion = "v1"\npage = "on_demand"\n`,
		);
		const settings = await opened();
		expect(settings.leftOut()).toHaveLength(1);
		expect(unknownKeyText(settings.leftOut()[0]!)).toBe(
			`extensions."me/a".page、extensions."me/b".page は使われなくなりました。拡張機能のページは、残したり隠したりするタブではなく、ペーンになりました。\`show_page:<owner/repo>\` でフォーカス中のペーンの右に開き、そのペーンと一緒に閉じます。これらのキーは削除してください。`,
		);
		expect(Object.keys(settings.config.extensions)).toEqual(["me/a", "me/b"]);
	});

	it("is said once while it stands, and is over once the file is fixed", async () => {
		write(PARTLY);
		const settings = await opened();
		const { accepted, refused, leftOut } = heard(settings);
		await settings.check();
		await settings.check();
		// The launch already said it.
		expect(leftOut).toEqual([]);
		expect(refused).toEqual([]);

		write(GOOD);
		await reloaded(settings);
		expect(accepted).toHaveLength(1);
		expect(settings.config.appearance.terminal_font_size).toBe(15);
		expect(settings.refusal).toBeUndefined();
		expect(settings.leftOut()).toEqual([]);
	});

	it("is said once when an edit leaves an entry out, after the rest is accepted", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, refused, leftOut } = heard(settings);
		write(PARTLY);
		await reloaded(settings);
		await settings.check();
		expect(accepted).toHaveLength(1);
		expect(accepted[0]?.appearance.terminal_font_size).toBe(14);
		expect(leftOut).toEqual([["appearance.mode"]]);
		// Another edit that leaves the same entry out: not said again.
		write(PARTLY.replace("14", "16"));
		await reloaded(settings);
		expect(accepted).toHaveLength(2);
		expect(leftOut).toHaveLength(1);
		expect(settings.config.appearance.terminal_font_size).toBe(16);
		// As many entries, but another one: said.
		write(PARTLY.replace("14", "17").replace("mode", "colour"));
		await reloaded(settings);
		expect(leftOut).toEqual([["appearance.mode"], ["appearance.colour"]]);
		expect(refused).toEqual([]);
	});

	it("stops no save, which leaves it in the file as written; it is not said again", async () => {
		write(PARTLY);
		const settings = await opened();
		const { accepted, refused, leftOut } = heard(settings);
		const loaded = settings.editing();
		expect(() => settings.checkWritable()).not.toThrow();
		await settings.change(() => ({
			...loaded.config,
			appearance: { ...loaded.config.appearance, terminal_font_size: 18 },
		}));
		expect(readFileSync(file, "utf8")).toBe(PARTLY.replace("14", "18"));
		expect(accepted).toHaveLength(1);
		expect(refused).toEqual([]);
		expect(leftOut).toEqual([]);
		expect(settings.refusal).toBe(LEFT_OUT);
	});

	it("is over once the person has it deleted", async () => {
		write(PARTLY);
		const settings = await opened();
		const { accepted } = heard(settings);
		await settings.take({
			kind: "deleteLeftOut",
			path: ["appearance", "mode"],
		});
		expect(readFileSync(file, "utf8")).toBe(
			PARTLY.replace('mode = "dusk"\n', ""),
		);
		expect(accepted).toHaveLength(1);
		expect(settings.leftOut()).toEqual([]);
		expect(settings.refusal).toBeUndefined();
	});
});

describe("a settings file DevHub cannot read at launch", () => {
	it("is the defaults with every permission at its strictest value, and one notice naming the file, the line, what DevHub runs on and what ends it", async () => {
		write(BROKEN);
		const settings = await opened();
		expect(settings.config).toEqual(closedConfig());
		// Not the defaults: the file may have asked for less than they give.
		expect(settings.config).not.toEqual(defaultConfig());
		expect(settings.config.terminal.agent_access).toEqual([]);
		expect(settings.config.terminal.remote_clipboard_read).toBe(false);
		expect(settings.config.agents.claude.mode).toBe("default");
		expect(settings.config.orchestrator.permissions).toEqual([]);
		const notice = settings.launchRefusal;
		expect(notice?.code).toBe("settings_refused");
		expect(notice?.summary).toBe(
			"DevHub の設定ファイルを使用できませんでした。",
		);
		expect(notice?.detail).toMatch(
			new RegExp(
				`^${escaped(file)}: \\d+ 行目、\\d+ 列目: TOML として正しくないため、設定ファイルを読み込めませんでした。${escaped(closedConfigSaid())}$`,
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
		expect(accepted).toHaveLength(1);
		expect(settings.config.appearance.terminal_font_size).toBe(15);
		expect(settings.launchRefusal).toBeDefined();
	});

	it("is the refusal that stands, while it stands: what the language servers' views say beside them", async () => {
		write(BROKEN);
		const settings = await opened();
		expect(settings.refusal).toBe(settings.launchRefusal?.detail);
		expect(settings.refusal).toContain("ファイルを読み込めませんでした");
		write(GOOD);
		await settings.check();
		expect(settings.refusal).toBeUndefined();
		write(BROKEN);
		await settings.check();
		expect(settings.refusal).toMatch(
			/ファイルを読み込めませんでした.*DevHub は最後に受け付けた設定で動作し続けています。$/,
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
		expect(settings.config).toEqual(closedConfig());
		expect(settings.launchRefusal?.detail).toContain(
			"リンク先のファイルがないため読み込めませんでした",
		);
		// Its reason says how the file is read again (a reload or a restart),
		// so the notice does not add that a save is read at once.
		expect(
			settings.launchRefusal?.detail?.endsWith(closedConfigSaid(false)),
		).toBe(true);
		expect(settings.launchRefusal?.detail).not.toContain("すぐに");
		expect(lstatSync(file).isSymbolicLink()).toBe(true);
	});

	it("names the file when the load failed for a reason the store did not name", async () => {
		// A directory where the file should be: not a ConfigError of the
		// store's own making.
		const settings = await RunningSettings.load(
			new ConfigStore({ file: directory }),
			profileLocations(DEFAULT_PROFILE, directory),
		);
		expect(settings.config).toEqual(closedConfig());
		expect(settings.launchRefusal?.detail).toBe(
			`${directory}: DevHub の設定ファイルを読み書きできませんでした。フォルダです。${closedConfigSaid()}`,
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
			/ファイルを読み込めませんでした.*DevHub は最後に受け付けた設定で動作し続けています。$/,
		);
		expect(settings.config.appearance.terminal_font_size).toBe(15);

		// Fixed, then broken the same way again: said again.
		write(GOOD.replace("15", "16"));
		await reloaded(settings);
		write(BROKEN);
		await settings.check();
		expect(refused).toHaveLength(2);
		expect(settings.config.appearance.terminal_font_size).toBe(16);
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
		expect(accepted).toHaveLength(1);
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

describe("a part of the settings DevHub writes itself", () => {
	it("is changed over what it runs on, the rest kept, and every subscriber told it is no window's", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted } = heard(settings);
		const before = settings.config;
		await settings.change((config) => ({
			...config,
			appearance: { ...config.appearance, terminal_font_size: 18 },
		}));
		expect(accepted).toHaveLength(1);
		expect(settings.config).toEqual({
			...before,
			appearance: { ...before.appearance, terminal_font_size: 18 },
		});
	});

	it("waits for a change made outside DevHub to be answered", async () => {
		write(GOOD);
		const settings = await opened();
		write(GRANTED);
		await expect(settings.change((config) => config)).rejects.toThrow(
			/^settings\.toml が DevHub の外で変更されていて/,
		);
		expect(readFileSync(file, "utf8")).toBe(GRANTED);
	});

	it("may be a rewrite of the file's text over a comment written since: that is no setting", async () => {
		write(GOOD);
		const settings = await opened();
		const commented = `${GOOD}\n# mine\n`;
		write(commented);
		expect(await settings.textToRewrite()).toBe(commented);
	});
});

describe("settings the Settings window writes", () => {
	it("are what DevHub runs on from then on, and every subscriber is told", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted } = heard(settings);
		const loaded = settings.editing();
		await settings.change(() => ({
			...loaded.config,
			appearance: { ...loaded.config.appearance, terminal_font_size: 18 },
		}));
		expect(accepted).toHaveLength(1);
		expect(settings.config.appearance.terminal_font_size).toBe(18);
		// The watcher's next read is the file it just wrote: nothing new.
		await settings.check();
		expect(accepted).toHaveLength(1);
	});

	it("are each made to what the one asked for before left, however close", async () => {
		write(GOOD);
		const settings = await opened();
		await Promise.all([
			settings.change((config) => ({
				...config,
				appearance: { ...config.appearance, terminal_font_size: 18 },
			})),
			settings.take({
				kind: "edit",
				edits: [setTo(["general", "notice_seconds"], 31)],
			}),
			settings.change((config) => ({
				...config,
				general: { ...config.general, notify_sound: false },
			})),
		]);
		expect(settings.editing().config).toMatchObject({
			appearance: { terminal_font_size: 18 },
			general: { notice_seconds: 31, notify_sound: false },
		});
	});

	it("are made over a file whose comments were changed meanwhile", async () => {
		write(GOOD);
		const settings = await opened();
		write(`# a note\n${GOOD}`);
		await settings.take({
			kind: "edit",
			edits: [setTo(["appearance", "terminal_font_size"], 18)],
		});
		expect(readFileSync(file, "utf8")).toBe(
			`# a note\n${GOOD.replace("15", "18")}`,
		);
		expect(settings.pending).toBeUndefined();
	});

	it("keep a key in plain text of the entry they change, which the window was sent masked", async () => {
		const kept = `${GOOD}
[[agent_profiles]]
id = "mine"
display_name = "Mine"
kind = "codex"
args = ["--api-key=sk-arg"]
env = { OPENAI_API_KEY = "sk-env" }
`;
		write(kept);
		const settings = await opened();
		const at = ["agent_profiles", { entry: "mine" }] as const;
		await settings.take({
			kind: "edit",
			edits: [
				{ kind: "set", at: [...at, "display_name"], value: "Yours" },
				{ kind: "add", at: [...at, "args"], value: "-x" },
			],
		});
		expect(settings.editing().config.agent_profiles).toMatchObject([
			{
				display_name: "Yours",
				args: ["--api-key=sk-arg", "-x"],
				env: { OPENAI_API_KEY: "sk-env" },
			},
		]);
	});

	it("are refused with why the file does not read, when it was broken since", async () => {
		write(GOOD);
		const settings = await opened();
		const loaded = settings.editing();
		write(BROKEN);
		const refused = await settings
			.change(() => ({
				...loaded.config,
				appearance: { ...loaded.config.appearance, terminal_font_size: 18 },
			}))
			.catch((error: unknown) => error);
		expect(refused).toMatchObject({ diagnostic: settings.diagnostic() });
		expect(settings.diagnostic()).toBeDefined();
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
		await settings.check();
		await expect(
			settings.acceptPending(settings.pending?.revision ?? ""),
		).rejects.toThrow("a subscriber's own bug");
		expect(accepted).toHaveLength(1);
		expect(settings.config.appearance.terminal_font_size).toBe(17);
	});
});

describe("a settings file changed outside DevHub", () => {
	it("is not applied: DevHub runs on what it has, and asks once with the diff", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, pending } = heard(settings);
		write(GOOD.replace("15", "16"));
		await settings.check();
		await settings.check();
		expect(accepted).toEqual([]);
		expect(settings.config.appearance.terminal_font_size).toBe(15);
		expect(pending).toHaveLength(1);
		expect(pending[0]).toEqual(settings.pending);
		expect(settings.pending?.file).toBe(file);
		expect(settings.pending?.lines).toEqual([
			"appearance.terminal_font_size: 15 → 16",
		]);
		// The Settings window still edits the file DevHub runs on.
		expect(settings.editing().config.appearance.terminal_font_size).toBe(15);
	});

	it("is what DevHub runs on once the person says to reload it", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, pending } = heard(settings);
		write(GOOD.replace("15", "16"));
		await settings.check();
		expect(await settings.acceptPending(pending[0]?.revision ?? "")).toBe(true);
		expect(settings.config.appearance.terminal_font_size).toBe(16);
		expect(accepted).toHaveLength(1);
		expect(settings.pending).toBeUndefined();
		expect(pending.at(-1)).toBeUndefined();
		expect(settings.editing().config.appearance.terminal_font_size).toBe(16);
	});

	it("is asked again when the file moves on: the diff is from what DevHub runs on to the file now", async () => {
		write(GOOD);
		const settings = await opened();
		const { pending } = heard(settings);
		write(GOOD.replace("15", "16"));
		await settings.check();
		write(GOOD.replace("15", "17"));
		await settings.check();
		expect(pending.map((change) => change?.lines)).toEqual([
			["appearance.terminal_font_size: 15 → 16"],
			["appearance.terminal_font_size: 15 → 17"],
		]);
	});

	it("applies nothing on an answer to a diff the file is no longer: it asks again", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, pending } = heard(settings);
		write(GOOD.replace("15", "16"));
		await settings.check();
		const shown = pending[0]?.revision ?? "";
		// Changed after the diff was shown, before the watcher saw it.
		write(GRANTED);
		expect(await settings.acceptPending(shown)).toBe(false);
		expect(accepted).toEqual([]);
		expect(settings.config.appearance.terminal_font_size).toBe(15);
		expect(settings.pending?.lines.join("\n")).toContain(
			"secrets.agent_access",
		);
		expect(pending).toHaveLength(2);
	});

	it("no longer waits once the file is put back, or is edited into one DevHub cannot read", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, pending, refused } = heard(settings);
		write(GOOD.replace("15", "16"));
		await settings.check();
		write(GOOD);
		await settings.check();
		expect(settings.pending).toBeUndefined();
		expect(pending).toHaveLength(2);
		expect(pending[1]).toBeUndefined();

		write(GOOD.replace("15", "16"));
		await settings.check();
		write(BROKEN);
		await settings.check();
		expect(settings.pending).toBeUndefined();
		expect(refused).toHaveLength(1);
		expect(accepted).toEqual([]);
		expect(settings.config.appearance.terminal_font_size).toBe(15);
	});

	it("is taken as it is when it changes no setting: a comment, the order", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, pending } = heard(settings);
		write(`# a note\n${GOOD}`);
		await settings.check();
		expect(pending).toEqual([]);
		expect(accepted).toHaveLength(1);
		// The Settings window writes over the file as it is now.
		await settings.change((config) => config);
		expect(readFileSync(file, "utf8")).toContain("# a note");
	});

	it("is asked about even where the written document would not show the difference", () => {
		const base = defaultConfig();
		expect(pendingLines(base, structuredClone(base))).toEqual([]);
		expect(
			pendingLines(base, {
				...base,
				appearance: { ...base.appearance, terminal_font_size: 21 },
			}),
		).toEqual([
			`appearance.terminal_font_size: ${String(base.appearance.terminal_font_size)} → 21`,
		]);
		// A field of the settings the document does not carry.
		const beside = { ...base, notWritten: true } as Config;
		expect(pendingLines(base, beside)).toEqual([UNSHOWN_CHANGE]);
	});

	it("is never carried along by a write of DevHub's own: the save is refused, saying what to do", async () => {
		write(GOOD);
		const settings = await opened();
		const { pending } = heard(settings);
		const loaded = settings.editing();
		write(GRANTED);
		await expect(
			settings.change(() => ({
				...loaded.config,
				appearance: { ...loaded.config.appearance, terminal_font_size: 18 },
			})),
		).rejects.toThrow(
			/^settings\.toml が DevHub の外で変更されていて、その変更がまだ適用されていないため、書き込みませんでした。通知の「再読み込み」/,
		);
		// What acts before it saves is refused the same way, before it acts.
		expect(() => settings.checkWritable()).toThrow(/DevHub の外で変更/);
		expect(readFileSync(file, "utf8")).toBe(GRANTED);
		// The refusal has the question up.
		expect(pending).toHaveLength(1);
		expect(settings.config.appearance.terminal_font_size).toBe(15);
	});

	it("is the file DevHub rewrote itself, run on at once; over another file, never", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, pending } = heard(settings);
		expect(await settings.textToRewrite()).toBe(GOOD);
		const rewritten = GOOD.replace("15", "16");
		await settings.rewrite(GOOD, rewritten);
		expect(readFileSync(file, "utf8")).toBe(rewritten);
		expect(settings.config.appearance.terminal_font_size).toBe(16);
		expect(accepted).toHaveLength(1);
		expect(pending).toEqual([]);
		// Changed by something else: it is not what a rewrite is made from.
		write(GRANTED);
		await expect(settings.textToRewrite()).rejects.toThrow(
			/^settings\.toml が DevHub の外で変更されていて/,
		);
		expect(pending).toHaveLength(1);
		// Changed since it was read: left as it is, and asked.
		await expect(settings.rewrite(rewritten, GOOD)).rejects.toThrow(
			/DevHub の外で変更/,
		);
		expect(readFileSync(file, "utf8")).toBe(GRANTED);
		expect(accepted).toHaveLength(1);
		expect(pending).toHaveLength(1);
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
		expect(settings.config.appearance.terminal_font_size).toBe(15);
		expect(settings.config.agent_profiles.map((one) => one.id)).toEqual([
			"other",
		]);
		expect(settings.setAside?.profile.display_name).toBe("Mine");
		expect(settings.setAside?.purposes).toEqual([]);
		expect(settings.setAside?.account).toBe(false);
		// The Settings window edits the file, which keeps it.
		expect(
			settings.editing().config.agent_profiles.map((one) => one.id),
		).toEqual([ORCHESTRATOR_LAUNCH_ID, "other"]);
		// Renamed, it is a profile like any other, and nothing is set aside.
		const loaded = settings.editing();
		await settings.change(() => ({
			...loaded.config,
			agent_profiles: loaded.config.agent_profiles.map((one) =>
				one.id === ORCHESTRATOR_LAUNCH_ID ? { ...one, id: "mine" } : one,
			),
		}));
		expect(settings.setAside).toBeUndefined();
		expect(settings.config.agent_profiles.map((one) => one.id).sort()).toEqual([
			"mine",
			"other",
		]);
	});
});

describe("an edit made outside the app", () => {
	/** Until `heard` has `count` entries, or fail after a while. */
	async function until(
		heard: readonly unknown[],
		count: number,
	): Promise<void> {
		for (let waited = 0; heard.length < count; waited += 20) {
			if (waited > 5_000)
				throw new Error(`heard ${String(heard.length)} of ${String(count)}`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}

	it("is heard from the folder, saved in place or renamed over the file", async () => {
		write(GOOD);
		const settings = await opened();
		const { accepted, pending } = heard(settings);
		const stop = settings.watch();
		try {
			write(GOOD.replace("15", "16"));
			await until(pending, 1);
			// Heard, and asked: not what DevHub runs on.
			expect(pending[0]?.lines).toEqual([
				"appearance.terminal_font_size: 15 → 16",
			]);
			expect(settings.config.appearance.terminal_font_size).toBe(15);
			// An editor's save: a new file renamed over the old one. The
			// question is of the file as it is now, from what DevHub runs on.
			writeFileSync(`${file}.tmp`, GOOD.replace("15", "17"), "utf8");
			renameSync(`${file}.tmp`, file);
			await until(pending, 2);
			expect(pending[1]?.lines).toEqual([
				"appearance.terminal_font_size: 15 → 17",
			]);
			expect(accepted).toEqual([]);
			expect(await settings.acceptPending(pending[1]?.revision ?? "")).toBe(
				true,
			);
			expect(settings.config.appearance.terminal_font_size).toBe(17);
			expect(accepted).toHaveLength(1);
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
		const { pending } = heard(settings);
		const stop = settings.watch();
		try {
			writeFileSync(`${target}.tmp`, GOOD.replace("15", "19"), "utf8");
			renameSync(`${target}.tmp`, target);
			await until(pending, 1);
			expect(pending[0]?.lines).toEqual([
				"appearance.terminal_font_size: 15 → 19",
			]);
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
			expect(settings.config.appearance.terminal_font_size).toBe(15);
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
