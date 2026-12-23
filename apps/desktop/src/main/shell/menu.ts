/**
 * DevHub's menu bar.
 *
 * On a Mac the menu bar is where a command is looked for first. What a person
 * looks for by sight has a row here; a rare act has only the command line
 * (`Cmd+Q :`), which has every command. `LINE_ONLY_COMMANDS`
 * (`model/commands.ts`) is the commands with no key, and its comment says
 * which of them are a row here and which are rare. A row that is a command
 * has its words and runs it (`commandRow`).
 *
 * A menu item has to say what is true now: Close Workspace is only
 * meaningful with a workspace selected, and Recently Closed… with something
 * closed, so each is enabled only then (`SOMETIMES`). That is set on the
 * item where it stands, never by building the bar again: the selection moves
 * with every Workspace the person goes to, and a bar built for each would be
 * main's work on every switch. The bar is built again only for what changes
 * its items (the window in front, Settings' count).
 *
 * **Nothing here has an accelerator, deliberately,** but full screen's F11 on
 * Linux, which the Editor and a terminal still have first. A menu accelerator is a
 * key taken away from whatever is focused, and DevHub's surfaces are whole
 * applications with their own: the Editor's and the terminal's keys belong to
 * them. A menu that claimed those would break every one of them to save a
 * click. The keys stay with the surfaces; the menu stays the place commands
 * can be found and clicked. Quitting is the Quit item, or the Command-Q chord
 * (see `keyRouter.ts`), which is the one key DevHub does interpret.
 *
 * The Edit menu's items still *show* their Mac shortcuts, because that is what
 * a role's default accelerator draws and those keys really do work — but they
 * are not registered here either. What answers them is `editingCommands.ts`,
 * per surface, which is why the same list builds this submenu.
 */

import { electron } from "../electron.js";
import { resolveChord } from "./chords.js";
import { EDITING_COMMAND_GROUPS } from "./editingCommands.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import { commandById, type CommandId } from "../../model/commands.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";

export interface MenuHost {
	/** What a command is resolved by now, as its key has it (`ChordHost.snapshot`). */
	snapshot(): AppSnapshotWire;
	/**
	 * Which window the menu is currently about.
	 *
	 * A Mac menu bar describes the key window, so Cmd+W has to mean "close this
	 * Settings window" while Settings is in front and "close this workspace"
	 * while the main window is.
	 */
	focusedWindow(): "shell" | "settings" | "none";
	/**
	 * Run one of DevHub's commands, as its key and the command line do
	 * (`keyboard.ts` `runCommand`): an item that is a command runs it, so
	 * the menu is one more way to reach it, never a second implementation.
	 */
	runCommand(id: CommandId): void;
	/**
	 * How many configured extensions wait on a press in Settings ▸
	 * Extensions (Install or Allow): the one quiet hint, on Settings….
	 */
	extensionsAwaiting(): number;
}

let host: MenuHost | undefined;

/** The rows whose command has something to act on only at times. */
const SOMETIMES: readonly CommandId[] = [
	"close_workspace",
	"open_recently_closed",
];

/**
 * Whether a row's command has something to act on now: what its key and the
 * command line would find (`resolveChord`). Its row is disabled without it,
 * rather than doing nothing or acting on something else.
 */
function hasSomething(id: CommandId, snapshot: AppSnapshotWire): boolean {
	return resolveChord(id, snapshot) !== undefined;
}

/**
 * The Edit menu, read from the one list of editing commands.
 *
 * Written from `EDITING_COMMAND_GROUPS` rather than by hand so that the menu
 * and the keys cannot come to disagree about what DevHub can edit with. The
 * groups are what the separators separate, so the shape of the menu is in the
 * list too.
 */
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

/** The Edit menu's items in DevHub's language (the roles' own are English). */
const EDITING_LABELS: Readonly<Record<string, string>> = {
	undo: "取り消す",
	redo: "やり直す",
	cut: "カット",
	copy: "コピー",
	paste: "ペースト",
	pasteAndMatchStyle: "ペーストしてスタイルを合わせる",
	delete: "削除",
	selectAll: "すべてを選択",
};

/** Settings…, saying so when an extension waits on Install or Allow. */
export function settingsLabel(awaiting: number): string {
	if (awaiting === 0) return "設定…";
	return `設定…（インストール待ちの拡張機能 ${String(awaiting)} 件）`;
}

function template(menuHost: MenuHost): Electron.MenuItemConstructorOptions[] {
	const awaiting = menuHost.extensionsAwaiting();
	const now = menuHost.snapshot();
	/** A command's row: its words, or `label` where the menu says it another way. */
	const commandRow = (
		id: CommandId,
		label = commandById(id)?.title ?? id,
	): Electron.MenuItemConstructorOptions => ({
		id,
		label,
		enabled: !SOMETIMES.includes(id) || hasSomething(id, now),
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
				// Opens at Settings ▸ Extensions while one waits there, as this
				// label says.
				commandRow("open_settings", settingsLabel(awaiting)),
				commandRow("install_cli"),
				// Named for the window it opens, and pointed at whatever the
				// keyboard is in — see `openDeveloperTools`. A DevHub window is
				// several web contents stacked over one rectangle, so "the page"
				// is not a thing this item could mean on its own.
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
									electron.BrowserWindow.getFocusedWindow()?.close();
								},
							},
						]
					: [
							commandRow("add_workspace"),
							commandRow("open_recently_closed"),
							{ type: "separator" },
							commandRow("import_from_browser"),
							{ type: "separator" },
							// The selected Workspace's, read when it is chosen.
							commandRow("close_workspace", "ワークスペースを閉じる"),
							{
								label: "ウインドウを閉じる",
								click: () => {
									electron.BrowserWindow.getFocusedWindow()?.close();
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
				// Its key is registered (F11 on Linux): see the head of this
				// file. A Mac's own is the system's, whatever is said here.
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

/** Install the menu bar, and keep it saying what is true. */
export function installMenu(next: MenuHost): void {
	host = next;
	installed = undefined;
	refreshMenu();
}

/**
 * What the template is a function of, as one string.
 *
 * Everything else in it is fixed. A refresh used to run on every projection
 * change — several times a second while an Agent works — and each one built
 * and installed a whole native menu bar on main's thread, for a bar that said
 * exactly what it said before.
 */
export function menuKey(
	focused: ReturnType<MenuHost["focusedWindow"]>,
	awaiting = 0,
): string {
	return JSON.stringify([focused, awaiting]);
}

/** The bar DevHub last installed, and what it was built from. */
let installed:
	| { readonly key: string; readonly menu: Electron.Menu }
	| undefined;

/**
 * Bring the bar in line with the window in front, the selection and what was
 * closed: called when one of them may have moved, and asked here what it is.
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
	const now = host.snapshot();
	for (const id of SOMETIMES) {
		const item = installed.menu.getMenuItemById(id);
		if (item === null) continue;
		const enabled = hasSomething(id, now);
		if (item.enabled !== enabled) item.enabled = enabled;
	}
}
