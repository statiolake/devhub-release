/**
 * DevHub's menu bar: a row for what a person looks for by sight
 * (`docs/window-and-pages.md`, "Every command, by name").
 *
 * **Nothing here has an accelerator, deliberately,** but full screen's F11 on
 * Linux, which the Editor and a terminal still have first: a menu accelerator
 * is a key taken away from whatever is focused, and the Editor's and the
 * terminal's keys are theirs. The Edit menu's items show their roles' shortcuts
 * without registering them; `editingCommands.ts` answers those, per surface.
 */

import { CLIPBOARD_WORDS } from "../../model/clipboardWords.js";
import { CLOSE_WORKSPACE } from "../../model/closing.js";
import { electron } from "../electron.js";
import { type CommandGround, actsNow } from "./chords.js";
import { EDITING_COMMAND_GROUPS } from "./editingCommands.js";
import { commandById, type CommandId } from "../../model/commands.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";

export interface MenuHost {
	ground(): CommandGround;
	/** The window the menu is about: on a Mac the bar describes the key window. */
	focusedWindow(): "shell" | "settings" | "none";
	runCommand(id: CommandId): void;
	/** How many extensions wait on Install or Allow. */
	extensionsAwaiting(): number;
}

let host: MenuHost | undefined;

/** The rows whose command has something to act on only at times. */
const SOMETIMES: readonly CommandId[] = [
	"close_workspace",
	"open_recently_closed",
];

const closeFocusedWindow = (): void => {
	electron.BrowserWindow.getFocusedWindow()?.close();
};

function editSubmenu(): Electron.MenuItemConstructorOptions[] {
	return EDITING_COMMAND_GROUPS.flatMap((group, index) => [
		...(index === 0
			? []
			: [{ type: "separator" } as Electron.MenuItemConstructorOptions]),
		...group.map(
			(command): Electron.MenuItemConstructorOptions => ({
				role: command.role,
				label: EDITING_LABELS[command.role],
				registerAccelerator: false,
			}),
		),
	]);
}

/** The roles' own labels are English. */
const EDITING_LABELS: Readonly<Record<string, string>> = {
	undo: "取り消す",
	redo: "やり直す",
	cut: CLIPBOARD_WORDS.cut,
	copy: CLIPBOARD_WORDS.copy,
	paste: CLIPBOARD_WORDS.paste,
	pasteAndMatchStyle: `${CLIPBOARD_WORDS.paste}てスタイルを合わせる`,
	delete: "削除",
	selectAll: "すべてを選択",
};

export function settingsLabel(awaiting: number): string {
	if (awaiting === 0) return "設定…";
	return `設定…（インストール待ちの拡張機能 ${String(awaiting)} 件）`;
}

function template(menuHost: MenuHost): Electron.MenuItemConstructorOptions[] {
	const awaiting = menuHost.extensionsAwaiting();
	const now = menuHost.ground();
	const commandRow = (
		id: CommandId,
		label = commandById(id)?.title ?? id,
	): Electron.MenuItemConstructorOptions => ({
		id,
		label,
		enabled: !SOMETIMES.includes(id) || actsNow(id, now),
		click: () => {
			menuHost.runCommand(id);
		},
	});

	return [
		{
			label: "DevHub",
			submenu: [
				{ role: "about", label: "DevHub について", registerAccelerator: false },
				{ type: "separator" },
				// Opens at the extensions while one waits there, as the label says.
				commandRow("open_settings", settingsLabel(awaiting)),
				commandRow("install_cli"),
				commandRow("open_developer_tools"),
				{ type: "separator" },
				{ role: "services", label: "サービス", registerAccelerator: false },
				{ type: "separator" },
				{ role: "hide", label: "DevHub を隠す", registerAccelerator: false },
				{ role: "hideOthers", label: "ほかを隠す", registerAccelerator: false },
				{ role: "unhide", label: "すべてを表示", registerAccelerator: false },
				{ type: "separator" },
				commandRow("quit"),
			],
		},
		{
			label: "ファイル",
			submenu:
				menuHost.focusedWindow() === "settings"
					? [
							{
								label: "設定を閉じる",
								click: () => {
									closeFocusedWindow();
								},
							},
						]
					: [
							commandRow("add_workspace"),
							commandRow("open_recently_closed"),
							{ type: "separator" },
							commandRow("import_from_browser"),
							{ type: "separator" },
							commandRow("close_workspace", CLOSE_WORKSPACE),
							{
								label: "ウインドウを閉じる",
								click: () => {
									closeFocusedWindow();
								},
							},
						],
		},
		{
			label: "編集",
			submenu: editSubmenu(),
		},
		{
			label: "表示",
			submenu: [
				// Registered: F11 on Linux. A Mac's own is the system's, whatever is said
				// here.
				{
					role: "togglefullscreen",
					label: "フルスクリーン表示を切り替える",
				},
			],
		},
		{
			label: "ウインドウ",
			submenu: [
				{ role: "minimize", label: "しまう", registerAccelerator: false },
				{ role: "zoom", label: "拡大/縮小", registerAccelerator: false },
				{ type: "separator" },
				commandRow("open_task_manager"),
				commandRow("open_token_manager"),
				{ type: "separator" },
				{
					role: "front",
					label: "すべてを手前に移動",
					registerAccelerator: false,
				},
			],
		},
		{
			role: "help",
			label: "ヘルプ",
			submenu: [commandRow("open_help")],
		},
	];
}

export function installMenu(next: MenuHost): void {
	host = next;
	installed = undefined;
	refreshMenu();
}

/**
 * What the bar's items are a function of. A refresh is asked for at every
 * change of the projection, several times a second while an Agent works, and
 * building a native menu bar is work on main's thread: the bar is built again
 * only when this moves.
 */
export function menuKey(
	focused: ReturnType<MenuHost["focusedWindow"]>,
	awaiting = 0,
): string {
	return JSON.stringify([focused, awaiting]);
}

let installed:
	| { readonly key: string; readonly menu: Electron.Menu }
	| undefined;

/**
 * To be called when the window in front, the selection or what was closed may
 * have moved. Whether a row can be chosen is set on the item where it stands:
 * the selection moves with every Workspace gone to, and a bar built for each
 * would be main's work on every switch.
 */
export function refreshMenu(): void {
	if (!host) return;
	const key = menuKey(host.focusedWindow(), host.extensionsAwaiting());
	if (installed?.key !== key) {
		noteMainActivity("menu rebuild");
		const menu = electron.Menu.buildFromTemplate(template(host));
		electron.Menu.setApplicationMenu(menu);
		installed = { key, menu };
		return;
	}
	const now = host.ground();
	for (const id of SOMETIMES) {
		const item = installed.menu.getMenuItemById(id);
		if (item === null) continue;
		const enabled = actsNow(id, now);
		if (item.enabled !== enabled) item.enabled = enabled;
	}
}
