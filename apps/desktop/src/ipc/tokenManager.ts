/**
 * The Token Manager window's contract with the main process
 * (`docs/token-manager.md`).
 */

import {
	type TokenQuery,
	type TokenReport,
	TOKEN_RANGE_KINDS,
} from "../model/tokenUsage.js";
import { call, family, nothing, type Bridge } from "./calls.js";
import { finite, oneOf, optional, recordOf, takes } from "./takes.js";
import {
	TOKEN_GROUPINGS,
	TOKEN_VIEWS,
	type TokenView,
} from "../model/tokenGroupings.js";

const query = recordOf<TokenQuery>({
	range: oneOf(...TOKEN_RANGE_KINDS),
	from: optional(finite),
	to: optional(finite),
	by: oneOf(...TOKEN_GROUPINGS),
});

export const TOKEN_MANAGER_CALLS = family("tokenManager", {
	/** After a reading. */
	tokens: call<(query: TokenQuery) => TokenReport>({
		heard: takes(["query", query]),
	}),
	/** That report as the table `devhub --tell usage --by` prints, on the clipboard. */
	copyTokens: call<(query: TokenQuery, view: TokenView) => void>({
		heard: takes(["query", query], ["view", oneOf(...TOKEN_VIEWS)]),
	}),
	close: call<() => void>({ heard: nothing }),
});

export type TokenManagerApi = Bridge<typeof TOKEN_MANAGER_CALLS>;
