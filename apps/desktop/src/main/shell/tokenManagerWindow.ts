/** The Token Manager window: who used how many tokens (`docs/token-manager.md`). */

import { electron } from "../electron.js";
import { answerCalls, pageIpc } from "../pageIpc.js";
import { WINDOW_TITLES, TOKEN_MANAGER } from "../../model/windowTitles.js";
import { TOKEN_MANAGER_CALLS } from "../../ipc/tokenManager.js";
import { tokensText } from "../cli/tell/tokens.js";
import { PageWindow } from "./pageWindow.js";
import type { TellPorts } from "../cli/tell/ports.js";

export interface TokenManagerHost {
	readonly preloadPath: string;
	readonly tokens: TellPorts["tokens"];
}

let host: TokenManagerHost | undefined;

export const tokenManagerWindow = new PageWindow({
	page: "token-manager",
	title: WINDOW_TITLES.tokenManager,
	label: TOKEN_MANAGER,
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
