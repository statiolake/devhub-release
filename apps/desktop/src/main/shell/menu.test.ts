/** DevHub's menu bar: what is on it, and when it is built again. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppModel } from "../../model/appModel.js";
import { groundOf } from "./chords.testKit.js";
import { commandById } from "../../model/commands.js";
import { scratchModel } from "../../model/workspaces.testKit.js";

interface FakeItemOptions {
	readonly id?: string;
	readonly label?: string;
	readonly type?: string;
	readonly role?: string;
	readonly registerAccelerator?: boolean;
	readonly enabled?: boolean;
	readonly submenu?: FakeMenu;
	readonly click?: () => void;
}

class FakeMenuItem {
	readonly id: string | undefined;
	readonly label: string | undefined;
	readonly type: string | undefined;
	readonly role: string | undefined;
	readonly registerAccelerator: boolean | undefined;
	enabled: boolean;
	readonly submenu: FakeMenu | undefined;
	readonly click: (() => void) | undefined;
	constructor(options: FakeItemOptions) {
		this.id = options.id;
		this.label = options.label;
		this.type = options.type;
		this.role = options.role;
		this.registerAccelerator = options.registerAccelerator;
		this.enabled = options.enabled ?? true;
		this.submenu = options.submenu;
		this.click = options.click;
	}
}

class FakeMenu {
	readonly items: FakeMenuItem[] = [];
	append(item: FakeMenuItem): void {
		this.items.push(item);
	}
	getMenuItemById(id: string): FakeMenuItem | null {
		for (const item of this.items) {
			if (item.id === id) return item;
			const inner = item.submenu?.getMenuItemById(id);
			if (inner) return inner;
		}
		return null;
	}
	static buildFromTemplate(template: FakeItemOptions[]): FakeMenu {
		const menu = new FakeMenu();
		for (const entry of template) {
			const submenu = Array.isArray(entry.submenu)
				? FakeMenu.buildFromTemplate(entry.submenu)
				: undefined;
			menu.append(new FakeMenuItem({ ...entry, submenu }));
		}
		return menu;
	}
	static setApplicationMenu = (menu: FakeMenu | null) => {
		applied = menu;
		installs += 1;
	};
}

/** How many bars have been put up, by anybody. */
let installs = 0;

/** The menu currently on the bar, as the last caller left it. */
let applied: FakeMenu | null = null;

vi.mock("../electron.js", () => ({
	electron: {
		Menu: FakeMenu,
		BrowserWindow: { getFocusedWindow: () => undefined },
	},
}));

const { installMenu, refreshMenu } = await import("./menu.js");
const { EDITING_COMMAND_GROUPS } = await import("./editingCommands.js");

let commandsRun: string[] = [];
let awaiting = 0;
let recentlyClosed = 0;
let model: AppModel;

function host() {
	return {
		ground: () => groundOf(model, { recentlyClosed }),
		focusedWindow: () => "shell" as const,
		runCommand: (id: string) => {
			commandsRun.push(id);
		},
		extensionsAwaiting: () => awaiting,
	};
}

/** The application menu, which on a Mac is the first one on the bar. */
function appMenuLabels(menu: FakeMenu | null): (string | undefined)[] {
	return (menu?.items[0]?.submenu?.items ?? []).map((item) => item.label);
}

function itemLabelled(menu: FakeMenu | null, label: string) {
	return (menu?.items[0]?.submenu?.items ?? []).find(
		(item) => item.label === label,
	);
}

beforeEach(() => {
	applied = null;
	awaiting = 0;
	recentlyClosed = 0;
	// Scratch alone, selected: a Workspace that does not close.
	model = scratchModel();
	commandsRun = [];
	installMenu(host());
});

describe("the application menu's Settings and Developer Tools", () => {
	it("are on the bar DevHub builds itself", () => {
		expect(appMenuLabels(applied)).toContain("設定…");
		expect(appMenuLabels(applied)).toContain("開発者ツール");
	});

	it("reach the commands they name", () => {
		itemLabelled(applied, "設定…")?.click?.();
		itemLabelled(applied, "開発者ツール")?.click?.();
		itemLabelled(applied, "DevHub を終了")?.click?.();
		expect(commandsRun).toEqual([
			"open_settings",
			"open_developer_tools",
			"quit",
		]);
	});
});

