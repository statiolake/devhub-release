/**
 * DevHub's menu bar.
 *
 * On a Mac the menu bar is where a command is looked for first, so every
 * command DevHub has appears here with the shortcut it is reached by, and the
 * shortcuts live nowhere else: a page that also listened for Cmd+, or Cmd+W
 * would be a second answer to the same key, and the two would drift.
 *
 * A menu item has to say what is true now: Close Workspace is only
 * meaningful with a workspace selected, so it is enabled only then. That is
 * set on the item where it stands, never by building the bar again: the
 * selection moves with every Workspace the person goes to, and a bar built
 * for each would be main's work on every switch. The bar is built again only
 * for what changes its items (the window in front, Settings' count).
 *
 * **Nothing here has an accelerator, deliberately.** A menu accelerator is a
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
import { EDITING_COMMAND_GROUPS } from "./editingCommands.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import type { CommandId } from "../../model/commands.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";

export interface MenuHost {
	/** The model as the page sees it, or nothing before the first projection. */
	snapshot(): AppSnapshotWire | undefined;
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
	 * Open Settings; `"Extensions"` opens it at Settings ▸ Extensions.
	 */
	openSettings(section?: "Extensions"): void;
	/**
	 * How many configured extensions wait on a press in Settings ▸
	 * Extensions (Install or Allow): the one quiet hint, on Settings….
	 */
	extensionsAwaiting(): number;
}

let host: MenuHost | undefined;

/**
 * The workspace the selection is in, or nothing when that is Scratch, which
 * does not close (it stops being Scratch at midnight instead).
 *
 * An Agent is selected *within* a workspace, so Close Workspace means the same
 * thing there as it does with the workspace row itself selected. Anything else
 * would make the command's availability depend on which row of the same
 * workspace happens to be highlighted.
 */
function selectedWorkspace(
	snapshot: AppSnapshotWire | undefined,
): { readonly id: string; readonly label: string } | undefined {
	const context = snapshot?.selection.context;
	if (!context) return undefined;
	const workspace = snapshot.workspaces.find((candidate) =>
		context.kind === "workspace"
			? candidate.id === context.workspaceId
			: context.kind === "agent" &&
				candidate.agents.some((agent) => agent.id === context.agentId),
	);
	if (
		!workspace ||
		workspace.id === snapshot.scratchWorkspaceId ||
		workspace.id === snapshot.orchestratorWorkspaceId
	) {
		return undefined;
	}
	return { id: workspace.id, label: workspace.label };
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
	const snapshot = menuHost.snapshot();
	const workspace = selectedWorkspace(snapshot);
	const awaiting = menuHost.extensionsAwaiting();

	return [
		{
			label: "DevHub",
			submenu: [
				{ role: "about", label: "DevHub について", registerAccelerator: false },
				{ type: "separator" },
				{
					label: settingsLabel(awaiting),
					click: () => {
						menuHost.openSettings(awaiting === 0 ? undefined : "Extensions");
					},
				},
				{
					// Named for the window it opens, and pointed at whatever the
					// keyboard is in — see `openDeveloperTools`. A DevHub window is
					// several web contents stacked over one rectangle, so "the page"
					// is not a thing this item could mean on its own.
					label: "開発者ツール",
					click: () => {
						menuHost.runCommand("open_developer_tools");
					},
				},
				{ type: "separator" },
				{ role: "services", label: "サービス", registerAccelerator: false },
				{ type: "separator" },
				{ role: "hide", label: "DevHub を隠す", registerAccelerator: false },
				{ role: "hideOthers", label: "ほかを隠す", registerAccelerator: false },
				{ role: "unhide", label: "すべてを表示", registerAccelerator: false },
				{ type: "separator" },
				{
					label: "DevHub を終了",
					click: () => {
						menuHost.runCommand("quit");
					},
				},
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
							{
								label: "ワークスペースを追加…",
								click: () => {
									menuHost.runCommand("add_workspace");
								},
							},
							{ type: "separator" },
							{
								// The selected Workspace's, read when it is chosen, and
								// disabled when there is nothing selected to close,
								// rather than closing something else (`refreshMenu`).
								id: CLOSE_WORKSPACE,
								label: "ワークスペースを閉じる",
								enabled: workspace !== undefined,
								click: () => {
									menuHost.runCommand("close_workspace");
								},
							},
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
				{
					role: "togglefullscreen",
					label: "フルスクリーン表示を切り替える",
					registerAccelerator: false,
				},
			],
		},
		{
			label: "ウインドウ",
			submenu: [
				{ role: "minimize", label: "しまう", registerAccelerator: false },
				{ role: "zoom", label: "拡大/縮小", registerAccelerator: false },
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
			submenu: [
				{
					label: "DevHub ヘルプ",
					click: () => {
						menuHost.runCommand("open_help");
					},
				},
			],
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

/** Close Workspace's item, enabled in place as the selection moves. */
const CLOSE_WORKSPACE = "close-workspace";

/** The bar DevHub last installed, and what it was built from. */
let installed:
	| { readonly key: string; readonly menu: Electron.Menu }
	| undefined;

/**
 * Bring the bar in line with the window in front and the selection, from
 * `snapshot` when the caller has it in hand.
 */
export function refreshMenu(snapshot?: AppSnapshotWire): void {
	if (!host) return;
	const key = menuKey(host.focusedWindow(), host.extensionsAwaiting());
	if (installed?.key !== key) {
		noteMainActivity("menu rebuild");
		const menu = electron.Menu.buildFromTemplate(template(host));
		electron.Menu.setApplicationMenu(menu);
		installed = { key, menu };
		return;
	}
	const item = installed.menu.getMenuItemById(CLOSE_WORKSPACE);
	if (item === null) return;
	const enabled = selectedWorkspace(snapshot ?? host.snapshot()) !== undefined;
	if (item.enabled !== enabled) item.enabled = enabled;
}
