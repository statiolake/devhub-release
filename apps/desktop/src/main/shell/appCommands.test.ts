/**
 * DevHub's commands about itself (`appCommands.ts`): where each ends, and
 * what the person is told when it could not.
 */

import { hushed } from "../../model/console.testKit.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { Refusal } from "../../model/refusal.js";
import { mainLogPath } from "../diagnostics/mainLog.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";

const openPath = vi.fn<(path: string) => Promise<string>>();
vi.mock("../electron.js", () => ({
	electron: { shell: { openPath: (path: string) => openPath(path) } },
}));
const openOutside = vi.fn<(url: string, what: string) => Promise<void>>(
	async () => undefined,
);
vi.mock("./systemHandoff.js", async (original) => ({
	...(await original<typeof import("./systemHandoff.js")>()),
	openOutside: (url: string, what: string) => openOutside(url, what),
}));
const installLauncher = vi.fn<() => { readonly message: string }>();
vi.mock("../cli/install.js", async (original) => ({
	...(await original<typeof import("../cli/install.js")>()),
	installLauncher: () => installLauncher(),
}));

const openSettingsWindow = vi.fn<(section?: string) => void>();
vi.mock("./settingsWindow.js", async (original) => ({
	...(await original<typeof import("./settingsWindow.js")>()),
	openSettingsWindow: (section?: string) => {
		openSettingsWindow(section);
	},
}));

const { AppCommands } = await import("./appCommands.js");

const DATA = mkdtempSync(join(tmpdir(), "dh-app-commands-"));
mkdirSync(dirname(mainLogPath(DATA)), { recursive: true });
writeFileSync(mainLogPath(DATA), "");
afterAll(() => rmSync(DATA, { recursive: true, force: true }));
let said: BoardNotice[];
/** How many of them were an answer, for which the main window comes forward. */
let answered: number;
const commands = (extensionsAwaiting = 0) =>
	new AppCommands({
		notices: noticesInto(said, () => {
			answered += 1;
		}),
		userDataPath: DATA,
		extensionsAwaiting: () => extensionsAwaiting,
	});

beforeEach(() => {
	said = [];
	answered = 0;
	openPath.mockReset();
	openOutside.mockClear();
	installLauncher.mockReset();
	openSettingsWindow.mockReset();
	hushed("log");
});
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const onPlatform = (value: NodeJS.Platform) => {
	Object.defineProperty(process, "platform", { ...platform, value });
};
afterEach(() => {
	Object.defineProperty(process, "platform", platform);
	vi.restoreAllMocks();
});

describe("the log", () => {
	it("is opened where the system opens such a file, and nothing is said", async () => {
		openPath.mockResolvedValue("");
		await commands().openLog();
		expect(openPath).toHaveBeenCalledExactlyOnceWith(mainLogPath(DATA));
		expect(said).toEqual([]);
	});

	it("says the file and why when it could not be opened", async () => {
		openPath.mockResolvedValue("no application");
		await commands().openLog();
		expect(said).toHaveLength(1);
		expect(said[0]?.summary).toBe("ログを開けませんでした。");
		expect(said[0]?.detail).toContain(
			`${mainLogPath(DATA)} を開けませんでした（no application）。`,
		);
		expect(answered).toBe(1);
	});
});

describe("the command put in PATH", () => {
	it("says where it went", async () => {
		installLauncher.mockReturnValue({ message: "/usr/local/bin/devhub" });
		await commands().installCli();
		expect(said).toMatchObject([
			{ level: "info", detail: "/usr/local/bin/devhub" },
		]);
		expect(answered).toBe(1);
	});

	it("says why it went nowhere", async () => {
		installLauncher.mockImplementation(() => {
			throw new Refusal("no directory can be written to: /usr/local/bin");
		});
		await commands().installCli();
		expect(said).toHaveLength(1);
		expect(said[0]?.summary).toBe(
			"devhub コマンドのインストールはできませんでした。",
		);
		expect(said[0]?.detail).toBe(
			"no directory can be written to: /usr/local/bin",
		);
	});
});

describe("the settings", () => {
	it("open where they were, and at the extensions while one waits to be decided on", () => {
		commands().commandActs.open_settings();
		commands(1).commandActs.open_settings();
		expect(openSettingsWindow.mock.calls).toEqual([
			[undefined],
			["Extensions"],
		]);
	});
});

describe("a pane of macOS's privacy settings", () => {
	it("is opened on a Mac", async () => {
		onPlatform("darwin");
		await commands().openPrivacySettings("full_disk_access");
		expect(openOutside).toHaveBeenCalledTimes(1);
		expect(said).toEqual([]);
	});

	it("is said to be the Mac's alone anywhere else", async () => {
		onPlatform("linux");
		await commands().openPrivacySettings("full_disk_access");
		expect(openOutside).not.toHaveBeenCalled();
		expect(said[0]?.summary).toContain("macOS にだけあります");
	});
});
