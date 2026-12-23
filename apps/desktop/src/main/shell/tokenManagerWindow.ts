/**
 * The Token Manager window.
 *
 * Who used how many tokens, in a window of its own, made the way
 * Settings and the Task Manager are (`pageWindow.ts`).
 *
 * Main keeps no timer for it: the page asks for a report while it is
 * visible, and each ask reads only what the transcripts gained since the
 * last (`main/tokenUsage/`).
 */

import { electron } from "../electron.js";
import { answerCalls, pageIpc } from "../pageIpc.js";
import { WINDOW_TITLES } from "../../model/windowTitles.js";
import { TOKEN_MANAGER_CALLS } from "../../ipc/tokenManager.js";
import {
	type TokenQueryWire,
	type TokenReportWire,
} from "../../ipc/tokenUsage.js";
import { tokensText } from "../cli/tell/tokens.js";
import { PageWindow } from "./pageWindow.js";

export interface TokenManagerHost {
	readonly preloadPath: string;
	/** A token report (`main/tokenUsage/`), after a reading. */
	tokens(query: TokenQueryWire): Promise<TokenReportWire>;
}

let host: TokenManagerHost | undefined;

export const tokenManagerWindow = new PageWindow({
	page: "token-manager",
	title: WINDOW_TITLES.tokenManager,
	label: "Token Manager",
	width: 900,
	height: 640,
	minWidth: 640,
	minHeight: 360,
});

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
	tokenManagerWindow.toggle(requireHost().preloadPath);
}

function registerIpc(): void {
	answerCalls(pageIpc(), TOKEN_MANAGER_CALLS, {
		tokens: async (query) => requireHost().tokens(query),
		copyTokens: async (query, view) => {
			const report = await requireHost().tokens(query);
			await electron.clipboard.writeText(tokensText(report, view, Date.now()));
		},
		close: () => {
			tokenManagerWindow.close();
		},
	});
}