describe("an item that is one of DevHub's commands", () => {
	/** The commands of one menu, in its order. */
	const rows = (menu: string) =>
		(
			applied?.items.find((item) => item.label === menu)?.submenu?.items ?? []
		).filter((item) => commandById(item.id ?? "") !== undefined);

	it("is where a person looks for it by sight", () => {
		expect(
			["DevHub", "ファイル", "ウインドウ", "ヘルプ"].map((menu) =>
				rows(menu).map((item) => item.id),
			),
		).toEqual([
			["open_settings", "install_cli", "open_developer_tools", "quit"],
			[
				"add_workspace",
				"open_recently_closed",
				"import_from_browser",
				"close_workspace",
			],
			["open_task_manager", "open_token_manager"],
			["open_help"],
		]);
	});

	it("runs the command, as its key and the command line do", () => {
		const items = (applied?.items ?? []).flatMap((menu) =>
			rows(menu.label ?? ""),
		);
		for (const item of items) item.click?.();
		expect(commandsRun).toEqual(items.map((item) => item.id));
	});

	it("has the command's own words, but where the menu says them another way", () => {
		const others = (applied?.items ?? [])
			.flatMap((menu) => rows(menu.label ?? ""))
			.filter((item) => item.label !== commandById(item.id ?? "")?.title);
		expect(others.map((item) => item.id)).toEqual([
			"open_settings",
			"close_workspace",
		]);
	});

	it("is disabled while it has nothing to act on, on the bar as it stands", () => {
		const count = installs;
		const able = () =>
			["open_recently_closed", "close_workspace", "add_workspace"].map(
				(id) => applied?.getMenuItemById(id)?.enabled,
			);
		expect(able()).toEqual([false, false, true]);
		recentlyClosed = 1;
		refreshMenu();
		expect(able()).toEqual([true, false, true]);
		recentlyClosed = 0;
		refreshMenu();
		expect(able()).toEqual([false, false, true]);
		expect(installs).toBe(count);
	});
});

describe("Settings… while an extension waits on Install or Allow", () => {
	it("says so, quietly, and runs open_settings (which opens at Extensions then)", () => {
		awaiting = 1;
		refreshMenu();
		expect(appMenuLabels(applied)).toContain(
			"設定…（インストール待ちの拡張機能 1 件）",
		);
		itemLabelled(
			applied,
			"設定…（インストール待ちの拡張機能 1 件）",
		)?.click?.();
		expect(commandsRun).toEqual(["open_settings"]);
		awaiting = 0;
		refreshMenu();
		expect(appMenuLabels(applied)).toContain("設定…");
	});
});

describe("the Edit menu", () => {
	/** The Edit menu of the bar DevHub built itself. */
	function editItems() {
		return (
			applied?.items.find((item) => item.label === "編集")?.submenu?.items ?? []
		);
	}

	it("is built from the one list of editing commands", () => {
		expect(
			editItems()
				.filter((item) => item.type !== "separator")
				.map((item) => item.role),
		).toEqual(EDITING_COMMAND_GROUPS.flat().map((command) => command.role));
	});

	it("separates the groups the list is written in", () => {
		expect(editItems().map((item) => item.type ?? item.role)).toEqual([
			"undo",
			"redo",
			"separator",
			"cut",
			"copy",
			"paste",
			"pasteAndMatchStyle",
			"delete",
			"selectAll",
		]);
	});

	it("registers none of the accelerators it shows", () => {
		// A role draws its Mac shortcut next to the item, which is right — those
		// keys work. Registering them would take them from every surface at
		// once; `editingCommands.ts` answers them per surface instead.
		for (const item of editItems()) {
			if (item.type === "separator") continue;
			expect(item.registerAccelerator).toBe(false);
		}
	});
});

describe("the View menu", () => {
	it("registers full screen's key, which nothing else answers", () => {
		const items =
			applied?.items.find((item) => item.label === "表示")?.submenu?.items ??
			[];
		expect(
			items.map((item) => [item.role, item.registerAccelerator ?? true]),
		).toEqual([["togglefullscreen", true]]);
	});
});

describe("refreshing the bar", () => {
	it("leaves DevHub's own bar up when nothing it says has changed", () => {
		const before = applied;
		const count = installs;
		refreshMenu();
		refreshMenu();
		expect(applied).toBe(before);
		expect(installs).toBe(count);
	});
});
