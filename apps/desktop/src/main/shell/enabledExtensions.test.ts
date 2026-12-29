/**
 * The extensions as the shell has them (`enabledExtensions.ts`): what is read
 * when they change, what follows it, and what is said of one that does not
 * run. `show_page` and the command line over it are
 * `extensionNotRunning.test.ts`'s; which run at all,
 * `main/extensions/running.test.ts`'s.
 */

import { hushed } from "../../model/console.testKit.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import type { RunningExtensions } from "../extensions/running.js";
import type { ExtensionService } from "../extensions/service.js";
import { quietNotices } from "./notices.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { aBrokerExtension } from "../../ipc/extensionBroker.testKit.js";
import type { ExtensionManifest } from "../../model/extensions/manifest.js";

const refreshMenu = vi.fn();
const opened = vi.fn();
vi.mock("./menu.js", async (original) => ({
	...(await original<typeof import("./menu.js")>()),
	refreshMenu: () => {
		refreshMenu();
	},
}));
vi.mock("./settingsWindow.js", async (original) => ({
	...(await original<typeof import("./settingsWindow.js")>()),
	openSettingsWindow: (section?: string) => {
		opened(section);
	},
}));

const { EnabledExtensions } = await import("./enabledExtensions.js");

const REVIEW = "acme/review";
const CHARTS = "acme/charts";
const TASK = { id: "open", title: "Diff", key: "d" };
const FILE = { id: "show", title: "Show" };

/** An extension with a page and commands, and one with neither. */
const EXTENSIONS = [
	aBrokerExtension({
		repository: REVIEW,
		approved: {},
		manifest: fakeOf<ExtensionManifest>("ExtensionManifest", {
			name: "review",
			page: { title: "Review" },
			command: { ex: "Review", palette: [], task: [TASK], fileTree: [FILE] },
		}),
	}),
	aBrokerExtension({
		repository: CHARTS,
		approved: {},
		manifest: fakeOf<ExtensionManifest>("ExtensionManifest", {
			name: "charts",
			page: undefined,
			command: undefined,
		}),
	}),
];

/** The extensions, `known` of them to the settings window, and what they did. */
function world(known: Partial<ExtensionService> = {}) {
	const did: string[] = [];
	const notices = quietNotices();
	const hosts = {
		reconfigure: () => did.push("reconfigure"),
		retry: vi.fn(async () => undefined),
	};
	const rulesChanged = vi.fn(async () => {
		did.push("rules");
	});
	const hostsFake = fakeOf<ExtensionHosts>("ExtensionHosts", hosts);
	const config = vi.fn(() => ({ extensions: EXTENSIONS }));
	const running = fakeOf<RunningExtensions>("RunningExtensions", { config });
	const extensions = new EnabledExtensions({
		installed: () => ({ service: service(known), running }),
		notices,
		hosts: () => hostsFake,
		rulesChanged,
		publishEditorSettings: () => did.push("settings"),
		follow: () => did.push("follow"),
	});
	const toasts = () => notices.board.toasts().map((toast) => toast.summary);
	return {
		did,
		notices,
		hosts,
		rulesChanged,
		extensions,
		config,
		toasts,
	};
}

