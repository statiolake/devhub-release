/**
 * The Token Manager window's contract with the main process.
 *
 * The page asks for a token report while it is visible and draws it
 * (`ipc/tokenUsage.ts` has the report); the only other thing it can do is
 * close itself. See `docs/token-manager.md`.
 */

import type {
	TokenQueryWire,
	TokenReportWire,
	TokenView,
} from "./tokenUsage.js";

export const TOKEN_MANAGER_CHANNELS = {
	close: "devhub-token-manager:close",
} as const;

/** `window.devhubTokenManager`, as the preload builds it. */
export interface TokenManagerApi {
	/** Who used how many tokens (`ipc/tokenUsage.ts`), after a reading. */
	tokens(query: TokenQueryWire): Promise<TokenReportWire>;
	/** That report as the table `devhub --tell usage --by` prints, on the clipboard. */
	copyTokens(query: TokenQueryWire, view: TokenView): Promise<void>;
	close(): Promise<void>;
}
