/**
 * The Token Manager window's contract with the main process.
 *
 * The page asks for a token report while it is visible and draws it
 * (`ipc/tokenUsage.ts` has the report); the only other thing it can do is
 * close itself. See `docs/token-manager.md`.
 */

import { call, family, nothing, type Bridge } from "./calls.js";
import { finite, oneOf, optional, recordOf, takes } from "./takes.js";
import {
	TOKEN_RANGE_KINDS,
	type TokenQueryWire,
	type TokenReportWire,
} from "./tokenUsage.js";
import {
	TOKEN_GROUPINGS,
	TOKEN_VIEWS,
	type TokenView,
} from "../model/tokenGroupings.js";

const query = recordOf<TokenQueryWire>({
	range: oneOf(...TOKEN_RANGE_KINDS),
	from: optional(finite),
	to: optional(finite),
	by: oneOf(...TOKEN_GROUPINGS),
});

/** What the Token Manager window asks of main. */
export const TOKEN_MANAGER_CALLS = family("tokenManager", {
	/** Who used how many tokens (`ipc/tokenUsage.ts`), after a reading. */
	tokens: call<(query: TokenQueryWire) => TokenReportWire>({
		heard: takes(["query", query]),
	}),
	/** That report as the table `devhub --tell usage --by` prints, on the clipboard. */
	copyTokens: call<(query: TokenQueryWire, view: TokenView) => void>({
		heard: takes(["query", query], ["view", oneOf(...TOKEN_VIEWS)]),
	}),
	close: call<() => void>({ heard: nothing }),
});

/** `window.devhubTokenManager`, as the preload builds it. */
export type TokenManagerApi = Bridge<typeof TOKEN_MANAGER_CALLS>;
