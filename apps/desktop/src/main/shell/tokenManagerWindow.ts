/**
 * The Token Manager window.
 *
 * Who used how many tokens, in a window of its own, made the way the Task
 * Manager is (`taskManagerWindow.ts`): its own entry (`token-manager.html`),
 * its own preload, a singleton, and the same command that opens it closes it
 * while it is the window in front.
 *
 * Main keeps no timer for it: the page asks for a report while it is
 * visible, and each ask reads only what the transcripts gained since the
 * last (`main/tokenUsage/`).
 */

import { electron } from "../electron.js";
import { pageIpc } from "../pageIpc.js";
import { supervisePage } from "./pageRecovery.js";
import { isQuitting } from "./lifecycle.js";
import { WINDOW_TITLES } from "../../ipc/windowTitles.js";
import { TOKEN_MANAGER_CHANNELS } from "../../ipc/tokenManager.js";
import type { ShellPalette } from "../../ipc/palette.js";
import { CHANNELS } from "../../ipc/contract.js";
import {
	TOKEN_GROUPINGS,
	TOKEN_RANGE_KINDS,
	TOKEN_USAGE_CHANNELS,
	type TokenQueryWire,
	type TokenReportWire,
} from "../../ipc/tokenUsage.js";
import { tokensText } from "../cli/tell/tokens.js";
import { SHELL_ORIGIN } from "./shellPageProtocol.js";
import { shellThemeIfInstalled } from "./shellTheme.js";
import { menuBarOptions } from "./menuBar.js";

export interface TokenManagerHost {
	readonly preloadPath: string;
	/** A token report (`main/tokenUsage/`), after a reading. */
	tokens(query: TokenQueryWire): Promise<TokenReportWire>;
}

let host: TokenManagerHost | undefined;
let window: Electron.BrowserWindow | undefined;

export function installTokenManagerWindow(next: TokenManagerHost): void {
	host = next;
	registerIpc();
}

function requireHost(): TokenManagerHost {
	if (!host) {
		throw new Error("the Token Manager was used before it was installed");
	}
	return host;
}

/** Open the Token Manager — or, when it is the window in front, close it. */
export function openTokenManagerWindow(): void {
	const tokenManager = requireHost();
	if (window && !window.isDestroyed()) {
		if (window.isFocused()) {
			window.close();
			return;
		}
		window.show();
		window.focus();
		return;
	}
	window = new electron.BrowserWindow({
		width: 900,
		height: 640,
		minWidth: 640,
		minHeight: 360,
		title: WINDOW_TITLES.tokenManager,
		titleBarStyle: "hiddenInset",
		...menuBarOptions(),
		backgroundColor: shellThemeIfInstalled()?.palette().canvas,
		show: false,
		webPreferences: {
			preload: tokenManager.preloadPath,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
		},
	});
	void window.loadURL(`${SHELL_ORIGIN}/token-manager.html`);
	supervisePage(window.webContents, "token-manager", isQuitting);
	window.once("ready-to-show", () => {
		window?.show();
	});
	window.on("closed", () => {
		window = undefined;
	});
}

/** The theme changed: the window's ground and its page follow. */
export function applyTokenManagerPalette(palette: ShellPalette): void {
	if (!window || window.isDestroyed()) return;
	window.setBackgroundColor(palette.canvas);
	window.webContents.send(CHANNELS.themeChanged, palette);
}

export function tokenManagerWindowIsFocused(): boolean {
	return window !== undefined && !window.isDestroyed() && window.isFocused();
}

export function tokenManagerWindowContents(): Electron.WebContents | undefined {
	return window === undefined || window.isDestroyed()
		? undefined
		: window.webContents;
}

function registerIpc(): void {
	const handle = pageIpc().handle;
	handle(TOKEN_USAGE_CHANNELS.report, async (_event, query: unknown) =>
		requireHost().tokens(tokenQuery(query)),
	);
	handle(
		TOKEN_USAGE_CHANNELS.copy,
		async (_event, query: unknown, view: unknown) => {
			const report = await requireHost().tokens(tokenQuery(query));
			await electron.clipboard.writeText(
				tokensText(
					report,
					view === "weighted" ? "weighted" : "raw",
					Date.now(),
				),
			);
		},
	);
	handle(TOKEN_MANAGER_CHANNELS.close, () => {
		window?.close();
	});
}

/** A page's query, checked: what it cannot have meant is refused. */
export function tokenQuery(value: unknown): TokenQueryWire {
	const query = value as Partial<TokenQueryWire> | null;
	if (
		query === null ||
		typeof query !== "object" ||
		!TOKEN_RANGE_KINDS.includes(query.range as TokenQueryWire["range"]) ||
		!TOKEN_GROUPINGS.includes(query.by as TokenQueryWire["by"])
	)
		throw new Error("not a token query");
	const time = (at: unknown) =>
		typeof at === "number" && Number.isFinite(at) ? at : undefined;
	const from = time(query.from);
	const to = time(query.to);
	return {
		range: query.range!,
		by: query.by!,
		...(from === undefined ? {} : { from }),
		...(to === undefined ? {} : { to }),
	};
}