/** What the settings window knows: `REVIEW` waits on its Allow. */
function service(over: Partial<ExtensionService> = {}): ExtensionService {
	return fakeOf<ExtensionService>("ExtensionService", {
		awaiting: () => 1,
		local: () => ({
			repository: REVIEW,
			state: "not-allowed",
			enabled: true,
			version: "v1.0.0",
			problems: [],
		}),
		...over,
	});
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("a change of the extensions", () => {
	it("is heard by the hosts, then read, then shown", () => {
		const { extensions, did } = world();
		extensions.changed();
		expect(did).toEqual(["reconfigure", "rules", "settings", "follow"]);
		expect(refreshMenu).toHaveBeenCalledTimes(1);
		expect(extensions.enabled).toBe(EXTENSIONS);
		expect(extensions.pages).toEqual([
			{
				repository: EXTENSIONS[0]!.repository,
				title: EXTENSIONS[0]!.manifest.page!.title,
			},
		]);
	});

	it("is the only time they are read", () => {
		const { extensions, config } = world();
		extensions.changed();
		expect(extensions.taskCommands()).toEqual([
			{ repository: REVIEW, entries: [TASK] },
		]);
		expect(extensions.fileTreeCommands()).toEqual([
			{ repository: REVIEW, entries: [FILE] },
		]);
		expect(extensions.editorCommands()).toEqual([
			{ repository: REVIEW, name: "review", ex: "Review" },
		]);
		expect(config).toHaveBeenCalledTimes(1);
		extensions.changed();
		expect(config).toHaveBeenCalledTimes(2);
	});

	it("leaves none when the lock cannot be read, and is still shown", () => {
		const { extensions, config, did } = world();
		hushed("warn");
		extensions.changed();
		did.length = 0;
		config.mockImplementation(() => {
			throw new Error("lock.json is not JSON");
		});
		extensions.changed();
		expect(extensions.enabled).toEqual([]);
		expect(extensions.pages).toEqual([]);
		expect(did).toEqual(["reconfigure", "rules", "settings", "follow"]);
	});

	it("says a settings tree that could not be read again", async () => {
		const { extensions, rulesChanged, toasts } = world();
		rulesChanged.mockRejectedValue(new Error("EACCES"));
		extensions.changed();
		await vi.waitFor(() => {
			expect(toasts()).toHaveLength(1);
		});
	});
});

describe("how many wait on Install or Allow", () => {
	it("is the menu's to say, at first and at each change", () => {
		let waiting = 2;
		const { extensions } = world({ awaiting: () => waiting });
		extensions.changed();
		expect(extensions.awaiting).toBe(2);
		expect(refreshMenu).toHaveBeenCalledTimes(1);
		waiting = 0;
		expect(extensions.awaiting).toBe(2);
		extensions.changed();
		expect(extensions.awaiting).toBe(0);
		expect(refreshMenu).toHaveBeenCalledTimes(2);
	});
});

describe("what is forgotten of one", () => {
	it("is told to whatever runs them, where the lock held it", () => {
		const forget = vi.fn((repository: string) => repository === REVIEW);
		const { extensions, did } = world({ forget });
		expect(extensions.forget(CHARTS)).toBe(false);
		expect(did).toEqual([]);
		expect(extensions.forget(REVIEW)).toBe(true);
		expect(did).toContain("reconfigure");
		expect(forget.mock.calls).toEqual([[CHARTS], [REVIEW]]);
	});
});

describe("one that does not run", () => {
	it("is pointed to Settings ▸ Extensions until it runs", () => {
		const { extensions, notices, toasts } = world();
		expect(extensions.pointToSettings(REVIEW)).toBe(true);
		const [toast] = notices.board.toasts();
		expect(toast?.actions).toEqual([{ label: "拡張機能を開く" }]);
		// Allowed: it runs, and what was said of it goes.
		extensions.changed();
		expect(toasts()).toEqual([]);
		expect(extensions.pointToSettings(REVIEW)).toBe(false);
	});

	it("is not named when the lock cannot be read: the window says that", () => {
		const refuse = () => {
			throw new Error("lock.json is not JSON");
		};
		const { extensions, toasts } = world({
			local: refuse,
			notRunning: refuse,
		});
		expect(extensions.pointToSettings(REVIEW)).toBe(false);
		expect(extensions.notRunning()).toEqual([]);
		expect(toasts()).toEqual([]);
	});

	it("stands as a notice for as long as its reason does", () => {
		const { extensions, notices, toasts } = world();
		extensions.sayNotRunning(CHARTS, "its directory is gone");
		expect(toasts()).toEqual([`拡張機能 ${CHARTS} を実行できません。`]);
		const [toast] = notices.board.toasts();
		expect(toast!.detail).toBe("its directory is gone");
		// Beside the button that copies the reason.
		const button = toast!.actions!.findIndex(
			(one) => one.label === "拡張機能を開く",
		);
		notices.board.act(toast!.id, button);
		expect(opened).toHaveBeenCalledWith("Extensions");
		extensions.sayNotRunning(CHARTS, undefined);
		expect(toasts()).toEqual([]);
	});

	it("names the person's commands as their file, with no button to the extensions", () => {
		const { extensions, notices, toasts } = world();
		extensions.sayNotRunning("_user/commands", "it does not read");
		expect(toasts()).toEqual([
			"自分のコマンド（commands.ts）を実行できません。",
		]);
		expect(
			notices.board.toasts()[0]!.actions?.map((one) => one.label) ?? [],
		).not.toContain("拡張機能を開く");
	});
});

describe("Settings ▸ Extensions' Retry", () => {
	it("is the hosts'", async () => {
		const { extensions, hosts } = world();
		await extensions.retry(CHARTS);
		expect(hosts.retry).toHaveBeenCalledWith(CHARTS);
	});
});
